import * as THREE from 'three';
import earcut from 'earcut';
import type { BuildingMode, CoverData, InfraData } from './types';
import type { TerrainQuery } from '../physics/terrainQuery';
import { appendSmoothRibbon } from './ribbon';

const CHUNK_SIZE_M = 64000;
const BLDG_CELL_M = 4000;

function nextFrameYield(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function makeFlatColoredTerrain(terrain: TerrainQuery): THREE.Mesh {
  const { halfSizeX, halfSizeZ, gridX, gridZ, stepX, stepZ } = terrain.meta;
  const vertCount = gridX * gridZ;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);

  const cValley = new THREE.Color('#6f9452');
  const cField = new THREE.Color('#869f5c');
  const cUpland = new THREE.Color('#6a814b');
  const cMountain = new THREE.Color('#5c6f4a');
  const cSlope = new THREE.Color('#7a7865');
  const tmpColor = new THREE.Color();

  for (let iz = 0; iz < gridZ; iz++) {
    const z = -halfSizeZ + iz * stepZ;
    for (let ix = 0; ix < gridX; ix++) {
      const x = -halfSizeX + ix * stepX;
      const idx = iz * gridX + ix;
      const h = terrain.heights[idx];

      positions[idx * 3] = x;
      positions[idx * 3 + 1] = h;
      positions[idx * 3 + 2] = z;

      const hL = terrain.heights[iz * gridX + Math.max(0, ix - 1)];
      const hR = terrain.heights[iz * gridX + Math.min(gridX - 1, ix + 1)];
      const hU = terrain.heights[Math.max(0, iz - 1) * gridX + ix];
      const hD = terrain.heights[Math.min(gridZ - 1, iz + 1) * gridX + ix];
      const slope = Math.hypot((hR - hL) / (2 * stepX), (hD - hU) / (2 * stepZ));

      const elevT = Math.max(0, Math.min(1, (h - 160) / 1100));
      if (elevT < 0.25) {
        tmpColor.copy(cValley).lerp(cField, elevT / 0.25);
      } else if (elevT < 0.65) {
        tmpColor.copy(cField).lerp(cUpland, (elevT - 0.25) / 0.4);
      } else {
        tmpColor.copy(cUpland).lerp(cMountain, (elevT - 0.65) / 0.35);
      }
      if (slope > 0.08) {
        tmpColor.lerp(cSlope, Math.min(0.65, (slope - 0.08) * 2.8));
      }
      const hash = Math.sin(ix * 12.9898 + iz * 78.233) * 43758.5453;
      const jitter = (hash - Math.floor(hash) - 0.5) * 0.032;

      colors[idx * 3] = Math.max(0, Math.min(1, tmpColor.r + jitter));
      colors[idx * 3 + 1] = Math.max(0, Math.min(1, tmpColor.g + jitter));
      colors[idx * 3 + 2] = Math.max(0, Math.min(1, tmpColor.b + jitter * 0.8));
    }
  }

  const indices = new Uint32Array((gridX - 1) * (gridZ - 1) * 6);
  let ptr = 0;
  for (let iz = 0; iz < gridZ - 1; iz++) {
    for (let ix = 0; ix < gridX - 1; ix++) {
      const a = iz * gridX + ix;
      const b = a + 1;
      const c = (iz + 1) * gridX + ix;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeVertexNormals();

  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });

  return new THREE.Mesh(geom, mat);
}

function appendTriangulatedPolygon(
  flat: number[],
  terrain: TerrainQuery,
  yOffsetM: number,
  outPositions: number[],
): void {
  if (flat.length < 6) return;
  const tris = earcut(flat);
  for (let i = 0; i < tris.length; i += 3) {
    const i0 = tris[i] * 2;
    const i1 = tris[i + 1] * 2;
    const i2 = tris[i + 2] * 2;

    const x0 = flat[i0], z0 = flat[i0 + 1];
    const x1 = flat[i1], z1 = flat[i1 + 1];
    const x2 = flat[i2], z2 = flat[i2 + 1];

    const y0 = terrain.sampleRawHeight(x0, z0) + yOffsetM;
    const y1 = terrain.sampleRawHeight(x1, z1) + yOffsetM;
    const y2 = terrain.sampleRawHeight(x2, z2) + yOffsetM;

    const crossY = (x1 - x0) * (z2 - z0) - (z1 - z0) * (x2 - x0);
    if (crossY < 0) {
      outPositions.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
    } else {
      outPositions.push(x0, y0, z0, x2, y2, z2, x1, y1, z1);
    }
  }
}

