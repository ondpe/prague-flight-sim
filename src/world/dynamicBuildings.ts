import * as THREE from 'three';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import type { TerrainQuery } from '../physics/terrainQuery';
import type { BuildingMode } from './types';
import type { PerformanceStats } from './terrainMesh';
import { maybeGunzip } from './roadStreamer';

const BLDG_TILE_ZOOM = 14;
const MAX_CONCURRENT_BLDG_FETCHES = 4;
const MAX_STREAM_AGL_M = 2800;

interface LoadedBldgTile {
  key: string;
  cx: number;
  cz: number;
  mesh: THREE.InstancedMesh | null;
  totalCount: number;
  lastUsedMs: number;
}

interface RawBldg {
  cx: number;
  cz: number;
  baseY: number;
  w: number;
  d: number;
  h: number;
  yaw: number;
  score: number;
}

function latLonToTile(lat: number, lon: number, z: number): [number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}

function tilePixelToLatLon(tx: number, ty: number, px: number, py: number, extent: number, z: number): [number, number] {
  const n = 2 ** z;
  const lon = ((tx + px / extent) / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n)));
  const lat = (latRad * 180) / Math.PI;
  return [lat, lon];
}

/**
 * Unified nationwide z=14 3D OSM building streamer for EVERY Czech city, town & village
 * (including Prague, Brno, Ostrava and every regional town), draped on the live 50 m DEM.
 * - Includes built-in EMA FPS controller to dynamically adjust density & draw radius in O(1).
 * - Automatically pauses above 2,800 m AGL or when building mode is 'off'.
 */
export class DynamicCzechBuildingsStreamer {
  readonly group = new THREE.Group();
  mode: BuildingMode = 'auto';

  private readonly terrain: TerrainQuery;
  private readonly mPerLat = 111320;
  private readonly mPerLon: number;
  private readonly radiusTiles: number;
  private readonly maxCachedTiles: number;
  private readonly capPerTile: number;

  private readonly boxGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly mat = new THREE.MeshLambertMaterial({ flatShading: true });
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  private readonly cCenter1 = new THREE.Color('#c99474');
  private readonly cCenter2 = new THREE.Color('#d4b48a');
  private readonly cPanel = new THREE.Color('#b8bcc2');
  private readonly cSuburb = new THREE.Color('#c2a992');
  private readonly cIndustrial = new THREE.Color('#9aa3ae');
  private readonly cTower = new THREE.Color('#86a4bd');

  private readonly loaded = new Map<string, LoadedBldgTile>();
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly queue: { tx: number; ty: number; key: string; cx: number; cz: number }[] = [];

  private tileTemplate: string | null = null;
  private activeFetches = 0;
  private lastCenterKey = '';

  // Built-in EMA FPS adaptive LOD controller
  private emaDt = 1 / 60;
  private evalAccum = 0;
  private adaptiveDensity = 0.78;
  private adaptiveRadiusM = 9000;
  private activeBuildings = 0;
  private totalCachedBuildings = 0;

  constructor(terrain: TerrainQuery, isTouch: boolean) {
    this.terrain = terrain;
    this.mPerLon = 111320 * Math.cos((terrain.meta.originLat * Math.PI) / 180);
    this.radiusTiles = isTouch ? 1 : 2;
    this.maxCachedTiles = isTouch ? 20 : 54;
    this.capPerTile = isTouch ? 150 : 300;
  }

  setTileTemplate(template: string): void {
    this.tileTemplate = template;
    this.lastCenterKey = '';
  }

  setMode(mode: BuildingMode): void {
    this.mode = mode;
    if (mode === 'off') {
      this.group.visible = false;
      this.activeBuildings = 0;
    } else if (mode === 'high') {
      this.adaptiveDensity = 1.0;
      this.adaptiveRadiusM = 12000;
    } else {
      this.adaptiveDensity = Math.max(0.45, this.adaptiveDensity);
      this.adaptiveRadiusM = Math.max(7500, this.adaptiveRadiusM);
    }
  }

