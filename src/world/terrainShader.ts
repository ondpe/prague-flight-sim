import * as THREE from 'three';

export type SeasonId = 'spring' | 'summer' | 'autumn' | 'winter';

export interface SeasonPalette {
  id: SeasonId;
  label: string;
  valley: string;
  fieldA: string;
  fieldB: string;
  upland: string;
  mountain: string;
  forestA: string;
  forestB: string;
  urban: string;
  industrial: string;
  slopeRock: string;
  cliffRock: string;
  water: string;
  snow: string;
  snowLineM: number;
  hemiGround: string;
}

export const SEASON_PALETTES: Record<SeasonId, SeasonPalette> = {
  spring: {
    id: 'spring',
    label: 'Jaro',
    valley: '#78a854',
    fieldA: '#94ba62',
    fieldB: '#c8c45e', // bright spring rapeseed & fresh meadows
    upland: '#6f9650',
    mountain: '#5e7a4e',
    forestA: '#3e6e39',
    forestB: '#538243',
    urban: '#b99d88',
    industrial: '#9da2ab',
    slopeRock: '#7e7d6c',
    cliffRock: '#6b685f',
    water: '#2c76b5',
    snow: '#edf2f8',
    snowLineM: 1280,
    hemiGround: '#5f774c',
  },
  summer: {
    id: 'summer',
    label: 'Léto',
    valley: '#6b944f',
    fieldA: '#8ba159',
    fieldB: '#b9a864', // warm golden summer grain & sunlit pastures
    upland: '#698349',
    mountain: '#596e47',
    forestA: '#335933',
    forestB: '#44683b',
    urban: '#b79882',
    industrial: '#9a9fa8',
    slopeRock: '#7c7866',
    cliffRock: '#6a665c',
    water: '#296fa8',
    snow: '#edf2f8',
    snowLineM: 1850,
    hemiGround: '#5a6b48',
  },
  autumn: {
    id: 'autumn',
    label: 'Podzim',
    valley: '#7d8a4b',
    fieldA: '#9e8d52',
    fieldB: '#8e6f49', // harvested ochre & warm brown fields
    upland: '#786e46',
    mountain: '#625d49',
    forestA: '#8f552e', // russet & amber deciduous canopy
    forestB: '#405734', // mixed Czech spruce conifers
    urban: '#ae8f7a',
    industrial: '#94979f',
    slopeRock: '#7a7263',
    cliffRock: '#656058',
    water: '#2b618c',
    snow: '#eaeff5',
    snowLineM: 1320,
    hemiGround: '#6b5e46',
  },
  winter: {
    id: 'winter',
    label: 'Zima',
    valley: '#6b7556', // dormant winter grass & muted lowlands (snow driven by climate snowline)
    fieldA: '#7d7a5d', // fallow winter fields
    fieldB: '#6e634c', // damp dark winter soil
    upland: '#666b54',
    mountain: '#5b6156',
    forestA: '#294036', // dark winter pine/spruce
    forestB: '#3f5043', // bare deciduous & mixed winter ridges
    urban: '#a6aeb8',
    industrial: '#959ca6',
    slopeRock: '#6f737a',
    cliffRock: '#595e66',
    water: '#224c73',
    snow: '#e7eef6',
    snowLineM: 460,
    hemiGround: '#6c7782',
  },
};

export interface TerrainSeasonUniforms {
  uValleyCol: { value: THREE.Color };
  uFieldACol: { value: THREE.Color };
  uFieldBCol: { value: THREE.Color };
  uUplandCol: { value: THREE.Color };
  uMountainCol: { value: THREE.Color };
  uForestACol: { value: THREE.Color };
  uForestBCol: { value: THREE.Color };
  uUrbanCol: { value: THREE.Color };
  uIndCol: { value: THREE.Color };
  uSlopeRockCol: { value: THREE.Color };
  uCliffRockCol: { value: THREE.Color };
  uWaterCol: { value: THREE.Color };
  uSnowCol: { value: THREE.Color };
  uSnowLineM: { value: number };
  /** One-hot weights: (spring, summer, autumn, winter) for per-climate seasonal blending */
  uSeasonWeights: { value: THREE.Vector4 };
  /** World origin in degrees: (originLon, originLat) */
  uGeoOrigin: { value: THREE.Vector2 };
  /** Meters per degree at origin: (mPerLon, mPerLat) */
  uGeoScale: { value: THREE.Vector2 };
}

