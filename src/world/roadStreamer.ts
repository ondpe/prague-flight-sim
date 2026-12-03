import * as THREE from 'three';
import earcut from 'earcut';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import type { TerrainQuery } from '../physics/terrainQuery';
import type { DynamicTilePayload, MapPeakLabel, MapPlaceLabel } from './types';
import { appendSmoothRibbon } from './ribbon';

const ROAD_TILE_ZOOM = 11;
const MAX_CONCURRENT_FETCHES = 4;

/** Same 9 urban detail zones already baked at z=12 in infra.json (skip duplicating water/secondary roads inside them) */
const BAKED_Z12_ZONES_LATLON = [
  { lat: 50.087, lon: 14.42, rx: 22000, rz: 17000 },
  { lat: 49.195, lon: 16.61, rx: 10500, rz: 9500 },
  { lat: 49.82, lon: 18.25, rx: 10500, rz: 9500 },
  { lat: 49.747, lon: 13.377, rx: 7500, rz: 6500 },
  { lat: 48.975, lon: 14.475, rx: 6500, rz: 6000 },
  { lat: 50.125, lon: 15.80, rx: 10000, rz: 14000 },
  { lat: 49.594, lon: 17.251, rx: 6500, rz: 6000 },
  { lat: 50.767, lon: 15.056, rx: 6500, rz: 6000 },
  { lat: 50.66, lon: 14.04, rx: 6500, rz: 5500 },
];

export interface RoadStreamerCallbacks {
  onTileLoaded?: (payload: DynamicTilePayload) => void;
  onTileEvicted?: (tileKey: string) => void;
  onTemplateReady?: (template: string) => void;
}

interface LoadedRoadTile {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  lastUsedMs: number;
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

function flatPolygonArea(flat: number[]): number {
  const n = Math.floor(flat.length / 2);
  if (n < 3) return 0;
  let area = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    area += (flat[j * 2] + flat[i * 2]) * (flat[j * 2 + 1] - flat[i * 2 + 1]);
  }
  return Math.abs(area) * 0.5;
}

function flatPolylineLength(flat: number[]): number {
  let len = 0;
  for (let i = 0; i < flat.length - 2; i += 2) {
    len += Math.hypot(flat[i + 2] - flat[i], flat[i + 3] - flat[i + 1]);
  }
  return len;
}

