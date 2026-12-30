import * as THREE from 'three';
import type { TerrainQuery } from '../physics/terrainQuery';
import type { CoverData, DynamicTilePayload, InfraData, OverviewData } from './types';

const CHUNK_SIZE_M = 64000;
const ROAD_CELL_M = 8000;
const URBAN_GRID_CELL_M = 400;

export type VehicleRoadClass = 'm' | 't' | 'p' | 's' | 'e';

interface RoadPath {
  cls: VehicleRoadClass;
  pts: number[]; // flat [x0, z0, x1, z1, ...]
  cumLen: Float32Array;
  totalLen: number;
  cx: number;
  cz: number;
  weight: number;
  tileKey: string | null;
}

interface ActiveCar {
  road: RoadPath | null;
  dist: number;
  dir: 1 | -1;
  speedMps: number;
  laneOffsetM: number;
  headlightTint: number; // 0 = halogen warm white, 1 = xenon/LED cool white
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function pointInRing(x: number, z: number, flat: number[]): boolean {
  let inside = false;
  const n = Math.floor(flat.length / 2);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = flat[i * 2];
    const zi = flat[i * 2 + 1];
    const xj = flat[j * 2];
    const zj = flat[j * 2 + 1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

const LIGHT_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  uniform float uPixelRatio;
  uniform float uFogDensity;
  uniform float uNightFactor;
  uniform float uMinPx;
  uniform float uMaxPx;
  uniform float uScale;
  uniform float uMaxRange;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(1.0, -mvPos.z);
    gl_Position = projectionMatrix * mvPos;

    float dNorm = clamp(dist / uMaxRange, 0.0, 1.0);
    float ptSize = (aSize * uScale * uPixelRatio) / dist;
    gl_PointSize = clamp(ptSize, uMinPx * uPixelRatio, uMaxPx * uPixelRatio) * (1.0 - 0.3 * dNorm);

    float fogArg = uFogDensity * dist;
    float fogVis = exp(-fogArg * fogArg * 0.72);
    float distAtten = pow(1.0 - dNorm, 1.75);
    vColor = aColor;
    vAlpha = uNightFactor * fogVis * distAtten;
  }
`;

const LIGHT_FRAGMENT_SHADER = /* glsl */ `
  uniform float uGain;
  uniform float uCoreSharpness;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.005) discard;
    vec2 p = gl_PointCoord - vec2(0.5);
    float r2 = dot(p, p);
    if (r2 > 0.25) discard;
    float r = sqrt(r2) * 2.0;
    float core = exp(-r * r * uCoreSharpness);
    float halo = exp(-r * r * 4.4) * 0.24 * pow(max(0.0, 1.0 - r), 1.5);
    float intensity = (core + halo) * uGain;
    vec3 col = mix(vColor, vec3(1.0, 0.98, 0.92), core * 0.32);
    gl_FragColor = vec4(col * intensity * vAlpha, intensity * vAlpha);
  }
`;

const CITY_GLOW_FRAGMENT_SHADER = /* glsl */ `
  uniform float uGain;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.003) discard;
    vec2 p = gl_PointCoord - vec2(0.5);
    float r2 = dot(p, p);
    if (r2 > 0.25) discard;
    float r = sqrt(r2) * 2.0;
    // Pure cloud-like free atmospheric scatter: zero central ball, smooth dissolution to air
    float mist = exp(-r * r * 4.8) * pow(max(0.0, 1.0 - r), 1.5);
    float intensity = mist * uGain;
    gl_FragColor = vec4(vColor * intensity * vAlpha, intensity * vAlpha);
  }
