import * as THREE from 'three';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { DETAIL_DEM_ZOOM, type TerrainQuery } from '../physics/terrainQuery';
import type { DynamicTilePayload, MapPeakLabel, MapPlaceLabel } from './types';
import { appendSmoothRibbon } from './ribbon';
import { createSmoothTerrainMaterial, type TerrainSeasonUniforms } from './terrainShader';
import { EUROPE_WORLD_HALF_X, EUROPE_WORLD_HALF_Z } from './europeAirports';

const TILE_ZOOM = DETAIL_DEM_ZOOM; // 12 (~6.3 km per tile across Czechia, ~24.5 m DEM)
const TILE_N = 2 ** TILE_ZOOM;
const DEM_RES = 256;
const SPLAT_RES = 256;
const SPLAT_PAD = 4;
const SKIRT_DROP_M = 48;
const MAX_CONCURRENT_FETCHES = 8;

type StreamRoadCode = 'm' | 't' | 'p' | 's' | 'e' | 'l' | 'r' | 'tr';

export interface RoadStreamerCallbacks {
  onTileLoaded?: (payload: DynamicTilePayload) => void;
  onTileEvicted?: (tileKey: string, tx: number, ty: number) => void;
  onTemplateReady?: (template: string) => void;
}

interface LoadedWorldTile {
  key: string;
  tx: number;
  ty: number;
  cx: number;
  cz: number;
  group: THREE.Group;
  splatTex: THREE.DataTexture;
  terrainMat: THREE.Material;
  hasDem: boolean;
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
 * Unified Czech smooth-draped procedural landscape streamer (z=12):
 * For each ~6.3×6.3 km tile around the aircraft, fetches in parallel:
 *  1. AWS Terrarium DEM PNG (z=12, ~24.5 m elevation grid, gently smoothed) -> registers into TerrainQuery
 *     and builds a smooth-shaded 112×112 (~56 m) desktop / 64×64 (~98 m) mobile terrain mesh.
 *  2. OpenFreeMap MVT vector tile (z=12) -> rasterizes forests, residential, industrial, lakes & rivers
 *     directly into a 256×256 semantic RGBA splat texture draped flush onto the terrain shader (zero floating
 *     polygons, zero z-fighting, instant seasonal switching Jaro/Léto/Podzim/Zima!), plus crisp 3D ribbons
 *     for surface roads & railways and VFR place/peak labels for the 2D navigation map.
 */
export class CzechRoadStreamer {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainQuery;
  private readonly seasonUniforms: TerrainSeasonUniforms;
  private readonly callbacks: RoadStreamerCallbacks;
  private readonly mPerLat = 111320;
  private readonly mPerLon: number;
  private readonly radiusTiles: number;
  private readonly maxCachedTiles: number;
  private readonly meshDivs: number;

  // Shared canvases for fast browser-native PNG DEM decoding & 256×256 semantic landcover splat rasterization
  private readonly demCanvas: HTMLCanvasElement;
  private readonly demCtx: CanvasRenderingContext2D;
  private readonly splatCanvas: HTMLCanvasElement;
  private readonly splatCtx: CanvasRenderingContext2D;

  // Shared road/rail materials across all streamed z=12 tiles
  private readonly roadTiers: Record<
    StreamRoadCode,
    { halfW: number; yOff: number; smoothIters: number; minSegM: number; mat: THREE.Material }
  >;
  private readonly railTrackMat: THREE.MeshLambertMaterial;
  private readonly tramTrackMat: THREE.MeshLambertMaterial;
  private readonly hwyMedianMat: THREE.MeshLambertMaterial;

  private readonly loaded = new Map<string, LoadedWorldTile>();
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly queue: { tx: number; ty: number; key: string; cx: number; cz: number; score: number }[] = [];

  private tileTemplate: string | null = null;
  private templateRequested = false;
  private activeFetches = 0;
  private lastCenterTileKey = '';