function seasonWeightsVec(season: SeasonId): THREE.Vector4 {
  return new THREE.Vector4(
    season === 'spring' ? 1 : 0,
    season === 'summer' ? 1 : 0,
    season === 'autumn' ? 1 : 0,
    season === 'winter' ? 1 : 0,
  );
}

export function createTerrainSeasonUniforms(
  initial: SeasonId = 'summer',
  geoOrigin: { originLon: number; originLat: number } = { originLon: 14.42076, originLat: 50.08804 },
): TerrainSeasonUniforms {
  const p = SEASON_PALETTES[initial];
  const mPerLon = 111320 * Math.cos((geoOrigin.originLat * Math.PI) / 180);
  return {
    uValleyCol: { value: new THREE.Color(p.valley) },
    uFieldACol: { value: new THREE.Color(p.fieldA) },
    uFieldBCol: { value: new THREE.Color(p.fieldB) },
    uUplandCol: { value: new THREE.Color(p.upland) },
    uMountainCol: { value: new THREE.Color(p.mountain) },
    uForestACol: { value: new THREE.Color(p.forestA) },
    uForestBCol: { value: new THREE.Color(p.forestB) },
    uUrbanCol: { value: new THREE.Color(p.urban) },
    uIndCol: { value: new THREE.Color(p.industrial) },
    uSlopeRockCol: { value: new THREE.Color(p.slopeRock) },
    uCliffRockCol: { value: new THREE.Color(p.cliffRock) },
    uWaterCol: { value: new THREE.Color(p.water) },
    uSnowCol: { value: new THREE.Color(p.snow) },
    uSnowLineM: { value: p.snowLineM },
    uSeasonWeights: { value: seasonWeightsVec(initial) },
    uGeoOrigin: { value: new THREE.Vector2(geoOrigin.originLon, geoOrigin.originLat) },
    uGeoScale: { value: new THREE.Vector2(mPerLon, 111320) },
  };
}

export function applyTerrainSeason(uniforms: TerrainSeasonUniforms, season: SeasonId): SeasonPalette {
  const p = SEASON_PALETTES[season];
  uniforms.uValleyCol.value.set(p.valley);
  uniforms.uFieldACol.value.set(p.fieldA);
  uniforms.uFieldBCol.value.set(p.fieldB);
  uniforms.uUplandCol.value.set(p.upland);
  uniforms.uMountainCol.value.set(p.mountain);
  uniforms.uForestACol.value.set(p.forestA);
  uniforms.uForestBCol.value.set(p.forestB);
  uniforms.uUrbanCol.value.set(p.urban);
  uniforms.uIndCol.value.set(p.industrial);
  uniforms.uSlopeRockCol.value.set(p.slopeRock);
  uniforms.uCliffRockCol.value.set(p.cliffRock);
  uniforms.uWaterCol.value.set(p.water);
  uniforms.uSnowCol.value.set(p.snow);
  uniforms.uSnowLineM.value = p.snowLineM;
  uniforms.uSeasonWeights.value.set(
    season === 'spring' ? 1 : 0,
    season === 'summer' ? 1 : 0,
    season === 'autumn' ? 1 : 0,
    season === 'winter' ? 1 : 0,
  );
  return p;
}

const SHARED_TERRAIN_GLSL_HELPERS = /* glsl */ `
float tHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float tNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = tHash21(i);
  float b = tHash21(i + vec2(1.0, 0.0));
  float c = tHash21(i + vec2(0.0, 1.0));
  float d = tHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float tFbm(vec2 p) {
  float v = 0.0;
  v += 0.62 * tNoise(p);
  v += 0.28 * tNoise(p * 2.13 + vec2(17.1, 31.4));
  v += 0.10 * tNoise(p * 4.47 + vec2(5.3, 11.7));
  return v;
}

// Abstract Transport-Fever-style smooth agricultural field patchwork (no hard edges, zero textures)
float tFieldPatch(vec2 xz) {
  // Gently rotated coordinate frame so fields look organic rather than axis-aligned
  vec2 rot = vec2(xz.x * 0.88 - xz.y * 0.47, xz.x * 0.47 + xz.y * 0.88);
  vec2 cell = floor(rot / 380.0);
  vec2 f = fract(rot / 380.0);
  // Smooth blend across cell borders so it stays painterly & heatmap-like
  vec2 s = smoothstep(0.06, 0.22, f) * (1.0 - smoothstep(0.78, 0.94, f));
  float h00 = tHash21(cell);
  float h10 = tHash21(cell + vec2(1.0, 0.0));
  float h01 = tHash21(cell + vec2(0.0, 1.0));
  float h11 = tHash21(cell + vec2(1.0, 1.0));
  float soft = mix(mix(h00, h10, smoothstep(0.0, 1.0, f.x)), mix(h01, h11, smoothstep(0.0, 1.0, f.x)), smoothstep(0.0, 1.0, f.y));
  return mix(soft, h00, s.x * s.y * 0.55);
}
`;

