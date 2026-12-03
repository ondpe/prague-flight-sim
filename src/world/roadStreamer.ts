import * as THREE from 'three';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import type { TerrainQuery } from '../physics/terrainQuery';
import { appendSmoothRibbon } from './ribbon';

const ROAD_TILE_ZOOM = 11;
const MAX_CONCURRENT_FETCHES = 4;

/** Same 9 urban detail zones already baked at z=12 in infra.json (skip duplicating secondary roads inside them) */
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
  onTileLoaded?: (tileKey: string, secondaryRoads: number[][], smallUrbanPolys: number[][]) => void;
  onTileEvicted?: (tileKey: string) => void;
}

interface LoadedRoadTile {
  key: string;
  cx: number;
  cz: number;
  mesh: THREE.Mesh | null;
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

async function maybeGunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([bytes.buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  return bytes;
}

/**
 * Live nationwide Czech secondary-road (silnice II. třídy) & small-village streamer.
 * Streams OpenFreeMap MVT z=11 tiles around the aircraft in the browser so every Czech region
 * gets full secondary-road coverage & village night lighting without inflating the static bundle.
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

  private readonly secondaryMat: THREE.MeshLambertMaterial;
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
        this.lastCenterTileKey = ''; // trigger immediate queue fill
      }
    } catch {
      // Offline or blocked — keep working smoothly with static infra.json
    }
  }

  /** Call periodically with aircraft position to stream surrounding z=11 secondary roads */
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

    // Prioritize tiles nearest to the aircraft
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
      if (victim.mesh) {
        this.group.remove(victim.mesh);
        victim.mesh.geometry.dispose();
      }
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

      // 1. Extract secondary roads (silnice II. třídy) outside baked z=12 city zones
      const tr = tile.layers.transportation;
      if (tr) {
        for (let i = 0; i < tr.length; i++) {
          const feat = tr.feature(i);
          if (feat.type !== 2) continue;
          const cls = feat.properties.class;
          if (cls !== 'secondary') continue;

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
              flat.push(
                Math.max(-halfSizeX, Math.min(halfSizeX, Math.round(x))),
                Math.max(-halfSizeZ, Math.min(halfSizeZ, Math.round(z))),
              );
            }
            if (!inBounds || allInBaked || flat.length < 4) continue;
            secondaryRoads.push(flat);
          }
        }
      }

      // 2. Extract smaller village/town landuse polygons for realistic rural night lighting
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
            const flat: number[] = [];
            let inBounds = false;
            for (let k = 0; k < ring.length; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, ring[k].x, ring[k].y, feat.extent, ROAD_TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              flat.push(Math.round(x), Math.round(z));
            }
            if (!inBounds || flat.length < 8) continue;
            smallUrbanPolys.push(flat);
          }
        }
      }

      // Build one merged 3D mesh for this tile's secondary roads
      let mesh: THREE.Mesh | null = null;
      if (secondaryRoads.length > 0) {
        const positions: number[] = [];
        for (let i = 0; i < secondaryRoads.length; i++) {
          appendSmoothRibbon(
            secondaryRoads[i],
            5.5,
            (x, z) => this.terrain.sampleRawHeight(x, z) + 0.65,
            positions,
            1,
            12,
            360,
          );
        }
        if (positions.length > 0) {
          const geom = new THREE.BufferGeometry();
          geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
          geom.computeVertexNormals();
          geom.computeBoundingSphere();
          mesh = new THREE.Mesh(geom, this.secondaryMat);
          this.group.add(mesh);
        }
      }

      this.loaded.set(item.key, {
        key: item.key,
        cx: item.cx,
        cz: item.cz,
        mesh,
        lastUsedMs: performance.now(),
      });

      this.callbacks.onTileLoaded?.(item.key, secondaryRoads, smallUrbanPolys);
    } catch {
      this.failed.add(item.key);
    } finally {
      this.pending.delete(item.key);
    }
  }
}
