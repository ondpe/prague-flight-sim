import * as THREE from 'three';
import { DETAIL_DEM_ZOOM, type TerrainQuery } from '../physics/terrainQuery';
import { createSmoothTerrainMaterial, type TerrainSeasonUniforms } from './terrainShader';
import { EUROPE_WORLD_HALF_X, EUROPE_WORLD_HALF_Z } from './europeAirports';

const DISTANT_ZOOM = 9; // ~50.5 km per tile at 50°N -> radius 3 covers ~350×350 km (~175 km horizon!)
const DISTANT_N = 2 ** DISTANT_ZOOM;
const DETAIL_N = 2 ** DETAIL_DEM_ZOOM; // 4096
const DEM_RES = 256;
const MESH_DIVS = 32; // ~1.6 km smooth-shaded vertices (2,048 triangles per 50 km tile)
const SKIRT_DROP_M = 140;
const MASK_SIZE = 128; // covers 128×128 z=12 tiles (~800×800 km) centered around aircraft
const TERRARIUM_URL_TEMPLATE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

interface DistantTileEntry {
  key: string;
  tx: number;
  ty: number;
  mesh: THREE.Mesh;
  lastUsedMs: number;
}

interface DistantQueueItem {
  tx: number;
  ty: number;
  key: string;
  cx: number;
  cz: number;
  score: number;
}

function latLonToTile(lat: number, lon: number, zoom: number): [number, number] {
  const n = 2 ** zoom;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}

/**
 * Lightweight long-range elevation-only (z=9 Terrarium DEM) horizon terrain streamer:
 * - Covers ~175 km radius (~350×350 km) around the aircraft with ZERO buildings, roads, or vector tiles.
 * - Eliminates empty horizon voids when cruising at high Flight Levels (FL200–FL450) across Europe.
 * - Uses a moving 128×128 GPU cutout mask so every pixel covered by a loaded high-res z=12 detail tile
 *   is cleanly discarded with zero z-fighting or Alpine peak poke-through.
 * - Shares `seasonUniforms` for instant Jaro/Léto/Podzim/Zima updates and renders sea-level ocean as water.
 */
export class DistantTerrainStreamer {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainQuery;
  private readonly mPerLat = 111320;
  private readonly mPerLon: number;
  private readonly radiusTiles: number;
  private readonly maxCachedTiles: number;

  private readonly demCanvas: HTMLCanvasElement;
  private readonly demCtx: CanvasRenderingContext2D;
  private readonly sharedMat: THREE.MeshPhongMaterial;

  // Moving 128×128 GPU cutout mask of loaded z=12 detail tiles
  private readonly maskBytes: Uint8Array;
  private readonly maskTex: THREE.DataTexture;
  private readonly maskMinUniform = new THREE.Vector2(2168, 1352);
  private readonly loadedDetailTiles = new Set<string>();

  private readonly loaded = new Map<string, DistantTileEntry>();
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly queue: DistantQueueItem[] = [];
  private activeFetches = 0;
  private readonly maxConcurrent = 4;
  private lastCenterKey = '';

  constructor(terrain: TerrainQuery, seasonUniforms: TerrainSeasonUniforms, isTouch: boolean) {
    this.terrain = terrain;
    this.mPerLon = 111320 * Math.cos((terrain.meta.originLat * Math.PI) / 180);
    this.radiusTiles = isTouch ? 2 : 3;
    this.maxCachedTiles = isTouch ? 45 : 84;

    this.demCanvas = document.createElement('canvas');
    this.demCanvas.width = DEM_RES;
    this.demCanvas.height = DEM_RES;
    this.demCtx = this.demCanvas.getContext('2d', { willReadFrequently: true })!;

    this.maskBytes = new Uint8Array(MASK_SIZE * MASK_SIZE * 4);
    this.maskTex = new THREE.DataTexture(this.maskBytes, MASK_SIZE, MASK_SIZE, THREE.RGBAFormat);
    this.maskTex.minFilter = THREE.NearestFilter;
    this.maskTex.magFilter = THREE.NearestFilter;
    this.maskTex.generateMipmaps = false;
    this.maskTex.flipY = false;
    this.maskTex.needsUpdate = true;

    this.sharedMat = createSmoothTerrainMaterial(seasonUniforms, {
      seaWater: true,
      cutout: {
        uTileMask: { value: this.maskTex },
        uMaskMin: { value: this.maskMinUniform },
        uOriginLon: { value: terrain.meta.originLon },
        uOriginLat: { value: terrain.meta.originLat },
        uMPerLon: { value: this.mPerLon },
        uMPerLat: { value: this.mPerLat },
        maskSize: MASK_SIZE,
      },
    });
    // Polygon offset so z=12 detail tiles always win depth over the 210m overlap strip without shifting world Y
    this.sharedMat.polygonOffset = true;
    this.sharedMat.polygonOffsetFactor = 6;
    this.sharedMat.polygonOffsetUnits = 16;
  }

