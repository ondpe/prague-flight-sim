import * as THREE from 'three';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import type { TerrainQuery } from '../physics/terrainQuery';
import type { BuildingMode } from './types';
import { EUROPE_WORLD_HALF_X, EUROPE_WORLD_HALF_Z } from './europeAirports';
import type { PerformanceStats } from './terrainMesh';
import { appendSmoothRibbon } from './ribbon';
import { maybeGunzip } from './roadStreamer';

const BLDG_TILE_ZOOM = 14;
const MAX_CONCURRENT_BLDG_FETCHES = 8;
const MAX_STREAM_AGL_M = 4200;

interface LoadedBldgTile {
  key: string;
  tx: number;
  ty: number;
  cx: number;
  cz: number;
  mesh: THREE.InstancedMesh | null;
  beacons: THREE.Points | null;
  groundGlow: THREE.InstancedMesh | null;
  streetLamps: THREE.Points | null;
  infraGroup: THREE.Group | null;
  totalCount: number;
  hasDetailDem: boolean;
  lastUsedMs: number;
}

interface RawBldg {
  cx: number;
  cz: number;
  baseY: number;
  minGroundY: number;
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

function makeSimpleRibbonMesh(positions: number[], mat: THREE.Material): THREE.Mesh | null {
  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return new THREE.Mesh(geom, mat);
}

function polylineLengthM(flat: number[]): number {
  let len = 0;
  for (let i = 0; i < flat.length - 2; i += 2) {
    len += Math.hypot(flat[i + 2] - flat[i], flat[i + 3] - flat[i + 1]);
  }
  return len;
}

/**
 * Unified nationwide z=14 3D OSM building + local street/rail-yard streamer for EVERY Czech city,
 * town & village (including Prague, Brno, Ostrava and every regional town), draped on the live ~24.5 m DEM.
 * - Reuses the exact same z=14 MVT tile fetch for BOTH 3D buildings AND complete local streets
 *   (minor/residential, service access roads, tramways, and railway station yards/sidings).
 * - Automatically re-snaps tiles when their parent z=12 DEM arrives so nothing floats or clips.
 */
export class DynamicCzechBuildingsStreamer {
  readonly group = new THREE.Group();
  private readonly buildingGroup = new THREE.Group();
  private readonly beaconGroup = new THREE.Group();
  private readonly groundGlowGroup = new THREE.Group();
  private readonly streetLampGroup = new THREE.Group();
  private readonly infraGroup = new THREE.Group();
  mode: BuildingMode = 'auto';

  private readonly terrain: TerrainQuery;
  private readonly mPerLat = 111320;
  private readonly mPerLon: number;
  private readonly radiusTiles: number;
  private readonly maxCachedTiles: number;
  private readonly capPerTile: number;
  private readonly maxDrawRadiusM: number;
  private readonly maxInfraRadiusM: number;

  private readonly boxGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly groundGlowGeo = (() => {
    const g = new THREE.PlaneGeometry(1, 1);
    g.rotateX(-Math.PI / 2);
    return g;
  })();
  private readonly mat = new THREE.MeshLambertMaterial({ flatShading: true });
  private readonly beaconMat: THREE.ShaderMaterial;
  private readonly streetLampMat: THREE.ShaderMaterial;
  private readonly groundGlowMat: THREE.MeshBasicMaterial;
  private currentNightFactor = 0;
  private readonly minorRoadMat = new THREE.MeshLambertMaterial({
    color: '#9399a2',
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3.5,
    polygonOffsetUnits: -3.5,
  });
  private readonly serviceRoadMat = new THREE.MeshLambertMaterial({
    color: '#a1a6ae',
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3.2,
    polygonOffsetUnits: -3.2,
  });
  private readonly railYardMat = new THREE.MeshLambertMaterial({
    color: '#524740',
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4.5,
    polygonOffsetUnits: -4.5,
  });
  private readonly railSteelMat = new THREE.MeshLambertMaterial({
    color: '#7c8591',
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -5.2,
    polygonOffsetUnits: -5.2,
  });
  private readonly tramBedMat = new THREE.MeshLambertMaterial({
    color: '#66686e',
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4.1,
    polygonOffsetUnits: -4.1,
  });
  private readonly tramRailMat = new THREE.MeshLambertMaterial({
    color: '#70757d',
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4.4,
    polygonOffsetUnits: -4.4,
  });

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
  private readonly queue: { tx: number; ty: number; key: string; cx: number; cz: number; score: number }[] = [];

