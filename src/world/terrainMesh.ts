import * as THREE from 'three';
import type { BuildingMode } from './types';
import type { TerrainQuery } from '../physics/terrainQuery';

// z=12 tile mask covering all of Czechia (tx: 2184..2264, ty: 1362..1408) with generous border
const MASK_TX_MIN = 2168;
const MASK_TY_MIN = 1352;
const MASK_SIZE = 128;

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
 * Shared terrain vertex coloring used by BOTH the nationwide 1 km distant horizon mesh
 * and streamed high-res (~65 m / ~98 m) z=12 terrain tiles so boundaries blend seamlessly.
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
  float cTx = floor(((cLon + 180.0) / 360.0) * 4096.0);
  float cLatRad = cLat * 0.017453292519943295;
  float cTy = floor((1.0 - log(tan(cLatRad) + 1.0 / cos(cLatRad)) / 3.141592653589793) * 2048.0);
  vec2 cUv = (vec2(cTx, cTy) - uMaskMin + vec2(0.5)) / ${MASK_SIZE.toFixed(1)};
  if (cUv.x >= 0.0 && cUv.x <= 1.0 && cUv.y >= 0.0 && cUv.y <= 1.0) {
    if (texture2D(uTileMask, cUv).r > 0.5) discard;
  }`,
      );
  };
  material.customProgramCacheKey = () => 'cz-tile-mask-cutout-z12-v2';
}

/**
 * Pure nationwide 1 km distant horizon terrain fallback (no pregenerated Prague/city overlays).
 * Uses a 128x128 GPU tile mask to cleanly cut out every streamed z=12 tile (~24.5 m DEM / ~65 m mesh)
 * so all cities, towns, forests, water, roads, and railways are 100% live-streamed with zero overdraw.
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

  /** Toggle cutout for a z=12 tile once its high-res terrain & vector layers are ready/evicted */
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
      flatShading: false,
    });
    attachTileMaskCutout(mat, this.maskUniforms);

    return new THREE.Mesh(geom, mat);
  }
}