  /** Register/unregister a loaded high-res z=12 tile so the distant z=9 mesh discards those pixels */
  setDetailTileLoaded(tx: number, ty: number, loaded: boolean): void {
    const key = `${tx}_${ty}`;
    if (loaded) {
      this.loadedDetailTiles.add(key);
    } else {
      this.loadedDetailTiles.delete(key);
    }
    const mx = tx - this.maskMinUniform.x;
    const my = ty - this.maskMinUniform.y;
    if (mx < 0 || mx >= MASK_SIZE || my < 0 || my >= MASK_SIZE) return;
    const idx = (my * MASK_SIZE + mx) * 4;
    const val = loaded ? 255 : 0;
    if (this.maskBytes[idx] === val) return;
    this.maskBytes[idx] = val;
    this.maskBytes[idx + 3] = 255;
    this.maskTex.needsUpdate = true;
  }

  private recenterMaskIfNeeded(acX: number, acZ: number): void {
    const lat = this.terrain.meta.originLat - acZ / this.mPerLat;
    const lon = this.terrain.meta.originLon + acX / this.mPerLon;
    const [curTx, curTy] = latLonToTile(lat, lon, DETAIL_DEM_ZOOM);
    const centerTx = this.maskMinUniform.x + MASK_SIZE * 0.5;
    const centerTy = this.maskMinUniform.y + MASK_SIZE * 0.5;

    if (Math.abs(curTx - centerTx) < 24 && Math.abs(curTy - centerTy) < 24) return;

    const newMinX = Math.max(0, Math.min(DETAIL_N - MASK_SIZE, curTx - MASK_SIZE / 2));
    const newMinY = Math.max(0, Math.min(DETAIL_N - MASK_SIZE, curTy - MASK_SIZE / 2));
    this.maskMinUniform.set(newMinX, newMinY);
    this.maskBytes.fill(0);

    for (const key of this.loadedDetailTiles) {
      const sep = key.indexOf('_');
      const tx = Number(key.slice(0, sep));
      const ty = Number(key.slice(sep + 1));
      const mx = tx - newMinX;
      const my = ty - newMinY;
      if (mx >= 0 && mx < MASK_SIZE && my >= 0 && my < MASK_SIZE) {
        const idx = (my * MASK_SIZE + mx) * 4;
        this.maskBytes[idx] = 255;
        this.maskBytes[idx + 3] = 255;
      }
    }
    this.maskTex.needsUpdate = true;
  }