function makeChunkMesh(positions: number[], mat: THREE.Material): THREE.Mesh | null {
  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return new THREE.Mesh(geom, mat);
}

function getChunkKey(x: number, z: number): string {
  return `${Math.floor(x / CHUNK_SIZE_M)}_${Math.floor(z / CHUNK_SIZE_M)}`;
}

function chunkCenterFromKey(key: string): [number, number] {
  const [cx, cz] = key.split('_').map(Number);
  return [(cx + 0.5) * CHUNK_SIZE_M, (cz + 0.5) * CHUNK_SIZE_M];
}

/** Add iconic low-poly Czech VFR landmarks (Žižkov Tower, Petřín, LKPR Tower, Ještěd) */
function buildLandmarks(terrain: TerrainQuery): THREE.Group {
  const group = new THREE.Group();
  const originLat = terrain.meta.originLat;
  const originLon = terrain.meta.originLon;
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos((originLat * Math.PI) / 180);
  const toXZ = (lat: number, lon: number): [number, number] => [
    (lon - originLon) * mPerLon,
    -(lat - originLat) * mPerLat,
  ];

  const towerMat = new THREE.MeshLambertMaterial({ color: '#d8dde3', flatShading: true });
  const accentMat = new THREE.MeshLambertMaterial({ color: '#c94c38', flatShading: true });

  // Žižkov TV Tower (216 m)
  {
    const [x, z] = toXZ(50.0809, 14.4511);
    const y = terrain.sampleRawHeight(x, z);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(4, 7, 216, 6), towerMat);
    shaft.position.set(x, y + 108, z);
    const pod = new THREE.Mesh(new THREE.BoxGeometry(26, 12, 26), accentMat);
    pod.position.set(x, y + 95, z);
    group.add(shaft, pod);
  }

  // Petřín Lookout Tower (63 m)
  {
    const [x, z] = toXZ(50.0835, 14.3951);
    const y = terrain.sampleRawHeight(x, z);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(8, 63, 4), towerMat);
    cone.position.set(x, y + 31.5, z);
    group.add(cone);
  }

  // LKPR Control Tower
  {
    const [x, z] = toXZ(50.1066, 14.2672);
    const y = terrain.sampleRawHeight(x, z);
    const twr = new THREE.Mesh(new THREE.CylinderGeometry(5, 6, 48, 8), towerMat);
    twr.position.set(x, y + 24, z);
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(9, 7, 7, 8), accentMat);
    cab.position.set(x, y + 48, z);
    group.add(twr, cab);
  }

  // Ještěd Tower (94 m hyperboloid on 1012 m peak above Liberec)
  {
    const [x, z] = toXZ(50.7327, 14.9845);
    const y = terrain.sampleRawHeight(x, z);
    const body = new THREE.Mesh(new THREE.ConeGeometry(16, 94, 10), towerMat);
    body.position.set(x, y + 47, z);
    group.add(body);
  }

  return group;
}

/** Phase 1 (instant): flat-shaded Czech terrain mesh + iconic VFR landmarks */
export function buildBaseTerrainWorld(terrain: TerrainQuery): THREE.Group {
  const world = new THREE.Group();
  world.add(makeFlatColoredTerrain(terrain));
  world.add(buildLandmarks(terrain));
  return world;
}

/**
 * Phase 2 (high-priority VFR orientation): time-sliced spatially chunked infrastructure
 * (water bodies, rivers/canals, motorways, trunks, primary/secondary roads & railways).
 * Chunks closest to `(focusX, focusZ)` appear first and enable GPU frustum culling across Czechia.
 */