function appendTriangulatedFlat(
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

function makeLayerMesh(positions: number[], mat: THREE.Material): THREE.Mesh | null {
  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return new THREE.Mesh(geom, mat);
}

export async function maybeGunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([bytes.buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  return bytes;
}

/**
 * Live nationwide Czech VFR detail streamer (OpenFreeMap MVT z=11):
 * Extracts all extra terrain layers from the SAME z=11 tile fetch (0 extra HTTP requests):
 *  - Secondary roads (silnice II. třídy) outside baked z=12 cities
 *  - Smaller towns, villages & industrial zones (3D daytime landuse + night street lights + map)
 *  - Smaller woodland groves & forests (< 0.98 km² skipped by z=9 cover.json)
 *  - Ponds, small reservoirs & streams/rivers (especially South Bohemia & Vysočina pond networks)
 *  - Town/village place names & mountain peak labels/elevations for the 2D VFR navigation chart
 * Silently no-ops if offline so PWA offline mode remains 100% functional.
 */
export class CzechRoadStreamer {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainQuery;
  private readonly callbacks: RoadStreamerCallbacks;
  private readonly mPerLat = 111320;
  private readonly mPerLon: number;
  private readonly bakedZones: { cx: number; cz: number; rx: number; rz: number }[];
  private readonly radiusTiles: number;
  private readonly maxCachedTiles: number;

  // Shared materials across all streamed z=11 tiles
  private readonly secondaryMat: THREE.MeshLambertMaterial;
  private readonly villageMat: THREE.MeshLambertMaterial;
  private readonly industrialMat: THREE.MeshLambertMaterial;
  private readonly groveMat: THREE.MeshLambertMaterial;
  private readonly pondMat: THREE.MeshPhongMaterial;
  private readonly streamMat: THREE.MeshPhongMaterial;

  private readonly loaded = new Map<string, LoadedRoadTile>();
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly queue: { tx: number; ty: number; key: string; cx: number; cz: number }[] = [];

  private tileTemplate: string | null = null;
  private templateRequested = false;
  private activeFetches = 0;
  private lastCenterTileKey = '';

  constructor(terrain: TerrainQuery, isTouch: boolean, callbacks: RoadStreamerCallbacks = {}) {
    this.terrain = terrain;
    this.callbacks = callbacks;
    this.mPerLon = 111320 * Math.cos((terrain.meta.originLat * Math.PI) / 180);
    this.radiusTiles = isTouch ? 1 : 2;
    this.maxCachedTiles = isTouch ? 32 : 72;

    this.bakedZones = BAKED_Z12_ZONES_LATLON.map((z) => {
      const [cx, cz] = this.latLonToXZ(z.lat, z.lon);
      return { cx, cz, rx: z.rx, rz: z.rz };
    });

    this.secondaryMat = new THREE.MeshLambertMaterial({
      color: '#80858e',
      flatShading: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.villageMat = new THREE.MeshLambertMaterial({
      color: '#ba9d88',
      flatShading: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.industrialMat = new THREE.MeshLambertMaterial({
      color: '#9b9fa8',
      flatShading: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.groveMat = new THREE.MeshLambertMaterial({
      color: '#41693b',
      flatShading: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.pondMat = new THREE.MeshPhongMaterial({
      color: '#2e74ad',
      flatShading: true,
      shininess: 36,
      specular: new THREE.Color('#75a8cc'),
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.streamMat = new THREE.MeshPhongMaterial({
      color: '#347ab3',
      flatShading: true,
      shininess: 28,
      specular: new THREE.Color('#75a8cc'),
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
  }

  getTileTemplate(): string | null {
    return this.tileTemplate;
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

  private isInsideBakedZ12(x: number, z: number): boolean {
    for (let i = 0; i < this.bakedZones.length; i++) {
      const u = this.bakedZones[i];
      if (Math.abs(x - u.cx) <= u.rx && Math.abs(z - u.cz) <= u.rz) return true;
    }
    return false;
  }

  private async ensureTemplate(): Promise<void> {
    if (this.templateRequested) return;
    this.templateRequested = true;
    try {
      const res = await fetch('https://tiles.openfreemap.org/planet', {
        signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
      });
      if (!res.ok) return;
      const tj = (await res.json()) as { tiles?: string[] };
      if (tj.tiles && tj.tiles.length > 0) {
        this.tileTemplate = tj.tiles[0];
        this.lastCenterTileKey = '';
        this.callbacks.onTemplateReady?.(this.tileTemplate);
      }
    } catch {
      // Offline or blocked — keep working smoothly with static infra.json/cover.json
    }
  }

  /** Call periodically with aircraft position to stream surrounding z=11 VFR detail tiles */
  update(aircraftX: number, aircraftZ: number): void {
    if (!this.templateRequested) {
      void this.ensureTemplate();
      return;
    }
    if (!this.tileTemplate) return;

    const [lat, lon] = this.xzToLatLon(aircraftX, aircraftZ);
    const [ctx, cty] = latLonToTile(lat, lon, ROAD_TILE_ZOOM);
    const centerKey = `${ctx}_${cty}`;
    if (centerKey === this.lastCenterTileKey) return;
    this.lastCenterTileKey = centerKey;

    const now = performance.now();
    const { halfSizeX, halfSizeZ } = this.terrain.meta;
    const toQueue: { tx: number; ty: number; key: string; cx: number; cz: number; dist: number }[] = [];

    for (let dy = -this.radiusTiles; dy <= this.radiusTiles; dy++) {
      for (let dx = -this.radiusTiles; dx <= this.radiusTiles; dx++) {
        const tx = ctx + dx;
        const ty = cty + dy;
        const key = `${ROAD_TILE_ZOOM}_${tx}_${ty}`;

        const existing = this.loaded.get(key);
        if (existing) {
          existing.lastUsedMs = now;
          continue;
        }
        if (this.pending.has(key) || this.failed.has(key)) continue;

        const [tLat, tLon] = tilePixelToLatLon(tx, ty, 2048, 2048, 4096, ROAD_TILE_ZOOM);
        const [cx, cz] = this.latLonToXZ(tLat, tLon);
        if (Math.abs(cx) > halfSizeX + 12000 || Math.abs(cz) > halfSizeZ + 12000) continue;

        toQueue.push({ tx, ty, key, cx, cz, dist: Math.hypot(cx - aircraftX, cz - aircraftZ) });
      }
    }

    toQueue.sort((a, b) => a.dist - b.dist);
    for (const item of toQueue) {
      this.pending.add(item.key);
      this.queue.push(item);
    }

    this.evictFarTiles(aircraftX, aircraftZ);
    this.pumpQueue();
  }

  private evictFarTiles(aircraftX: number, aircraftZ: number): void {
    if (this.loaded.size <= this.maxCachedTiles) return;
    const entries = [...this.loaded.values()].sort(
      (a, b) =>
        Math.hypot(b.cx - aircraftX, b.cz - aircraftZ) -
        Math.hypot(a.cx - aircraftX, a.cz - aircraftZ),
    );
    while (this.loaded.size > this.maxCachedTiles && entries.length > 0) {
      const victim = entries.shift()!;
      if (Math.hypot(victim.cx - aircraftX, victim.cz - aircraftZ) < 34000) break;
      this.loaded.delete(victim.key);
      this.group.remove(victim.group);
      victim.group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
        }
      });
      this.callbacks.onTileEvicted?.(victim.key);
    }
  }

  private pumpQueue(): void {
    while (this.activeFetches < MAX_CONCURRENT_FETCHES && this.queue.length > 0) {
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
      .replace('{z}', String(ROAD_TILE_ZOOM))
      .replace('{x}', String(item.tx))
      .replace('{y}', String(item.ty));

    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
      });
      if (!res.ok) {
        this.failed.add(item.key);
        return;
      }
      const raw = new Uint8Array(await res.arrayBuffer());
      const bytes = await maybeGunzip(raw);
      const tile = new VectorTile(new PbfReader(bytes));

      const { halfSizeX, halfSizeZ } = this.terrain.meta;
      const secondaryRoads: number[][] = [];
      const smallUrbanPolys: number[][] = [];
      const villagePolys3d: number[][] = [];
      const industrialPolys3d: number[][] = [];
      const smallWoodPolys: number[][] = [];
      const ponds: number[][] = [];
      const minorWaterways: number[][] = [];
      const places: MapPlaceLabel[] = [];
      const peaks: MapPeakLabel[] = [];

      const clampX = (x: number) => Math.max(-halfSizeX, Math.min(halfSizeX, Math.round(x)));
      const clampZ = (z: number) => Math.max(-halfSizeZ, Math.min(halfSizeZ, Math.round(z)));

      // 1. Secondary roads (silnice II. třídy) outside baked z=12 city zones
      const tr = tile.layers.transportation;
      if (tr) {
        for (let i = 0; i < tr.length; i++) {
          const feat = tr.feature(i);
          if (feat.type !== 2 || feat.properties.class !== 'secondary') continue;
          const geom = feat.loadGeometry();
          for (const line of geom) {
            if (!line || line.length < 2) continue;
            const flat: number[] = [];
            let inBounds = false;
            let allInBaked = true;
            for (let k = 0; k < line.length; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, line[k].x, line[k].y, feat.extent, ROAD_TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              if (allInBaked && !this.isInsideBakedZ12(x, z)) allInBaked = false;
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || allInBaked || flat.length < 4) continue;
            secondaryRoads.push(flat);
          }
        }
      }

      // 2. Smaller towns, villages & industrial zones (3D daytime + night lighting + 2D map)
      const lu = tile.layers.landuse;
      if (lu) {
        for (let i = 0; i < lu.length; i++) {
          const feat = lu.feature(i);
          if (feat.type !== 3) continue;
          const cls = feat.properties.class;
          if (cls !== 'residential' && cls !== 'commercial' && cls !== 'industrial') continue;

          const geom = feat.loadGeometry();
          for (const ring of geom) {
            if (!ring || ring.length < 4) continue;
            let signedArea = 0;
            for (let k = 0; k < ring.length - 1; k++) {
              signedArea += (ring[k + 1].x - ring[k].x) * (ring[k + 1].y + ring[k].y);
            }
            if (signedArea > 0) continue; // skip polygon holes

            const flat: number[] = [];
            let inBounds = false;
            for (let k = 0; k < ring.length - 1; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, ring[k].x, ring[k].y, feat.extent, ROAD_TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || flat.length < 6) continue;
            const area = flatPolygonArea(flat);
            if (area < 9000) continue;

            smallUrbanPolys.push(flat);
            // Only emit 3D polygon when below cover.json's ~420,000 m² threshold (avoids overlap/z-fighting)
            if (area < 540000) {
              if (cls === 'industrial' || cls === 'commercial') industrialPolys3d.push(flat);
              else villagePolys3d.push(flat);
            }
          }
        }
      }

      // 3. Smaller groves & forest patches (skipped by z=9 cover.json's 900,000 m² filter)
      const lc = tile.layers.landcover;
      if (lc) {
        for (let i = 0; i < lc.length; i++) {
          const feat = lc.feature(i);
          if (feat.type !== 3 || feat.properties.class !== 'wood') continue;
          const geom = feat.loadGeometry();
          for (const ring of geom) {
            if (!ring || ring.length < 4) continue;
            let signedArea = 0;
            for (let k = 0; k < ring.length - 1; k++) {
              signedArea += (ring[k + 1].x - ring[k].x) * (ring[k + 1].y + ring[k].y);
            }
            if (signedArea > 0) continue;

            const flat: number[] = [];
            let inBounds = false;
            for (let k = 0; k < ring.length - 1; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, ring[k].x, ring[k].y, feat.extent, ROAD_TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || flat.length < 6) continue;
            const area = flatPolygonArea(flat);
            if (area >= 22000 && area <= 960000) {
              smallWoodPolys.push(flat);
            }
          }
        }
      }

      // 4. Ponds & small lakes outside baked z=12 cities (fills South Bohemia & Vysočina pond networks)
      const waterLayer = tile.layers.water;
      if (waterLayer) {
        for (let i = 0; i < waterLayer.length; i++) {
          const feat = waterLayer.feature(i);
          if (feat.type !== 3 || feat.properties.class === 'swimming_pool') continue;
          const geom = feat.loadGeometry();
          for (const ring of geom) {
            if (!ring || ring.length < 4) continue;
            let signedArea = 0;
            for (let k = 0; k < ring.length - 1; k++) {
              signedArea += (ring[k + 1].x - ring[k].x) * (ring[k + 1].y + ring[k].y);
            }
            if (signedArea > 0) continue;

            const flat: number[] = [];
            let inBounds = false;
            let allInBaked = true;
            for (let k = 0; k < ring.length - 1; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, ring[k].x, ring[k].y, feat.extent, ROAD_TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              if (allInBaked && !this.isInsideBakedZ12(x, z)) allInBaked = false;
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || allInBaked || flat.length < 6) continue;
            const area = flatPolygonArea(flat);
            // infra.json already has lakes > 32,000 m² from z=9; here we add Czech ponds 3,500..44,000 m²
            if (area >= 3500 && area <= 44000) {
              ponds.push(flat);
            }
          }
        }
      }

      // 5. Minor streams & tributaries outside baked z=12 cities
      const wwLayer = tile.layers.waterway;
      if (wwLayer) {
        for (let i = 0; i < wwLayer.length; i++) {
          const feat = wwLayer.feature(i);
          if (feat.type !== 2) continue;
          const cls = feat.properties.class;
          if (cls !== 'stream') continue;
          const geom = feat.loadGeometry();
          for (const line of geom) {
            if (!line || line.length < 2) continue;
            const flat: number[] = [];
            let inBounds = false;
            let allInBaked = true;
            for (let k = 0; k < line.length; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, line[k].x, line[k].y, feat.extent, ROAD_TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              if (allInBaked && !this.isInsideBakedZ12(x, z)) allInBaked = false;
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || allInBaked || flat.length < 4) continue;
            if (flatPolylineLength(flat) >= 420) minorWaterways.push(flat);
          }
        }
      }

      // 6. Place names (cities, towns, villages) for the 2D VFR navigation chart
      const placeLayer = tile.layers.place;
      if (placeLayer) {
        for (let i = 0; i < placeLayer.length; i++) {
          const feat = placeLayer.feature(i);
          if (feat.type !== 1) continue;
          const cls = feat.properties.class;
          if (cls !== 'city' && cls !== 'town' && cls !== 'village') continue;
          const name = String(feat.properties['name:cs'] || feat.properties.name || '').trim();
          if (!name) continue;
          const geom = feat.loadGeometry();
          const pt = geom[0]?.[0];
          if (!pt) continue;
          const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, pt.x, pt.y, feat.extent, ROAD_TILE_ZOOM);
          const [x, z] = this.latLonToXZ(lat, lon);
          if (Math.abs(x) > halfSizeX || Math.abs(z) > halfSizeZ) continue;
          const rank = Number(feat.properties.rank) || (cls === 'city' ? 2 : cls === 'town' ? 6 : 12);
          places.push({ name, cls, x: Math.round(x), z: Math.round(z), rank });
        }
      }

      // 7. Mountain peaks (▲ name + elevation) for the 2D VFR navigation chart
      const peakLayer = tile.layers.mountain_peak;
      if (peakLayer) {
        for (let i = 0; i < peakLayer.length; i++) {
          const feat = peakLayer.feature(i);
          if (feat.type !== 1) continue;
          const name = String(feat.properties['name:cs'] || feat.properties.name || '').trim();
          const eleM = Number(feat.properties.ele) || 0;
          if (!name || eleM < 320) continue;
          const geom = feat.loadGeometry();
          const pt = geom[0]?.[0];
          if (!pt) continue;
          const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, pt.x, pt.y, feat.extent, ROAD_TILE_ZOOM);
          const [x, z] = this.latLonToXZ(lat, lon);
          if (Math.abs(x) > halfSizeX || Math.abs(z) > halfSizeZ) continue;
          peaks.push({ name, eleM: Math.round(eleM), x: Math.round(x), z: Math.round(z) });
        }
      }

      // Build batched 3D meshes for this z=11 tile
      const tileGroup = new THREE.Group();

      if (smallWoodPolys.length > 0) {
        const pos: number[] = [];
        for (let i = 0; i < smallWoodPolys.length; i++) {
          appendTriangulatedFlat(smallWoodPolys[i], this.terrain, 0.24, pos);
        }
        const m = makeLayerMesh(pos, this.groveMat);
        if (m) tileGroup.add(m);
      }

      if (villagePolys3d.length > 0) {
        const pos: number[] = [];
        for (let i = 0; i < villagePolys3d.length; i++) {
          appendTriangulatedFlat(villagePolys3d[i], this.terrain, 0.34, pos);
        }
        const m = makeLayerMesh(pos, this.villageMat);
        if (m) tileGroup.add(m);
      }

      if (industrialPolys3d.length > 0) {
        const pos: number[] = [];
        for (let i = 0; i < industrialPolys3d.length; i++) {
          appendTriangulatedFlat(industrialPolys3d[i], this.terrain, 0.34, pos);
        }
        const m = makeLayerMesh(pos, this.industrialMat);
        if (m) tileGroup.add(m);
      }

      if (ponds.length > 0) {
        const pos: number[] = [];
        for (let i = 0; i < ponds.length; i++) {
          appendTriangulatedFlat(ponds[i], this.terrain, 0.44, pos);
        }
        const m = makeLayerMesh(pos, this.pondMat);
        if (m) tileGroup.add(m);
      }

      if (minorWaterways.length > 0) {
        const pos: number[] = [];
        for (let i = 0; i < minorWaterways.length; i++) {
          appendSmoothRibbon(
            minorWaterways[i],
            5.5,
            (x, z) => this.terrain.sampleRawHeight(x, z) + 0.43,
            pos,
            1,
            16,
            380,
          );
        }
        const m = makeLayerMesh(pos, this.streamMat);
        if (m) tileGroup.add(m);
      }

      if (secondaryRoads.length > 0) {
        const pos: number[] = [];
        for (let i = 0; i < secondaryRoads.length; i++) {
          appendSmoothRibbon(
            secondaryRoads[i],
            5.5,
            (x, z) => this.terrain.sampleRawHeight(x, z) + 0.65,
            pos,
            1,
            12,
            360,
          );
        }
        const m = makeLayerMesh(pos, this.secondaryMat);
        if (m) tileGroup.add(m);
      }

      if (tileGroup.children.length > 0) {
        this.group.add(tileGroup);
      }

      this.loaded.set(item.key, {
        key: item.key,
        cx: item.cx,
        cz: item.cz,
        group: tileGroup,
        lastUsedMs: performance.now(),
      });

      this.callbacks.onTileLoaded?.({
        tileKey: item.key,
        secondaryRoads,
        smallUrbanPolys,
        ponds,
        places,
        peaks,
      });
    } catch {
      this.failed.add(item.key);
    } finally {
      this.pending.delete(item.key);
    }
  }
}
