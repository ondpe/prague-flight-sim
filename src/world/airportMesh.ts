import * as THREE from 'three';
import earcut from 'earcut';
import { DEG_TO_RAD, RAD_TO_DEG } from '../physics/atmosphere';
import { appendSmoothRibbon } from './ribbon';
import type { AirportBuildingData, AirportData, AirportGroundData, ApronData, TaxiwayData } from './types';

interface PapiUnit {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  group: THREE.Group;
  lights: THREE.Sprite[];
  materials: THREE.SpriteMaterial[];
  wasVisible: boolean;
}

const PAPI_THRESHOLDS_DEG = [3.5, 3.17, 2.83, 2.5];
const COLOR_WHITE = new THREE.Color('#fff9e6');
const COLOR_RED = new THREE.Color('#ff2b22');

interface WindsockUnit {
  x: number;
  z: number;
  yawPivot: THREE.Group;
  droopPivot: THREE.Group;
  phase: number;
}

interface AirportChunk {
  x: number;
  z: number;
  group: THREE.Group;
}

export interface AirportWorldHandle {
  group: THREE.Group;
  updatePapi(aircraftPos: THREE.Vector3): void;
  updateWindsocks(aircraftPos: THREE.Vector3, windFromDeg: number, windSpeedKt: number, timeSec: number): void;
  setNightFactor(nightFactor: number): void;
}

/**
 * Append a flat upward-facing rectangle in runway-local space into an airport-local position buffer.
 * Keeping vertices in airport-local space eliminates 32-bit float jitter across extended Europe (e.g. Edinburgh/Naples).
 */
function appendRunwayRect(
  out: number[],
  cx: number,
  y: number,
  cz: number,
  cosY: number,
  sinY: number,
  lx: number,
  lz: number,
  w: number,
  l: number,
): void {
  const hw = w * 0.5;
  const hl = l * 0.5;
  const x0 = lx - hw, z0 = lz - hl;
  const x1 = lx + hw, z1 = lz - hl;
  const x2 = lx + hw, z2 = lz + hl;
  const x3 = lx - hw, z3 = lz + hl;

  const wx0 = cx + x0 * cosY + z0 * sinY;
  const wz0 = cz - x0 * sinY + z0 * cosY;
  const wx1 = cx + x1 * cosY + z1 * sinY;
  const wz1 = cz - x1 * sinY + z1 * cosY;
  const wx2 = cx + x2 * cosY + z2 * sinY;
  const wz2 = cz - x2 * sinY + z2 * cosY;
  const wx3 = cx + x3 * cosY + z3 * sinY;
  const wz3 = cz - x3 * sinY + z3 * cosY;

  out.push(
    wx0, y, wz0, wx3, y, wz3, wx1, y, wz1,
    wx1, y, wz1, wx3, y, wz3, wx2, y, wz2,
  );
}

/**
 * Render crisp ICAO block-style runway designator character (0-9, L, C, R) directly into the marking buffer.
 * `endSign = +1` for runway end e0 (threshold at +halfL, pilot flying toward -Z),
 * `endSign = -1` for runway end e1 (threshold at -halfL, pilot flying toward +Z).
 */
function appendRunwayChar(
  out: number[],
  cx: number,
  y: number,
  cz: number,
  cosY: number,
  sinY: number,
  centerLx: number,
  centerLz: number,
  ch: string,
  charW: number,
  charH: number,
  stroke: number,
  endSign: 1 | -1,
): void {
  // Emit a sub-bar in pilot-readable coords: u in [-0.5..0.5] left->right, v in [-0.5..0.5] bottom->top
  const bar = (u: number, v: number, bw: number, bh: number) => {
    const lx = centerLx + endSign * u * charW;
    const lz = centerLz - endSign * v * charH;
    appendRunwayRect(out, cx, y, cz, cosY, sinY, lx, lz, bw, bh);
  };

  const wFull = charW;
  const hFull = charH;
  const hHalf = charH * 0.5 + stroke * 0.45;
  const s = stroke;
  const uL = -0.5 + (s * 0.5) / charW;
  const uR = 0.5 - (s * 0.5) / charW;
  const vT = 0.5 - (s * 0.5) / charH;
  const vB = -0.5 + (s * 0.5) / charH;

  switch (ch) {
    case '0':
      bar(0, vT, wFull, s);
      bar(0, vB, wFull, s);
      bar(uL, 0, s, hFull);
      bar(uR, 0, s, hFull);
      break;
    case '1':
      bar(0.08, 0, s * 1.15, hFull);
      bar(-0.16, vT - 0.06, charW * 0.42, s);
      bar(0, vB, charW * 0.68, s);
      break;
    case '2':
      bar(0, vT, wFull, s);
      bar(0, 0, wFull, s);
      bar(0, vB, wFull, s);
      bar(uR, 0.25, s, hHalf);
      bar(uL, -0.25, s, hHalf);
      break;
    case '3':
      bar(0, vT, wFull, s);
      bar(0, 0, wFull * 0.88, s);
      bar(0, vB, wFull, s);
      bar(uR, 0, s, hFull);
      break;
    case '4':
      bar(uL, 0.25, s, hHalf);
      bar(0, 0, wFull, s);
      bar(uR, 0, s, hFull);
      break;
    case '5':
      bar(0, vT, wFull, s);
      bar(0, 0, wFull, s);
      bar(0, vB, wFull, s);
      bar(uL, 0.25, s, hHalf);
      bar(uR, -0.25, s, hHalf);
      break;
    case '6':
      bar(0, vT, wFull, s);
      bar(0, 0, wFull, s);
      bar(0, vB, wFull, s);
      bar(uL, 0, s, hFull);
      bar(uR, -0.25, s, hHalf);
      break;
    case '7':
      bar(0, vT, wFull, s);
      bar(uR, 0, s, hFull);
      break;
    case '8':
      bar(0, vT, wFull, s);
      bar(0, 0, wFull, s);
      bar(0, vB, wFull, s);
      bar(uL, 0, s, hFull);
      bar(uR, 0, s, hFull);
      break;
    case '9':
      bar(0, vT, wFull, s);
      bar(0, 0, wFull, s);
      bar(0, vB, wFull, s);
      bar(uL, 0.25, s, hHalf);
      bar(uR, 0, s, hFull);
      break;
    case 'L':
      bar(uL, 0, s, hFull);
      bar(0, vB, wFull, s);
      break;
    case 'C':
      bar(0, vT, wFull, s);
      bar(0, vB, wFull, s);
      bar(uL, 0, s, hFull);
      break;
    case 'R':
      bar(0, vT, wFull, s);
      bar(0, 0.04, wFull, s);
      bar(uL, 0, s, hFull);
      bar(uR, 0.27, s, hHalf * 0.92);
      bar(0.18, -0.24, s * 1.15, hHalf * 0.96);
      break;
  }
}

/** Paint runway designator (e.g. "24", "06", "27L", "16R") right past the threshold piano keys */
function appendRunwayIdent(
  out: number[],
  cx: number,
  y: number,
  cz: number,
  cosY: number,
  sinY: number,
  halfL: number,
  rwyWidthM: number,
  ident: string,
  endSign: 1 | -1,
): void {
  const clean = ident.trim().toUpperCase();
  const match = /^(\d{1,2})([LCR])?$/.exec(clean);
  if (!match) return;
  const digits = match[1].padStart(2, '0');
  const suffix = match[2] ?? '';

  const charH = Math.min(14, Math.max(7.5, rwyWidthM * 0.32));
  const charW = charH * 0.44;
  const stroke = Math.max(0.85, charH * 0.13);
  const gap = charW * 0.34;

  const numDistFromThr = suffix ? 62 : 52;
  const numLz = endSign * (halfL - numDistFromThr);
  const halfSpacing = (charW + gap) * 0.5;

  appendRunwayChar(out, cx, y, cz, cosY, sinY, -endSign * halfSpacing, numLz, digits[0], charW, charH, stroke, endSign);
  appendRunwayChar(out, cx, y, cz, cosY, sinY, endSign * halfSpacing, numLz, digits[1], charW, charH, stroke, endSign);

  if (suffix) {
    const sufH = charH * 0.72;
    const sufW = sufH * 0.48;
    const sufLz = endSign * (halfL - 44);
    appendRunwayChar(out, cx, y, cz, cosY, sinY, 0, sufLz, suffix, sufW, sufH, stroke * 0.9, endSign);
  }
}