  constructor(
    terrain: TerrainQuery,
    seasonUniforms: TerrainSeasonUniforms,
    isTouch: boolean,
    callbacks: RoadStreamerCallbacks = {},
  ) {
    this.terrain = terrain;
    this.seasonUniforms = seasonUniforms;
    this.callbacks = callbacks;
    this.mPerLon = 111320 * Math.cos((terrain.meta.originLat * Math.PI) / 180);
    // High-res z=12 (~6.3 km/tile): 7×7 (~44 km) on mobile, 9×9 (~57 km) on desktop
    this.radiusTiles = isTouch ? 3 : 4;
    this.maxCachedTiles = isTouch ? 72 : 144;
    // 112×112 (~56 m smooth-shaded triangles) on desktop, 64×64 (~98 m) on mobile
    this.meshDivs = isTouch ? 64 : 112;

    this.demCanvas = document.createElement('canvas');
    this.demCanvas.width = DEM_RES;
    this.demCanvas.height = DEM_RES;
    this.demCtx = this.demCanvas.getContext('2d', { willReadFrequently: true })!;

    this.splatCanvas = document.createElement('canvas');
    this.splatCanvas.width = SPLAT_RES + SPLAT_PAD * 2;
    this.splatCanvas.height = SPLAT_RES + SPLAT_PAD * 2;
    this.splatCtx = this.splatCanvas.getContext('2d', { willReadFrequently: true })!;

    this.roadTiers = {
      l: {
        halfW: 3.1,
        yOff: 0.56,
        smoothIters: 0,
        minSegM: 12,
        mat: new THREE.MeshLambertMaterial({
          color: '#959ba3',
          flatShading: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -3.6,
          polygonOffsetUnits: -3.6,
        }),
      },
      e: {
        halfW: 4.2,
        yOff: 0.61,
        smoothIters: 1,
        minSegM: 12,
        mat: new THREE.MeshLambertMaterial({
          color: '#8b919a',
          flatShading: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -3.8,
          polygonOffsetUnits: -3.8,
        }),
      },
      s: {
        halfW: 5.5,
        yOff: 0.66,
        smoothIters: 1,
        minSegM: 12,
        mat: new THREE.MeshLambertMaterial({
          color: '#7d838d',
          flatShading: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        }),
      },
      p: {
        halfW: 7.8,
        yOff: 0.72,
        smoothIters: 1,
        minSegM: 12,
        mat: new THREE.MeshLambertMaterial({
          color: '#6b717a',
          flatShading: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -4.4,
          polygonOffsetUnits: -4.4,
        }),
      },
      t: {
        halfW: 11.0,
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
      m: {
        halfW: 14.5,
        yOff: 0.85,
        smoothIters: 2,
        minSegM: 12,
        mat: new THREE.MeshLambertMaterial({
          color: '#434952',
          flatShading: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -5.4,
          polygonOffsetUnits: -5.4,
        }),
      },
      tr: {
        halfW: 2.3,
        yOff: 0.64,
        smoothIters: 0,
        minSegM: 12,
        mat: new THREE.MeshLambertMaterial({
          color: '#66686e',
          flatShading: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -4.2,
          polygonOffsetUnits: -4.2,
        }),
      },
      r: {
        halfW: 5.0,
        yOff: 0.80,
        smoothIters: 1,
        minSegM: 12,
        mat: new THREE.MeshLambertMaterial({
          color: '#4e433c',
          flatShading: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -4.8,
          polygonOffsetUnits: -4.8,
        }),
      },
    };
    this.railTrackMat = new THREE.MeshLambertMaterial({
      color: '#7c8591',
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -5.4,
      polygonOffsetUnits: -5.4,
    });
    this.tramTrackMat = new THREE.MeshLambertMaterial({
      color: '#70757d',
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4.5,
      polygonOffsetUnits: -4.5,
    });
    this.hwyMedianMat = new THREE.MeshLambertMaterial({
      color: '#868e99',
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -5.6,
      polygonOffsetUnits: -5.6,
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
      // Offline or blocked — base 1 km terrain + overview.json stays active cleanly
    }
  }

  /** Fetch & decode a 256×256 AWS Mapzen Terrarium PNG tile (~49 m elevation grid) */
  private async fetchDemTile(tx: number, ty: number): Promise<Float32Array | null> {
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${TILE_ZOOM}/${tx}/${ty}.png`;
    try {
      const res = await fetch(url, {
        mode: 'cors',
        signal: AbortSignal.timeout ? AbortSignal.timeout(9000) : undefined,
      });
      if (!res.ok) return null;
      const blob = await res.blob();
      const bitmap =
        typeof createImageBitmap === 'function'
          ? await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }).catch(() =>
              createImageBitmap(blob),
            )
          : null;
      if (!bitmap) return null;
      this.demCtx.clearRect(0, 0, DEM_RES, DEM_RES);
      this.demCtx.drawImage(bitmap, 0, 0, DEM_RES, DEM_RES);
      bitmap.close();
      const rgba = this.demCtx.getImageData(0, 0, DEM_RES, DEM_RES).data;
      let cur = new Float32Array(DEM_RES * DEM_RES);
      for (let i = 0; i < cur.length; i++) {
        const o = i * 4;
        cur[i] = rgba[o] * 256 + rgba[o + 1] + rgba[o + 2] / 256 - 32768;
      }

      // 2 gentle 3×3 binomial smoothing passes on interior pixels (1-px border untouched for seamless tile seams)
      let tmp = new Float32Array(cur.length);
      for (let pass = 0; pass < 2; pass++) {
        tmp.set(cur);
        for (let y = 1; y < DEM_RES - 1; y++) {
          const row = y * DEM_RES;
          const up = row - DEM_RES;
          const dn = row + DEM_RES;
          for (let x = 1; x < DEM_RES - 1; x++) {
            tmp[row + x] =
              (cur[up + x - 1] +
                2 * cur[up + x] +
                cur[up + x + 1] +
                2 * cur[row + x - 1] +
                4 * cur[row + x] +
                2 * cur[row + x + 1] +
                cur[dn + x - 1] +
                2 * cur[dn + x] +
                cur[dn + x + 1]) *
              0.0625;
          }
        }
        const swap = cur;
        cur = tmp;
        tmp = swap;
      }
      return cur;
    } catch {
      return null;
    }
  }

  /**
   * Rasterize MVT landcover & water directly into a 256×256 semantic RGBA splat DataTexture:
   *   R = forest/woodland, G = residential, B = industrial/commercial, A = water (lakes + rivers + streams).
   * Using independent RGB + Alpha passes avoids premultiplied-alpha bleed and gives softly feathered
   * Transport-Fever-style heatmap transitions with instant seasonal switching!
   */
  private buildLandcoverSplatTexture(tile: VectorTile): THREE.DataTexture {
    const ctx = this.splatCtx;
    const S = SPLAT_RES;
    const P = SPLAT_PAD;
    const FULL = S + P * 2;

    const fillLayerPolys = (
      layer: VectorTile['layers'][string] | undefined,
      colorForClass: (cls: unknown) => string | null,
    ) => {
      if (!layer) return;
      for (let i = 0; i < layer.length; i++) {
        const feat = layer.feature(i);
        if (feat.type !== 3) continue;
        const fill = colorForClass(feat.properties.class);
        if (!fill) continue;
        const scale = S / feat.extent;
        const mapCoord = (v: number) => {
          if (v <= 0) return Math.min(0, P + v * scale);
          if (v >= feat.extent) return Math.max(FULL, P + v * scale);
          return P + v * scale;
        };
        const geom = feat.loadGeometry();
        ctx.fillStyle = fill;
        ctx.beginPath();
        for (const ring of geom) {
          if (!ring || ring.length < 3) continue;
          ctx.moveTo(mapCoord(ring[0].x), mapCoord(ring[0].y));
          for (let k = 1; k < ring.length; k++) {
            ctx.lineTo(mapCoord(ring[k].x), mapCoord(ring[k].y));
          }
          ctx.closePath();
        }
        ctx.fill('evenodd');
      }
    };

    // Pass 1: R = forest, G = residential, B = industrial/commercial (additive on black, 4px overscan for seamless blur)
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, FULL, FULL);

    ctx.globalCompositeOperation = 'lighter';
    ctx.filter = 'blur(1.1px)';
    fillLayerPolys(tile.layers.landcover, (cls) => (cls === 'wood' ? '#ff0000' : null));
    fillLayerPolys(tile.layers.landuse, (cls) =>
      cls === 'residential'
        ? '#00ff00'
        : cls === 'industrial' || cls === 'commercial'
          ? '#0000ff'
          : null,
    );
    ctx.restore();

    const rgbData = ctx.getImageData(P, P, S, S).data;
    const out = new Uint8Array(S * S * 4);
    for (let i = 0; i < out.length; i += 4) {
      out[i] = rgbData[i];
      out[i + 1] = rgbData[i + 1];
      out[i + 2] = rgbData[i + 2];
      out[i + 3] = 0;
    }

    // Pass 2: A = water (lakes, ponds, wide rivers + rivers/canals/streams)
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, FULL, FULL);
    ctx.filter = 'blur(0.6px)';

    fillLayerPolys(tile.layers.water, (cls) => (cls === 'swimming_pool' ? null : '#ffffff'));

    const wwLayer = tile.layers.waterway;
    if (wwLayer) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 0; i < wwLayer.length; i++) {
        const feat = wwLayer.feature(i);
        if (feat.type !== 2) continue;
        const cls = feat.properties.class;
        if (cls !== 'river' && cls !== 'canal' && cls !== 'stream') continue;
        const scale = S / feat.extent;
        ctx.lineWidth = cls === 'stream' ? 0.95 : 2.1;
        const geom = feat.loadGeometry();
        ctx.beginPath();
        for (const line of geom) {
          if (!line || line.length < 2) continue;
          ctx.moveTo(P + line[0].x * scale, P + line[0].y * scale);
          for (let k = 1; k < line.length; k++) {
            ctx.lineTo(P + line[k].x * scale, P + line[k].y * scale);
          }
        }
        ctx.stroke();
      }
    }
    ctx.restore();

    const waterData = ctx.getImageData(P, P, S, S).data;
    for (let i = 0; i < out.length; i += 4) {
      out[i + 3] = waterData[i];
    }

    const tex = new THREE.DataTexture(out, S, S, THREE.RGBAFormat);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.flipY = false;
    tex.needsUpdate = true;
    return tex;
  }

  /** Build a smooth-shaded UV-mapped 112×112 (~56 m) desktop / 64×64 (~98 m) mobile terrain mesh for z=12 tile */
  private buildTileTerrainMesh(
    tx: number,
    ty: number,
    splatTex: THREE.DataTexture,
  ): { mesh: THREE.Mesh; mat: THREE.Material } {
    const N = this.meshDivs;
    const cols = N + 1;
    const mainVerts = cols * cols;
    const skirtVerts = cols * 4;
    const totalVerts = mainVerts + skirtVerts;

    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);
    const heights = new Float32Array(mainVerts);

    const lon0 = (tx / TILE_N) * 360 - 180;
    const lon1 = ((tx + 1) / TILE_N) * 360 - 180;
    const x0 = (lon0 - this.terrain.meta.originLon) * this.mPerLon;
    const x1 = (lon1 - this.terrain.meta.originLon) * this.mPerLon;
    const cellW = (x1 - x0) / N;

    let zFirst = 0;
    let zLast = 0;
    for (let iz = 0; iz <= N; iz++) {
      const v = iz / N;
      const fy = ty + v;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * fy) / TILE_N))) * 180) / Math.PI;
      const wz = -(lat - this.terrain.meta.originLat) * this.mPerLat;
      if (iz === 0) zFirst = wz;
      if (iz === N) zLast = wz;

      for (let ix = 0; ix <= N; ix++) {
        const u = ix / N;
        const wx = x0 + u * (x1 - x0);
        const idx = iz * cols + ix;
        // Sample directly from this tile's DEM grid so shared edges match neighbor tiles to 0.00 m
        const h = this.terrain.sampleTileDem(tx, ty, u, v, wx, wz);
        heights[idx] = h;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = h;
        positions[idx * 3 + 2] = wz;
        uvs[idx * 2] = u;
        uvs[idx * 2 + 1] = v;
      }
    }

    // Analytical surface normals from elevation gradient — NEVER corrupted by vertical perimeter skirts!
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

    // Perimeter skirts (top, bottom, left, right) copy the upward surface normal so seams are invisible
    const skirtBase = mainVerts;
    const setSkirtVert = (dstIdx: number, srcIdx: number) => {
      positions[dstIdx * 3] = positions[srcIdx * 3];
      positions[dstIdx * 3 + 1] = positions[srcIdx * 3 + 1] - SKIRT_DROP_M;
      positions[dstIdx * 3 + 2] = positions[srcIdx * 3 + 2];
      normals[dstIdx * 3] = normals[srcIdx * 3];
      normals[dstIdx * 3 + 1] = normals[srcIdx * 3 + 1];
      normals[dstIdx * 3 + 2] = normals[srcIdx * 3 + 2];
      uvs[dstIdx * 2] = uvs[srcIdx * 2];
      uvs[dstIdx * 2 + 1] = uvs[srcIdx * 2 + 1];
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
        indices[ptr++] = a;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = d;
      }
    }
    for (let i = 0; i < N; i++) {
      // North edge (iz = 0)
      const a0 = i, b0 = i + 1, c0 = topSkirt + i, d0 = topSkirt + i + 1;
      indices[ptr++] = a0; indices[ptr++] = b0; indices[ptr++] = c0;
      indices[ptr++] = b0; indices[ptr++] = d0; indices[ptr++] = c0;
      // South edge (iz = N)
      const a1 = N * cols + i, b1 = a1 + 1, c1 = botSkirt + i, d1 = botSkirt + i + 1;
      indices[ptr++] = a1; indices[ptr++] = c1; indices[ptr++] = b1;
      indices[ptr++] = b1; indices[ptr++] = c1; indices[ptr++] = d1;
      // West edge (ix = 0)
      const a2 = i * cols, b2 = (i + 1) * cols, c2 = leftSkirt + i, d2 = leftSkirt + i + 1;
      indices[ptr++] = a2; indices[ptr++] = c2; indices[ptr++] = b2;
      indices[ptr++] = b2; indices[ptr++] = c2; indices[ptr++] = d2;
      // East edge (ix = N)
      const a3 = i * cols + N, b3 = (i + 1) * cols + N, c3 = rightSkirt + i, d3 = rightSkirt + i + 1;
      indices[ptr++] = a3; indices[ptr++] = b3; indices[ptr++] = c3;
      indices[ptr++] = b3; indices[ptr++] = d3; indices[ptr++] = c3;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    geom.computeBoundingSphere();

    const mat = createSmoothTerrainMaterial(this.seasonUniforms, { splatTex });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.receiveShadow = true;
    return { mesh, mat };
  }

  /** Call periodically with aircraft position & velocity to stream surrounding z=12 terrain & vector tiles */
  update(aircraftX: number, aircraftZ: number, velX = 0, velZ = 0): void {
    if (!this.templateRequested) {
      void this.ensureTemplate();
      return;
    }
    if (!this.tileTemplate) return;

    const spd = Math.hypot(velX, velZ);
    const dirX = spd > 5 ? velX / spd : 0;
    const dirZ = spd > 5 ? velZ / spd : 0;
    // Shift z=12 center up to 8 km ahead of flight path so distant hills/roads load well before arrival
    const leadM = Math.min(8000, spd * 60);
    const focusX = aircraftX + dirX * leadM;
    const focusZ = aircraftZ + dirZ * leadM;

    const [lat, lon] = this.xzToLatLon(focusX, focusZ);
    const [ctx, cty] = latLonToTile(lat, lon, TILE_ZOOM);
    const centerKey = `${ctx}_${cty}`;
    if (centerKey === this.lastCenterTileKey) return;
    this.lastCenterTileKey = centerKey;

    const now = performance.now();
    const halfSizeX = EUROPE_WORLD_HALF_X;
    const halfSizeZ = EUROPE_WORLD_HALF_Z;
    const scoreTile = (cx: number, cz: number) => {
      const dx = cx - aircraftX;
      const dz = cz - aircraftZ;
      const dist = Math.hypot(dx, dz);
      const ahead = dx * dirX + dz * dirZ;
      return dist - Math.max(-5000, ahead) * 0.42;
    };

    for (let dy = -this.radiusTiles; dy <= this.radiusTiles; dy++) {
      for (let dx = -this.radiusTiles; dx <= this.radiusTiles; dx++) {
        const tx = ctx + dx;
        const ty = cty + dy;
        const key = `${TILE_ZOOM}_${tx}_${ty}`;

        const existing = this.loaded.get(key);
        if (existing) {
          existing.lastUsedMs = now;
          continue;
        }
        if (this.pending.has(key) || this.failed.has(key)) continue;

        const [tLat, tLon] = tilePixelToLatLon(tx, ty, 2048, 2048, 4096, TILE_ZOOM);
        const [cx, cz] = this.latLonToXZ(tLat, tLon);
        if (Math.abs(cx) > halfSizeX + 8000 || Math.abs(cz) > halfSizeZ + 8000) continue;

        this.pending.add(key);
        this.queue.push({ tx, ty, key, cx, cz, score: scoreTile(cx, cz) });
      }
    }

    // Re-score & prune stale queued tiles (e.g. after teleporting across Czechia)
    const maxQueueDist = (this.radiusTiles + 2) * 7600;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const q = this.queue[i];
      if (Math.hypot(q.cx - focusX, q.cz - focusZ) > maxQueueDist) {
        this.pending.delete(q.key);
        this.queue.splice(i, 1);
      } else {
        q.score = scoreTile(q.cx, q.cz);
      }
    }
    this.queue.sort((a, b) => a.score - b.score);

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
    const keepRadius = (this.radiusTiles + 1) * 7400;
    while (this.loaded.size > this.maxCachedTiles && entries.length > 0) {
      const victim = entries.shift()!;
      if (Math.hypot(victim.cx - aircraftX, victim.cz - aircraftZ) < keepRadius) break;
      this.loaded.delete(victim.key);
      if (victim.hasDem) {
        this.terrain.unregisterDemTile(victim.tx, victim.ty);
      }
      this.group.remove(victim.group);
      victim.group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
        }
      });
      victim.splatTex.dispose();
      victim.terrainMat.dispose();
      this.callbacks.onTileEvicted?.(victim.key, victim.tx, victim.ty);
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
    const mvtUrl = this.tileTemplate
      .replace('{z}', String(TILE_ZOOM))
      .replace('{x}', String(item.tx))
      .replace('{y}', String(item.ty));

    try {
      // Fetch ~24.5 m Terrarium DEM & OpenFreeMap MVT vector tile in parallel!
      const [demGrid, mvtRes] = await Promise.all([
        this.fetchDemTile(item.tx, item.ty),
        fetch(mvtUrl, { signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined }),
      ]);

      if (!mvtRes.ok) {
        this.failed.add(item.key);
        return;
      }

      const hasDem = demGrid !== null;
      if (demGrid) {
        this.terrain.registerDemTile(item.tx, item.ty, demGrid);
      }

      const raw = new Uint8Array(await mvtRes.arrayBuffer());
      const bytes = await maybeGunzip(raw);
      const tile = new VectorTile(new PbfReader(bytes));

      const halfSizeX = EUROPE_WORLD_HALF_X;
      const halfSizeZ = EUROPE_WORLD_HALF_Z;
      const roads: { c: StreamRoadCode; p: number[] }[] = [];
      const urbanPolys: number[][] = [];
      const waterPolys: number[][] = [];
      const rivers: number[][] = [];
      const places: MapPlaceLabel[] = [];
      const peaks: MapPeakLabel[] = [];

      const clampX = (x: number) => Math.max(-halfSizeX, Math.min(halfSizeX, Math.round(x)));
      const clampZ = (z: number) => Math.max(-halfSizeZ, Math.min(halfSizeZ, Math.round(z)));

      // 1. COMPLETE surface road & rail infrastructure (skip underground tunnels & Prague metro/subway!)
      const tr = tile.layers.transportation;
      if (tr) {
        for (let i = 0; i < tr.length; i++) {
          const feat = tr.feature(i);
          if (feat.type !== 2) continue;
          const props = feat.properties;
          const cls = props.class;
          const sub = props.subclass;
          // Exclude underground tunnels (Blanka, Strahov, rail tunnels) & metro/subway lines
          if (props.brunnel === 'tunnel' || sub === 'subway') continue;
          if (cls === 'transit' && Number(props.layer) < 0) continue;

          let code: StreamRoadCode | null = null;
          if (cls === 'motorway') code = 'm';
          else if (cls === 'trunk') code = 't';
          else if (cls === 'primary') code = 'p';
          else if (cls === 'secondary') code = 's';
          else if (cls === 'tertiary') code = 'e';
          else if (cls === 'minor' || cls === 'service') code = 'l';
          else if (cls === 'rail') code = 'r';
          else if (cls === 'transit') code = 'tr';
          if (!code) continue;

          const geom = feat.loadGeometry();
          for (const line of geom) {
            if (!line || line.length < 2) continue;
            const flat: number[] = [];
            let inBounds = false;
            let onAirport = false;
            for (let k = 0; k < line.length; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, line[k].x, line[k].y, feat.extent, TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              if (code === 'l' && !onAirport && this.terrain.isInsideAirportFootprint(x, z, 20)) {
                onAirport = true;
              }
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || onAirport || flat.length < 4) continue;
            roads.push({ c: code, p: flat });
          }
        }
      }

      // 2. Settlement footprints for 2D NavMap & NightWorldSystem street lamps (3D surface is in splatTex)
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
            if (signedArea > 0) continue;

            const flat: number[] = [];
            let inBounds = false;
            for (let k = 0; k < ring.length - 1; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, ring[k].x, ring[k].y, feat.extent, TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || flat.length < 6) continue;
            if (flatPolygonArea(flat) >= 3500) urbanPolys.push(flat);
          }
        }
      }

      // 3. Water bodies & major rivers for 2D NavMap (3D water is smoothly draped via splatTex)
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
            for (let k = 0; k < ring.length - 1; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, ring[k].x, ring[k].y, feat.extent, TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || flat.length < 6) continue;
            if (flatPolygonArea(flat) >= 1800) waterPolys.push(flat);
          }
        }
      }

      const wwLayer = tile.layers.waterway;
      if (wwLayer) {
        for (let i = 0; i < wwLayer.length; i++) {
          const feat = wwLayer.feature(i);
          if (feat.type !== 2) continue;
          const cls = feat.properties.class;
          if (cls !== 'river' && cls !== 'canal') continue;
          const geom = feat.loadGeometry();
          for (const line of geom) {
            if (!line || line.length < 2) continue;
            const flat: number[] = [];
            let inBounds = false;
            for (let k = 0; k < line.length; k++) {
              const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, line[k].x, line[k].y, feat.extent, TILE_ZOOM);
              const [x, z] = this.latLonToXZ(lat, lon);
              if (Math.abs(x) <= halfSizeX && Math.abs(z) <= halfSizeZ) inBounds = true;
              flat.push(clampX(x), clampZ(z));
            }
            if (!inBounds || flat.length < 4) continue;
            rivers.push(flat);
          }
        }
      }

      // 4. Place names & mountain peaks for 2D VFR navigation chart
      const placeLayer = tile.layers.place;
      if (placeLayer) {
        for (let i = 0; i < placeLayer.length; i++) {
          const feat = placeLayer.feature(i);
          if (feat.type !== 1) continue;
          const cls = feat.properties.class;
          if (cls !== 'city' && cls !== 'town' && cls !== 'village') continue;
          const name = String(feat.properties['name:cs'] || feat.properties.name || '').trim();
          if (!name) continue;
          const pt = feat.loadGeometry()[0]?.[0];
          if (!pt) continue;
          const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, pt.x, pt.y, feat.extent, TILE_ZOOM);
          const [x, z] = this.latLonToXZ(lat, lon);
          if (Math.abs(x) > halfSizeX || Math.abs(z) > halfSizeZ) continue;
          const rank = Number(feat.properties.rank) || (cls === 'city' ? 2 : cls === 'town' ? 6 : 12);
          places.push({ name, cls, x: Math.round(x), z: Math.round(z), rank });
        }
      }

      const peakLayer = tile.layers.mountain_peak;
      if (peakLayer) {
        for (let i = 0; i < peakLayer.length; i++) {
          const feat = peakLayer.feature(i);
          if (feat.type !== 1) continue;
          const name = String(feat.properties['name:cs'] || feat.properties.name || '').trim();
          const eleM = Number(feat.properties.ele) || 0;
          if (!name || eleM < 320) continue;
          const pt = feat.loadGeometry()[0]?.[0];
          if (!pt) continue;
          const [lat, lon] = tilePixelToLatLon(item.tx, item.ty, pt.x, pt.y, feat.extent, TILE_ZOOM);
          const [x, z] = this.latLonToXZ(lat, lon);
          if (Math.abs(x) > halfSizeX || Math.abs(z) > halfSizeZ) continue;
          peaks.push({ name, eleM: Math.round(eleM), x: Math.round(x), z: Math.round(z) });
        }
      }

      // Build unified 3D group: 1 smooth draped heatmap terrain mesh (fields, forests, towns, water, snow) + roads/rails!
      const splatTex = this.buildLandcoverSplatTexture(tile);
      const { mesh: terrainMesh, mat: terrainMat } = this.buildTileTerrainMesh(item.tx, item.ty, splatTex);
      const tileGroup = new THREE.Group();
      tileGroup.add(terrainMesh);

      if (roads.length > 0) {
        const rdPos: Record<StreamRoadCode, number[]> = {
          m: [],
          t: [],
          p: [],
          s: [],
          e: [],
          l: [],
          r: [],
          tr: [],
        };
        const hwyMedianPos: number[] = [];
        const railAxisPos: number[] = [];
        const tramAxisPos: number[] = [];

        const sampleH = (x: number, z: number) => this.terrain.sampleNearestLoadedHeight(x, z, item.tx, item.ty);

        for (let i = 0; i < roads.length; i++) {
          const rd = roads[i];
          const tier = this.roadTiers[rd.c];
          appendSmoothRibbon(
            rd.p,
            tier.halfW,
            (x, z) => sampleH(x, z) + tier.yOff,
            rdPos[rd.c],
            tier.smoothIters,
            tier.minSegM,
            140,
          );
          if (rd.c === 'm') {
            appendSmoothRibbon(
              rd.p,
              1.6,
              (x, z) => sampleH(x, z) + tier.yOff + 0.05,
              hwyMedianPos,
              tier.smoothIters,
              tier.minSegM,
              140,
            );
          } else if (rd.c === 'r') {
            appendSmoothRibbon(
              rd.p,
              1.4,
              (x, z) => sampleH(x, z) + tier.yOff + 0.06,
              railAxisPos,
              0,
              12,
              140,
            );
          } else if (rd.c === 'tr') {
            appendSmoothRibbon(
              rd.p,
              0.55,
              (x, z) => sampleH(x, z) + tier.yOff + 0.04,
              tramAxisPos,
              0,
              12,
              140,
            );
          }
        }

        for (const key of ['l', 'e', 's', 'p', 't', 'm', 'tr', 'r'] as const) {
          const m = makeLayerMesh(rdPos[key], this.roadTiers[key].mat);
          if (m) tileGroup.add(m);
        }
        const hwyMesh = makeLayerMesh(hwyMedianPos, this.hwyMedianMat);
        if (hwyMesh) tileGroup.add(hwyMesh);
        const railMesh = makeLayerMesh(railAxisPos, this.railTrackMat);
        if (railMesh) tileGroup.add(railMesh);
        const tramMesh = makeLayerMesh(tramAxisPos, this.tramTrackMat);
        if (tramMesh) tileGroup.add(tramMesh);
      }

      this.group.add(tileGroup);
      this.loaded.set(item.key, {
        key: item.key,
        tx: item.tx,
        ty: item.ty,
        cx: item.cx,
        cz: item.cz,
        group: tileGroup,
        splatTex,
        terrainMat,
        hasDem,
        lastUsedMs: performance.now(),
      });

      this.callbacks.onTileLoaded?.({
        tileKey: item.key,
        tx: item.tx,
        ty: item.ty,
        roads,
        urbanPolys,
        waterPolys,
        waterways: rivers,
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
