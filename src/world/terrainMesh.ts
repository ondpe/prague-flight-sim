import * as THREE from 'three';
import earcut from 'earcut';
import type { BuildingMode, OverviewData } from './types';
import type { TerrainQuery } from '../physics/terrainQuery';
import { appendSmoothRibbon } from './ribbon';

const MASK_TX_MIN = 1084;
const MASK_TY_MIN = 676;
const MASK_SIZE = 64;

const C_VALLEY = new THREE.Color('#6f9452');
const C_FIELD = new THREE.Color('#869f5c');
const C_UPLAND = new THREE.Color('#6a814b');
const C_MOUNTAIN = new THREE.Color('#5c6f4a');
const C_SLOPE = new THREE.Color('#7a7865');
const C_CLIFF = new THREE.Color('#6d695e');
const TMP_COLOR = new THREE.Color();

export interface PerformanceStats {
  fps: number;
  activeBuildings: number;
  totalBuildings: number;
  mode: BuildingMode;
  buildingRadiusKm: number;
}

/**
 * Shared terrain vertex coloring used by BOTH the nationwide 1 km base mesh
 * and streamed high-res (~195 m) z=11 terrain tiles so boundaries blend seamlessly.
 */
export function computeTerrainVertexColor(
  heightM: number,
  slope: number,
  worldX: number,
  worldZ: number,
  outRgb: Float32Array,
  offset: number,
): void {
  const elevT = Math.max(0, Math.min(1, (heightM - 160) / 1100));
  if (elevT < 0.25) {
    TMP_COLOR.copy(C_VALLEY).lerp(C_FIELD, elevT / 0.25);
  } else if (elevT < 0.65) {
    TMP_COLOR.copy(C_FIELD).lerp(C_UPLAND, (elevT - 0.25) / 0.4);
  } else {
    TMP_COLOR.copy(C_UPLAND).lerp(C_MOUNTAIN, (elevT - 0.65) / 0.35);
  }
  if (slope > 0.08) {
    TMP_COLOR.lerp(C_SLOPE, Math.min(0.65, (slope - 0.08) * 2.4));
  }
  if (slope > 0.28) {
    TMP_COLOR.lerp(C_CLIFF, Math.min(0.55, (slope - 0.28) * 1.6));
  }
  const hash = Math.sin(worldX * 0.0091 + worldZ * 0.0117) * 43758.5453;
  const jitter = (hash - Math.floor(hash) - 0.5) * 0.028;

  outRgb[offset] = Math.max(0, Math.min(1, TMP_COLOR.r + jitter));
  outRgb[offset + 1] = Math.max(0, Math.min(1, TMP_COLOR.g + jitter));
  outRgb[offset + 2] = Math.max(0, Math.min(1, TMP_COLOR.b + jitter * 0.8));
}

interface TileMaskUniforms {
  uTileMask: { value: THREE.DataTexture };
  uMaskMin: { value: THREE.Vector2 };
  uOriginLon: { value: number };
  uOriginLat: { value: number };
  uMPerLon: { value: number };
  uMPerLat: { value: number };
}

function attachTileMaskCutout(material: THREE.Material, uniforms: TileMaskUniforms): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTileMask = uniforms.uTileMask;
    shader.uniforms.uMaskMin = uniforms.uMaskMin;
    shader.uniforms.uOriginLon = uniforms.uOriginLon;
    shader.uniforms.uOriginLat = uniforms.uOriginLat;
    shader.uniforms.uMPerLon = uniforms.uMPerLon;
    shader.uniforms.uMPerLat = uniforms.uMPerLat;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vCutoutWorldXZ;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 cutoutWPos = modelMatrix * vec4(transformed, 1.0);