function makeMergedMesh(
  positions: number[],
  mat: THREE.Material,
  renderOrder: number,
): THREE.Mesh | null {
  if (positions.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  m.renderOrder = renderOrder;
  return m;
}

function makeInstancedSpheres(
  coords: number[],
  geom: THREE.BufferGeometry,
  mat: THREE.Material,
): THREE.InstancedMesh | null {
  const count = Math.floor(coords.length / 3);
  if (count === 0) return null;
  const mesh = new THREE.InstancedMesh(geom, mat, count);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    dummy.position.set(coords[i * 3], coords[i * 3 + 1], coords[i * 3 + 2]);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

const AIRPORT_LIGHT_VERT = /* glsl */ `
  uniform float uWorldSize;
  uniform float uMinPx;
  uniform float uMaxPx;
  uniform float uPixelRatio;
  uniform float uMaxRange;
  varying float vDistFade;

  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(1.0, -mvPos.z);
    gl_Position = projectionMatrix * mvPos;
    float dNorm = clamp(dist / uMaxRange, 0.0, 1.0);
    float px = (uWorldSize * uPixelRatio) / dist;
    gl_PointSize = clamp(px, uMinPx * uPixelRatio, uMaxPx * uPixelRatio) * (1.0 - 0.35 * dNorm);
    // Realistic progressive dimming with distance, dissolving smoothly to 0 at uMaxRange
    vDistFade = pow(1.0 - dNorm, 1.9);
  }
`;

const AIRPORT_LIGHT_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uScatter;
  varying float vDistFade;

  void main() {
    vec2 p = gl_PointCoord - vec2(0.5);
    float r2 = dot(p, p);
    if (r2 > 0.25) discard;
    float r = sqrt(r2) * 2.0;
    // Realistic lamp bulb core + gentle atmospheric glow fading smoothly "do ztracena"
    float core = exp(-r * r * 18.0);
    float scatter = exp(-r * r * 3.6) * uScatter * pow(max(0.0, 1.0 - r), 1.8);
    float intensity = (core * 0.90 + scatter) * uOpacity * vDistFade;
    if (intensity <= 0.004) discard;
    vec3 col = mix(uColor, vec3(1.0, 0.99, 0.96), core * 0.38);
    gl_FragColor = vec4(col * intensity, intensity);
  }
`;

function makePapiGlowTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      // Slightly wider horizontal reflector beam feel
      const r = Math.hypot(dx * 0.92, dy * 1.08);
      const idx = (y * size + x) * 4;
      if (r >= 1) {
        img.data[idx + 3] = 0;
        continue;
      }
      const core = Math.exp(-r * r * 15.0);
      const halo = Math.exp(-r * r * 3.4) * 0.36 * Math.pow(1 - r, 1.8);
      const a = Math.min(1, core * 0.96 + halo);
      img.data[idx] = 255;
      img.data[idx + 1] = 255;
      img.data[idx + 2] = 255;
      img.data[idx + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makeGroundSpillTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      const r = Math.hypot(dx, dy);
      const idx = (y * size + x) * 4;
      if (r >= 1) {
        img.data[idx + 3] = 0;
        continue;
      }
      // Pure soft Gaussian ground spill dissolving seamlessly into the dark pavement
      const a = Math.exp(-r * r * 4.5) * Math.pow(1 - r, 1.4);
      img.data[idx] = 255;
      img.data[idx + 1] = 242;
      img.data[idx + 2] = 208;
      img.data[idx + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makeAirportLightMat(
  hexColor: string,
  worldSize: number,
  minPx: number,
  maxPx: number,
  opacity: number,
  scatter = 0.24,
  maxRangeM = 14000,
): THREE.ShaderMaterial {
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  return new THREE.ShaderMaterial({
    vertexShader: AIRPORT_LIGHT_VERT,
    fragmentShader: AIRPORT_LIGHT_FRAG,
    uniforms: {
      uColor: { value: new THREE.Color(hexColor) },
      uWorldSize: { value: worldSize },
      uMinPx: { value: minPx },
      uMaxPx: { value: maxPx },
      uPixelRatio: { value: dpr },
      uMaxRange: { value: maxRangeM },
      uOpacity: { value: opacity },
      uScatter: { value: scatter },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

function makeSoftLightPoints(coords: number[], mat: THREE.ShaderMaterial): THREE.Points | null {
  const count = Math.floor(coords.length / 3);
  if (count === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
  geom.computeBoundingSphere();
  const pts = new THREE.Points(geom, mat);
  pts.frustumCulled = true;
  return pts;
}

/** Sample realistic blue edge lights, green centerline lights, and amber holding guard lights along a taxiway */
function sampleTaxiwayLights(
  pts: number[],
  widthM: number,
  elevY: number,
  originX: number,
  originZ: number,
  blueEdgeOut: number[],
  greenCenterOut: number[],
  amberGuardOut: number[],
): void {
  if (pts.length < 4) return;
  const edgeOff = widthM * 0.5 + 1.1;
  const edgeStep = 20;
  const centerStep = 12;
  let edgeAccum = edgeStep * 0.5;
  let centerAccum = centerStep * 0.5;

  const numPts = pts.length / 2;
  for (let i = 0; i < numPts - 1; i++) {
    const x0 = pts[i * 2] - originX;
    const z0 = pts[i * 2 + 1] - originZ;
    const x1 = pts[(i + 1) * 2] - originX;
    const z1 = pts[(i + 1) * 2 + 1] - originZ;
    const dx = x1 - x0;
    const dz = z1 - z0;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 2) continue;

    const ux = dx / segLen;
    const uz = dz / segLen;
    const rx = -uz;
    const rz = ux;

    // Blue low-profile edge lights on both outer sides
    let d = edgeAccum;
    while (d < segLen) {
      const px = x0 + ux * d;
      const pz = z0 + uz * d;
      blueEdgeOut.push(px + rx * edgeOff, elevY + 0.28, pz + rz * edgeOff);
      blueEdgeOut.push(px - rx * edgeOff, elevY + 0.28, pz - rz * edgeOff);
      d += edgeStep;
    }
    edgeAccum = d - segLen;

    // Green inset taxiway centerline lights (ICAO standard green)
    let dc = centerAccum;
    while (dc < segLen) {
      greenCenterOut.push(x0 + ux * dc, elevY + 0.24, z0 + uz * dc);
      dc += centerStep;
    }
    centerAccum = dc - segLen;

    // Amber runway-guard holding lights near taxiway ends (first/last segment)
    if (i === 0 && segLen > 12) {
      const gx = x0 + ux * 6;
      const gz = z0 + uz * 6;
      amberGuardOut.push(gx + rx * (edgeOff + 0.8), elevY + 0.24, gz + rz * (edgeOff + 0.8));
      amberGuardOut.push(gx - rx * (edgeOff + 0.8), elevY + 0.24, gz - rz * (edgeOff + 0.8));
    }
    if (i === numPts - 2 && segLen > 12) {
      const gx = x1 - ux * 6;
      const gz = z1 - uz * 6;
      amberGuardOut.push(gx + rx * (edgeOff + 0.8), elevY + 0.24, gz + rz * (edgeOff + 0.8));
      amberGuardOut.push(gx - rx * (edgeOff + 0.8), elevY + 0.24, gz - rz * (edgeOff + 0.8));
    }
  }
}

/**
 * Per-airport local-origin geometry builder:
 * - Every airport is built in local coordinates around (0, 0, 0) and positioned at (ap.x, 0, ap.z),
 *   so Three.js computes camera-relative transforms in 64-bit Float64 — eliminating float32 runway/line jitter
 *   even 1,500+ km from Prague (Edinburgh, London, Naples, Sicily).
 * - Distance-culled (>55 km) so only nearby airports issue GPU draw calls.
 * - Full ICAO runway markings (piano keys, painted designator numbers + L/C/R, aiming blocks, TDZ pairs)
 *   and realistic night taxiway lighting (blue edge, green centerline, amber guard lights).
 */
export function buildAirportsWorld(
  airports: AirportData[],
  groundData?: AirportGroundData,
): AirportWorldHandle {
  const group = new THREE.Group();
  const papiUnits: PapiUnit[] = [];
  const windsocks: WindsockUnit[] = [];
  const airportChunks: AirportChunk[] = [];

  // Map aprons, taxiways & real OSM terminal buildings to their nearest airport so they share its Float64 local origin
  const apronsByAp = new Map<number, ApronData[]>();
  const taxiwaysByAp = new Map<number, TaxiwayData[]>();
  const buildingsByAp = new Map<number, AirportBuildingData[]>();
  const icaoToIdx = new Map<string, number>();
  for (let i = 0; i < airports.length; i++) icaoToIdx.set(airports[i].icao, i);

  const findNearestAirportIdx = (wx: number, wz: number): number => {
    let bestIdx = 0;
    let bestSq = Infinity;
    for (let i = 0; i < airports.length; i++) {
      const dx = airports[i].x - wx;
      const dz = airports[i].z - wz;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestSq) {
        bestSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  if (groundData && airports.length > 0) {
    for (const apr of groundData.aprons) {
      if (apr.pts.length < 6) continue;
      const idx = icaoToIdx.get(apr.icao) ?? findNearestAirportIdx(apr.pts[0], apr.pts[1]);
      let list = apronsByAp.get(idx);
      if (!list) {
        list = [];
        apronsByAp.set(idx, list);
      }
      list.push(apr);
    }
    for (const tw of groundData.taxiways) {
      if (tw.pts.length < 4) continue;
      const idx = icaoToIdx.get(tw.icao) ?? findNearestAirportIdx(tw.pts[0], tw.pts[1]);
      let list = taxiwaysByAp.get(idx);
      if (!list) {
        list = [];
        taxiwaysByAp.set(idx, list);
      }
      list.push(tw);
    }
    if (groundData.buildings) {
      for (const b of groundData.buildings) {
        const idx = icaoToIdx.get(b.icao) ?? findNearestAirportIdx(b.x, b.z);
        let list = buildingsByAp.get(idx);
        if (!list) {
          list = [];
          buildingsByAp.set(idx, list);
        }
        list.push(b);
      }
    }
  }

  // Shared materials across all airport chunks
  const makePolyMat = (color: string, factor: number, basic = false) =>
    basic
      ? new THREE.MeshBasicMaterial({
          color,
          polygonOffset: true,
          polygonOffsetFactor: factor,
          polygonOffsetUnits: factor,
        })
      : new THREE.MeshLambertMaterial({
          color,
          flatShading: true,
          polygonOffset: true,
          polygonOffsetFactor: factor,
          polygonOffsetUnits: factor,
        });

  const apronMat = new THREE.MeshLambertMaterial({
    color: '#808791',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
  });
  const taxiMat = new THREE.MeshLambertMaterial({
    color: '#575e68',
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -7,
  });
  const taxiLineMat = new THREE.MeshLambertMaterial({
    color: '#d4a316',
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -7.5,
    polygonOffsetUnits: -7.5,
  });

  const matPaved = makePolyMat('#676e77', -8);
  const matPavedTdzOut = makePolyMat('#484e56', -9);
  const matPavedTdzCore = makePolyMat('#292d33', -10);
  const matGrass = makePolyMat('#8bb85c', -8);
  const matGrassEdge = makePolyMat('#638c40', -9);
  const matGrassMow = makePolyMat('#96c466', -9);
  const matGrassTdzOut = makePolyMat('#9a8c57', -10);
  const matGrassTdzCore = makePolyMat('#856e43', -11);
  const matMarking = makePolyMat('#edf1f5', -12, false);

  const alsStanchionGeom = new THREE.CylinderGeometry(0.08, 0.12, 1.3, 4);
  const poleGeom = new THREE.CylinderGeometry(0.16, 0.24, 9.5, 6);
  const poleMat = new THREE.MeshLambertMaterial({ color: '#e2e8f0', flatShading: true });
  const alsStanchionMat = new THREE.MeshLambertMaterial({ color: '#94a3b8', flatShading: true });

  // Realistic runway & approach lamps with distance-based attenuation & gentle atmospheric glow
  const rwyGreenMat = makeAirportLightMat('#18f56a', 1250, 2.8, 15.0, 0.90, 0.28, 14000);
  const rwyRedMat = makeAirportLightMat('#ff3b30', 1250, 2.8, 15.0, 0.88, 0.28, 14000);
  const rwyEdgeMat = makeAirportLightMat('#ffe4ad', 1180, 2.7, 14.5, 0.88, 0.28, 14500);
  const rwyCenterMat = makeAirportLightMat('#ffebd0', 980, 2.4, 12.5, 0.88, 0.26, 12500);
  const rwyTdzMat = makeAirportLightMat('#ffe2b0', 900, 2.2, 11.5, 0.86, 0.24, 11000);
  const alsWhiteMat = makeAirportLightMat('#fffdf5', 1480, 3.2, 17.5, 0.92, 0.32, 18000);
  const alsRedMat = makeAirportLightMat('#ff3326', 1320, 3.0, 16.0, 0.90, 0.30, 16500);

  // Night taxiway lighting materials (vivid blue edge, emerald green centerline, amber guard lights)
  const taxiBlueMat = makeAirportLightMat('#249eff', 940, 2.3, 11.5, 0.88, 0.26, 5000);
  const taxiGreenMat = makeAirportLightMat('#1aff6e', 920, 2.3, 11.2, 0.92, 0.26, 5500);
  const taxiAmberMat = makeAirportLightMat('#fbbf24', 960, 2.4, 12.0, 0.88, 0.28, 4800);
  const taxiLightMeshes: THREE.Object3D[] = [];
  const rwyLightMats = [rwyGreenMat, rwyRedMat, rwyEdgeMat, alsWhiteMat, alsRedMat];

  const apronGlowGeom = new THREE.PlaneGeometry(1, 1);
  apronGlowGeom.rotateX(-Math.PI / 2);
  const apronGlowMat = new THREE.MeshBasicMaterial({
    map: makeGroundSpillTexture(),
    color: '#fff4d6',
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8,
  });

  const papiBoxGeom = new THREE.BoxGeometry(1.45, 0.52, 0.72);
  const papiBoxMat = new THREE.MeshLambertMaterial({ color: '#d9a426', flatShading: true });
  const papiGlowTex = makePapiGlowTexture();

  // Shared architectural terminal & control tower geometries/materials for European airports
  const termBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const towerShaftGeo = new THREE.CylinderGeometry(3.8, 5.4, 1, 8);
  const towerCabGeo = new THREE.CylinderGeometry(8.2, 6.2, 6.2, 8);
  const towerRoofGeo = new THREE.CylinderGeometry(8.8, 8.8, 1.4, 8);
  const termBodyMat = new THREE.MeshLambertMaterial({ color: '#d5dce4', flatShading: true });
  const termGlassMat = new THREE.MeshLambertMaterial({ color: '#5f86a8', flatShading: true });
  const towerShaftMat = new THREE.MeshLambertMaterial({ color: '#cfd6de', flatShading: true });
  const towerCabMat = new THREE.MeshLambertMaterial({ color: '#3b536b', flatShading: true });
  const CUSTOM_HUB_ICAOS = new Set(['LKPR', 'LKTB', 'LKMT', 'LKPD', 'LKKV', 'LKCS']);
  const sockRedMat = new THREE.MeshLambertMaterial({ color: '#ef4444', flatShading: true, side: THREE.DoubleSide });
  const sockWhiteMat = new THREE.MeshLambertMaterial({ color: '#f8fafc', flatShading: true, side: THREE.DoubleSide });
  const sockSegGeoms = [
    new THREE.CylinderGeometry(0.75, 0.85, 1.0, 7, 1, true),
    new THREE.CylinderGeometry(0.64, 0.75, 1.0, 7, 1, true),
    new THREE.CylinderGeometry(0.53, 0.64, 1.0, 7, 1, true),
    new THREE.CylinderGeometry(0.42, 0.53, 1.0, 7, 1, true),
    new THREE.CylinderGeometry(0.30, 0.42, 1.0, 7, 1, true),
  ];
  for (const sg of sockSegGeoms) sg.rotateX(Math.PI / 2);

  for (let apIdx = 0; apIdx < airports.length; apIdx++) {
    const ap = airports[apIdx];
    const ox = ap.x;
    const oz = ap.z;

    const apGroup = new THREE.Group();
    apGroup.position.set(ox, 0, oz);

    const apronPos: number[] = [];
    const taxiPos: number[] = [];
    const taxiLinePos: number[] = [];
    const taxiBlueLights: number[] = [];
    const taxiGreenLights: number[] = [];
    const taxiAmberLights: number[] = [];
    const apronGlowPools: number[] = []; // [x, y, z, diameter]

    // 0. Aprons & Taxiways in airport-local coordinates
    const apAprons = apronsByAp.get(apIdx);
    if (apAprons) {
      for (const apr of apAprons) {
        const localPts = new Array<number>(apr.pts.length);
        let minAx = Infinity;
        let maxAx = -Infinity;
        let minAz = Infinity;
        let maxAz = -Infinity;
        for (let i = 0; i < apr.pts.length; i += 2) {
          const lx = apr.pts[i] - ox;
          const lz = apr.pts[i + 1] - oz;
          localPts[i] = lx;
          localPts[i + 1] = lz;
          if (lx < minAx) minAx = lx;
          if (lx > maxAx) maxAx = lx;
          if (lz < minAz) minAz = lz;
          if (lz > maxAz) maxAz = lz;
        }
        const tris = earcut(localPts);
        const y = apr.elev + 1.03;
        for (let i = 0; i < tris.length; i += 3) {
          const i0 = tris[i] * 2;
          const i1 = tris[i + 1] * 2;
          const i2 = tris[i + 2] * 2;
          const x0 = localPts[i0], z0 = localPts[i0 + 1];
          const x1 = localPts[i1], z1 = localPts[i1 + 1];
          const x2 = localPts[i2], z2 = localPts[i2 + 1];
          const crossY = (x1 - x0) * (z2 - z0) - (z1 - z0) * (x2 - x0);
          if (crossY < 0) {
            apronPos.push(x0, y, z0, x1, y, z1, x2, y, z2);
          } else {
            apronPos.push(x0, y, z0, x2, y, z2, x1, y, z1);
          }
        }
        // Blue perimeter lights around aprons (every ~28m) + warm terminal apron floodlight pools
        const nVerts = localPts.length / 2;
        for (let i = 0; i < nVerts; i++) {
          const j = (i + 1) % nVerts;
          const ax = localPts[i * 2], az = localPts[i * 2 + 1];
          const bx = localPts[j * 2], bz = localPts[j * 2 + 1];
          const len = Math.hypot(bx - ax, bz - az);
          const steps = Math.max(1, Math.floor(len / 28));
          for (let s = 0; s < steps; s++) {
            const t = s / steps;
            taxiBlueLights.push(ax + (bx - ax) * t, y + 0.45, az + (bz - az) * t);
          }
          if (len >= 60) {
            const floodSteps = Math.min(6, Math.max(1, Math.floor(len / 95)));
            for (let s = 0; s < floodSteps; s++) {
              const t = (s + 0.5) / floodSteps;
              apronGlowPools.push(ax + (bx - ax) * t, y + 0.14, az + (bz - az) * t, 62);
            }
          }
        }
        const spanA = Math.max(maxAx - minAx, maxAz - minAz);
        if (spanA >= 40) {
          apronGlowPools.push(
            (minAx + maxAx) * 0.5,
            y + 0.14,
            (minAz + maxAz) * 0.5,
            Math.min(180, Math.max(68, spanA * 0.85)),
          );
        }
      }
    }

    const apTaxiways = taxiwaysByAp.get(apIdx);
    if (apTaxiways) {
      for (const tw of apTaxiways) {
        const localPts = new Array<number>(tw.pts.length);
        for (let i = 0; i < tw.pts.length; i += 2) {
          localPts[i] = tw.pts[i] - ox;
          localPts[i + 1] = tw.pts[i + 1] - oz;
        }
        const ySurf = tw.elev + 1.07;
        const yLine = tw.elev + 1.11;
        appendSmoothRibbon(localPts, tw.w * 0.5, () => ySurf, taxiPos, 2, 2.5);
        appendSmoothRibbon(localPts, 0.35, () => yLine, taxiLinePos, 2, 2.5);
        sampleTaxiwayLights(tw.pts, tw.w, ySurf, ox, oz, taxiBlueLights, taxiGreenLights, taxiAmberLights);
      }
    }

    const bPaved: number[] = [];
    const bPavedTdzOut: number[] = [];
    const bPavedTdzCore: number[] = [];
    const bGrass: number[] = [];
    const bGrassEdge: number[] = [];
    const bGrassMow: number[] = [];
    const bGrassTdzOut: number[] = [];
    const bGrassTdzCore: number[] = [];
    const bMarking: number[] = [];

    const greenLights: number[] = [];
    const redLights: number[] = [];
    const edgeLights: number[] = [];
    const rwyCenterLights: number[] = [];
    const rwyTdzLights: number[] = [];
    const alsWhiteLights: number[] = [];
    const alsRedLights: number[] = [];
    const alsStanchions: number[] = [];
    const poleCoords: number[] = [];

    const createWindsock = (wx: number, wy: number, wz: number, phase: number) => {
      poleCoords.push(wx - ox, wy + 4.75, wz - oz);
      const yawPivot = new THREE.Group();
      yawPivot.position.set(wx - ox, wy + 9.3, wz - oz);
      yawPivot.visible = false;
      const droopPivot = new THREE.Group();
      for (let s = 0; s < 5; s++) {
        const seg = new THREE.Mesh(sockSegGeoms[s], s % 2 === 0 ? sockRedMat : sockWhiteMat);
        seg.position.z = -(0.55 + s * 1.0);
        droopPivot.add(seg);
      }
      yawPivot.add(droopPivot);
      apGroup.add(yawPivot);
      windsocks.push({ x: wx, z: wz, yawPivot, droopPivot, phase });
    };

    for (const rwy of ap.runways) {
      const [e0, e1] = rwy.ends;
      const cx = (e0.x + e1.x) * 0.5 - ox;
      const cz = (e0.z + e1.z) * 0.5 - oz;
      const y = rwy.elevationM + 1.15;

      const rotY = -e0.headingDeg * DEG_TO_RAD;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const halfL = rwy.lengthM * 0.5;
      const halfW = rwy.widthM * 0.5;

      const toLocal = (lx: number, ly: number, lz: number, target: number[]) => {
        target.push(cx + lx * cosY + lz * sinY, y + ly, cz - lx * sinY + lz * cosY);
      };

      if (rwy.surface === 'paved') {
        appendRunwayRect(bPaved, cx, y, cz, cosY, sinY, 0, 0, rwy.widthM, rwy.lengthM);

        // Touchdown rubber skid zones at both ends
        const tdzLen = Math.min(360, rwy.lengthM * 0.24);
        const tdzStartFromThr = Math.min(130, rwy.lengthM * 0.12);
        const tdzCenterFromCenter = halfL - tdzStartFromThr - tdzLen * 0.5;
        if (tdzLen > 60 && tdzCenterFromCenter > 20) {
          const trackOffset = Math.min(6.5, rwy.widthM * 0.14);
          const trackW = Math.min(6.0, rwy.widthM * 0.15);
          for (const endSign of [-1, 1]) {
            const zc = endSign * tdzCenterFromCenter;
            appendRunwayRect(bPavedTdzOut, cx, y + 0.02, cz, cosY, sinY, 0, zc, rwy.widthM * 0.52, tdzLen);
            appendRunwayRect(bPavedTdzCore, cx, y + 0.03, cz, cosY, sinY, -trackOffset, zc, trackW, tdzLen * 0.72);
            appendRunwayRect(bPavedTdzCore, cx, y + 0.03, cz, cosY, sinY, trackOffset, zc, trackW, tdzLen * 0.72);
          }
        }

        // Edge lines
        for (const side of [-1, 1]) {
          appendRunwayRect(bMarking, cx, y + 0.05, cz, cosY, sinY, side * (halfW - 1.4), 0, 0.9, rwy.lengthM - 12);
        }

        // Centerline dashes (leave clean gap for threshold piano keys & painted runway designator numbers)
        for (let z = -halfL + 84; z <= halfL - 84; z += 50) {
          appendRunwayRect(bMarking, cx, y + 0.05, cz, cosY, sinY, 0, z, 0.9, 30);
        }

        // Threshold piano-key bars, painted runway designators (e.g. 24, 06, 27L), aiming blocks, ICAO TDZ pairs & lights
        for (const endSign of [-1, 1] as const) {
          const endData = endSign === 1 ? e0 : e1;
          const barCount = Math.min(12, Math.max(6, Math.floor(rwy.widthM / 4)));
          const span = rwy.widthM - 6;
          for (let i = 0; i < barCount; i++) {
            const bx = -span * 0.5 + (i + 0.5) * (span / barCount);
            if (Math.abs(bx) < 2.2) continue;
            appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, bx, endSign * (halfL - 22), 1.6, 28);
          }

          // Painted Runway Designator Numbers + L/C/R
          if (rwy.lengthM >= 500 && rwy.widthM >= 16) {
            appendRunwayIdent(bMarking, cx, y + 0.065, cz, cosY, sinY, halfL, rwy.widthM, endData.ident, endSign);
          }

          // ICAO Annex 14 Aiming Point (300m) + Touchdown Zone (TDZ) paired bars (150m, 450m, 600m, 750m, 900m)
          if (rwy.lengthM >= 1200) {
            const aimOff = Math.min(halfW * 0.48, Math.max(6.5, halfW * 0.42));
            for (const side of [-1, 1]) {
              appendRunwayRect(
                bMarking,
                cx,
                y + 0.06,
                cz,
                cosY,
                sinY,
                side * aimOff,
                endSign * (halfL - 300),
                Math.min(6.5, rwy.widthM * 0.14),
                46,
              );
            }

            // Standard ICAO TDZ bar schedule based on runway length
            const tdzPairs: [number, number][] =
              rwy.lengthM >= 2400
                ? [
                    [150, 3],
                    [450, 2],
                    [600, 2],
                    [750, 1],
                    [900, 1],
                  ]
                : rwy.lengthM >= 1800
                  ? [
                      [150, 2],
                      [450, 1],
                      [600, 1],
                    ]
                  : [
                      [150, 1],
                      [450, 1],
                    ];

            const innerOff = Math.max(5.5, rwy.widthM * 0.22);
            const barW = Math.min(1.85, Math.max(1.2, rwy.widthM * 0.042));
            const barPitch = barW + 1.5;
            for (const [distM, barsPerSide] of tdzPairs) {
              if (distM > halfL - 120) continue;
              const lz = endSign * (halfL - distM);
              for (const side of [-1, 1]) {
                for (let b = 0; b < barsPerSide; b++) {
                  const lx = side * (innerOff + b * barPitch);
                  if (Math.abs(lx) > halfW - 3.5) continue;
                  appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, lx, lz, barW, 22.5);
                }
              }
            }
          }

          const lightBucket = endSign === 1 ? greenLights : redLights;
          const thrCount = rwy.widthM >= 36 ? 6 : 4;
          for (let i = -thrCount; i <= thrCount; i++) {
            const lx = (i / thrCount) * (halfW - 1);
            toLocal(lx, 0.24, endSign * (halfL + 1.5), lightBucket);
          }

          // ICAO Precision Approach Lighting System (ALSF-II / Calvert) before threshold on large / ILS runways
          if (endData.ils || rwy.lengthM >= 1800) {
            const isPrecision = Boolean(endData.ils) || rwy.lengthM >= 2200;
            const alsLenM = isPrecision ? 720 : 420;

            // Green threshold wing-bars outside runway edges
            for (const side of [-1, 1]) {
              for (const xOff of [3.2, 5.8, 8.4, 11.0]) {
                toLocal(side * (halfW + xOff), 0.30, endSign * (halfL + 1.5), greenLights);
              }
            }

            // ICAO Touchdown Zone (TDZ) parallel 3-lamp barrettes along first 900 m (every 30 m)
            if (isPrecision && rwy.lengthM >= 2000 && rwy.widthM >= 36) {
              const tdzMaxD = Math.min(900, halfL - 120);
              const tdzInner = Math.min(halfW - 7.5, Math.max(7.5, halfW * 0.40));
              for (let d = 30; d <= tdzMaxD; d += 30) {
                const lz = endSign * (halfL - d);
                for (const side of [-1, 1]) {
                  toLocal(side * tdzInner, 0.22, lz, rwyTdzLights);
                  toLocal(side * (tdzInner + 1.6), 0.22, lz, rwyTdzLights);
                  toLocal(side * (tdzInner + 3.2), 0.22, lz, rwyTdzLights);
                }
              }
            }

            // Centerline white barrettes every 30 m + stanchions
            for (let d = 30; d <= alsLenM; d += 30) {
              const lz = endSign * (halfL + d);
              toLocal(0, 0.0, lz, alsStanchions);
              toLocal(-2.1, 0.68, lz, alsWhiteLights);
              toLocal(0, 0.68, lz, alsWhiteLights);
              toLocal(2.1, 0.68, lz, alsWhiteLights);

              // ALSF-II red side-row barrettes in the final 270 m
              if (isPrecision && d <= 270) {
                for (const side of [-1, 1]) {
                  toLocal(side * 11.0, 0.62, lz, alsRedLights);
                  toLocal(side * 13.5, 0.62, lz, alsRedLights);
                }
              }
            }

            // Wide ICAO 300 m white crossbar
            const lz300 = endSign * (halfL + 300);
            for (const side of [-1, 1]) {
              for (const xOff of [5.5, 9.0, 12.5, 16.0, 19.5]) {
                toLocal(side * xOff, 0.72, lz300, alsWhiteLights);
              }
            }

            // Secondary 150 m white crossbar on precision runways
            if (isPrecision) {
              const lz150 = endSign * (halfL + 150);
              for (const side of [-1, 1]) {
                for (const xOff of [6.5, 10.0]) {
                  toLocal(side * xOff, 0.68, lz150, alsWhiteLights);
                }
              }
            }
          }
        }

        // Low-profile runway edge lights along length (every 40 m)
        for (let z = -halfL + 20; z <= halfL - 20; z += 40) {
          for (const side of [-1, 1]) {
            toLocal(side * (halfW + 1.8), 0.26, z, edgeLights);
          }
        }

        // Flush inset runway centerline lights (ICAO 15 m on major runways, 30 m on medium paved runways)
        if (rwy.lengthM >= 1100) {
          const rclStep = rwy.lengthM >= 2000 ? 15 : 30;
          for (let z = -halfL + 15; z <= halfL - 15; z += rclStep) {
            toLocal(0, 0.22, z, rwyCenterLights);
          }
        }
      } else {
        // Grass runway
        appendRunwayRect(bGrass, cx, y, cz, cosY, sinY, 0, 0, rwy.widthM, rwy.lengthM);

        const edgeBandW = Math.min(4.2, Math.max(2.2, rwy.widthM * 0.1));
        for (const side of [-1, 1]) {
          appendRunwayRect(
            bGrassEdge,
            cx,
            y + 0.02,
            cz,
            cosY,
            sinY,
            side * (halfW - edgeBandW * 0.5),
            0,
            edgeBandW,
            rwy.lengthM,
          );
        }

        const innerW = Math.max(6, rwy.widthM - edgeBandW * 2);
        for (let z = -halfL + 24; z <= halfL - 24; z += 48) {
          appendRunwayRect(bGrassMow, cx, y + 0.02, cz, cosY, sinY, 0, z, innerW, 22);
        }

        const tdzLen = Math.min(200, rwy.lengthM * 0.24);
        const tdzStart = Math.min(70, rwy.lengthM * 0.1);
        const tdzCenter = halfL - tdzStart - tdzLen * 0.5;
        if (tdzLen > 45 && tdzCenter > 15) {
          const trackOff = Math.min(4.2, innerW * 0.16);
          const trackW = Math.min(3.2, innerW * 0.14);
          for (const endSign of [-1, 1]) {
            const zc = endSign * tdzCenter;
            appendRunwayRect(bGrassTdzOut, cx, y + 0.035, cz, cosY, sinY, 0, zc, innerW * 0.58, tdzLen);
            appendRunwayRect(bGrassTdzCore, cx, y + 0.045, cz, cosY, sinY, -trackOff, zc, trackW, tdzLen * 0.72);
            appendRunwayRect(bGrassTdzCore, cx, y + 0.045, cz, cosY, sinY, trackOff, zc, trackW, tdzLen * 0.72);
          }
        }

        // White side boundary markers every 60 m
        for (let z = -halfL + 50; z <= halfL - 50; z += 60) {
          for (const side of [-1, 1]) {
            appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, side * (halfW - 1.6), z, 3.2, 1.1);
          }
        }

        // Threshold white corner L-markers
        for (const endSign of [-1, 1]) {
          for (const side of [-1, 1]) {
            appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, side * (halfW - 1.4), endSign * (halfL - 7), 2.2, 12);
            appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, side * (halfW - 4.6), endSign * (halfL - 1.6), 8.5, 2.0);
          }
        }
      }

      // Dynamic 4-light PAPI units (local to apGroup for float64 precision)
      for (const end of rwy.ends) {
        if (!end.papi) continue;
        const rad = end.headingDeg * DEG_TO_RAD;
        const dirX = Math.sin(rad);
        const dirZ = -Math.cos(rad);
        const rightX = -dirZ;
        const rightZ = dirX;

        const tdzDist = Math.min(300, rwy.lengthM * 0.16);
        const papiCenterX = end.x + dirX * tdzDist - rightX * (halfW + 20);
        const papiCenterZ = end.z + dirZ * tdzDist - rightZ * (halfW + 20);
        const papiY = rwy.elevationM + 2.4;

        const papiGroup = new THREE.Group();
        papiGroup.visible = false;
        const lights: THREE.Sprite[] = [];
        const materials: THREE.SpriteMaterial[] = [];

        for (let i = 0; i < 4; i++) {
          const offsetLeft = (3 - i) * 9;
          const lx = papiCenterX - ox - rightX * offsetLeft;
          const lz = papiCenterZ - oz - rightZ * offsetLeft;

          // Physical low-profile PAPI reflector housing facing approaching aircraft
          const box = new THREE.Mesh(papiBoxGeom, papiBoxMat);
          box.position.set(lx, rwy.elevationM + 1.48, lz);
          box.rotation.y = -rad;
          papiGroup.add(box);

          // Directional glowing reflector lamp sprite
          const mat = new THREE.SpriteMaterial({
            map: papiGlowTex,
            color: COLOR_WHITE.clone(),
            transparent: true,
            opacity: 0.95,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          });
          const sprite = new THREE.Sprite(mat);
          sprite.position.set(lx - dirX * 0.45, rwy.elevationM + 1.62, lz - dirZ * 0.45);
          sprite.scale.set(3.2, 2.8, 1);
          papiGroup.add(sprite);
          lights.push(sprite);
          materials.push(mat);
        }
        apGroup.add(papiGroup);

        papiUnits.push({
          x: papiCenterX,
          y: papiY,
          z: papiCenterZ,
          dirX,
          dirZ,
          group: papiGroup,
          lights,
          materials,
          wasVisible: false,
        });
      }
    }

    // 3D windsock(s) beside primary runway
    if (ap.runways.length > 0) {
      const rwy = ap.runways[0];
      const [e0, e1] = rwy.ends;
      const rad = e0.headingDeg * DEG_TO_RAD;
      const dirX = Math.sin(rad);
      const dirZ = -Math.cos(rad);
      const rightX = -dirZ;
      const rightZ = dirX;
      const sideOffset = rwy.widthM * 0.5 + 34;

      const ws1X = e0.x + dirX * Math.min(180, rwy.lengthM * 0.25) + rightX * sideOffset;
      const ws1Z = e0.z + dirZ * Math.min(180, rwy.lengthM * 0.25) + rightZ * sideOffset;
      createWindsock(ws1X, rwy.elevationM + 1.0, ws1Z, ap.x * 0.001);

      if (rwy.lengthM >= 900) {
        const ws2X = e1.x - dirX * Math.min(180, rwy.lengthM * 0.25) - rightX * sideOffset;
        const ws2Z = e1.z - dirZ * Math.min(180, rwy.lengthM * 0.25) - rightZ * sideOffset;
        createWindsock(ws2X, rwy.elevationM + 1.0, ws2Z, ap.z * 0.001 + 1.7);
      }
    }

    // Emit merged local meshes for this airport
    const localLayers: [number[], THREE.Material, number][] = [
      [apronPos, apronMat, 3],
      [taxiPos, taxiMat, 4],
      [taxiLinePos, taxiLineMat, 4],
      [bPaved, matPaved, 5],
      [bPavedTdzOut, matPavedTdzOut, 6],
      [bPavedTdzCore, matPavedTdzCore, 6],
      [bGrass, matGrass, 5],
      [bGrassEdge, matGrassEdge, 6],
      [bGrassMow, matGrassMow, 6],
      [bGrassTdzOut, matGrassTdzOut, 6],
      [bGrassTdzCore, matGrassTdzCore, 6],
      [bMarking, matMarking, 7],
    ];
    for (const [pos, mat, order] of localLayers) {
      const m = makeMergedMesh(pos, mat, order);
      if (m) apGroup.add(m);
    }

    const gLightMesh = makeSoftLightPoints(greenLights, rwyGreenMat);
    const rLightMesh = makeSoftLightPoints(redLights, rwyRedMat);
    const eLightMesh = makeSoftLightPoints(edgeLights, rwyEdgeMat);
    const cLightMesh = makeSoftLightPoints(rwyCenterLights, rwyCenterMat);
    const tdzLightMesh = makeSoftLightPoints(rwyTdzLights, rwyTdzMat);
    const alsWMesh = makeSoftLightPoints(alsWhiteLights, alsWhiteMat);
    const alsRMesh = makeSoftLightPoints(alsRedLights, alsRedMat);
    const alsPoleMesh = makeInstancedSpheres(alsStanchions, alsStanchionGeom, alsStanchionMat);
    if (gLightMesh) apGroup.add(gLightMesh);
    if (rLightMesh) apGroup.add(rLightMesh);
    if (eLightMesh) apGroup.add(eLightMesh);
    if (alsWMesh) apGroup.add(alsWMesh);
    if (alsRMesh) apGroup.add(alsRMesh);
    if (alsPoleMesh) apGroup.add(alsPoleMesh);
    if (cLightMesh) {
      cLightMesh.visible = false;
      cLightMesh.renderOrder = 9;
      apGroup.add(cLightMesh);
      taxiLightMeshes.push(cLightMesh);
    }
    if (tdzLightMesh) {
      tdzLightMesh.visible = false;
      tdzLightMesh.renderOrder = 9;
      apGroup.add(tdzLightMesh);
      taxiLightMeshes.push(tdzLightMesh);
    }

    const tBlueMesh = makeSoftLightPoints(taxiBlueLights, taxiBlueMat);
    const tGreenMesh = makeSoftLightPoints(taxiGreenLights, taxiGreenMat);
    const tAmberMesh = makeSoftLightPoints(taxiAmberLights, taxiAmberMat);
    if (tBlueMesh) {
      tBlueMesh.visible = false;
      apGroup.add(tBlueMesh);
      taxiLightMeshes.push(tBlueMesh);
    }
    if (tGreenMesh) {
      tGreenMesh.visible = false;
      apGroup.add(tGreenMesh);
      taxiLightMeshes.push(tGreenMesh);
    }
    if (tAmberMesh) {
      tAmberMesh.visible = false;
      apGroup.add(tAmberMesh);
      taxiLightMeshes.push(tAmberMesh);
    }

    // 2. Real OSM terminal & airport hub buildings (from pre-extracted z=14 data) with procedural fallback
    const apRealBldgs = buildingsByAp.get(apIdx);
    if (!CUSTOM_HUB_ICAOS.has(ap.icao) && apRealBldgs && apRealBldgs.length > 0) {
      const twrBeaconCoords: number[] = [];
      let tallestTower: AirportBuildingData | null = null;
      for (const b of apRealBldgs) {
        const lx = b.x - ox;
        const lz = b.z - oz;
        const by = b.y + 0.8;
        const grp = new THREE.Group();
        grp.position.set(lx, by, lz);
        grp.rotation.y = -b.yaw;

        const isTower = b.h >= 24 && Math.max(b.w, b.d) <= 36;
        if (isTower) {
          const shaft = new THREE.Mesh(towerShaftGeo, towerShaftMat);
          shaft.scale.set(1, b.h, 1);
          shaft.position.set(0, b.h * 0.5, 0);
          const cab = new THREE.Mesh(towerCabGeo, towerCabMat);
          cab.position.set(0, b.h + 2.5, 0);
          const roof = new THREE.Mesh(towerRoofGeo, termBodyMat);
          roof.position.set(0, b.h + 6.0, 0);
          grp.add(shaft, cab, roof);
          twrBeaconCoords.push(lx, by + b.h + 7.5, lz);
          apronGlowPools.push(lx, by + 0.35, lz, 85);
        } else {
          const hall = new THREE.Mesh(termBoxGeo, termBodyMat);
          hall.scale.set(b.w, b.h, b.d);
          hall.position.set(0, b.h * 0.5, 0);
          grp.add(hall);
          if (b.w * b.d >= 2400) {
            const glass = new THREE.Mesh(termBoxGeo, termGlassMat);
            glass.scale.set(b.w + 0.7, b.h * 0.42, b.d + 0.7);
            glass.position.set(0, b.h * 0.58, 0);
            grp.add(glass);
            apronGlowPools.push(lx, by + 0.35, lz, Math.min(220, Math.max(b.w, b.d) * 1.15 + 36));
          }
        }
        apGroup.add(grp);
        if (!tallestTower || b.h > tallestTower.h) tallestTower = b;
      }
      // Guarantee at least one red obstruction beacon on the tallest airport structure
      if (twrBeaconCoords.length === 0 && tallestTower) {
        twrBeaconCoords.push(tallestTower.x - ox, tallestTower.y + tallestTower.h + 2.5, tallestTower.z - oz);
      }
      const twrBeacons = makeSoftLightPoints(twrBeaconCoords, alsRedMat);
      if (twrBeacons) apGroup.add(twrBeacons);
    } else if (!CUSTOM_HUB_ICAOS.has(ap.icao) && ap.runways.length > 0) {
      const rwy = ap.runways[0];
      if (rwy.surface === 'paved' && rwy.lengthM >= 1100) {
        const maxRwyLen = ap.runways.reduce((m, r) => Math.max(m, r.lengthM), 0);
        const isMegaHub = ap.runways.length >= 3 || maxRwyLen >= 3400;
        const isIntl = maxRwyLen >= 2200;

        // Minimum perpendicular distance from world (wx, wz) to any runway strip
        const minDistToRunways = (wx: number, wz: number): number => {
          let best = Infinity;
          for (let ri = 0; ri < ap.runways.length; ri++) {
            const other = ap.runways[ri];
            const [oe0, oe1] = other.ends;
            const odx = oe1.x - oe0.x;
            const odz = oe1.z - oe0.z;
            const olen = Math.hypot(odx, odz);
            if (olen < 10) continue;
            const oux = odx / olen;
            const ouz = odz / olen;
            const proj = Math.max(-120, Math.min(olen + 120, (wx - oe0.x) * oux + (wz - oe0.z) * ouz));
            const px = oe0.x + oux * proj;
            const pz = oe0.z + ouz * proj;
            const d = Math.hypot(wx - px, wz - pz) - other.widthM * 0.5;
            if (d < best) best = d;
          }
          return best;
        };

        let termWx = 0;
        let termWz = 0;
        let ux = 1;
        let uz = 0;
        let outNx = 0;
        let outNz = 1;
        let apronEdgeLen = 180;
        let baseY = rwy.elevationM + 0.8;
        let placed = false;

        // Prefer placing directly along the landside edge of the airport's largest apron polygon
        if (apAprons && apAprons.length > 0) {
          let bestApron = apAprons[0];
          let bestSpan = 0;
          for (const apr of apAprons) {
            let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
            for (let i = 0; i < apr.pts.length; i += 2) {
              if (apr.pts[i] < minX) minX = apr.pts[i];
              if (apr.pts[i] > maxX) maxX = apr.pts[i];
              if (apr.pts[i + 1] < minZ) minZ = apr.pts[i + 1];
              if (apr.pts[i + 1] > maxZ) maxZ = apr.pts[i + 1];
            }
            const sp = (maxX - minX) * (maxZ - minZ);
            if (sp > bestSpan) {
              bestSpan = sp;
              bestApron = apr;
            }
          }

          const nV = bestApron.pts.length / 2;
          let acx = 0, acz = 0;
          for (let i = 0; i < nV; i++) {
            acx += bestApron.pts[i * 2];
            acz += bestApron.pts[i * 2 + 1];
          }
          acx /= Math.max(1, nV);
          acz /= Math.max(1, nV);

          let bestScore = -Infinity;
          for (let i = 0; i < nV; i++) {
            const j = (i + 1) % nV;
            const ax = bestApron.pts[i * 2], az = bestApron.pts[i * 2 + 1];
            const bx = bestApron.pts[j * 2], bz = bestApron.pts[j * 2 + 1];
            const edx = bx - ax, edz = bz - az;
            const elen = Math.hypot(edx, edz);
            if (elen < 65) continue;
            const eux = edx / elen, euz = edz / elen;
            let enx = -euz, enz = eux;
            const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
            // Ensure normal points outward from apron center (landside)
            if ((mx - acx) * enx + (mz - acz) * enz < 0) {
              enx = -enx;
              enz = -enz;
            }
            const candX = mx + enx * 28;
            const candZ = mz + enz * 28;
            const rwyClear = minDistToRunways(candX, candZ);
            if (rwyClear < 95) continue;
            const score = elen * 1.1 + Math.min(450, rwyClear) * 1.6;
            if (score > bestScore) {
              bestScore = score;
              termWx = candX;
              termWz = candZ;
              ux = eux;
              uz = euz;
              outNx = enx;
              outNz = enz;
              apronEdgeLen = elen;
              baseY = bestApron.elev + 0.8;
              placed = true;
            }
          }
        }

        if (placed) {
          const termD = isMegaHub ? 52 : isIntl ? 42 : 30;
          const termLen = Math.min(
            isMegaHub ? 460 : isIntl ? 320 : 180,
            Math.max(85, Math.round(apronEdgeLen * 0.72)),
          );
          const termH = isMegaHub ? 21 : isIntl ? 15 : 11;
          // Shift slightly further landside by half terminal depth so it sits cleanly behind apron edge
          const cxWorld = termWx + outNx * (termD * 0.32);
          const czWorld = termWz + outNz * (termD * 0.32);
          const yaw = -Math.atan2(ux, -uz);

          const hubGroup = new THREE.Group();
          hubGroup.position.set(cxWorld - ox, baseY, czWorld - oz);
          hubGroup.rotation.y = yaw;

          // Main terminal hall + upper glass facade band
          const mainHall = new THREE.Mesh(termBoxGeo, termBodyMat);
          mainHall.scale.set(termD, termH, termLen);
          mainHall.position.set(0, termH * 0.5, 0);
          hubGroup.add(mainHall);

          const glassBand = new THREE.Mesh(termBoxGeo, termGlassMat);
          glassBand.scale.set(termD + 0.8, termH * 0.42, termLen * 0.94);
          glassBand.position.set(0, termH * 0.58, 0);
          hubGroup.add(glassBand);

          // Concourse pier wings reaching toward the apron on international & mega-hub airports
          if (isIntl) {
            const pierCount = isMegaHub ? 3 : 2;
            const pierLen = Math.round(termLen * (isMegaHub ? 0.24 : 0.30));
            // Local +X or -X pointing toward apron (opposite of outN)
            const localXWorldX = Math.cos(yaw);
            const localXWorldZ = -Math.sin(yaw);
            const towardApronSign = -(localXWorldX * outNx + localXWorldZ * outNz) >= 0 ? 1 : -1;
            for (let p = 0; p < pierCount; p++) {
              const frac = (p / (pierCount - 1) - 0.5) * 0.68;
              const pier = new THREE.Mesh(termBoxGeo, termBodyMat);
              pier.scale.set(26, termH * 0.66, Math.max(24, pierLen * 0.45));
              pier.position.set(towardApronSign * (termD * 0.5 + 12), termH * 0.33, frac * termLen);
              hubGroup.add(pier);
            }
          }

          // Control tower beside the terminal, scaled by airport tier
          const twrH = isMegaHub ? 68 : isIntl ? 46 : 30;
          const twrZ = -termLen * 0.5 - 30;
          const shaft = new THREE.Mesh(towerShaftGeo, towerShaftMat);
          shaft.scale.set(1, twrH, 1);
          shaft.position.set(0, twrH * 0.5, twrZ);
          hubGroup.add(shaft);

          const cab = new THREE.Mesh(towerCabGeo, towerCabMat);
          cab.position.set(0, twrH + 2.8, twrZ);
          hubGroup.add(cab);

          const roof = new THREE.Mesh(towerRoofGeo, termBodyMat);
          roof.position.set(0, twrH + 6.4, twrZ);
          hubGroup.add(roof);

          apGroup.add(hubGroup);

          // Red aviation obstruction beacon on top of the control tower
          const twrLocalX = cxWorld - ox + ux * twrZ;
          const twrLocalZ = czWorld - oz + uz * twrZ;
          const twrBeacon = makeSoftLightPoints([twrLocalX, baseY + twrH + 8.0, twrLocalZ], alsRedMat);
          if (twrBeacon) apGroup.add(twrBeacon);

          // Soft night ground floodlight pools around terminal & tower
          apronGlowPools.push(cxWorld - ox, baseY + 0.35, czWorld - oz, Math.min(260, termLen * 1.15 + 50));
          apronGlowPools.push(twrLocalX, baseY + 0.35, twrLocalZ, 90);
        }
      }
    }

    if (apronGlowPools.length > 0) {
      const poolCount = apronGlowPools.length / 4;
      const glowMesh = new THREE.InstancedMesh(apronGlowGeom, apronGlowMat, poolCount);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < poolCount; i++) {
        const px = apronGlowPools[i * 4];
        const py = apronGlowPools[i * 4 + 1];
        const pz = apronGlowPools[i * 4 + 2];
        const diam = apronGlowPools[i * 4 + 3];
        dummy.position.set(px, py, pz);
        dummy.scale.set(diam, 1, diam);
        dummy.updateMatrix();
        glowMesh.setMatrixAt(i, dummy.matrix);
      }
      glowMesh.instanceMatrix.needsUpdate = true;
      glowMesh.computeBoundingSphere();
      glowMesh.visible = false;
      glowMesh.renderOrder = 8;
      apGroup.add(glowMesh);
      taxiLightMeshes.push(glowMesh);
    }

    const poleMesh = makeInstancedSpheres(poleCoords, poleGeom, poleMat);
    if (poleMesh) apGroup.add(poleMesh);

    group.add(apGroup);
    airportChunks.push({ x: ox, z: oz, group: apGroup });
  }

  let lastNightBucket = -1;
  function setNightFactor(nightFactor: number): void {
    const nf = Math.max(0, Math.min(1, nightFactor));
    const bucket = Math.round(nf * 25);
    if (bucket === lastNightBucket) return;
    lastNightBucket = bucket;

    // Gentle day->night atmospheric scatter boost on runway & approach lights
    const rwyOp = 0.58 + 0.42 * nf;
    const rwyScat = 0.14 + 0.16 * nf;
    for (let i = 0; i < rwyLightMats.length; i++) {
      rwyLightMats[i].uniforms.uOpacity.value = rwyOp;
      rwyLightMats[i].uniforms.uScatter.value = rwyScat;
    }

    const showTaxi = nf > 0.04;
    const taxiAlpha = Math.min(1, (nf - 0.04) / 0.32);
    apronGlowMat.opacity = 0.24 * taxiAlpha;
    rwyCenterMat.uniforms.uOpacity.value = 0.28 + 0.68 * taxiAlpha;
    rwyTdzMat.uniforms.uOpacity.value = 0.24 + 0.68 * taxiAlpha;
    taxiBlueMat.uniforms.uOpacity.value = 0.28 + 0.70 * taxiAlpha;
    taxiGreenMat.uniforms.uOpacity.value = 0.30 + 0.68 * taxiAlpha;
    taxiAmberMat.uniforms.uOpacity.value = 0.30 + 0.68 * taxiAlpha;
    for (let i = 0; i < taxiLightMeshes.length; i++) {
      taxiLightMeshes[i].visible = showTaxi;
    }
  }

  function updatePapi(aircraftPos: THREE.Vector3): void {
    // Distance-cull per-airport local groups (>55 km) so only nearby airports draw
    const chunkDistSq = 55000 * 55000;
    for (let i = 0; i < airportChunks.length; i++) {
      const ch = airportChunks[i];
      const dx = aircraftPos.x - ch.x;
      const dz = aircraftPos.z - ch.z;
      ch.group.visible = dx * dx + dz * dz <= chunkDistSq;
    }

    for (let i = 0; i < papiUnits.length; i++) {
      const p = papiUnits[i];
      const rx = aircraftPos.x - p.x;
      const rz = aircraftPos.z - p.z;
      const distSq = rx * rx + rz * rz;

      if (distSq > 14000 * 14000) {
        if (p.wasVisible) {
          p.group.visible = false;
          p.wasVisible = false;
        }
        continue;
      }

      if (!p.wasVisible) {
        p.group.visible = true;
        p.wasVisible = true;
      }

      const distAhead = -(rx * p.dirX + rz * p.dirZ);
      const horizDist = Math.sqrt(distSq);

      if (distAhead < 12 || horizDist > 12000) {
        for (let k = 0; k < 4; k++) {
          p.lights[k].visible = false;
        }
        continue;
      }

      const angleDeg = Math.atan2(aircraftPos.y - p.y, distAhead) * RAD_TO_DEG;
      const beamW = Math.max(2.6, Math.min(44, 2.2 + horizDist * 0.0042));
      const beamH = beamW * 0.85;

      for (let k = 0; k < 4; k++) {
        p.lights[k].visible = true;
        p.materials[k].color.copy(angleDeg >= PAPI_THRESHOLDS_DEG[k] ? COLOR_WHITE : COLOR_RED);
        p.lights[k].scale.set(beamW, beamH, 1);
      }
    }
  }

  function updateWindsocks(
    aircraftPos: THREE.Vector3,
    windFromDeg: number,
    windSpeedKt: number,
    timeSec: number,
  ): void {
    const downwindRad = ((windFromDeg + 180) % 360) * DEG_TO_RAD;
    const fill = Math.min(1, Math.max(0, windSpeedKt / 15));
    const baseDroop = -(1 - fill) * 1.22;
    const flutterAmp = Math.min(0.16, (windSpeedKt / 35) * 0.14);
    const maxDistSq = 9500 * 9500;

    for (let i = 0; i < windsocks.length; i++) {
      const ws = windsocks[i];
      const dx = aircraftPos.x - ws.x;
      const dz = aircraftPos.z - ws.z;
      if (dx * dx + dz * dz > maxDistSq) {
        if (ws.yawPivot.visible) ws.yawPivot.visible = false;
        continue;
      }
      if (!ws.yawPivot.visible) ws.yawPivot.visible = true;

      const yawFlutter = Math.sin(timeSec * 4.5 + ws.phase) * flutterAmp;
      const droopFlutter = Math.sin(timeSec * 6.2 + ws.phase * 1.7) * flutterAmp * 0.65;
      ws.yawPivot.rotation.y = -downwindRad + yawFlutter;
      ws.droopPivot.rotation.x = baseDroop + droopFlutter;
    }
  }

  return { group, updatePapi, updateWindsocks, setNightFactor };
}