  getStats(): PerformanceStats {
    return {
      fps: Math.round(1 / Math.max(0.004, this.emaDt)),
      activeBuildings: this.activeBuildings,
      totalBuildings: this.totalCachedBuildings,
      mode: this.mode,
      buildingRadiusKm: Math.round(this.adaptiveRadiusM / 1000),
    };
  }

  private latLonToXZ(lat: number, lon: number): [number, number] {
    return [
      (lon - this.terrain.meta.originLon) * this.mPerLon,
      -(lat - this.terrain.meta.originLat) * this.mPerLat,
    ];
  }

  private xzToLatLon(x: number, z: number): [number, number] {
    return [
      this.terrain.meta.originLat + -z / this.mPerLat,
      this.terrain.meta.originLon + x / this.mPerLon,
    ];
  }

  update(frameDt: number, camPos: THREE.Vector3, aglM: number, effectiveVisibilityM: number): void {
    if (frameDt > 0.002 && frameDt < 0.25) {
      this.emaDt = this.emaDt * 0.92 + frameDt * 0.08;
    }

    if (this.mode === 'off' || aglM > MAX_STREAM_AGL_M + 800) {
      this.group.visible = false;
      this.activeBuildings = 0;
      return;
    }

    // 1. Update EMA adaptive density & distance culling ~3x/sec
    this.evalAccum += frameDt;
    if (this.evalAccum >= 0.35) {
      this.evalAccum = 0;
      const fps = 1 / Math.max(0.004, this.emaDt);

      if (this.mode === 'auto') {
        if (fps >= 50) {
          this.adaptiveDensity = Math.min(1.0, this.adaptiveDensity + 0.08);
          this.adaptiveRadiusM = Math.min(11500, this.adaptiveRadiusM + 600);
        } else if (fps < 26) {
          this.adaptiveDensity = Math.max(0.0, this.adaptiveDensity - 0.25);
          this.adaptiveRadiusM = Math.max(4500, this.adaptiveRadiusM - 1200);
        } else if (fps < 40) {
          this.adaptiveDensity = Math.max(0.18, this.adaptiveDensity - 0.12);
          this.adaptiveRadiusM = Math.max(5500, this.adaptiveRadiusM - 800);
        }
      } else {
        this.adaptiveDensity = 1.0;
        this.adaptiveRadiusM = 12000;
      }

      if (this.adaptiveDensity <= 0.02) {
        this.group.visible = false;
        this.activeBuildings = 0;
        return;
      }
      this.group.visible = true;

      const maxDist = Math.min(this.adaptiveRadiusM, Math.max(4500, effectiveVisibilityM * 0.95));
      let shown = 0;
      let total = 0;
      for (const tile of this.loaded.values()) {
        total += tile.totalCount;
        if (!tile.mesh) continue;
        const dist = Math.hypot(tile.cx - camPos.x, tile.cz - camPos.z);
        if (dist > maxDist) {
          tile.mesh.visible = false;
        } else {
          const distFactor = Math.max(0.25, Math.min(1.0, 1.15 - dist / (maxDist + 1000)));
          const count = Math.max(1, Math.floor(tile.totalCount * this.adaptiveDensity * distFactor));
          tile.mesh.count = count;
          tile.mesh.visible = true;
          shown += count;
        }
      }
      this.activeBuildings = shown;
      this.totalCachedBuildings = total;
    }

    // 2. Queue surrounding z=14 tiles when low enough
    if (!this.tileTemplate || aglM > MAX_STREAM_AGL_M) return;

    const [lat, lon] = this.xzToLatLon(camPos.x, camPos.z);
    const [ctx, cty] = latLonToTile(lat, lon, BLDG_TILE_ZOOM);
    const centerKey = `${ctx}_${cty}`;
    if (centerKey === this.lastCenterKey) return;
    this.lastCenterKey = centerKey;

    const now = performance.now();
    const { halfSizeX, halfSizeZ } = this.terrain.meta;
    const toQueue: { tx: number; ty: number; key: string; cx: number; cz: number; dist: number }[] = [];

    for (let dy = -this.radiusTiles; dy <= this.radiusTiles; dy++) {
      for (let dx = -this.radiusTiles; dx <= this.radiusTiles; dx++) {
        const tx = ctx + dx;
        const ty = cty + dy;
        const key = `${BLDG_TILE_ZOOM}_${tx}_${ty}`;

        const existing = this.loaded.get(key);
        if (existing) {
          existing.lastUsedMs = now;
          continue;
        }
        if (this.pending.has(key) || this.failed.has(key)) continue;

        const [tLat, tLon] = tilePixelToLatLon(tx, ty, 2048, 2048, 4096, BLDG_TILE_ZOOM);
        const [cx, cz] = this.latLonToXZ(tLat, tLon);
        if (Math.abs(cx) > halfSizeX || Math.abs(cz) > halfSizeZ) continue;

        toQueue.push({ tx, ty, key, cx, cz, dist: Math.hypot(cx - camPos.x, cz - camPos.z) });
      }
    }

    toQueue.sort((a, b) => a.dist - b.dist);
    for (const item of toQueue) {
      this.pending.add(item.key);
      this.queue.push(item);
    }

    this.evictFarTiles(camPos.x, camPos.z);
    this.pumpQueue();
  }