  private tileTemplate: string | null = null;
  private activeFetches = 0;
  private lastCenterKey = '';

  // Built-in EMA FPS adaptive LOD controller
  private emaDt = 1 / 60;
  private evalAccum = 0;
  private adaptiveDensity = 0.92;
  private adaptiveRadiusM = 14000;
  private activeBuildings = 0;
  private totalCachedBuildings = 0;

  constructor(terrain: TerrainQuery, isTouch: boolean) {
    this.terrain = terrain;
    this.mPerLon = 111320 * Math.cos((terrain.meta.originLat * Math.PI) / 180);
    // Aggressive ahead-loading: 7×7 (~10.5 km) on mobile, 9×9 (~13.5 km) on desktop
    this.radiusTiles = isTouch ? 3 : 4;
    this.maxCachedTiles = isTouch ? 72 : 145;
    this.capPerTile = isTouch ? 180 : 320;
    this.maxDrawRadiusM = isTouch ? 13500 : 18500;
    this.maxInfraRadiusM = isTouch ? 10500 : 14500;
    this.adaptiveRadiusM = isTouch ? 11500 : 15500;

    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
    this.beaconMat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        uniform float uPixelRatio;
        uniform float uNightFactor;
        uniform float uMaxRange;
        varying float vDistFade;
        void main() {
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          float dist = max(1.0, -mvPos.z);
          gl_Position = projectionMatrix * mvPos;
          float dNorm = clamp(dist / uMaxRange, 0.0, 1.0);
          float basePx = (1600.0 * uPixelRatio) / dist;
          float maxPx = (9.5 + uNightFactor * 4.5) * uPixelRatio;
          float minPx = (2.2 + uNightFactor * 1.0) * uPixelRatio;
          gl_PointSize = clamp(basePx, minPx, maxPx) * (1.0 - 0.35 * dNorm);
          vDistFade = pow(1.0 - dNorm, 1.9);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying float vDistFade;
        void main() {
          vec2 p = gl_PointCoord - vec2(0.5);
          float r2 = dot(p, p);
          if (r2 > 0.25) discard;
          float r = sqrt(r2) * 2.0;
          float core = exp(-r * r * 22.0);
          float scatter = exp(-r * r * 3.8) * 0.26 * pow(max(0.0, 1.0 - r), 1.8);
          float a = (core * 0.92 + scatter) * uOpacity * vDistFade;
          if (a <= 0.004) discard;
          vec3 col = mix(vec3(1.0, 0.16, 0.10), vec3(1.0, 0.85, 0.78), core * 0.40);
          gl_FragColor = vec4(col * a, a);
        }
      `,
      uniforms: {
        uPixelRatio: { value: dpr },
        uNightFactor: { value: 0.0 },
        uMaxRange: { value: 11000.0 },
        uOpacity: { value: 0.42 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    // Hollow warm yellow-white perimeter light spill around city buildings at night (strictly outside roof/footprint)
    const gCanvas = document.createElement('canvas');
    gCanvas.width = 64;
    gCanvas.height = 64;
    const gg = gCanvas.getContext('2d')!;
    const gImg = gg.createImageData(64, 64);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const dx = (x + 0.5 - 32) / 32;
        const dy = (y + 0.5 - 32) / 32;
        // Blend Euclidean & rounded-box distance so the hollow interior matches building walls cleanly
        const rCirc = Math.hypot(dx, dy);
        const rBox = Math.max(Math.abs(dx), Math.abs(dy));
        const r = rCirc * 0.55 + rBox * 0.45;
        const idx = (y * 64 + x) * 4;
        if (r <= 0.34 || r >= 1.0) {
          gImg.data[idx + 3] = 0;
          continue;
        }
        const innerFade = Math.min(1, (r - 0.34) / 0.14);
        const outerFade = Math.exp(-Math.pow((r - 0.46) * 3.1, 2)) * Math.pow(1 - r, 1.35);
        const a = innerFade * outerFade;
        gImg.data[idx] = 255;
        gImg.data[idx + 1] = 236;
        gImg.data[idx + 2] = 190;
        gImg.data[idx + 3] = Math.round(Math.min(1, a * 1.15) * 255);
      }
    }
    gg.putImageData(gImg, 0, 0);
    const groundGlowTex = new THREE.CanvasTexture(gCanvas);
    groundGlowTex.needsUpdate = true;
    this.groundGlowMat = new THREE.MeshBasicMaterial({
      map: groundGlowTex,
      color: '#ffefbf',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -1.5,
      polygonOffsetUnits: -1.5,
    });

    this.streetLampMat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        uniform float uPixelRatio;
        uniform float uMaxRange;
        varying float vDistFade;
        void main() {
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          float dist = max(1.0, -mvPos.z);
          gl_Position = projectionMatrix * mvPos;
          float dNorm = clamp(dist / uMaxRange, 0.0, 1.0);
          float px = (920.0 * uPixelRatio) / dist;
          gl_PointSize = clamp(px, 2.0 * uPixelRatio, 8.5 * uPixelRatio) * (1.0 - 0.35 * dNorm);
          vDistFade = pow(1.0 - dNorm, 1.85);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying float vDistFade;
        void main() {
          vec2 p = gl_PointCoord - vec2(0.5);
          float r2 = dot(p, p);
          if (r2 > 0.25) discard;
          float r = sqrt(r2) * 2.0;
          float core = exp(-r * r * 20.0);
          float scatter = exp(-r * r * 4.0) * 0.26 * pow(max(0.0, 1.0 - r), 1.7);
          float a = (core * 0.88 + scatter) * uOpacity * vDistFade;
          if (a <= 0.004) discard;
          vec3 col = mix(vec3(1.0, 0.86, 0.56), vec3(1.0, 0.97, 0.88), core * 0.45);
          gl_FragColor = vec4(col * a, a);
        }
      `,
      uniforms: {
        uPixelRatio: { value: dpr },
        uMaxRange: { value: 9000.0 },
        uOpacity: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.group.add(this.infraGroup);
    this.group.add(this.groundGlowGroup);
    this.group.add(this.buildingGroup);
    this.group.add(this.streetLampGroup);
    this.group.add(this.beaconGroup);
    this.groundGlowGroup.visible = false;
    this.streetLampGroup.visible = false;
  }

  setNightFactor(nightFactor: number, timeSec: number): void {
    const nf = Math.max(0, Math.min(1, nightFactor));
    this.currentNightFactor = nf;
    const pulse = 0.76 + 0.24 * Math.sin(timeSec * 3.2 + 1.1);
    this.beaconMat.uniforms.uNightFactor.value = nf;
    this.beaconMat.uniforms.uOpacity.value = (0.34 + nf * 0.64) * pulse;

    const showGlow = nf > 0.06 && this.buildingGroup.visible;
    this.groundGlowGroup.visible = showGlow;
    this.streetLampGroup.visible = nf > 0.06;
    if (nf > 0.06) {
      const alpha = Math.min(1, (nf - 0.06) / 0.38);
      this.groundGlowMat.opacity = 0.24 * alpha;
      this.streetLampMat.uniforms.uOpacity.value = 0.72 * alpha;
    }
  }

  setTileTemplate(template: string): void {
    this.tileTemplate = template;
    this.lastCenterKey = '';
  }

  /**
   * When a z=12 DEM tile (~24.5 m) finishes loading, re-queue any overlapping z=14 tiles
   * (4×4 block inside that z=12 tile) that were built before the detail DEM arrived so
   * every building & local street re-snaps flush onto the sharp elevation surface (from local cache!).
   */
  refreshTilesForDem(demTx: number, demTy: number): void {
    const minX = demTx * 4;
    const minY = demTy * 4;
    let refreshed = false;
    for (let dy = 0; dy < 4; dy++) {
      for (let dx = 0; dx < 4; dx++) {
        const tx = minX + dx;
        const ty = minY + dy;
        const key = `${BLDG_TILE_ZOOM}_${tx}_${ty}`;
        const existing = this.loaded.get(key);
        if (!existing || existing.hasDetailDem) continue;

        this.disposeTile(existing);
        this.loaded.delete(key);
        if (!this.pending.has(key)) {
          this.pending.add(key);
          this.queue.push({ tx, ty, key, cx: existing.cx, cz: existing.cz, score: 0 });
          refreshed = true;
        }
      }
    }
    if (refreshed) this.pumpQueue();
  }

  setMode(mode: BuildingMode): void {
    this.mode = mode;
    if (mode === 'off') {
      this.buildingGroup.visible = false;
      this.activeBuildings = 0;
    } else if (mode === 'high') {
      this.buildingGroup.visible = true;
      this.adaptiveDensity = 1.0;
      this.adaptiveRadiusM = this.maxDrawRadiusM;
    } else {
      this.buildingGroup.visible = true;
      this.adaptiveDensity = Math.max(0.55, this.adaptiveDensity);
      this.adaptiveRadiusM = Math.max(10000, this.adaptiveRadiusM);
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

  private disposeTile(tile: LoadedBldgTile): void {
    if (tile.mesh) {
      this.buildingGroup.remove(tile.mesh);
      tile.mesh.dispose();
    }
    if (tile.beacons) {
      this.beaconGroup.remove(tile.beacons);
      tile.beacons.geometry.dispose();
    }
    if (tile.groundGlow) {
      this.groundGlowGroup.remove(tile.groundGlow);
      tile.groundGlow.dispose();
    }
    if (tile.streetLamps) {
      this.streetLampGroup.remove(tile.streetLamps);
      tile.streetLamps.geometry.dispose();
    }
    if (tile.infraGroup) {
      this.infraGroup.remove(tile.infraGroup);
      tile.infraGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
        }
      });
    }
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

  update(
    frameDt: number,
    camPos: THREE.Vector3,
    aglM: number,
    effectiveVisibilityM: number,
    velX = 0,
    velZ = 0,
  ): void {
    if (frameDt > 0.002 && frameDt < 0.25) {
      this.emaDt = this.emaDt * 0.92 + frameDt * 0.08;
    }

    if (aglM > MAX_STREAM_AGL_M + 1000) {
      this.group.visible = false;
      this.activeBuildings = 0;
      return;
    }
    this.group.visible = true;

    // 1. Update EMA adaptive density & distance culling ~3x/sec
    this.evalAccum += frameDt;
    if (this.evalAccum >= 0.35) {
      this.evalAccum = 0;
      const fps = 1 / Math.max(0.004, this.emaDt);

      if (this.mode === 'auto') {
        if (fps >= 48) {
          this.adaptiveDensity = Math.min(1.0, this.adaptiveDensity + 0.08);
          this.adaptiveRadiusM = Math.min(this.maxDrawRadiusM, this.adaptiveRadiusM + 800);
        } else if (fps < 26) {
          this.adaptiveDensity = Math.max(0.0, this.adaptiveDensity - 0.22);
          this.adaptiveRadiusM = Math.max(5500, this.adaptiveRadiusM - 1400);
        } else if (fps < 38) {
          this.adaptiveDensity = Math.max(0.25, this.adaptiveDensity - 0.1);
          this.adaptiveRadiusM = Math.max(7500, this.adaptiveRadiusM - 900);
        }
      } else if (this.mode === 'high') {
        this.adaptiveDensity = 1.0;
        this.adaptiveRadiusM = this.maxDrawRadiusM;
      }

      const showBuildings = this.mode !== 'off' && this.adaptiveDensity > 0.02;
      this.buildingGroup.visible = showBuildings;
      this.beaconGroup.visible = showBuildings;
      this.groundGlowGroup.visible = showBuildings && this.currentNightFactor > 0.06;
      const maxBldgDist = Math.min(this.adaptiveRadiusM, Math.max(6000, effectiveVisibilityM * 1.05));
      const maxInfraDist = Math.min(this.maxInfraRadiusM, Math.max(6000, effectiveVisibilityM * 1.05));

      let shown = 0;
      let total = 0;
      for (const tile of this.loaded.values()) {
        total += tile.totalCount;
        const dist = Math.hypot(tile.cx - camPos.x, tile.cz - camPos.z);

        if (tile.infraGroup) {
          tile.infraGroup.visible = dist <= maxInfraDist;
        }
        if (tile.streetLamps) {
          tile.streetLamps.visible = dist <= maxInfraDist;
        }
        if (tile.beacons) {
          tile.beacons.visible = showBuildings && dist <= maxBldgDist;
        }
        if (tile.groundGlow) {
          tile.groundGlow.visible = showBuildings && dist <= maxBldgDist;
        }

        if (!tile.mesh) continue;
        if (!showBuildings || dist > maxBldgDist) {
          tile.mesh.visible = false;
        } else {
          const distFactor = Math.max(0.3, Math.min(1.0, 1.2 - dist / (maxBldgDist + 1500)));
          const count = Math.max(1, Math.floor(tile.totalCount * this.adaptiveDensity * distFactor));
          tile.mesh.count = count;
          tile.mesh.visible = true;
          shown += count;
        }
      }
      this.activeBuildings = shown;
      this.totalCachedBuildings = total;
    }

    // 2. Queue surrounding z=14 tiles biased ahead of the flight path
    if (!this.tileTemplate || aglM > MAX_STREAM_AGL_M) return;

    const spd = Math.hypot(velX, velZ);
    const dirX = spd > 5 ? velX / spd : 0;
    const dirZ = spd > 5 ? velZ / spd : 0;
    // Shift streaming center up to 2.6 km ahead of nose (~25s lead at cruise)
    const leadM = Math.min(2600, spd * 24);
    const focusX = camPos.x + dirX * leadM;
    const focusZ = camPos.z + dirZ * leadM;

    const [lat, lon] = this.xzToLatLon(focusX, focusZ);
    const [ctx, cty] = latLonToTile(lat, lon, BLDG_TILE_ZOOM);
    const centerKey = `${ctx}_${cty}`;
    if (centerKey === this.lastCenterKey) return;
    this.lastCenterKey = centerKey;

    const now = performance.now();
    const halfSizeX = EUROPE_WORLD_HALF_X;
    const halfSizeZ = EUROPE_WORLD_HALF_Z;
    const scoreTile = (cx: number, cz: number) => {
      const dx = cx - camPos.x;
      const dz = cz - camPos.z;
      const dist = Math.hypot(dx, dz);
      // Strongly prioritize tiles directly ahead of the aircraft over tiles behind the tail
      const ahead = dx * dirX + dz * dirZ;
      return dist - Math.max(-1500, ahead) * 0.45;
    };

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
        if (!this.terrain.hasDemTileAt(cx, cz)) continue;

        this.pending.add(key);
        this.queue.push({ tx, ty, key, cx, cz, score: scoreTile(cx, cz) });
      }
    }

    // Re-score & prune stale queued tiles (e.g. after teleporting across Czechia)
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const q = this.queue[i];
      if (Math.hypot(q.cx - focusX, q.cz - focusZ) > (this.radiusTiles + 2) * 2000) {
        this.pending.delete(q.key);
        this.queue.splice(i, 1);
      } else {
        q.score = scoreTile(q.cx, q.cz);
      }
    }
    this.queue.sort((a, b) => a.score - b.score);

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
      if (Math.hypot(victim.cx - camX, victim.cz - camZ) < 11000) break;
      this.loaded.delete(victim.key);
      this.disposeTile(victim);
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