export interface TileMaskCutoutConfig {
  uTileMask: { value: THREE.DataTexture };
  uMaskMin: { value: THREE.Vector2 };
  uOriginLon: { value: number };
  uOriginLat: { value: number };
  uMPerLon: { value: number };
  uMPerLat: { value: number };
  maskSize: number;
}

/**
 * Create a smooth, painterly heatmap-style terrain material (MeshPhongMaterial, flatShading: false).
 * - If `splatTex` is provided (streamed z=12 tiles), samples R=forest, G=urban, B=industrial, A=water
 *   directly on the smooth terrain surface with zero floating polygons or z-fighting.
 * - If `cutout` is provided (1 km distant base horizon), discards pixels covered by loaded z=12 tiles.
 * - Shares `seasonUniforms` so switching Jaro/Léto/Podzim/Zima updates the entire Czech Republic instantly!
 */
export function createSmoothTerrainMaterial(
  seasonUniforms: TerrainSeasonUniforms,
  options: {
    splatTex?: THREE.DataTexture;
    cutout?: TileMaskCutoutConfig;
    seaWater?: boolean;
  } = {},
): THREE.MeshPhongMaterial {
  const hasSplat = Boolean(options.splatTex);
  const hasCutout = Boolean(options.cutout);
  const hasSeaWater = Boolean(options.seaWater) && !hasSplat;

  const mat = new THREE.MeshPhongMaterial({
    color: '#ffffff',
    specular: new THREE.Color('#8ec2e6'),
    shininess: 38,
    flatShading: false,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uValleyCol = seasonUniforms.uValleyCol;
    shader.uniforms.uFieldACol = seasonUniforms.uFieldACol;
    shader.uniforms.uFieldBCol = seasonUniforms.uFieldBCol;
    shader.uniforms.uUplandCol = seasonUniforms.uUplandCol;
    shader.uniforms.uMountainCol = seasonUniforms.uMountainCol;
    shader.uniforms.uForestACol = seasonUniforms.uForestACol;
    shader.uniforms.uForestBCol = seasonUniforms.uForestBCol;
    shader.uniforms.uUrbanCol = seasonUniforms.uUrbanCol;
    shader.uniforms.uIndCol = seasonUniforms.uIndCol;
    shader.uniforms.uSlopeRockCol = seasonUniforms.uSlopeRockCol;
    shader.uniforms.uCliffRockCol = seasonUniforms.uCliffRockCol;
    shader.uniforms.uWaterCol = seasonUniforms.uWaterCol;
    shader.uniforms.uSnowCol = seasonUniforms.uSnowCol;
    shader.uniforms.uSnowLineM = seasonUniforms.uSnowLineM;
    shader.uniforms.uSeasonWeights = seasonUniforms.uSeasonWeights;
    shader.uniforms.uGeoOrigin = seasonUniforms.uGeoOrigin;
    shader.uniforms.uGeoScale = seasonUniforms.uGeoScale;

    if (options.splatTex) {
      shader.uniforms.uSplatMap = { value: options.splatTex };
    }
    if (options.cutout) {
      shader.uniforms.uTileMask = options.cutout.uTileMask;
      shader.uniforms.uMaskMin = options.cutout.uMaskMin;
      shader.uniforms.uOriginLon = options.cutout.uOriginLon;
      shader.uniforms.uOriginLat = options.cutout.uOriginLat;
      shader.uniforms.uMPerLon = options.cutout.uMPerLon;
      shader.uniforms.uMPerLat = options.cutout.uMPerLat;
    }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
${hasSplat ? 'varying vec2 vTerrainUv;' : ''}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 tWorldPos = modelMatrix * vec4(transformed, 1.0);
vTerrainWorldPos = tWorldPos.xyz;
vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
${hasSplat ? 'vTerrainUv = uv;' : ''}`,
      );

    const cutoutUniformDecl = hasCutout
      ? `
uniform sampler2D uTileMask;
uniform vec2 uMaskMin;
uniform float uOriginLon;
uniform float uOriginLat;
uniform float uMPerLon;
uniform float uMPerLat;
`
      : '';

    const cutoutMainCode = hasCutout
      ? `
  float cLon = uOriginLon + vTerrainWorldPos.x / uMPerLon;
  float cLat = clamp(uOriginLat - vTerrainWorldPos.z / uMPerLat, -80.0, 80.0);
  float cTxF = ((cLon + 180.0) / 360.0) * 4096.0;
  float cLatRad = cLat * 0.017453292519943295;
  float cTyF = (1.0 - log(tan(cLatRad) + 1.0 / cos(cLatRad)) / 3.141592653589793) * 2048.0;
  float cM = 0.035;
  float cInv = 1.0 / ${options.cutout!.maskSize.toFixed(1)};
  vec2 cUv0 = (floor(vec2(cTxF - cM, cTyF - cM)) - uMaskMin + vec2(0.5)) * cInv;
  vec2 cUv1 = (floor(vec2(cTxF + cM, cTyF - cM)) - uMaskMin + vec2(0.5)) * cInv;
  vec2 cUv2 = (floor(vec2(cTxF - cM, cTyF + cM)) - uMaskMin + vec2(0.5)) * cInv;
  vec2 cUv3 = (floor(vec2(cTxF + cM, cTyF + cM)) - uMaskMin + vec2(0.5)) * cInv;
  if (
    cUv0.x >= 0.0 && cUv1.x <= 1.0 && cUv0.y >= 0.0 && cUv2.y <= 1.0 &&
    texture2D(uTileMask, cUv0).r > 0.5 &&
    texture2D(uTileMask, cUv1).r > 0.5 &&
    texture2D(uTileMask, cUv2).r > 0.5 &&
    texture2D(uTileMask, cUv3).r > 0.5
  ) {
    discard;
  }
`
      : '';

    const splatSampleCode = hasSplat
      ? `
  vec4 tSplat = texture2D(uSplatMap, vTerrainUv);
  float tForestW = smoothstep(0.08, 0.72, tSplat.r);
  float tUrbanW = smoothstep(0.10, 0.70, tSplat.g);
  float tIndW = smoothstep(0.10, 0.70, tSplat.b);
  float tWaterW = smoothstep(0.18, 0.62, tSplat.a);
`
      : `
  float tForestW = 0.0;
  float tUrbanW = 0.0;
  float tIndW = 0.0;
  float tWaterW = ${hasSeaWater ? '1.0 - smoothstep(0.15, 1.8, vTerrainWorldPos.y)' : '0.0'};
`;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uValleyCol;
uniform vec3 uFieldACol;
uniform vec3 uFieldBCol;
uniform vec3 uUplandCol;
uniform vec3 uMountainCol;
uniform vec3 uForestACol;
uniform vec3 uForestBCol;
uniform vec3 uUrbanCol;
uniform vec3 uIndCol;
uniform vec3 uSlopeRockCol;
uniform vec3 uCliffRockCol;
uniform vec3 uWaterCol;
uniform vec3 uSnowCol;
uniform float uSnowLineM;
uniform vec4 uSeasonWeights;
uniform vec2 uGeoOrigin;
uniform vec2 uGeoScale;
${hasSplat ? 'uniform sampler2D uSplatMap;\nvarying vec2 vTerrainUv;' : ''}
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
${cutoutUniformDecl}
vec3 tSrgb(float r, float g, float b) {
  return pow(vec3(r, g, b), vec3(2.2));
}
${SHARED_TERRAIN_GLSL_HELPERS}`,
      )
      .replace(
        'void main() {',
        `void main() {
${cutoutMainCode}
${splatSampleCode}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  float tElev = vTerrainWorldPos.y;
  float tElevT = clamp((tElev - 18.0) / 1280.0, 0.0, 1.0);
  float tSlope = 1.0 - clamp(normalize(vTerrainWorldNormal).y, 0.0, 1.0);
  float tMacroNoise = tFbm(vTerrainWorldPos.xz * 0.00055);
  float tDetailNoise = tNoise(vTerrainWorldPos.xz * 0.0024);
  float tPatch = tFieldPatch(vTerrainWorldPos.xz);

  // Geographic climate-zone coordinates (smooth & seamless across all tiles)
  float tLat = clamp(uGeoOrigin.y - vTerrainWorldPos.z / uGeoScale.y, 20.0, 78.0);
  float tLon = uGeoOrigin.x + vTerrainWorldPos.x / uGeoScale.x;
  float tClimateNoise = tFbm(vTerrainWorldPos.xz * 0.0000085 + vec2(4.2, 9.7)) - 0.5;
  float tLatEff = tLat + tClimateNoise * 1.6;
  float tLonEff = tLon + tClimateNoise * 2.2;

  float sSpr = uSeasonWeights.x;
  float sSum = uSeasonWeights.y;
  float sAut = uSeasonWeights.z;
  float sWin = uSeasonWeights.w;

  // Climate zone weights across Europe
  // 1. Mediterranean & semi-arid South (Italy, Spain, S. France, Dalmatia, Greece)
  float wMed = smoothstep(45.4, 39.2, tLatEff);
  float wAridSouth = smoothstep(42.8, 37.8, tLatEff) * max(smoothstep(3.5, -3.0, tLonEff), smoothstep(11.5, 16.5, tLonEff));
  // 2. Atlantic / Oceanic Maritime West (UK, Ireland, Benelux, Normandy)
  float wOceanic = smoothstep(8.2, 1.2, tLonEff) * smoothstep(45.5, 50.2, tLatEff) * smoothstep(64.0, 56.0, tLatEff);
  // 3. Boreal / Subarctic North & Scottish Highlands (N. Scotland, Scandinavia)
  float wNorth = smoothstep(54.8, 61.8, tLatEff);
  // 4. Continental-Steppe East/Southeast (Pannonian basin, Slovakia, E. Europe)
  float wSteppe = smoothstep(15.5, 22.5, tLonEff) * smoothstep(43.5, 46.8, tLatEff) * smoothstep(53.0, 48.5, tLatEff);

  // Start from Central European temperate seasonal palette
  vec3 lValley = uValleyCol;
  vec3 lFieldA = uFieldACol;
  vec3 lFieldB = uFieldBCol;
  vec3 lUpland = uUplandCol;
  vec3 lMountain = uMountainCol;
  vec3 lForestA = uForestACol;
  vec3 lForestB = uForestBCol;
  vec3 lUrban = uUrbanCol;
  vec3 lSlopeRock = uSlopeRockCol;
  vec3 lCliffRock = uCliffRockCol;
  vec3 lWater = uWaterCol;

  // Apply Mediterranean climate (dry golden/ochre summer, lush wildflower spring, mild GREEN winter)
  if (wMed > 0.005) {
    vec3 medValley =
      tSrgb(0.48, 0.65, 0.31) * sSpr +
      tSrgb(0.60, 0.59, 0.32) * sSum +
      tSrgb(0.60, 0.56, 0.32) * sAut +
      tSrgb(0.42, 0.56, 0.30) * sWin;
    vec3 medFieldA =
      tSrgb(0.64, 0.72, 0.36) * sSpr +
      tSrgb(0.79, 0.70, 0.40) * sSum +
      tSrgb(0.72, 0.61, 0.35) * sAut +
      tSrgb(0.49, 0.61, 0.34) * sWin;
    vec3 medFieldB =
      tSrgb(0.81, 0.72, 0.36) * sSpr +
      tSrgb(0.71, 0.55, 0.35) * sSum +
      tSrgb(0.64, 0.47, 0.30) * sAut +
      tSrgb(0.59, 0.59, 0.35) * sWin;
    vec3 medUpland =
      tSrgb(0.49, 0.59, 0.31) * sSpr +
      tSrgb(0.61, 0.54, 0.35) * sSum +
      tSrgb(0.56, 0.48, 0.32) * sAut +
      tSrgb(0.42, 0.51, 0.30) * sWin;
    vec3 medMountain =
      tSrgb(0.47, 0.52, 0.34) * sSpr +
      tSrgb(0.55, 0.49, 0.37) * sSum +
      tSrgb(0.52, 0.46, 0.35) * sAut +
      tSrgb(0.42, 0.46, 0.32) * sWin;
    vec3 medForestA =
      tSrgb(0.27, 0.43, 0.23) * sSpr +
      tSrgb(0.28, 0.37, 0.22) * sSum +
      tSrgb(0.32, 0.39, 0.23) * sAut +
      tSrgb(0.24, 0.36, 0.22) * sWin;
    vec3 medForestB =
      tSrgb(0.36, 0.49, 0.28) * sSpr +
      tSrgb(0.39, 0.44, 0.27) * sSum +
      tSrgb(0.42, 0.40, 0.23) * sAut +
      tSrgb(0.31, 0.42, 0.26) * sWin;

    lValley = mix(lValley, medValley, wMed);
    lFieldA = mix(lFieldA, medFieldA, wMed);
    lFieldB = mix(lFieldB, medFieldB, wMed);
    lUpland = mix(lUpland, medUpland, wMed);
    lMountain = mix(lMountain, medMountain, wMed);
    lForestA = mix(lForestA, medForestA, wMed);
    lForestB = mix(lForestB, medForestB, wMed);
    lUrban = mix(lUrban, tSrgb(0.78, 0.60, 0.48), wMed * 0.65);
    lSlopeRock = mix(lSlopeRock, tSrgb(0.70, 0.64, 0.54), wMed * 0.65);
    lCliffRock = mix(lCliffRock, tSrgb(0.59, 0.54, 0.47), wMed * 0.65);
    lWater = mix(lWater, tSrgb(0.12, 0.49, 0.76), wMed * 0.65);

    if (wAridSouth > 0.005) {
      float drySeason = sSum + sAut * 0.7 + sSpr * 0.25;
      lFieldA = mix(lFieldA, tSrgb(0.82, 0.71, 0.44), wAridSouth * drySeason * 0.6);
      lFieldB = mix(lFieldB, tSrgb(0.71, 0.54, 0.35), wAridSouth * drySeason * 0.65);
      lUpland = mix(lUpland, tSrgb(0.67, 0.56, 0.38), wAridSouth * drySeason * 0.55);
    }
  }

  // Apply Atlantic / Oceanic climate (lush emerald green spring-autumn, mild damp green-brown winter)
  if (wOceanic > 0.005) {
    vec3 ocValley =
      tSrgb(0.37, 0.66, 0.30) * sSpr +
      tSrgb(0.34, 0.57, 0.28) * sSum +
      tSrgb(0.40, 0.53, 0.29) * sAut +
      tSrgb(0.33, 0.45, 0.29) * sWin;
    vec3 ocFieldA =
      tSrgb(0.47, 0.72, 0.35) * sSpr +
      tSrgb(0.42, 0.62, 0.31) * sSum +
      tSrgb(0.49, 0.56, 0.31) * sAut +
      tSrgb(0.40, 0.48, 0.32) * sWin;
    vec3 ocFieldB =
      tSrgb(0.62, 0.75, 0.36) * sSpr +
      tSrgb(0.56, 0.64, 0.35) * sSum +
      tSrgb(0.54, 0.47, 0.30) * sAut +
      tSrgb(0.45, 0.47, 0.33) * sWin;
    vec3 ocUpland =
      tSrgb(0.40, 0.58, 0.31) * sSpr +
      tSrgb(0.37, 0.51, 0.29) * sSum +
      tSrgb(0.47, 0.41, 0.28) * sAut +
      tSrgb(0.38, 0.42, 0.32) * sWin;
    vec3 ocMountain =
      tSrgb(0.38, 0.47, 0.32) * sSpr +
      tSrgb(0.39, 0.44, 0.31) * sSum +
      tSrgb(0.44, 0.37, 0.29) * sAut +
      tSrgb(0.41, 0.44, 0.36) * sWin;
    vec3 ocForestA =
      tSrgb(0.20, 0.42, 0.22) * sSpr +
      tSrgb(0.18, 0.35, 0.20) * sSum +
      tSrgb(0.35, 0.38, 0.21) * sAut +
      tSrgb(0.17, 0.29, 0.21) * sWin;
    vec3 ocForestB =
      tSrgb(0.29, 0.50, 0.26) * sSpr +
      tSrgb(0.24, 0.43, 0.24) * sSum +
      tSrgb(0.45, 0.35, 0.22) * sAut +
      tSrgb(0.24, 0.34, 0.25) * sWin;

    lValley = mix(lValley, ocValley, wOceanic * 0.85);
    lFieldA = mix(lFieldA, ocFieldA, wOceanic * 0.85);
    lFieldB = mix(lFieldB, ocFieldB, wOceanic * 0.85);
    lUpland = mix(lUpland, ocUpland, wOceanic * 0.85);
    lMountain = mix(lMountain, ocMountain, wOceanic * 0.85);
    lForestA = mix(lForestA, ocForestA, wOceanic * 0.8);
    lForestB = mix(lForestB, ocForestB, wOceanic * 0.8);
    lWater = mix(lWater, tSrgb(0.13, 0.35, 0.52), wOceanic * 0.55);
  }

  // Apply Boreal / Subarctic North & Highlands (deep taiga, olive-brown heather/tundra, golden-birch autumn, crisp winter)
  if (wNorth > 0.005) {
    vec3 nValley =
      tSrgb(0.42, 0.49, 0.29) * sSpr +
      tSrgb(0.35, 0.49, 0.28) * sSum +
      tSrgb(0.48, 0.49, 0.27) * sAut +
      tSrgb(0.34, 0.40, 0.28) * sWin;
    vec3 nFieldA =
      tSrgb(0.49, 0.54, 0.33) * sSpr +
      tSrgb(0.44, 0.55, 0.31) * sSum +
      tSrgb(0.62, 0.53, 0.28) * sAut +
      tSrgb(0.41, 0.43, 0.30) * sWin;
    vec3 nFieldB =
      tSrgb(0.59, 0.55, 0.35) * sSpr +
      tSrgb(0.55, 0.55, 0.33) * sSum +
      tSrgb(0.55, 0.38, 0.24) * sAut +
      tSrgb(0.38, 0.34, 0.26) * sWin;
    vec3 nUpland =
      tSrgb(0.46, 0.45, 0.32) * sSpr +
      tSrgb(0.41, 0.44, 0.29) * sSum +
      tSrgb(0.50, 0.36, 0.24) * sAut +
      tSrgb(0.36, 0.34, 0.27) * sWin;
    vec3 nMountain =
      tSrgb(0.43, 0.44, 0.37) * sSpr +
      tSrgb(0.39, 0.39, 0.33) * sSum +
      tSrgb(0.43, 0.36, 0.28) * sAut +
      tSrgb(0.35, 0.36, 0.34) * sWin;
    vec3 nForestA =
      tSrgb(0.16, 0.30, 0.21) * sSpr +
      tSrgb(0.15, 0.28, 0.20) * sSum +
      tSrgb(0.17, 0.28, 0.20) * sAut +
      tSrgb(0.13, 0.21, 0.20) * sWin;
    vec3 nForestB =
      tSrgb(0.24, 0.36, 0.24) * sSpr +
      tSrgb(0.20, 0.33, 0.23) * sSum +
      tSrgb(0.61, 0.46, 0.20) * sAut +
      tSrgb(0.21, 0.30, 0.29) * sWin;

    lValley = mix(lValley, nValley, wNorth * 0.85);
    lFieldA = mix(lFieldA, nFieldA, wNorth * 0.85);
    lFieldB = mix(lFieldB, nFieldB, wNorth * 0.85);
    lUpland = mix(lUpland, nUpland, wNorth * 0.85);
    lMountain = mix(lMountain, nMountain, wNorth * 0.85);
    lForestA = mix(lForestA, nForestA, wNorth * 0.85);
    lForestB = mix(lForestB, nForestB, wNorth * 0.85);
    lSlopeRock = mix(lSlopeRock, tSrgb(0.38, 0.41, 0.44), wNorth * 0.6);
    lCliffRock = mix(lCliffRock, tSrgb(0.31, 0.34, 0.38), wNorth * 0.6);
    lWater = mix(lWater, tSrgb(0.10, 0.27, 0.41), wNorth * 0.6);
  }

  // Apply Continental Steppe East/Southeast (more golden wheat & warm brown in summer/autumn)
  if (wSteppe > 0.005) {
    float steppeSeason = sSum + sAut * 0.85;
    lFieldA = mix(lFieldA, tSrgb(0.65, 0.63, 0.34), wSteppe * steppeSeason * 0.55);
    lFieldB = mix(lFieldB, tSrgb(0.75, 0.60, 0.34), wSteppe * steppeSeason * 0.65);
  }

  // 1. Base countryside heatmap: smooth elevation + abstract agricultural field patchwork
  vec3 tFieldCol = mix(lFieldA, lFieldB, smoothstep(0.24, 0.78, tPatch));
  vec3 tBaseCol = mix(lValley, tFieldCol, smoothstep(0.01, 0.14, tElevT));
  tBaseCol = mix(tBaseCol, lUpland, smoothstep(0.24, 0.60, tElevT));
  tBaseCol = mix(tBaseCol, lMountain, smoothstep(0.60, 0.94, tElevT));
  tBaseCol *= 0.94 + tMacroNoise * 0.12;

  // 2. Draped semantic landcover (forests, residential, industrial)
  vec3 tForestCol = mix(lForestA, lForestB, smoothstep(0.25, 0.75, tMacroNoise * 0.75 + tDetailNoise * 0.25));
  vec3 tLandCol = mix(tBaseCol, tForestCol, tForestW * 0.94);

  vec3 tTownCol = lUrban * (0.94 + tDetailNoise * 0.11);
  vec3 tIndustrialCol = uIndCol * (0.95 + tDetailNoise * 0.09);
  tLandCol = mix(tLandCol, tTownCol, tUrbanW * 0.90);
  tLandCol = mix(tLandCol, tIndustrialCol, tIndW * 0.92);

  // 3. Steep slopes & rocky cliffs
  float tRockW = smoothstep(0.035, 0.13, tSlope);
  float tCliffW = smoothstep(0.12, 0.26, tSlope);
  tLandCol = mix(tLandCol, lSlopeRock, tRockW * 0.72 * (1.0 - tUrbanW * 0.6));
  tLandCol = mix(tLandCol, lCliffRock, tCliffW * 0.75);

  // 4. European climate-aware seasonal snowline
  // - South of the Alps (~46°N divide): snowline jumps high into the peaks (1350-1500m Po/N.Italy, 2000-2800m S.Italy/Sicily/Spain)
  // - Atlantic/Gulf Stream West (England, Wales, Ireland, Benelux, W.France): snow-free mild winters (~1450-1600m)
  // - Scotland: maritime-moderated lowlands, winter snow only on high Highland summits (~850-1050m)
  // - Central Europe (Czechia, N.Alps, Poland): winter snowline ~380-650m (valleys crisp winter, hills & mountains snowy)
  // - Boreal Scandinavia (Norway, Sweden, Finland): winter snow down to sea level
  float wSouthAlps = smoothstep(46.6, 44.8, tLatEff);
  float wAtlanticMild = smoothstep(7.5, 1.5, tLonEff) * smoothstep(42.5, 48.0, tLatEff) * smoothstep(61.0, 54.5, tLatEff);
  float wScottishMar = smoothstep(2.0, -3.5, tLonEff) * smoothstep(54.5, 57.5, tLatEff) * smoothstep(61.5, 58.5, tLatEff);
  float wBorealSnow = smoothstep(55.0, 61.0, tLatEff) * smoothstep(3.5, 10.0, tLonEff);
  float wContEast = smoothstep(11.0, 21.0, tLonEff) * smoothstep(46.5, 49.5, tLatEff);

  float latSnowShift = (50.0 - tLatEff) * 75.0;
  float southAlpsBoost =
    wSouthAlps * (820.0 * sWin + 520.0 * (sSpr + sAut) + 420.0 * sSum) +
    wMed * (680.0 * sWin + 480.0 * (sSpr + sAut) + 480.0 * sSum);
  float maritimeBoost =
    wAtlanticMild * (1150.0 * sWin + 450.0 * (sSpr + sAut) + 400.0 * sSum) +
    wScottishMar * (720.0 * sWin + 250.0 * (sSpr + sAut));
  float coldDrop =
    wBorealSnow * (560.0 * sWin + 320.0 * (sSpr + sAut) + 220.0 * sSum) +
    wContEast * (140.0 * sWin + 80.0 * (sSpr + sAut));
  float localSnowLineM = max(-40.0, uSnowLineM + latSnowShift + southAlpsBoost + maritimeBoost - coldDrop);

  float tSnowNoise = (tMacroNoise - 0.5) * 90.0;
  float tSnowW = smoothstep(localSnowLineM - 70.0, localSnowLineM + 140.0, tElev + tSnowNoise);
  tSnowW *= (1.0 - smoothstep(0.11, 0.24, tSlope) * 0.82);
  // Forests stay dark conifer-green with subtle snow dusting on crowns in winter
  float tSnowStrength = mix(0.88, 0.28, tForestW) * mix(1.0, 0.45, max(tUrbanW, tIndW));
  tLandCol = mix(tLandCol, uSnowCol, tSnowW * tSnowStrength);

  // 5. Water bodies & rivers draped flush on the terrain surface
  vec3 tWaterFinal = lWater * (0.95 + tDetailNoise * 0.08);
  diffuseColor.rgb = mix(tLandCol, tWaterFinal, tWaterW);`,
      )
      .replace(
        '#include <specularmap_fragment>',
        `#include <specularmap_fragment>
  // Only water surfaces catch specular sun sheen; land stays velvet-matte
  specularStrength = smoothstep(0.28, 0.75, tWaterW) * 0.85;`,
      );
  };

  mat.customProgramCacheKey = () =>
    `cz-smooth-terrain-v4-${hasSplat ? 'splat' : 'base'}-${hasCutout ? 'cutout' : 'full'}-${hasSeaWater ? 'sea' : 'land'}`;

  return mat;
}