  private evictFarTiles(camX: number, camZ: number): void {
    if (this.loaded.size <= this.maxCachedTiles) return;
    const entries = [...this.loaded.values()].sort(
      (a, b) =>
        Math.hypot(b.cx - camX, b.cz - camZ) -
        Math.hypot(a.cx - camX, a.cz - camZ),
    );
    while (this.loaded.size > this.maxCachedTiles && entries.length > 0) {
      const victim = entries.shift()!;
      if (Math.hypot(victim.cx - camX, victim.cz - camZ) < 6500) break;
      this.loaded.delete(victim.key);
      if (victim.mesh) {
        this.group.remove(victim.mesh);
        victim.mesh.dispose();
      }
    }
  }

  private pumpQueue(): void {
    while (this.activeFetches < MAX_CONCURRENT_BLDG_FETCHES && this.queue.length > 0) {
      const item = this.queue.shift()!;
      this.activeFetches++;
      void this.loadTile(item).finally(() => {
        this.activeFetches--;
        this.pumpQueue();
      });
    }
  }

  private async loadTile(item: { tx: number; ty: number; key: string; cx: number; cz: number }): Promise<void> {
    if (!this.tileTemplate) return;
    const url = this.tileTemplate
      .replace('{z}', String(BLDG_TILE_ZOOM))
      .replace('{x}', String(item.tx))
      .replace('{y}', String(item.ty));

    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout ? AbortSignal.timeout(9000) : undefined,
      });
      if (!res.ok) {
        this.failed.add(item.key);
        return;
      }
      const raw = new Uint8Array(await res.arrayBuffer());
      const bytes = await maybeGunzip(raw);
      const tile = new VectorTile(new PbfReader(bytes));

      const layer = tile.layers.building;
      const rawBuildings: RawBldg[] = [];

      if (layer) {
        for (let i = 0; i < layer.length; i++) {
          const feat = layer.feature(i);
          if (feat.type !== 3) continue;
          const geom = feat.loadGeometry();
          const rh = Number(feat.properties.render_height) || 0;

          for (const ring of geom) {
            if (!ring || ring.length < 4) continue;
            let signedArea = 0;
            for (let k = 0; k < ring.length - 1; k++) {
              signedArea += (ring[k + 1].x - ring[k].x) * (ring[k + 1].y + ring[k].y);
            }
            if (signedArea > 0) continue;

            const pts: [number, number][] = [];
            let sx = 0;
            let sz = 0;
            for (let k = 0; k < ring.length - 1; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, ring[k].x, ring[k].y, feat.extent, BLDG_TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              pts.push([x, z]);
              sx += x;
              sz += z;
            }
            if (pts.length < 3) continue;
            const cx = sx / pts.length;
            const cz = sz / pts.length;

            let bestLenSq = 0;
            let yaw = 0;
            for (let k = 0; k < pts.length; k++) {
              const p0 = pts[k];
              const p1 = pts[(k + 1) % pts.length];
              const dx = p1[0] - p0[0];
              const dz = p1[1] - p0[1];
              const lSq = dx * dx + dz * dz;
              if (lSq > bestLenSq) {
                bestLenSq = lSq;
                yaw = Math.atan2(dz, dx);
              }
            }
            const cosA = Math.cos(-yaw);
            const sinA = Math.sin(-yaw);
            let minU = Infinity;
            let maxU = -Infinity;
            let minV = Infinity;
            let maxV = -Infinity;
            for (let k = 0; k < pts.length; k++) {
              const rx = pts[k][0] - cx;
              const rz = pts[k][1] - cz;
              const u = rx * cosA - rz * sinA;
              const v = rx * sinA + rz * cosA;
              if (u < minU) minU = u;
              if (u > maxU) maxU = u;
              if (v < minV) minV = v;
              if (v > maxV) maxV = v;
            }
            const w = Math.min(220, Math.max(5, maxU - minU));
            const d = Math.min(220, Math.max(5, maxV - minV));
            const footprint = w * d;
            if (footprint < 120 && rh < 11) continue;

            const hashH = Math.abs(Math.round(cx * 0.13 + cz * 0.29)) % 8;
            const h = rh >= 4 ? Math.min(160, rh) : footprint > 1400 ? 10 + (hashH % 5) : 7.5 + hashH;
            const baseY = this.terrain.sampleRawHeight(cx, cz);
            const score = footprint * 0.45 + h * h * 6;
            rawBuildings.push({ cx, cz, baseY, w, d, h, yaw, score });
          }
        }
      }

      let mesh: THREE.InstancedMesh | null = null;
      let keptCount = 0;

      if (rawBuildings.length > 0) {
        rawBuildings.sort((a, b) => b.score - a.score);
        keptCount = Math.min(rawBuildings.length, this.capPerTile);
        mesh = new THREE.InstancedMesh(this.boxGeo, this.mat, keptCount);

        let minY = Infinity;
        let maxY = -Infinity;
        for (let k = 0; k < keptCount; k++) {
          const b = rawBuildings[k];
          const sink = 5;
          const totalH = b.h + sink;
          const midY = b.baseY - sink + totalH * 0.5;
          if (b.baseY < minY) minY = b.baseY;
          if (b.baseY + b.h > maxY) maxY = b.baseY + b.h;

          this.dummy.position.set(b.cx, midY, b.cz);
          this.dummy.rotation.set(0, -b.yaw, 0);
          this.dummy.scale.set(b.w, totalH, b.d);
          this.dummy.updateMatrix();
          mesh.setMatrixAt(k, this.dummy.matrix);

          const hHash = Math.abs(Math.round(b.cx * 31 + b.cz * 17)) % 100;
          if (b.h > 40) {
            this.color.copy(this.cTower);
          } else if (b.w * b.d > 1600 && b.h < 18) {
            this.color.copy(this.cIndustrial);
          } else if (b.h >= 18) {
            this.color.copy(this.cPanel);
          } else if (hHash < 38) {
            this.color.copy(this.cCenter1);
          } else if (hHash < 65) {
            this.color.copy(this.cCenter2);
          } else {
            this.color.copy(this.cSuburb);
          }
          this.color.multiplyScalar(0.92 + (hHash / 100) * 0.16);
          mesh.setColorAt(k, this.color);
        }

        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.boundingSphere = new THREE.Sphere(
          new THREE.Vector3(item.cx, (minY + maxY) * 0.5, item.cz),
          1400,
        );
        mesh.frustumCulled = true;
        this.group.add(mesh);
      }

      this.loaded.set(item.key, {
        key: item.key,
        cx: item.cx,
        cz: item.cz,
        mesh,
        totalCount: keptCount,
        lastUsedMs: performance.now(),
      });
    } catch {
      this.failed.add(item.key);
    } finally {
      this.pending.delete(item.key);
    }
  }
}