      const hasDetailDem = this.terrain.hasDetailDemAt(item.cx, item.cz);

      // 1. 3D Buildings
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

            // Keep all runways & safety strips strictly clear of streamed 3D buildings
            if (this.terrain.isInsideRunwayStrip(cx, cz, Math.max(w, d) * 0.5 + 32)) continue;

            const hashH = Math.abs(Math.round(cx * 0.13 + cz * 0.29)) % 8;
            const h = rh >= 4 ? Math.min(160, rh) : footprint > 1400 ? 10 + (hashH % 5) : 7.5 + hashH;

            // Hillside terrain heuristic: sample center + 4 footprint corners so hills never swallow houses
            // and downhill foundations always extend cleanly into the slope (zero floating, zero buried roofs)
            const hintTx = item.tx >> 2;
            const hintTy = item.ty >> 2;
            const cY = this.terrain.sampleNearestLoadedHeight(cx, cz, hintTx, hintTy);
            const hw = w * 0.42;
            const hd = d * 0.42;
            const cosY = Math.cos(yaw);
            const sinY = Math.sin(yaw);
            const ux = hw * cosY;
            const uz = hw * sinY;
            const vx = -hd * sinY;
            const vz = hd * cosY;
            const h1 = this.terrain.sampleNearestLoadedHeight(cx + ux + vx, cz + uz + vz, hintTx, hintTy);
            const h2 = this.terrain.sampleNearestLoadedHeight(cx + ux - vx, cz + uz - vz, hintTx, hintTy);
            const h3 = this.terrain.sampleNearestLoadedHeight(cx - ux + vx, cz - uz + vz, hintTx, hintTy);
            const h4 = this.terrain.sampleNearestLoadedHeight(cx - ux - vx, cz - uz - vz, hintTx, hintTy);
            const maxGroundY = Math.max(cY, h1, h2, h3, h4);
            const minGroundY = Math.min(cY, h1, h2, h3, h4);