  private async fetchTerrariumGrid(tx: number, ty: number): Promise<Float32Array | null> {
    const url = TERRARIUM_URL_TEMPLATE
      .replace('{z}', String(DISTANT_ZOOM))
      .replace('{x}', String(tx))
      .replace('{y}', String(ty));
    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const blob = await resp.blob();
      const bmp = await createImageBitmap(blob);
      this.demCtx.clearRect(0, 0, DEM_RES, DEM_RES);
      this.demCtx.drawImage(bmp, 0, 0, DEM_RES, DEM_RES);
      bmp.close();

      const pixels = this.demCtx.getImageData(0, 0, DEM_RES, DEM_RES).data;
      const raw = new Float32Array(DEM_RES * DEM_RES);
      for (let i = 0; i < raw.length; i++) {
        const p = i * 4;
        const elev = pixels[p] * 256 + pixels[p + 1] + pixels[p + 2] / 256 - 32768;
        raw[i] = elev < -50 ? 0 : Math.max(0, elev);
      }
      return raw;
    } catch {
      return null;
    }
  }

  private buildDistantTileMesh(tx: number, ty: number, grid: Float32Array): THREE.Mesh {
    const N = MESH_DIVS;
    const cols = N + 1;
    const mainVerts = cols * cols;
    const skirtVerts = cols * 4;
    const totalVerts = mainVerts + skirtVerts;

    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const heights = new Float32Array(mainVerts);

    const lon0 = (tx / DISTANT_N) * 360 - 180;
    const lon1 = ((tx + 1) / DISTANT_N) * 360 - 180;
    const x0 = (lon0 - this.terrain.meta.originLon) * this.mPerLon;
    const x1 = (lon1 - this.terrain.meta.originLon) * this.mPerLon;
    const cellW = (x1 - x0) / N;

    let zFirst = 0;
    let zLast = 0;
    for (let iz = 0; iz <= N; iz++) {
      const v = iz / N;
      const fy = ty + v;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * fy) / DISTANT_N))) * 180) / Math.PI;
      const wz = -(lat - this.terrain.meta.originLat) * this.mPerLat;
      if (iz === 0) zFirst = wz;
      if (iz === N) zLast = wz;

      const py = Math.min(DEM_RES - 1, Math.round(v * (DEM_RES - 1)));
      for (let ix = 0; ix <= N; ix++) {
        const u = ix / N;
        const wx = x0 + u * (x1 - x0);
        const px = Math.min(DEM_RES - 1, Math.round(u * (DEM_RES - 1)));
        const h = grid[py * DEM_RES + px];
        const idx = iz * cols + ix;
        heights[idx] = h;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = h;
        positions[idx * 3 + 2] = wz;
      }
    }

    const cellH = Math.abs(zLast - zFirst) / N;
    for (let iz = 0; iz <= N; iz++) {
      const izL = Math.max(0, iz - 1);
      const izR = Math.min(N, iz + 1);
      const spanZ = Math.max(1, izR - izL) * cellH;
      for (let ix = 0; ix <= N; ix++) {
        const ixL = Math.max(0, ix - 1);
        const ixR = Math.min(N, ix + 1);
        const spanX = Math.max(1, ixR - ixL) * cellW;
        const idx = iz * cols + ix;
        const dhdx = (heights[iz * cols + ixR] - heights[iz * cols + ixL]) / spanX;
        const dhdz = (heights[izR * cols + ix] - heights[izL * cols + ix]) / spanZ;
        const invLen = 1 / Math.hypot(dhdx, 1, dhdz);
        normals[idx * 3] = -dhdx * invLen;
        normals[idx * 3 + 1] = invLen;
        normals[idx * 3 + 2] = -dhdz * invLen;
      }
    }

    const skirtBase = mainVerts;
    const setSkirtVert = (dstIdx: number, srcIdx: number) => {
      positions[dstIdx * 3] = positions[srcIdx * 3];
      positions[dstIdx * 3 + 1] = positions[srcIdx * 3 + 1] - SKIRT_DROP_M;
      positions[dstIdx * 3 + 2] = positions[srcIdx * 3 + 2];
      normals[dstIdx * 3] = normals[srcIdx * 3];
      normals[dstIdx * 3 + 1] = normals[srcIdx * 3 + 1];
      normals[dstIdx * 3 + 2] = normals[srcIdx * 3 + 2];
    };
    const topSkirt = skirtBase;
    const botSkirt = skirtBase + cols;
    const leftSkirt = skirtBase + cols * 2;
    const rightSkirt = skirtBase + cols * 3;
    for (let i = 0; i <= N; i++) {
      setSkirtVert(topSkirt + i, i);
      setSkirtVert(botSkirt + i, N * cols + i);
      setSkirtVert(leftSkirt + i, i * cols);
      setSkirtVert(rightSkirt + i, i * cols + N);
    }

    const indices = new Uint32Array(N * N * 6 + N * 4 * 6);
    let ptr = 0;
    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const a = iz * cols + ix;
        const b = a + 1;
        const c = (iz + 1) * cols + ix;
        const d = c + 1;
        indices[ptr++] = a; indices[ptr++] = c; indices[ptr++] = b;
        indices[ptr++] = b; indices[ptr++] = c; indices[ptr++] = d;
      }
    }
    for (let i = 0; i < N; i++) {
      const a0 = i, b0 = i + 1, c0 = topSkirt + i, d0 = topSkirt + i + 1;
      indices[ptr++] = a0; indices[ptr++] = b0; indices[ptr++] = c0;
      indices[ptr++] = b0; indices[ptr++] = d0; indices[ptr++] = c0;

      const a1 = N * cols + i, b1 = a1 + 1, c1 = botSkirt + i, d1 = botSkirt + i + 1;
      indices[ptr++] = a1; indices[ptr++] = c1; indices[ptr++] = b1;
      indices[ptr++] = b1; indices[ptr++] = c1; indices[ptr++] = d1;

      const a2 = i * cols, b2 = (i + 1) * cols, c2 = leftSkirt + i, d2 = leftSkirt + i + 1;
      indices[ptr++] = a2; indices[ptr++] = c2; indices[ptr++] = b2;
      indices[ptr++] = b2; indices[ptr++] = c2; indices[ptr++] = d2;

      const a3 = i * cols + N, b3 = (i + 1) * cols + N, c3 = rightSkirt + i, d3 = rightSkirt + i + 1;
      indices[ptr++] = a3; indices[ptr++] = b3; indices[ptr++] = c3;
      indices[ptr++] = b3; indices[ptr++] = d3; indices[ptr++] = c3;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    geom.computeBoundingSphere();

    const mesh = new THREE.Mesh(geom, this.sharedMat);
    mesh.frustumCulled = true;
    return mesh;
  }

  /** Call periodically with aircraft position & velocity to stream z=9 distant horizon relief */
  update(aircraftX: number, aircraftZ: number, velX = 0, velZ = 0): void {
    this.recenterMaskIfNeeded(aircraftX, aircraftZ);

    const spd = Math.hypot(velX, velZ);
    const dirX = spd > 5 ? velX / spd : 0;
    const dirZ = spd > 5 ? velZ / spd : 0;
    // Lead up to 35 km ahead along flight path so mountain ranges & coasts preload well before arrival
    const leadM = Math.min(35000, spd * 140);
    const focusX = aircraftX + dirX * leadM;
    const focusZ = aircraftZ + dirZ * leadM;

    const focusLat = this.terrain.meta.originLat - focusZ / this.mPerLat;
    const focusLon = this.terrain.meta.originLon + focusX / this.mPerLon;
    const [ctx, cty] = latLonToTile(focusLat, focusLon, DISTANT_ZOOM);
    const centerKey = `${ctx}_${cty}`;
    if (centerKey === this.lastCenterKey) return;
    this.lastCenterKey = centerKey;

    const now = performance.now();
    const maxBoundX = EUROPE_WORLD_HALF_X + 200000;
    const maxBoundZ = EUROPE_WORLD_HALF_Z + 200000;

    for (let dy = -this.radiusTiles; dy <= this.radiusTiles; dy++) {
      for (let dx = -this.radiusTiles; dx <= this.radiusTiles; dx++) {
        const tx = ctx + dx;
        const ty = cty + dy;
        if (tx < 0 || tx >= DISTANT_N || ty < 0 || ty >= DISTANT_N) continue;
        const key = `${DISTANT_ZOOM}_${tx}_${ty}`;

        const existing = this.loaded.get(key);
        if (existing) {
          existing.lastUsedMs = now;
          continue;
        }
        if (this.pending.has(key) || this.failed.has(key)) continue;

        const lonC = ((tx + 0.5) / DISTANT_N) * 360 - 180;
        const latC = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + 0.5)) / DISTANT_N))) * 180) / Math.PI;
        const cx = (lonC - this.terrain.meta.originLon) * this.mPerLon;
        const cz = -(latC - this.terrain.meta.originLat) * this.mPerLat;
        if (Math.abs(cx) > maxBoundX || Math.abs(cz) > maxBoundZ) continue;

        const ddx = cx - aircraftX;
        const ddz = cz - aircraftZ;
        const dist = Math.hypot(ddx, ddz);
        const ahead = ddx * dirX + ddz * dirZ;
        this.pending.add(key);
        this.queue.push({ tx, ty, key, cx, cz, score: dist - Math.max(-30000, ahead) * 0.4 });
      }
    }

    // Prune stale queued tiles after teleport
    const maxQueueDist = (this.radiusTiles + 2) * 60000;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (Math.hypot(this.queue[i].cx - focusX, this.queue[i].cz - focusZ) > maxQueueDist) {
        this.pending.delete(this.queue[i].key);
        this.queue.splice(i, 1);
      }
    }
    this.queue.sort((a, b) => a.score - b.score);
    this.evictIfNeeded();
    this.pumpQueue();
  }

  private evictIfNeeded(): void {
    while (this.loaded.size > this.maxCachedTiles) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [k, v] of this.loaded) {
        if (v.lastUsedMs < oldestTime) {
          oldestTime = v.lastUsedMs;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const victim = this.loaded.get(oldestKey)!;
      this.group.remove(victim.mesh);
      victim.mesh.geometry.dispose();
      this.loaded.delete(oldestKey);
    }
  }

  private pumpQueue(): void {
    while (this.activeFetches < this.maxConcurrent && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.activeFetches++;
      this.fetchAndBuild(next)
        .catch(() => {
          this.failed.add(next.key);
        })
        .finally(() => {
          this.pending.delete(next.key);
          this.activeFetches--;
          this.pumpQueue();
        });
    }
  }

  private async fetchAndBuild(item: DistantQueueItem): Promise<void> {
    const grid = await this.fetchTerrariumGrid(item.tx, item.ty);
    if (!grid) {
      this.failed.add(item.key);
      return;
    }
    const mesh = this.buildDistantTileMesh(item.tx, item.ty, grid);
    this.group.add(mesh);
    this.loaded.set(item.key, {
      key: item.key,
      tx: item.tx,
      ty: item.ty,
      mesh,
      lastUsedMs: performance.now(),
    });
    this.evictIfNeeded();
  }
}