vCutoutWorldXZ = cutoutWPos.xz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uTileMask;
uniform vec2 uMaskMin;
uniform float uOriginLon;
uniform float uOriginLat;
uniform float uMPerLon;
uniform float uMPerLat;
varying vec2 vCutoutWorldXZ;`,
      )
      .replace(
        'void main() {',
        `void main() {
  float cLon = uOriginLon + vCutoutWorldXZ.x / uMPerLon;
  float cLat = clamp(uOriginLat - vCutoutWorldXZ.y / uMPerLat, -80.0, 80.0);
  float cTx = floor(((cLon + 180.0) / 360.0) * 2048.0);
  float cLatRad = cLat * 0.017453292519943295;
  float cTy = floor((1.0 - log(tan(cLatRad) + 1.0 / cos(cLatRad)) / 3.141592653589793) * 1024.0);
  vec2 cUv = (vec2(cTx, cTy) - uMaskMin + vec2(0.5)) / ${MASK_SIZE.toFixed(1)};
  if (cUv.x >= 0.0 && cUv.x <= 1.0 && cUv.y >= 0.0 && cUv.y <= 1.0) {
    if (texture2D(uTileMask, cUv).r > 0.5) discard;
  }`,
      );
  };
  material.customProgramCacheKey = () => 'cz-tile-mask-cutout-v1';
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

    const y0 = terrain.sampleBaseHeight(x0, z0) + yOffsetM;
    const y1 = terrain.sampleBaseHeight(x1, z1) + yOffsetM;
    const y2 = terrain.sampleBaseHeight(x2, z2) + yOffsetM;

    const crossY = (x1 - x0) * (z2 - z0) - (z1 - z0) * (x2 - x0);
    if (crossY < 0) {
      outPositions.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
    } else {
      outPositions.push(x0, y0, z0, x2, y2, z2, x1, y1, z1);
    }
  }
}

function makeSimpleMesh(positions: number[], mat: THREE.Material): THREE.Mesh | null {
  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return new THREE.Mesh(geom, mat);
}

/**
 * Nationwide 1 km base terrain + lightweight overview horizon layer.
 * Uses a 64x64 GPU tile mask to cleanly cut out any z=11 tile that has streamed
 * its high-res (~49 m DEM / ~195 m mesh) terrain & vector layers — guaranteeing
 * zero overdraw, zero z-fighting, and deep river valleys never occluded by the 1 km mesh.
 */
export class BaseTerrainWorld {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainQuery;
  private readonly maskBytes: Uint8Array;
  private readonly maskTex: THREE.DataTexture;
  private readonly maskUniforms: TileMaskUniforms;

  constructor(terrain: TerrainQuery) {
    this.terrain = terrain;

    this.maskBytes = new Uint8Array(MASK_SIZE * MASK_SIZE * 4);
    this.maskTex = new THREE.DataTexture(this.maskBytes, MASK_SIZE, MASK_SIZE, THREE.RGBAFormat);
    this.maskTex.minFilter = THREE.NearestFilter;
    this.maskTex.magFilter = THREE.NearestFilter;
    this.maskTex.generateMipmaps = false;
    this.maskTex.flipY = false;
    this.maskTex.needsUpdate = true;

    const mPerLon = 111320 * Math.cos((terrain.meta.originLat * Math.PI) / 180);
    this.maskUniforms = {
      uTileMask: { value: this.maskTex },
      uMaskMin: { value: new THREE.Vector2(MASK_TX_MIN, MASK_TY_MIN) },
      uOriginLon: { value: terrain.meta.originLon },
      uOriginLat: { value: terrain.meta.originLat },
      uMPerLon: { value: mPerLon },
      uMPerLat: { value: 111320 },
    };

    this.group.add(this.buildBaseMesh());
  }

  /** Toggle cutout for a z=11 tile once its high-res terrain & vector layers are ready/evicted */
  setDetailTileLoaded(tx: number, ty: number, loaded: boolean): void {
    const mx = tx - MASK_TX_MIN;
    const my = ty - MASK_TY_MIN;
    if (mx < 0 || mx >= MASK_SIZE || my < 0 || my >= MASK_SIZE) return;
    const idx = (my * MASK_SIZE + mx) * 4;
    const val = loaded ? 255 : 0;
    if (this.maskBytes[idx] === val) return;
    this.maskBytes[idx] = val;
    this.maskBytes[idx + 3] = 255;
    this.maskTex.needsUpdate = true;
  }

  private buildBaseMesh(): THREE.Mesh {
    const { halfSizeX, halfSizeZ, gridX, gridZ, stepX, stepZ } = this.terrain.meta;
    const vertCount = gridX * gridZ;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);

    for (let iz = 0; iz < gridZ; iz++) {
      const z = -halfSizeZ + iz * stepZ;
      for (let ix = 0; ix < gridX; ix++) {
        const x = -halfSizeX + ix * stepX;
        const idx = iz * gridX + ix;
        const h = this.terrain.heights[idx];

        positions[idx * 3] = x;
        positions[idx * 3 + 1] = h;
        positions[idx * 3 + 2] = z;

        const hL = this.terrain.heights[iz * gridX + Math.max(0, ix - 1)];
        const hR = this.terrain.heights[iz * gridX + Math.min(gridX - 1, ix + 1)];
        const hU = this.terrain.heights[Math.max(0, iz - 1) * gridX + ix];
        const hD = this.terrain.heights[Math.min(gridZ - 1, iz + 1) * gridX + ix];
        const slope = Math.hypot((hR - hL) / (2 * stepX), (hD - hU) / (2 * stepZ));

        computeTerrainVertexColor(h, slope, x, z, colors, idx * 3);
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
    attachTileMaskCutout(mat, this.maskUniforms);

    return new THREE.Mesh(geom, mat);
  }

  /**
   * Append ultra-light nationwide overview geometry (major cities, lakes, main rivers & motorways)
   * visible on the distant horizon (35–140 km) and as instant offline fallback.
   * Automatically cut out wherever high-res z=11 streamed tiles are loaded.
   */
  appendOverview(overview: OverviewData): void {
    const urbanMat = new THREE.MeshLambertMaterial({
      color: '#b39580',
      flatShading: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const waterMat = new THREE.MeshPhongMaterial({
      color: '#2e74ad',
      flatShading: true,
      shininess: 36,
      specular: new THREE.Color('#75a8cc'),
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const riverMat = new THREE.MeshPhongMaterial({
      color: '#347ab3',
      flatShading: true,
      shininess: 30,
      specular: new THREE.Color('#75a8cc'),
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const hwyMat = new THREE.MeshLambertMaterial({
      color: '#4a515b',
      flatShading: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    attachTileMaskCutout(urbanMat, this.maskUniforms);
    attachTileMaskCutout(waterMat, this.maskUniforms);
    attachTileMaskCutout(riverMat, this.maskUniforms);
    attachTileMaskCutout(hwyMat, this.maskUniforms);

    const urbanPos: number[] = [];
    for (const poly of overview.urban) appendTriangulatedPolygon(poly, this.terrain, 0.35, urbanPos);
    const urbanMesh = makeSimpleMesh(urbanPos, urbanMat);
    if (urbanMesh) this.group.add(urbanMesh);

    const waterPos: number[] = [];
    for (const poly of overview.water) appendTriangulatedPolygon(poly, this.terrain, 0.45, waterPos);
    const waterMesh = makeSimpleMesh(waterPos, waterMat);
    if (waterMesh) this.group.add(waterMesh);

    const riverPos: number[] = [];
    for (const ww of overview.waterways) {
      appendSmoothRibbon(ww, 18, (x, z) => this.terrain.sampleBaseHeight(x, z) + 0.44, riverPos, 0, 24, 500);
    }
    const riverMesh = makeSimpleMesh(riverPos, riverMat);
    if (riverMesh) this.group.add(riverMesh);

    const hwyPos: number[] = [];
    for (const rd of overview.roads) {
      appendSmoothRibbon(rd.p, 15, (x, z) => this.terrain.sampleBaseHeight(x, z) + 0.8, hwyPos, 0, 24, 500);
    }
    const hwyMesh = makeSimpleMesh(hwyPos, hwyMat);
    if (hwyMesh) this.group.add(hwyMesh);
  }
}