`;

function createLightShaderMaterial(
  pixelRatio: number,
  minPx: number,
  maxPx: number,
  gain: number,
  coreSharpness = 16.0,
  scale = 340.0,
  fragmentShader = LIGHT_FRAGMENT_SHADER,
  maxRangeM = 16000.0,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: LIGHT_VERTEX_SHADER,
    fragmentShader,
    uniforms: {
      uPixelRatio: { value: pixelRatio },
      uFogDensity: { value: 0.000024 },
      uNightFactor: { value: 0.0 },
      uMinPx: { value: minPx },
      uMaxPx: { value: maxPx },
      uScale: { value: scale },
      uMaxRange: { value: maxRangeM },
      uGain: { value: gain },
      uCoreSharpness: { value: coreSharpness },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

function pickStreetLampColor(seed: number): [number, number, number] {
  // Subtle warm yellow-white European night lighting palette
  if (seed < 0.48) return [1.0, 0.86, 0.56]; // soft warm yellow-white
  if (seed < 0.78) return [1.0, 0.94, 0.78]; // warm-white LED
  if (seed < 0.93) return [1.0, 0.74, 0.38]; // classic amber streetlamp
  return [0.98, 0.96, 0.90]; // neutral soft white
}

function buildPointsFromBuffers(
  positions: number[],
  colors: number[],
  sizes: number[],
  mat: THREE.ShaderMaterial,
): THREE.Points | null {
  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
  geom.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
  geom.computeBoundingSphere();
  const pts = new THREE.Points(geom, mat);
  pts.frustumCulled = true;
  return pts;
}

/**
 * Night ambiance system for the entire Czech Republic:
 * 1. Calm, wide ambient city glow + understated urban street lighting (zero disco strobing).
 * 2. Live night vehicle traffic (paired white headlights + forward road glow + red taillights)
 *    moving in right-hand lanes along motorways, primary, secondary & tertiary roads.
 */
export class NightWorldSystem {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainQuery;
  private readonly lampGroup = new THREE.Group();
  private readonly dynamicLampGroup = new THREE.Group();
  private readonly dynamicGlowGroup = new THREE.Group();

  private readonly lampMat: THREE.ShaderMaterial;
  private readonly cityGlowMat: THREE.ShaderMaterial;
  private readonly carMat: THREE.ShaderMaterial;

  // Compact 400m urban occupancy mask covering the 510×310 km Czechia grid
  private readonly gridW: number;
  private readonly gridH: number;
  private readonly urbanMask: Uint8Array;
  private urbanReady = false;
  private staticInfra: InfraData | null = null;
  private staticRoadLampsBuilt = false;

  // Spatial 8×8 km index of driveable road paths for night traffic
  private readonly roadCells = new Map<string, RoadPath[]>();
  private readonly dynamicTilePoints = new Map<string, THREE.Points>();
  private readonly dynamicTileGlows = new Map<string, THREE.Points>();

  // Fixed-pool animated vehicles (zero per-frame allocations)
  private readonly maxCars: number;
  private readonly cars: ActiveCar[] = [];
  private readonly carPositions: Float32Array;
  private readonly carColors: Float32Array;
  private readonly carSizes: Float32Array;
  private readonly carPoints: THREE.Points;
  private readonly carPosAttr: THREE.BufferAttribute;
  private readonly carColAttr: THREE.BufferAttribute;
  private readonly carSizeAttr: THREE.BufferAttribute;

  private readonly ptsPerCar = 5; // 2 headlights + 1 road cone glow + 2 taillights
  private lastNightFactor = -1;

  constructor(terrain: TerrainQuery, pixelRatio: number, isTouch: boolean) {
    this.terrain = terrain;
    this.gridW = Math.ceil((terrain.meta.halfSizeX * 2) / URBAN_GRID_CELL_M) + 2;
    this.gridH = Math.ceil((terrain.meta.halfSizeZ * 2) / URBAN_GRID_CELL_M) + 2;
    this.urbanMask = new Uint8Array(this.gridW * this.gridH);

    // Calm, steady pinpoint street lamps with gentle atmospheric scatter (~15 km visibility)
    this.lampMat = createLightShaderMaterial(pixelRatio, 2.2, 8.5, 0.30, 22.0, 290.0, LIGHT_FRAGMENT_SHADER, 15000.0);
    // Wide, gentle yellow-white atmospheric mist glow over cities, towns & villages (~68 km horizon glow)
    this.cityGlowMat = createLightShaderMaterial(
      pixelRatio,
      18.0,
      195.0,
      0.088,
      1.0,
      780.0,
      CITY_GLOW_FRAGMENT_SHADER,
      68000.0,
    );
    // Crisp moving headlights & taillights on roads (~8.5 km visibility)
    this.carMat = createLightShaderMaterial(pixelRatio, 1.9, 11.5, 0.82, 24.0, 340.0, LIGHT_FRAGMENT_SHADER, 8500.0);

    this.group.add(this.lampGroup, this.dynamicGlowGroup, this.dynamicLampGroup);

    this.maxCars = isTouch ? 135 : 230;
    const totalPts = this.maxCars * this.ptsPerCar;
    this.carPositions = new Float32Array(totalPts * 3);
    this.carColors = new Float32Array(totalPts * 3);
    this.carSizes = new Float32Array(totalPts);

    for (let i = 0; i < this.maxCars; i++) {
      this.cars.push({
        road: null,
        dist: 0,
        dir: 1,
        speedMps: 24,
        laneOffsetM: 3.5,
        headlightTint: (i * 0.37) % 1,
      });
      // Hide unspawned cars underground
      for (let p = 0; p < this.ptsPerCar; p++) {
        this.carPositions[(i * this.ptsPerCar + p) * 3 + 1] = -99999;
      }
    }

    const carGeo = new THREE.BufferGeometry();
    this.carPosAttr = new THREE.BufferAttribute(this.carPositions, 3);
    this.carPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.carColAttr = new THREE.BufferAttribute(this.carColors, 3);
    this.carColAttr.setUsage(THREE.DynamicDrawUsage);
    this.carSizeAttr = new THREE.BufferAttribute(this.carSizes, 1);
    this.carSizeAttr.setUsage(THREE.DynamicDrawUsage);

    carGeo.setAttribute('position', this.carPosAttr);
    carGeo.setAttribute('aColor', this.carColAttr);
    carGeo.setAttribute('aSize', this.carSizeAttr);

    this.carPoints = new THREE.Points(carGeo, this.carMat);
    this.carPoints.frustumCulled = false;
    this.group.add(this.carPoints);
    this.group.visible = false;
  }

  private markUrbanCell(x: number, z: number, padCells = 1): void {
    const cx = Math.floor((x + this.terrain.meta.halfSizeX) / URBAN_GRID_CELL_M);
    const cz = Math.floor((z + this.terrain.meta.halfSizeZ) / URBAN_GRID_CELL_M);
    for (let dz = -padCells; dz <= padCells; dz++) {
      const iz = cz + dz;
      if (iz < 0 || iz >= this.gridH) continue;
      for (let dx = -padCells; dx <= padCells; dx++) {
        const ix = cx + dx;
        if (ix < 0 || ix >= this.gridW) continue;
        this.urbanMask[iz * this.gridW + ix] = 1;
      }
    }
  }

  isNearUrban(x: number, z: number): boolean {
    const ix = Math.floor((x + this.terrain.meta.halfSizeX) / URBAN_GRID_CELL_M);
    const iz = Math.floor((z + this.terrain.meta.halfSizeZ) / URBAN_GRID_CELL_M);
    if (ix < 0 || ix >= this.gridW || iz < 0 || iz >= this.gridH) return false;
    return this.urbanMask[iz * this.gridW + ix] === 1;
  }

  private indexRoadPath(cls: VehicleRoadClass, flat: number[], tileKey: string | null): void {
    const n = Math.floor(flat.length / 2);
    if (n < 2) return;
    const cumLen = new Float32Array(n);
    let total = 0;
    let sx = flat[0];
    let sz = flat[1];
    for (let i = 1; i < n; i++) {
      const dx = flat[i * 2] - flat[(i - 1) * 2];
      const dz = flat[i * 2 + 1] - flat[(i - 1) * 2 + 1];
      total += Math.hypot(dx, dz);
      cumLen[i] = total;
      sx += flat[i * 2];
      sz += flat[i * 2 + 1];
    }
    if (total < 140) return;

    const cx = sx / n;
    const cz = sz / n;
    const weight = cls === 'm' ? 3.2 : cls === 't' ? 2.4 : cls === 'p' ? 1.65 : cls === 's' ? 0.85 : 0.42;
    const path: RoadPath = { cls, pts: flat, cumLen, totalLen: total, cx, cz, weight, tileKey };

    const cellKey = `${Math.floor(cx / ROAD_CELL_M)}_${Math.floor(cz / ROAD_CELL_M)}`;
    let list = this.roadCells.get(cellKey);
    if (!list) {
      list = [];
      this.roadCells.set(cellKey, list);
    }
    list.push(path);
  }

  /** Register static nationwide roads from infra.json for night traffic & urban road lighting */
  setInfraData(infra: InfraData): void {
    this.staticInfra = infra;
    for (let i = 0; i < infra.roads.length; i++) {
      const rd = infra.roads[i];
      if (rd.c === 'r') continue;
      this.indexRoadPath(rd.c, rd.p, null);
    }
    if (this.urbanReady && !this.staticRoadLampsBuilt) {
      this.buildUrbanRoadCorridorLamps();
    }
  }

  /** Build nationwide urban settlement street lights from cover.json polygons */
  setCoverData(cover: CoverData): void {
    const chunks = new Map<string, { pos: number[]; col: number[]; size: number[] }>();
    const getChunk = (x: number, z: number) => {
      const k = `${Math.floor(x / CHUNK_SIZE_M)}_${Math.floor(z / CHUNK_SIZE_M)}`;
      let c = chunks.get(k);
      if (!c) {
        c = { pos: [], col: [], size: [] };
        chunks.set(k, c);
      }
      return c;
    };

    const staticGlowPos: number[] = [];
    const staticGlowCol: number[] = [];
    const staticGlowSize: number[] = [];

    for (let pIdx = 0; pIdx < cover.urban.length; pIdx++) {
      const poly = cover.urban[pIdx];
      if (poly.length < 6) continue;

      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < poly.length; i += 2) {
        const x = poly[i];
        const z = poly[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }

      // Stamp urban mask across the polygon bounding box
      const xStartCell = Math.floor((minX + this.terrain.meta.halfSizeX) / URBAN_GRID_CELL_M);
      const xEndCell = Math.floor((maxX + this.terrain.meta.halfSizeX) / URBAN_GRID_CELL_M);
      const zStartCell = Math.floor((minZ + this.terrain.meta.halfSizeZ) / URBAN_GRID_CELL_M);
      const zEndCell = Math.floor((maxZ + this.terrain.meta.halfSizeZ) / URBAN_GRID_CELL_M);
      for (let iz = zStartCell; iz <= zEndCell; iz++) {
        const wz = -this.terrain.meta.halfSizeZ + (iz + 0.5) * URBAN_GRID_CELL_M;
        for (let ix = xStartCell; ix <= xEndCell; ix++) {
          const wx = -this.terrain.meta.halfSizeX + (ix + 0.5) * URBAN_GRID_CELL_M;
          if (pointInRing(wx, wz, poly)) {
            this.markUrbanCell(wx, wz, 1);
          }
        }
      }

      // Scatter street-grid lamps inside the urban footprint
      const span = Math.max(maxX - minX, maxZ - minZ);
      const step = span > 4500 ? 290 : span > 1500 ? 245 : 210;
      const gx0 = Math.floor(minX / step) * step;
      const gz0 = Math.floor(minZ / step) * step;
      let placed = 0;

      for (let gz = gz0; gz <= maxZ; gz += step) {
        for (let gx = gx0; gx <= maxX; gx += step) {
          const h1 = hash2(gx * 0.013, gz * 0.017);
          const h2 = hash2(gx * 0.029 + 3.1, gz * 0.011);
          const lx = gx + (h1 - 0.5) * step * 0.62;
          const lz = gz + (h2 - 0.5) * step * 0.62;
          if (!pointInRing(lx, lz, poly)) continue;

          const ly = this.terrain.sampleRawHeight(lx, lz) + 8.5;
          const [r, g, b] = pickStreetLampColor(hash2(lx * 0.007, lz * 0.009));
          const ch = getChunk(lx, lz);
          ch.pos.push(lx, ly, lz);
          ch.col.push(r, g, b);
          ch.size.push(11.5 + (h1 * 7.5));
          placed++;
        }
      }

      // Guarantee at least a warm cluster in small settlements
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      if (placed === 0) {
        this.markUrbanCell(cx, cz, 1);
        const ly = this.terrain.sampleRawHeight(cx, cz) + 8.5;
        const [r, g, b] = pickStreetLampColor(hash2(cx, cz));
        const ch = getChunk(cx, cz);
        ch.pos.push(cx, ly, cz);
        ch.col.push(r, g, b);
        ch.size.push(14.0);
      }

      // Gentle yellow-white atmospheric skyglow over major cities & towns across the horizon
      if (span >= 280) {
        const gy = this.terrain.sampleRawHeight(cx, cz) + 52;
        staticGlowPos.push(cx, gy, cz);
        staticGlowCol.push(1.0, 0.94, 0.78);
        staticGlowSize.push(Math.min(560, Math.max(110, span * 0.28)));
      }
    }

    for (const ch of chunks.values()) {
      const pts = buildPointsFromBuffers(ch.pos, ch.col, ch.size, this.lampMat);
      if (pts) this.lampGroup.add(pts);
    }
    const staticGlowPts = buildPointsFromBuffers(staticGlowPos, staticGlowCol, staticGlowSize, this.cityGlowMat);
    if (staticGlowPts) this.lampGroup.add(staticGlowPts);

    this.urbanReady = true;
    if (this.staticInfra && !this.staticRoadLampsBuilt) {
      this.buildUrbanRoadCorridorLamps();
    }
  }

  /** Place linear rows of warm street lamps along roads passing through settlements */
  private buildUrbanRoadCorridorLamps(): void {
    if (!this.staticInfra) return;
    this.staticRoadLampsBuilt = true;

    const chunks = new Map<string, { pos: number[]; col: number[]; size: number[] }>();
    const getChunk = (x: number, z: number) => {
      const k = `${Math.floor(x / CHUNK_SIZE_M)}_${Math.floor(z / CHUNK_SIZE_M)}`;
      let c = chunks.get(k);
      if (!c) {
        c = { pos: [], col: [], size: [] };
        chunks.set(k, c);
      }
      return c;
    };

    for (let i = 0; i < this.staticInfra.roads.length; i++) {
      const rd = this.staticInfra.roads[i];
      if (rd.c === 'r') continue;
      const spacing = rd.c === 'm' || rd.c === 't' ? 72 : rd.c === 'p' ? 58 : 52;
      const sideOffset = rd.c === 'm' ? 14 : rd.c === 't' ? 11 : rd.c === 'p' ? 8.5 : 6.5;
      this.appendRoadLampsToBucket(rd.p, spacing, sideOffset, (x, z) => this.isNearUrban(x, z), (x, y, z, r, g, b, sz) => {
        const ch = getChunk(x, z);
        ch.pos.push(x, y, z);
        ch.col.push(r, g, b);
        ch.size.push(sz);
      });
    }

    for (const ch of chunks.values()) {
      const pts = buildPointsFromBuffers(ch.pos, ch.col, ch.size, this.lampMat);
      if (pts) this.lampGroup.add(pts);
    }
  }

  private appendRoadLampsToBucket(
    flat: number[],
    spacingM: number,
    sideOffsetM: number,
    allowFn: (x: number, z: number) => boolean,
    emit: (x: number, y: number, z: number, r: number, g: number, b: number, sz: number) => void,
  ): void {
    const n = Math.floor(flat.length / 2);
    if (n < 2) return;
    let carry = spacingM * 0.5;

    for (let i = 0; i < n - 1; i++) {
      const x0 = flat[i * 2];
      const z0 = flat[i * 2 + 1];
      const x1 = flat[(i + 1) * 2];
      const z1 = flat[(i + 1) * 2 + 1];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 1) continue;

      const nx = -dz / segLen;
      const nz = dx / segLen;
      let d = carry;

      while (d <= segLen) {
        const t = d / segLen;
        const px = x0 + dx * t;
        const pz = z0 + dz * t;
        if (allowFn(px, pz)) {
          // Matched pair of streetlamps on both sides of the urban road at street-pole height
          const seed = hash2(px * 0.011, pz * 0.013);
          const [r, g, b] = pickStreetLampColor(seed);
          const sz = 10.5 + seed * 3.8;
          const lx1 = px + nx * sideOffsetM;
          const lz1 = pz + nz * sideOffsetM;
          const ly1 = this.terrain.sampleRawHeight(lx1, lz1) + 7.5;
          emit(lx1, ly1, lz1, r, g, b, sz);

          const lx2 = px - nx * sideOffsetM;
          const lz2 = pz - nz * sideOffsetM;
          const ly2 = this.terrain.sampleRawHeight(lx2, lz2) + 7.5;
          emit(lx2, ly2, lz2, r, g, b, sz);
        }
        d += spacingM;
      }
      carry = d - segLen;
    }
  }

  /**
   * Initialize distant nationwide horizon city glow & motorway traffic from compact overview.json
   * (instant startup + 100% offline fallback).
   */
  setOverviewData(overview: OverviewData): void {
    this.setInfraData({ water: overview.water, waterways: overview.waterways, roads: overview.roads });
    this.setCoverData({ forest: [], urban: overview.urban });
  }

  /**
   * Register a streamed z=11 tile's full road network (m/t/p/s) & settlement footprints.
   * Immediately makes all road tiers driveable by night cars and illuminates towns, villages & road corridors.
   */
  registerDynamicTile(payload: DynamicTilePayload): void {
    const { tileKey, roads, urbanPolys } = payload;
    if (this.dynamicTilePoints.has(tileKey)) return;

    const pos: number[] = [];
    const col: number[] = [];
    const size: number[] = [];
    const glowPos: number[] = [];
    const glowCol: number[] = [];
    const glowSize: number[] = [];

    // 1. All settlements (cities, towns, villages) inside this z=12 tile
    for (let p = 0; p < urbanPolys.length; p++) {
      const poly = urbanPolys[p];
      if (poly.length < 6) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < poly.length; i += 2) {
        const x = poly[i];
        const z = poly[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }

      // Stamp urban mask across polygon so roads passing through it get street lamps
      const xStartCell = Math.floor((minX + this.terrain.meta.halfSizeX) / URBAN_GRID_CELL_M);
      const xEndCell = Math.floor((maxX + this.terrain.meta.halfSizeX) / URBAN_GRID_CELL_M);
      const zStartCell = Math.floor((minZ + this.terrain.meta.halfSizeZ) / URBAN_GRID_CELL_M);
      const zEndCell = Math.floor((maxZ + this.terrain.meta.halfSizeZ) / URBAN_GRID_CELL_M);
      for (let iz = zStartCell; iz <= zEndCell; iz++) {
        const wz = -this.terrain.meta.halfSizeZ + (iz + 0.5) * URBAN_GRID_CELL_M;
        for (let ix = xStartCell; ix <= xEndCell; ix++) {
          const wx = -this.terrain.meta.halfSizeX + (ix + 0.5) * URBAN_GRID_CELL_M;
          if (pointInRing(wx, wz, poly)) {
            this.markUrbanCell(wx, wz, 1);
          }
        }
      }

      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      this.markUrbanCell(cx, cz, 0);

      const span = Math.max(maxX - minX, maxZ - minZ);
      // Gentle yellow-white atmospheric skyglow over cities, towns & villages
      if (span >= 140) {
        const gy = this.terrain.sampleRawHeight(cx, cz) + 36;
        glowPos.push(cx, gy, cz);
        glowCol.push(1.0, 0.94, 0.78);
        glowSize.push(Math.min(540, Math.max(72, span * 0.28)));
      }

      const step = span > 4000 ? 340 : span > 1500 ? 270 : 215;
      const gx0 = Math.floor(minX / step) * step;
      const gz0 = Math.floor(minZ / step) * step;
      let count = 0;
      for (let gz = gz0; gz <= maxZ; gz += step) {
        for (let gx = gx0; gx <= maxX; gx += step) {
          const h1 = hash2(gx * 0.019, gz * 0.023);
          const h2 = hash2(gx * 0.031 + 1.7, gz * 0.013);
          const lx = gx + (h1 - 0.5) * step * 0.55;
          const lz = gz + (h2 - 0.5) * step * 0.55;
          if (!pointInRing(lx, lz, poly)) continue;
          const ly = this.terrain.sampleRawHeight(lx, lz) + 8.5;
          const [r, g, b] = pickStreetLampColor(h1);
          pos.push(lx, ly, lz);
          col.push(r, g, b);
          size.push(10.5 + h2 * 4.5);
          count++;
        }
      }
      if (count === 0) {
        const ly = this.terrain.sampleRawHeight(cx, cz) + 8.5;
        const [r, g, b] = pickStreetLampColor(hash2(cx, cz));
        pos.push(cx, ly, cz);
        col.push(r, g, b);
        size.push(11.5);
      }
    }

    // 2. All road classes (m/t/p/s/e/l): index m..e for night cars + illuminate inside settlements
    for (let i = 0; i < roads.length; i++) {
      const rd = roads[i];
      if (rd.c === 'r' || rd.c === 'tr') continue;
      if (rd.c !== 'l') {
        this.indexRoadPath(rd.c, rd.p, tileKey);
      }
      const spacing = rd.c === 'm' || rd.c === 't' ? 130 : rd.c === 'p' ? 120 : rd.c === 's' ? 110 : 100;
      const sideOffset = rd.c === 'm' ? 15 : rd.c === 't' ? 12 : rd.c === 'p' ? 9 : rd.c === 's' ? 7 : 5.5;
      this.appendRoadLampsToBucket(rd.p, spacing, sideOffset, (x, z) => this.isNearUrban(x, z), (x, y, z, r, g, b, sz) => {
        pos.push(x, y, z);
        col.push(r, g, b);
        size.push(sz);
      });
    }

    const pts = buildPointsFromBuffers(pos, col, size, this.lampMat);
    if (pts) {
      this.dynamicLampGroup.add(pts);
      this.dynamicTilePoints.set(tileKey, pts);
    }
    const glows = buildPointsFromBuffers(glowPos, glowCol, glowSize, this.cityGlowMat);
    if (glows) {
      this.dynamicGlowGroup.add(glows);
      this.dynamicTileGlows.set(tileKey, glows);
    }
  }

  /** Cleanly remove dynamic tile lamps, glows & roads when evicted from LRU cache */
  unregisterDynamicTile(tileKey: string): void {
    const pts = this.dynamicTilePoints.get(tileKey);
    if (pts) {
      this.dynamicLampGroup.remove(pts);
      pts.geometry.dispose();
      this.dynamicTilePoints.delete(tileKey);
    }
    const glows = this.dynamicTileGlows.get(tileKey);
    if (glows) {
      this.dynamicGlowGroup.remove(glows);
      glows.geometry.dispose();
      this.dynamicTileGlows.delete(tileKey);
    }
    for (const [cellKey, list] of this.roadCells.entries()) {
      let write = 0;
      for (let i = 0; i < list.length; i++) {
        if (list[i].tileKey !== tileKey) list[write++] = list[i];
      }
      if (write === 0) this.roadCells.delete(cellKey);
      else list.length = write;
    }
    for (let i = 0; i < this.cars.length; i++) {
      if (this.cars[i].road?.tileKey === tileKey) {
        this.cars[i].road = null;
      }
    }
  }

  private pickNearbyRoad(camX: number, camZ: number): RoadPath | null {
    const ccx = Math.floor(camX / ROAD_CELL_M);
    const ccz = Math.floor(camZ / ROAD_CELL_M);

    // Gather candidate cells within ~16–20 km radius (5×5 grid of 8 km cells)
    let totalWeight = 0;
    const candidates: RoadPath[] = [];

    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const list = this.roadCells.get(`${ccx + dx}_${ccz + dz}`);
        if (!list || list.length === 0) continue;
        // Sample up to 6 random roads per cell so selection stays O(1) even in dense cities
        const samples = Math.min(list.length, 6);
        for (let s = 0; s < samples; s++) {
          const rd = list[Math.floor(Math.random() * list.length)];
          if (Math.hypot(rd.cx - camX, rd.cz - camZ) > 19500) continue;
          candidates.push(rd);
          totalWeight += rd.weight;
        }
      }
    }

    if (candidates.length === 0 || totalWeight <= 0) return null;
    let r = Math.random() * totalWeight;
    for (let i = 0; i < candidates.length; i++) {
      r -= candidates[i].weight;
      if (r <= 0) return candidates[i];
    }
    return candidates[candidates.length - 1];
  }

  private respawnCar(car: ActiveCar, camX: number, camZ: number): void {
    const road = this.pickNearbyRoad(camX, camZ);
    car.road = road;
    if (!road) return;

    car.dir = Math.random() < 0.5 ? 1 : -1;
    car.dist = Math.random() * road.totalLen;

    if (road.cls === 'm') {
      car.speedMps = 29 + Math.random() * 9; // 105–137 km/h
      car.laneOffsetM = 6.2 + Math.random() * 2.5;
    } else if (road.cls === 't') {
      car.speedMps = 24 + Math.random() * 7; // 86–112 km/h
      car.laneOffsetM = 4.6;
    } else if (road.cls === 'p') {
      car.speedMps = 19 + Math.random() * 7; // 68–94 km/h
      car.laneOffsetM = 3.2;
    } else if (road.cls === 's') {
      car.speedMps = 15 + Math.random() * 6; // 54–76 km/h
      car.laneOffsetM = 2.4;
    } else {
      car.speedMps = 12 + Math.random() * 5; // 43–61 km/h (silnice III. třídy)
      car.laneOffsetM = 1.9;
    }
  }

  private sampleRoadPose(
    road: RoadPath,
    dist: number,
    dir: 1 | -1,
  ): { x: number; z: number; fx: number; fz: number } {
    const cum = road.cumLen;
    const pts = road.pts;
    const n = cum.length;

    let lo = 0;
    let hi = n - 2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid + 1] < dist) lo = mid + 1;
      else hi = mid;
    }

    const segStart = cum[lo];
    const segLen = Math.max(0.01, cum[lo + 1] - segStart);
    const t = Math.max(0, Math.min(1, (dist - segStart) / segLen));

    const x0 = pts[lo * 2];
    const z0 = pts[lo * 2 + 1];
    const x1 = pts[(lo + 1) * 2];
    const z1 = pts[(lo + 1) * 2 + 1];

    const dx = x1 - x0;
    const dz = z1 - z0;
    const invLen = 1 / Math.max(0.01, Math.hypot(dx, dz));
    return {
      x: x0 + dx * t,
      z: z0 + dz * t,
      fx: dx * invLen * dir,
      fz: dz * invLen * dir,
    };
  }

  /** Update night visibility uniforms and advance moving vehicle lights near the aircraft */
  update(dt: number, cameraPos: THREE.Vector3, nightFactor: number, fogDensity: number): void {
    const active = nightFactor > 0.02;
    this.group.visible = active;
    if (!active) return;

    if (Math.abs(nightFactor - this.lastNightFactor) > 0.002) {
      this.lastNightFactor = nightFactor;
      this.lampMat.uniforms.uNightFactor.value = nightFactor;
      this.cityGlowMat.uniforms.uNightFactor.value = nightFactor;
      // Car lights come on slightly earlier at dusk than full street-lamp brightness
      this.carMat.uniforms.uNightFactor.value = Math.min(1, nightFactor * 1.25);
    }
    this.lampMat.uniforms.uFogDensity.value = fogDensity;
    this.cityGlowMat.uniforms.uFogDensity.value = fogDensity * 0.7;
    this.carMat.uniforms.uFogDensity.value = fogDensity;

    if (this.roadCells.size === 0) return;

    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    const pos = this.carPositions;
    const col = this.carColors;
    const sz = this.carSizes;

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (!car.road) {
        this.respawnCar(car, camX, camZ);
      } else if (dt > 0) {
        car.dist += car.dir * car.speedMps * dt;
        if (car.dist < 0 || car.dist > car.road.totalLen) {
          this.respawnCar(car, camX, camZ);
        }
      }

      const basePt = i * this.ptsPerCar;
      if (!car.road) {
        for (let k = 0; k < this.ptsPerCar; k++) pos[(basePt + k) * 3 + 1] = -99999;
        continue;
      }

      const pose = this.sampleRoadPose(car.road, car.dist, car.dir);
      if (Math.hypot(pose.x - camX, pose.z - camZ) > 21000) {
        this.respawnCar(car, camX, camZ);
        if (!car.road) {
          for (let k = 0; k < this.ptsPerCar; k++) pos[(basePt + k) * 3 + 1] = -99999;
          continue;
        }
      }

      // Right-hand side normal in XZ plane: (fx, fz) rotated +90° clockwise = (-fz, fx)
      const rx = -pose.fz;
      const rz = pose.fx;

      const cx = pose.x + rx * car.laneOffsetM;
      const cz = pose.z + rz * car.laneOffsetM;
      const groundY = this.terrain.sampleRawHeight(cx, cz);

      // Headlights (front pair, crisp white/warm-white)
      const frontX = cx + pose.fx * 2.2;
      const frontZ = cz + pose.fz * 2.2;
      const hlR = 1.0;
      const hlG = 0.96 + car.headlightTint * 0.03;
      const hlB = 0.84 + car.headlightTint * 0.16;

      // Left headlight
      let o = basePt * 3;
      pos[o] = frontX - rx * 0.85;
      pos[o + 1] = groundY + 1.8;
      pos[o + 2] = frontZ - rz * 0.85;
      col[o] = hlR;
      col[o + 1] = hlG;
      col[o + 2] = hlB;
      sz[basePt] = 13.5;

      // Right headlight
      o = (basePt + 1) * 3;
      pos[o] = frontX + rx * 0.85;
      pos[o + 1] = groundY + 1.8;
      pos[o + 2] = frontZ + rz * 0.85;
      col[o] = hlR;
      col[o + 1] = hlG;
      col[o + 2] = hlB;
      sz[basePt + 1] = 13.5;

      // Forward headlight beam splash on the asphalt ~15 m ahead
      const beamX = cx + pose.fx * 15.0;
      const beamZ = cz + pose.fz * 15.0;
      const beamY = this.terrain.sampleRawHeight(beamX, beamZ) + 1.3;
      o = (basePt + 2) * 3;
      pos[o] = beamX;
      pos[o + 1] = beamY;
      pos[o + 2] = beamZ;
      col[o] = 0.62;
      col[o + 1] = 0.58;
      col[o + 2] = 0.46;
      sz[basePt + 2] = 22.0;

      // Rear taillights (red pair)
      const rearX = cx - pose.fx * 2.4;
      const rearZ = cz - pose.fz * 2.4;
      o = (basePt + 3) * 3;
      pos[o] = rearX - rx * 0.8;
      pos[o + 1] = groundY + 1.65;
      pos[o + 2] = rearZ - rz * 0.8;
      col[o] = 1.0;
      col[o + 1] = 0.16;
      col[o + 2] = 0.12;
      sz[basePt + 3] = 11.5;

      o = (basePt + 4) * 3;
      pos[o] = rearX + rx * 0.8;
      pos[o + 1] = groundY + 1.65;
      pos[o + 2] = rearZ + rz * 0.8;
      col[o] = 1.0;
      col[o + 1] = 0.16;
      col[o + 2] = 0.12;
      sz[basePt + 4] = 11.5;
    }

    this.carPosAttr.needsUpdate = true;
    this.carColAttr.needsUpdate = true;
    this.carSizeAttr.needsUpdate = true;
  }
}