            const score = footprint * 0.45 + h * h * 6;
            rawBuildings.push({ cx, cz, baseY: maxGroundY, minGroundY, w, d, h, yaw, score });
          }
        }
      }

      let mesh: THREE.InstancedMesh | null = null;
      let beacons: THREE.Points | null = null;
      let groundGlow: THREE.InstancedMesh | null = null;
      let keptCount = 0;

      if (rawBuildings.length > 0) {
        rawBuildings.sort((a, b) => b.score - a.score);
        keptCount = Math.min(rawBuildings.length, this.capPerTile);
        mesh = new THREE.InstancedMesh(this.boxGeo, this.mat, keptCount);
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        let minY = Infinity;
        let maxY = -Infinity;
        let sumH = 0;
        for (let k = 0; k < keptCount; k++) sumH += rawBuildings[k].h;
        const avgH = sumH / Math.max(1, keptCount);
        const beaconCoords: number[] = [];

        for (let k = 0; k < keptCount; k++) {
          const b = rawBuildings[k];
          const slopeDrop = Math.min(35, Math.max(0, b.baseY - b.minGroundY));
          const sink = slopeDrop + 6;
          const totalH = b.h + sink;
          const midY = b.baseY - sink + totalH * 0.5;
          if (b.minGroundY < minY) minY = b.minGroundY;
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

          // Red aviation obstruction lights on tall buildings, chimneys/towers, and isolated tall structures
          const footprint = b.w * b.d;
          const maxSpan = Math.max(b.w, b.d);
          const isTall = b.h >= 38;
          const isSlenderTowerOrChimney = b.h >= 22 && footprint <= 300 && b.h / Math.max(1, maxSpan) >= 1.5;
          let isIsolatedTall = false;
          if (!isTall && !isSlenderTowerOrChimney && b.h >= 26 && b.h >= avgH + 12) {
            isIsolatedTall = true;
            for (let j = 0; j < keptCount; j++) {
              if (j === k) continue;
              const o = rawBuildings[j];
              if (o.h >= b.h - 3 && Math.hypot(o.cx - b.cx, o.cz - b.cz) < 110) {
                isIsolatedTall = false;
                break;
              }
            }
          }
          if (isTall || isSlenderTowerOrChimney || isIsolatedTall) {
            beaconCoords.push(b.cx, b.baseY + b.h + 1.5, b.cz);
            if (b.h >= 90) {
              beaconCoords.push(b.cx, b.baseY + b.h * 0.56, b.cz);
            }
          }
        }

        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.boundingSphere = new THREE.Sphere(
          new THREE.Vector3(item.cx, (minY + maxY) * 0.5, item.cz),
          1400,
        );
        mesh.frustumCulled = true;
        this.buildingGroup.add(mesh);

        if (beaconCoords.length > 0) {
          const bGeo = new THREE.BufferGeometry();
          bGeo.setAttribute('position', new THREE.Float32BufferAttribute(beaconCoords, 3));
          bGeo.boundingSphere = new THREE.Sphere(
            new THREE.Vector3(item.cx, (minY + maxY) * 0.5, item.cz),
            1400,
          );
          beacons = new THREE.Points(bGeo, this.beaconMat);
          beacons.frustumCulled = true;
          this.beaconGroup.add(beacons);
        }

        // Subtle warm ground-level light spill around prominent urban buildings at night (max 55 per tile)
        const glowCandidates: RawBldg[] = [];
        for (let k = 0; k < keptCount && glowCandidates.length < 55; k++) {
          const b = rawBuildings[k];
          if (b.w * b.d >= 180 || b.h >= 11) {
            glowCandidates.push(b);
          }
        }
        if (glowCandidates.length > 0) {
          groundGlow = new THREE.InstancedMesh(this.groundGlowGeo, this.groundGlowMat, glowCandidates.length);
          for (let k = 0; k < glowCandidates.length; k++) {
            const b = glowCandidates[k];
            const sx = Math.min(145, b.w * 2.55 + 22);
            const sz = Math.min(145, b.d * 2.55 + 22);
            this.dummy.position.set(b.cx, b.minGroundY + 0.55, b.cz);
            this.dummy.rotation.set(0, -b.yaw, 0);
            this.dummy.scale.set(sx, 1, sz);
            this.dummy.updateMatrix();
            groundGlow.setMatrixAt(k, this.dummy.matrix);
          }
          groundGlow.instanceMatrix.needsUpdate = true;
          groundGlow.boundingSphere = new THREE.Sphere(
            new THREE.Vector3(item.cx, (minY + maxY) * 0.5, item.cz),
            1400,
          );
          groundGlow.frustumCulled = true;
          groundGlow.renderOrder = 3;
          this.groundGlowGroup.add(groundGlow);
        }
      }

      // 2. COMPLETE surface local streets (minor/residential, service), tramways, rail yards & paired urban streetlamps
      let tileInfraGroup: THREE.Group | null = null;
      let streetLamps: THREE.Points | null = null;
      const trLayer = tile.layers.transportation;
      if (trLayer) {
        const minorPos: number[] = [];
        const servicePos: number[] = [];
        const railYardPos: number[] = [];
        const railSteelPos: number[] = [];
        const tramBedPos: number[] = [];
        const tramRailPos: number[] = [];
        const streetLampCoords: number[] = [];
        const isBuiltUpTile = rawBuildings.length >= 6;

        for (let i = 0; i < trLayer.length; i++) {
          const feat = trLayer.feature(i);
          if (feat.type !== 2) continue;
          const props = feat.properties;
          const cls = props.class;
          const sub = props.subclass;
          const serviceTag = props.service;

          // Exclude underground tunnels (metro, Blanka, Strahov, rail tunnels) & subway lines
          if (props.brunnel === 'tunnel' || sub === 'subway') continue;
          if (cls === 'transit' && Number(props.layer) < 0) continue;

          // Higher tiers (motorway..tertiary, main rail) are already rendered across 57 km at z=12.
          // Here at z=14 we add EVERY residential/village street, industrial access road, tram & rail yard track!
          const isMinor = cls === 'minor';
          const isServiceRoad =
            cls === 'service' && serviceTag !== 'parking_aisle' && serviceTag !== 'driveway';
          const isTram = cls === 'transit';
          const isRailYard = cls === 'rail' && Boolean(serviceTag);
          if (!isMinor && !isServiceRoad && !isTram && !isRailYard) continue;

          const geom = feat.loadGeometry();
          for (const line of geom) {
            if (!line || line.length < 2) continue;
            const flat: number[] = [];
            let onAirport = false;
            for (let k = 0; k < line.length; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, line[k].x, line[k].y, feat.extent, BLDG_TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (!onAirport && this.terrain.isInsideAirportFootprint(x, z, 22)) {
                onAirport = true;
              }
              flat.push(x, z);
            }
            if (onAirport || flat.length < 4) continue;
            if (isServiceRoad && polylineLengthM(flat) < 48) continue;

            const sampleH = (x: number, z: number) =>
              this.terrain.sampleNearestLoadedHeight(x, z, item.tx >> 2, item.ty >> 2);
            if (isMinor) {
              appendSmoothRibbon(flat, 3.1, (x, z) => sampleH(x, z) + 0.54, minorPos, 0, 10, 95);
              // Paired streetlamps on both sides of built-up residential/city streets at street-pole height
              if (isBuiltUpTile && streetLampCoords.length < 1440) {
                const spacingM = 46;
                const sideOffM = 4.8;
                let carry = spacingM * 0.45;
                for (let s = 0; s < flat.length - 2 && streetLampCoords.length < 1440; s += 2) {
                  const ax = flat[s];
                  const az = flat[s + 1];
                  const bx = flat[s + 2];
                  const bz = flat[s + 3];
                  const dx = bx - ax;
                  const dz = bz - az;
                  const segLen = Math.hypot(dx, dz);
                  if (segLen < 2) continue;
                  const nx = -dz / segLen;
                  const nz = dx / segLen;
                  let d = carry;
                  while (d <= segLen && streetLampCoords.length < 1440) {
                    const t = d / segLen;
                    const px = ax + dx * t;
                    const pz = az + dz * t;
                    const py = sampleH(px, pz) + 6.4;
                    streetLampCoords.push(
                      px + nx * sideOffM, py, pz + nz * sideOffM,
                      px - nx * sideOffM, py, pz - nz * sideOffM,
                    );
                    d += spacingM;
                  }
                  carry = d - segLen;
                }
              }
            } else if (isServiceRoad) {
              appendSmoothRibbon(flat, 2.2, (x, z) => sampleH(x, z) + 0.50, servicePos, 0, 12, 95);
            } else if (isRailYard) {
              appendSmoothRibbon(flat, 3.2, (x, z) => sampleH(x, z) + 0.64, railYardPos, 0, 10, 95);
              appendSmoothRibbon(flat, 0.9, (x, z) => sampleH(x, z) + 0.69, railSteelPos, 0, 10, 95);
            } else if (isTram) {
              appendSmoothRibbon(flat, 2.0, (x, z) => sampleH(x, z) + 0.59, tramBedPos, 0, 10, 95);
              appendSmoothRibbon(flat, 0.55, (x, z) => sampleH(x, z) + 0.63, tramRailPos, 0, 10, 95);
            }
          }
        }

        const mMinor = makeSimpleRibbonMesh(minorPos, this.minorRoadMat);
        const mService = makeSimpleRibbonMesh(servicePos, this.serviceRoadMat);
        const mYard = makeSimpleRibbonMesh(railYardPos, this.railYardMat);
        const mSteel = makeSimpleRibbonMesh(railSteelPos, this.railSteelMat);
        const mTramBed = makeSimpleRibbonMesh(tramBedPos, this.tramBedMat);
        const mTramRail = makeSimpleRibbonMesh(tramRailPos, this.tramRailMat);
        if (mMinor || mService || mYard || mSteel || mTramBed || mTramRail) {
          tileInfraGroup = new THREE.Group();
          if (mMinor) tileInfraGroup.add(mMinor);
          if (mService) tileInfraGroup.add(mService);
          if (mYard) tileInfraGroup.add(mYard);
          if (mSteel) tileInfraGroup.add(mSteel);
          if (mTramBed) tileInfraGroup.add(mTramBed);
          if (mTramRail) tileInfraGroup.add(mTramRail);
          this.infraGroup.add(tileInfraGroup);
        }

        if (streetLampCoords.length > 0) {
          const lGeo = new THREE.BufferGeometry();
          lGeo.setAttribute('position', new THREE.Float32BufferAttribute(streetLampCoords, 3));
          lGeo.computeBoundingSphere();
          streetLamps = new THREE.Points(lGeo, this.streetLampMat);
          streetLamps.frustumCulled = true;
          this.streetLampGroup.add(streetLamps);
        }
      }

      this.loaded.set(item.key, {
        key: item.key,
        tx: item.tx,
        ty: item.ty,
        cx: item.cx,
        cz: item.cz,
        mesh,
        beacons,
        groundGlow,
        streetLamps,
        infraGroup: tileInfraGroup,
        totalCount: keptCount,
        hasDetailDem,
        lastUsedMs: performance.now(),
      });
    } catch {
      this.failed.add(item.key);
    } finally {
      this.pending.delete(item.key);
    }
  }
}