export async function appendInfraWorldAsync(
  parent: THREE.Group,
  terrain: TerrainQuery,
  infra: InfraData,
  focusX: number,
  focusZ: number,
): Promise<void> {
  interface InfraBucket {
    water: number[][];
    waterways: number[][];
    roads: InfraData['roads'];
  }
  const buckets = new Map<string, InfraBucket>();
  const getBucket = (x: number, z: number): InfraBucket => {
    const k = getChunkKey(x, z);
    let b = buckets.get(k);
    if (!b) {
      b = { water: [], waterways: [], roads: [] };
      buckets.set(k, b);
    }
    return b;
  };

  for (const poly of infra.water) {
    if (poly.length >= 6) getBucket(poly[0], poly[1]).water.push(poly);
  }
  for (const ww of infra.waterways) {
    if (ww.length >= 4) getBucket(ww[0], ww[1]).waterways.push(ww);
  }
  for (const rd of infra.roads) {
    if (rd.p.length >= 4) getBucket(rd.p[0], rd.p[1]).roads.push(rd);
  }

  // Sort chunks nearest-first around the aircraft so immediate VFR landmarks render right away
  const entries = [...buckets.entries()].sort((a, b) => {
    const [ax, az] = chunkCenterFromKey(a[0]);
    const [bx, bz] = chunkCenterFromKey(b[0]);
    return Math.hypot(ax - focusX, az - focusZ) - Math.hypot(bx - focusX, bz - focusZ);
  });

  // Shared materials across all spatial chunks
  const waterMat = new THREE.MeshPhongMaterial({
    color: '#2e74ad',
    flatShading: true,
    shininess: 38,
    specular: new THREE.Color('#75a8cc'),
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const riverMat = new THREE.MeshPhongMaterial({
    color: '#347ab3',
    flatShading: true,
    shininess: 32,
    specular: new THREE.Color('#75a8cc'),
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  const roadTiers: {
    key: 'm' | 't' | 'p' | 's' | 'r';
    halfW: number;
    yOff: number;
    mat: THREE.Material;
    smoothIters: number;
    minSegM: number;
  }[] = [
    {
      key: 's',
      halfW: 5.5,
      yOff: 0.65,
      smoothIters: 1,
      minSegM: 12,
      mat: new THREE.MeshLambertMaterial({
        color: '#80858e',
        flatShading: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      }),
    },
    {
      key: 'p',
      halfW: 8.0,
      yOff: 0.72,
      smoothIters: 1,
      minSegM: 12,
      mat: new THREE.MeshLambertMaterial({
        color: '#6b717a',
        flatShading: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      }),
    },
    {
      key: 't',
      halfW: 11.5,
      yOff: 0.78,
      smoothIters: 2,
      minSegM: 12,
      mat: new THREE.MeshLambertMaterial({
        color: '#565d67',
        flatShading: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -5,
        polygonOffsetUnits: -5,
      }),
    },
    {
      key: 'm',
      halfW: 15.0,
      yOff: 0.85,
      smoothIters: 2,
      minSegM: 12,
      mat: new THREE.MeshLambertMaterial({
        color: '#434952',
        flatShading: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -5,
        polygonOffsetUnits: -5,
      }),
    },
    {
      key: 'r',
      halfW: 5.2,
      yOff: 0.80,
      smoothIters: 1,
      minSegM: 14,
      mat: new THREE.MeshLambertMaterial({
        color: '#4e433c',
        flatShading: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -4.8,
        polygonOffsetUnits: -4.8,
      }),
    },
  ];
  const railTrackMat = new THREE.MeshBasicMaterial({
    color: '#a3b1c2',
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -5.2,
    polygonOffsetUnits: -5.2,
  });
  const tierMap = new Map(roadTiers.map((t) => [t.key, t]));

  let sliceStart = performance.now();
  for (let i = 0; i < entries.length; i++) {
    const [, b] = entries[i];
    const chunkGroup = new THREE.Group();

    // 1. Water bodies
    if (b.water.length > 0) {
      const pos: number[] = [];
      for (const poly of b.water) appendTriangulatedPolygon(poly, terrain, 0.45, pos);
      const mesh = makeChunkMesh(pos, waterMat);
      if (mesh) chunkGroup.add(mesh);
    }

    // 2. River & canal ribbons
    if (b.waterways.length > 0) {
      const pos: number[] = [];
      for (const ww of b.waterways) {
        appendSmoothRibbon(ww, 14, (x, z) => terrain.sampleRawHeight(x, z) + 0.44, pos, 1, 16);
      }
      const mesh = makeChunkMesh(pos, riverMat);
      if (mesh) chunkGroup.add(mesh);
    }

    // 3. Roads & railways
    if (b.roads.length > 0) {
      const rdPos: Record<'m' | 't' | 'p' | 's' | 'r', number[]> = { m: [], t: [], p: [], s: [], r: [] };
      const railAxisPos: number[] = [];
      const hwyMedianPos: number[] = [];

      for (const rd of b.roads) {
        const tier = tierMap.get(rd.c);
        if (!tier) continue;
        const yOff = tier.yOff;
        appendSmoothRibbon(
          rd.p,
          tier.halfW,
          (x, z) => terrain.sampleRawHeight(x, z) + yOff,
          rdPos[rd.c],
          tier.smoothIters,
          tier.minSegM,
          420,
        );
        // Subtle light-grey divider stripe along motorways so D-highways stand out clearly from altitude
        if (rd.c === 'm') {
          appendSmoothRibbon(
            rd.p,
            1.6,
            (x, z) => terrain.sampleRawHeight(x, z) + yOff + 0.05,
            hwyMedianPos,
            tier.smoothIters,
            tier.minSegM,
            420,
          );
        }
        // Add thin steel rail line over dark gravel ballast so railways pop clearly for VFR orientation
        if (rd.c === 'r') {
          appendSmoothRibbon(
            rd.p,
            1.4,
            (x, z) => terrain.sampleRawHeight(x, z) + yOff + 0.06,
            railAxisPos,
            0,
            14,
            420,
          );
        }
      }

      for (const tier of roadTiers) {
        const m = makeChunkMesh(rdPos[tier.key], tier.mat);
        if (m) chunkGroup.add(m);
      }
      const hwyMesh = makeChunkMesh(hwyMedianPos, railTrackMat);
      if (hwyMesh) chunkGroup.add(hwyMesh);
      const railMesh = makeChunkMesh(railAxisPos, railTrackMat);
      if (railMesh) chunkGroup.add(railMesh);
    }

    if (chunkGroup.children.length > 0) parent.add(chunkGroup);

    // Yield to browser every ~8 ms so flight simulation stays locked at 60 FPS while streaming chunks
    if (performance.now() - sliceStart > 8) {
      await nextFrameYield();
      sliceStart = performance.now();
    }
  }
}

/**
 * Phase 3 (background landcover): time-sliced spatially chunked urban footprints & forests.
 */
export async function appendCoverWorldAsync(
  parent: THREE.Group,
  terrain: TerrainQuery,
  cover: CoverData,
  focusX: number,
  focusZ: number,
): Promise<void> {
  const buckets = new Map<string, { forest: number[][]; urban: number[][] }>();
  const getBucket = (x: number, z: number) => {
    const k = getChunkKey(x, z);
    let b = buckets.get(k);
    if (!b) {
      b = { forest: [], urban: [] };
      buckets.set(k, b);
    }
    return b;
  };

  for (const poly of cover.forest) {
    if (poly.length >= 6) getBucket(poly[0], poly[1]).forest.push(poly);
  }
  for (const poly of cover.urban) {
    if (poly.length >= 6) getBucket(poly[0], poly[1]).urban.push(poly);
  }

  const entries = [...buckets.entries()].sort((a, b) => {
    const [ax, az] = chunkCenterFromKey(a[0]);
    const [bx, bz] = chunkCenterFromKey(b[0]);
    return Math.hypot(ax - focusX, az - focusZ) - Math.hypot(bx - focusX, bz - focusZ);
  });

  const forestMat = new THREE.MeshLambertMaterial({
    color: '#3b6137',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const urbanMat = new THREE.MeshLambertMaterial({
    color: '#b39580',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  let sliceStart = performance.now();
  for (let i = 0; i < entries.length; i++) {
    const [, b] = entries[i];
    const chunkGroup = new THREE.Group();

    if (b.forest.length > 0) {
      const pos: number[] = [];
      for (const poly of b.forest) appendTriangulatedPolygon(poly, terrain, 0.25, pos);
      const m = makeChunkMesh(pos, forestMat);
      if (m) chunkGroup.add(m);
    }
    if (b.urban.length > 0) {
      const pos: number[] = [];
      for (const poly of b.urban) appendTriangulatedPolygon(poly, terrain, 0.35, pos);
      const m = makeChunkMesh(pos, urbanMat);
      if (m) chunkGroup.add(m);
    }

    if (chunkGroup.children.length > 0) parent.add(chunkGroup);

    if (performance.now() - sliceStart > 8) {
      await nextFrameYield();
      sliceStart = performance.now();
    }
  }
}

interface BuildingCell {
  cx: number;
  cz: number;
  indices: number[];
  mesh: THREE.InstancedMesh | null;
}

export interface PerformanceStats {
  fps: number;
  activeBuildings: number;
  totalBuildings: number;
  mode: BuildingMode;
  buildingRadiusKm: number;
}

/**
 * Phase 4 (lazy + FPS-adaptive 3D OSM buildings):
 * - Indexes 20,000 buildings across Prague, Brno & Ostrava into 4×4 km spatial cells.
 * - Lazily builds GPU InstancedMeshes ONLY for cells near the aircraft (max 2 cells/frame = zero stutter).
 * - Because buildings are pre-sorted by visual importance (score desc), dynamically scales per-cell
 *   `mesh.count` in O(1) based on measured EMA FPS and distance so FPS stays smooth on any hardware.
 */
export class AdaptiveBuildingsManager {
  readonly group = new THREE.Group();
  mode: BuildingMode = 'auto';

  private dv: DataView | null = null;
  private totalBuildings = 0;
  private readonly cells: BuildingCell[] = [];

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

  // Adaptive FPS controller state
  private emaDt = 1 / 60;
  private evalAccum = 0;
  private adaptiveDensity = 0.7; // 0..1
  private adaptiveRadiusM = 15000; // 8..26 km
  private activeBuildings = 0;

  loadBuffer(buildingsBuffer: ArrayBuffer): void {
    const count = Math.floor(buildingsBuffer.byteLength / 20);
    if (count === 0) return;

    this.dv = new DataView(buildingsBuffer);
    this.totalBuildings = count;

    const map = new Map<string, BuildingCell>();
    for (let i = 0; i < count; i++) {
      const o = i * 20;
      const cx = this.dv.getInt32(o, true);
      const cz = this.dv.getInt32(o + 4, true);
      const gx = Math.floor(cx / BLDG_CELL_M);
      const gz = Math.floor(cz / BLDG_CELL_M);
      const key = `${gx}_${gz}`;
      let cell = map.get(key);
      if (!cell) {
        cell = {
          cx: (gx + 0.5) * BLDG_CELL_M,
          cz: (gz + 0.5) * BLDG_CELL_M,
          indices: [],
          mesh: null,
        };
        map.set(key, cell);
      }
      cell.indices.push(i);
    }

    this.cells.length = 0;
    for (const c of map.values()) this.cells.push(c);
  }

  setMode(mode: BuildingMode): void {
    this.mode = mode;
    if (mode === 'high') {
      this.adaptiveDensity = 1.0;
      this.adaptiveRadiusM = 28000;
    } else if (mode === 'auto') {
      this.adaptiveDensity = Math.max(0.45, this.adaptiveDensity);
      this.adaptiveRadiusM = Math.max(12000, this.adaptiveRadiusM);
    }
  }

  getAdaptiveDensity(): number {
    return this.mode === 'off' ? 0 : this.adaptiveDensity;
  }

  private buildCellMesh(cell: BuildingCell): void {
    if (!this.dv || cell.mesh) return;
    const n = cell.indices.length;
    const mesh = new THREE.InstancedMesh(this.boxGeo, this.mat, n);

    let minY = Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < n; k++) {
      const o = cell.indices[k] * 20;
      const cx = this.dv.getInt32(o, true);
      const cz = this.dv.getInt32(o + 4, true);
      const baseY = this.dv.getInt16(o + 8, true) * 0.1;
      const w = this.dv.getInt16(o + 10, true) * 0.1;
      const d = this.dv.getInt16(o + 12, true) * 0.1;
      const h = this.dv.getInt16(o + 14, true) * 0.1;
      const yaw = this.dv.getInt16(o + 16, true) * 0.001;
      const isCenter = this.dv.getInt16(o + 18, true);

      const sink = 4;
      const totalH = h + sink;
      const midY = baseY - sink + totalH * 0.5;
      if (baseY < minY) minY = baseY;
      if (baseY + h > maxY) maxY = baseY + h;

      this.dummy.position.set(cx, midY, cz);
      this.dummy.rotation.set(0, -yaw, 0);
      this.dummy.scale.set(w, totalH, d);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(k, this.dummy.matrix);

      const hHash = Math.abs(cx * 31 + cz * 17) % 100;
      if (h > 42) {
        this.color.copy(this.cTower);
      } else if (w * d > 1800 && h < 18) {
        this.color.copy(this.cIndustrial);
      } else if (isCenter) {
        this.color.copy(hHash < 55 ? this.cCenter1 : this.cCenter2);
      } else if (h >= 18) {
        this.color.copy(this.cPanel);
      } else {
        this.color.copy(hHash < 50 ? this.cSuburb : this.cPanel);
      }
      const shade = 0.92 + (hHash / 100) * 0.16;
      this.color.multiplyScalar(shade);
      mesh.setColorAt(k, this.color);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    // Exact bounding sphere enables WebGL frustum culling per 4×4 km cell!
    mesh.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(cell.cx, (minY + maxY) * 0.5, cell.cz),
      BLDG_CELL_M * 0.78,
    );
    mesh.frustumCulled = true;
    cell.mesh = mesh;
    this.group.add(mesh);
  }

  update(frameDt: number, camPos: THREE.Vector3, effectiveVisibilityM: number): void {
    // Smooth EMA FPS tracking
    if (frameDt > 0.002 && frameDt < 0.25) {
      this.emaDt = this.emaDt * 0.92 + frameDt * 0.08;
    }

    if (this.cells.length === 0) return;

    this.evalAccum += frameDt;
    if (this.evalAccum < 0.35) return;
    this.evalAccum = 0;

    const fps = 1 / Math.max(0.004, this.emaDt);

    if (this.mode === 'off') {
      this.group.visible = false;
      this.activeBuildings = 0;
      return;
    }

    if (this.mode === 'auto') {
      if (fps >= 50) {
        this.adaptiveDensity = Math.min(1.0, this.adaptiveDensity + 0.08);
        this.adaptiveRadiusM = Math.min(26000, this.adaptiveRadiusM + 1500);
      } else if (fps < 26) {
        this.adaptiveDensity = Math.max(0.0, this.adaptiveDensity - 0.25);
        this.adaptiveRadiusM = Math.max(8000, this.adaptiveRadiusM - 3000);
      } else if (fps < 40) {
        this.adaptiveDensity = Math.max(0.15, this.adaptiveDensity - 0.12);
        this.adaptiveRadiusM = Math.max(9000, this.adaptiveRadiusM - 2000);
      }
    } else {
      this.adaptiveDensity = 1.0;
      this.adaptiveRadiusM = 28000;
    }

    const maxRadius = Math.min(this.adaptiveRadiusM, Math.max(6000, effectiveVisibilityM * 1.15));
    if (this.adaptiveDensity <= 0.02) {
      this.group.visible = false;
      this.activeBuildings = 0;
      return;
    }
    this.group.visible = true;

    let builtThisTick = 0;
    let shownCount = 0;

    for (let i = 0; i < this.cells.length; i++) {
      const cell = this.cells[i];
      const dist = Math.hypot(cell.cx - camPos.x, cell.cz - camPos.z);

      if (dist > maxRadius + BLDG_CELL_M * 0.6) {
        if (cell.mesh) cell.mesh.visible = false;
        continue;
      }

      if (!cell.mesh) {
        // Build at most 2 cells per tick (~0.6 ms) so flying toward Brno/Ostrava never stutters
        if (builtThisTick >= 2) continue;
        this.buildCellMesh(cell);
        builtThisTick++;
      }

      if (cell.mesh) {
        // Distance-based LOD falloff: full density nearby, smoothly thinner near horizon
        const distFactor = Math.max(0.25, Math.min(1.0, 1.15 - dist / (maxRadius + 2000)));
        const count = Math.max(1, Math.floor(cell.indices.length * this.adaptiveDensity * distFactor));
        cell.mesh.count = count;
        cell.mesh.visible = true;
        shownCount += count;
      }
    }

    this.activeBuildings = shownCount;
  }

  getStats(): PerformanceStats {
    return {
      fps: Math.round(1 / Math.max(0.004, this.emaDt)),
      activeBuildings: this.activeBuildings,
      totalBuildings: this.totalBuildings,
      mode: this.mode,
      buildingRadiusKm: Math.round(this.adaptiveRadiusM / 1000),
    };
  }
}
