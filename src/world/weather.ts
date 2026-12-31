import * as THREE from 'three';
import { DEG_TO_RAD, KT_TO_MPS } from '../physics/atmosphere';
import { computeSolarAndSidereal, type SolarPosition } from './celestialSky';
import { metarToPreset, type ParsedMetar } from './metar';

export interface WeatherPreset {
  level: number;
  name: string;
  baseWindKt: number;
  gustKt: number;
  turbulence: number; // 0..1
  visibilityM: number;
  cloudDensity: number; // 0..1
  cloudBaseM: number;
  cloudDarkness: number; // 0 = bright white, 1 = storm dark grey
  rainIntensity: number; // 0..1
  lightningRate: number; // flashes per minute
}

export const WEATHER_PRESETS: WeatherPreset[] = [
  { level: 0, name: '0 — CAVOK (jasno)', baseWindKt: 2, gustKt: 0, turbulence: 0.0, visibilityM: 55000, cloudDensity: 0.0, cloudBaseM: 2200, cloudDarkness: 0.0, rainIntensity: 0, lightningRate: 0 },
  { level: 1, name: '1 — Jasno', baseWindKt: 5, gustKt: 1, turbulence: 0.04, visibilityM: 38000, cloudDensity: 0.14, cloudBaseM: 2000, cloudDarkness: 0.05, rainIntensity: 0, lightningRate: 0 },
  { level: 2, name: '2 — Polojasno', baseWindKt: 8, gustKt: 3, turbulence: 0.10, visibilityM: 28000, cloudDensity: 0.30, cloudBaseM: 1750, cloudDarkness: 0.12, rainIntensity: 0, lightningRate: 0 },
  { level: 3, name: '3 — Oblačno', baseWindKt: 12, gustKt: 4, turbulence: 0.18, visibilityM: 19000, cloudDensity: 0.50, cloudBaseM: 1450, cloudDarkness: 0.24, rainIntensity: 0, lightningRate: 0 },
  { level: 4, name: '4 — Skoro zataženo', baseWindKt: 16, gustKt: 6, turbulence: 0.28, visibilityM: 14000, cloudDensity: 0.65, cloudBaseM: 1200, cloudDarkness: 0.36, rainIntensity: 0, lightningRate: 0 },
  { level: 5, name: '5 — Zataženo', baseWindKt: 20, gustKt: 8, turbulence: 0.40, visibilityM: 9500, cloudDensity: 0.80, cloudBaseM: 980, cloudDarkness: 0.52, rainIntensity: 0.1, lightningRate: 0 },
  { level: 6, name: '6 — Přeháňky', baseWindKt: 24, gustKt: 10, turbulence: 0.52, visibilityM: 6000, cloudDensity: 0.88, cloudBaseM: 820, cloudDarkness: 0.65, rainIntensity: 0.4, lightningRate: 0 },
  { level: 7, name: '7 — Hustý déšť', baseWindKt: 29, gustKt: 13, turbulence: 0.66, visibilityM: 3600, cloudDensity: 0.94, cloudBaseM: 680, cloudDarkness: 0.76, rainIntensity: 0.72, lightningRate: 0.5 },
  { level: 8, name: '8 — Bouřka', baseWindKt: 35, gustKt: 16, turbulence: 0.82, visibilityM: 2300, cloudDensity: 1.0, cloudBaseM: 580, cloudDarkness: 0.86, rainIntensity: 0.9, lightningRate: 4.0 },
  { level: 9, name: '9 — Pekelná bouře', baseWindKt: 42, gustKt: 20, turbulence: 1.0, visibilityM: 1450, cloudDensity: 1.0, cloudBaseM: 480, cloudDarkness: 0.95, rainIntensity: 1.0, lightningRate: 11.0 },
];

export interface WeatherState {
  level: number;
  /** Independent base wind speed in knots (0..55 kt), decoupled from cloudiness/precip level */
  windSpeedKt: number;
  /** Meteorological wind FROM direction (degrees true: 270 = blowing from West to East) */
  windFromDeg: number;
  /** Time of day in hours [0..24) */
  timeHours: number;
  /** Time progression speed: 0 = paused, 1 = realtime, 60 = 1 min/sec */
  timeScale: number;
  /** User-configurable maximum visibility ceiling in km (especially for CAVOK / clear skies, 15..140 km) */
  maxVisibilityKm: number;
  /** Barometric QNH pressure (hPa) */
  qnhHpa: number;
  /** Active live METAR report if synced */
  liveMetar: ParsedMetar | null;
}

export interface WindSample {
  x: number;
  y: number;
  z: number;
  speedKt: number;
  fromDeg: number;
}

interface CloudSlice {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  frac: number;
}

const CLOUD_SLICE_VERT = /* glsl */ `
  uniform vec3 uCamPos;
  varying vec3 vWorldPos;
  varying vec3 vViewPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    // Gentle Earth-curvature drop so distant cloud decks meet the horizon naturally
    vec2 dHoriz = wp.xz - uCamPos.xz;
    float r2 = dot(dHoriz, dHoriz);
    wp.y -= r2 / 12742000.0;
    vWorldPos = wp.xyz;
    vec4 mvPos = viewMatrix * wp;
    vViewPos = mvPos.xyz;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const CLOUD_SLICE_FRAG = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uBottomColor;
  uniform vec3 uFogColor;
  uniform vec3 uSunDir;
  uniform vec3 uCamPos;
  uniform vec2 uWindOffset;
  uniform float uCoverage;
  uniform float uSliceFrac;
  uniform float uFogDensity;
  uniform float uMaxDist;
  varying vec3 vWorldPos;
  varying vec3 vViewPos;

  float cHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float cNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(cHash(i), cHash(i + vec2(1.0, 0.0)), u.x),
      mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float cFbm4(vec2 p) {
    float v = 0.0;
    float a = 0.52;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * cNoise(p);
      p = rot * p * 2.07 + vec2(13.7, 29.1);
      a *= 0.49;
    }
    return v;
  }

  float cFbm2(vec2 p) {
    float v = 0.62 * cNoise(p);
    v += 0.38 * cNoise(p * 2.11 + vec2(7.3, 19.4));
    return v;
  }

  float sampleCloudDensity(vec2 wp, float hFrac) {
    // Organic cumulus cauliflower shape: broad flat base tapering to puffed sunlit domes
    vec2 p = wp * 0.000145;
    float base = cFbm4(p + vec2(hFrac * 0.14, -hFrac * 0.11));
    float detail = cFbm2(p * 3.4 - vec2(hFrac * 0.35, hFrac * 0.28));
    // Height profile: widest near base (0.1..0.4), narrower billowing towers at top (0.7..1.0)
    float domeShrink = 1.0 - smoothstep(0.32, 1.0, hFrac) * 0.44;
    float baseSoft = smoothstep(-0.05, 0.14, hFrac);
    float raw = base * 0.78 + detail * 0.22;
    // Remap coverage [0..1] into natural FEW -> SCT -> BKN -> OVC threshold
    float thresh = mix(0.76, 0.26, uCoverage) + (1.0 - domeShrink) * 0.24;
    float d = smoothstep(thresh, thresh + 0.26, raw) * baseSoft;
    // Erode wispy edges with fine detail noise
    d = clamp(d - (1.0 - detail) * 0.14 * (1.0 - d), 0.0, 1.0);
    return d;
  }

  void main() {
    float dist = length(vViewPos);
    if (dist > uMaxDist) discard;

    vec2 wp = vWorldPos.xz + uWindOffset;
    float dens = sampleCloudDensity(wp, uSliceFrac);
    if (dens < 0.015) discard;

    // 1-step directional sun self-shadowing along solar azimuth
    vec2 sunStep = uSunDir.xz * 480.0;
    float shadowDens = sampleCloudDensity(wp + sunStep, min(1.0, uSliceFrac + 0.22));
    float sunLit = clamp(1.0 - shadowDens * 0.78, 0.15, 1.0);

    // Combine altitude gradient (dark flat base -> bright sunlit crown) with directional shadow
    float heightLight = mix(0.18, 1.0, pow(uSliceFrac, 0.72));
    float shade = clamp(heightLight * 0.62 + sunLit * 0.48, 0.0, 1.0);
    vec3 col = mix(uBottomColor, uTopColor, shade);

    // Subtle Henyey-Greenstein silver-lining forward scatter on thin edges toward the sun
    vec3 viewDir = normalize(vWorldPos - uCamPos);
    float sunAlign = max(0.0, dot(viewDir, normalize(uSunDir)));
    float silver = pow(sunAlign, 7.0) * (1.0 - dens * 0.65) * max(0.0, uSunDir.y + 0.15) * 0.36;
    col += uTopColor * silver;

    // Smooth vertical fade when aircraft flies right through a slice (eliminates hard plane clipping)
    float nearSliceFade = smoothstep(14.0, 115.0, abs(vWorldPos.y - uCamPos.y));
    float outerFade = 1.0 - smoothstep(uMaxDist * 0.52, uMaxDist, dist);
    // Keep per-slice opacity balanced so 6 stacked slices build rich volumetric density
    float sliceWeight = mix(0.46, 0.34, uSliceFrac);
    float alpha = dens * sliceWeight * (0.62 + uCoverage * 0.45) * nearSliceFade * outerFade;
    if (alpha < 0.008) discard;

    // Blend seamlessly into scene horizon fog
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist * 0.75);
    col = mix(col, uFogColor, clamp(fogFactor * 0.92, 0.0, 1.0));
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
  }
`;

const CIRRUS_FRAG = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uFogColor;
  uniform vec2 uWindOffset;
  uniform float uCirrusOpacity;
  uniform float uMaxDist;
  varying vec3 vWorldPos;
  varying vec3 vViewPos;

  float hHash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float hNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hHash(i), hHash(i + vec2(1.0, 0.0)), u.x),
      mix(hHash(i + vec2(0.0, 1.0)), hHash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    float dist = length(vViewPos);
    if (dist > uMaxDist) discard;
    // Wind-stretched fibrous high-altitude cirrus streaks
    vec2 p = (vWorldPos.xz + uWindOffset * 1.6) * 0.000045;
    vec2 stretched = vec2(p.x * 2.6 + p.y * 0.9, p.y * 0.55 - p.x * 0.25);
    float n = 0.55 * hNoise(stretched) + 0.30 * hNoise(stretched * 2.3 + vec2(9.1, 4.7)) + 0.15 * hNoise(stretched * 5.1);
    float wisps = smoothstep(0.56, 0.84, n);
    float outerFade = 1.0 - smoothstep(uMaxDist * 0.45, uMaxDist, dist);
    float alpha = wisps * uCirrusOpacity * outerFade;
    if (alpha < 0.006) discard;
    vec3 col = mix(uTopColor, uFogColor, clamp((dist / uMaxDist) * 0.55, 0.0, 0.65));
    gl_FragColor = vec4(col, alpha);
  }
`;

// Pre-allocated static sky palette constants (zero per-frame GC allocations)
const C_DAY_ZENITH = new THREE.Color('#2a6eb5');
const C_DAY_HORIZON = new THREE.Color('#cde3f5');
const C_DUSK_ZENITH = new THREE.Color('#2b3563');
const C_DUSK_HORIZON = new THREE.Color('#e68f5c');
const C_NIGHT_ZENITH = new THREE.Color('#070d1a');
const C_NIGHT_HORIZON = new THREE.Color('#131f33');
const C_STORM_SKY = new THREE.Color('#323c47');
const C_STORM_NIGHT = new THREE.Color('#0b1018');
const C_LIGHTNING_H = new THREE.Color('#dceaff');
const C_LIGHTNING_Z = new THREE.Color('#9ec4f5');
const C_SUN_DAY = new THREE.Color('#fff6e3');
const C_SUN_TWILIGHT = new THREE.Color('#ff9d57');
const C_GROUND_NIGHT = new THREE.Color('#141c24');
const C_GROUND_DAY = new THREE.Color('#5a6b48');

export class WeatherSystem {
  readonly state: WeatherState = {
    level: 0,
    windSpeedKt: 2,
    windFromDeg: 250,
    timeHours: 14.5,
    timeScale: 1,
    maxVisibilityKm: 55,
    qnhHpa: 1013,
    liveMetar: null,
  };

  private metarOverride: WeatherPreset | null = null;
  private simTime = 0;
  private lightningFlash = 0;
  private nextLightningIn = 3;
  private readonly dayOfYear: number;
  private readonly declRad: number;
  private currentSolar: SolarPosition;
  private lastShadowR = 0;

  // Caching flags so sky vertex colors don't re-upload 60x/sec unnecessarily
  private skyDirty = true;
  private lastSkyHour = -999;
  private lastSkyDark = -1;
  private lastSkyFlash = -1;
  private currentNightFactor = 0;

  private readonly scene: THREE.Scene;
  private readonly fog: THREE.FogExp2;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly skyGeo: THREE.SphereGeometry;
  private readonly skyRadius: number;

  private readonly cloudGroup = new THREE.Group();
  private readonly cloudSlices: CloudSlice[] = [];
  private readonly cloudSharedUniforms: {
    uTopColor: { value: THREE.Color };
    uBottomColor: { value: THREE.Color };
    uFogColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uCamPos: { value: THREE.Vector3 };
    uWindOffset: { value: THREE.Vector2 };
    uCoverage: { value: number };
    uFogDensity: { value: number };
    uMaxDist: { value: number };
  };
  private readonly cirrusMesh: THREE.Mesh;
  private readonly cirrusMat: THREE.ShaderMaterial;

  private readonly rainLines: THREE.LineSegments;
  private readonly rainMat: THREE.LineBasicMaterial;
  private readonly rainPos: Float32Array;
  private readonly rainDrops: { x: number; y: number; z: number; speed: number }[] = [];

  private readonly cHorizon = new THREE.Color();
  private readonly cZenith = new THREE.Color();
  private readonly cSun = new THREE.Color();
  private readonly cGroundHemi = new THREE.Color();
  private readonly cTmp = new THREE.Color();

  constructor(
    scene: THREE.Scene,
    fog: THREE.FogExp2,
    sunLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    skyGeo: THREE.SphereGeometry,
    skyRadius: number,
  ) {
    this.scene = scene;
    this.fog = fog;
    this.sunLight = sunLight;
    this.hemiLight = hemiLight;
    this.skyGeo = skyGeo;
    this.skyRadius = skyRadius;

    // Compute solar declination once at startup (avoids allocating Date every frame)
    const now = new Date();
    const startOfYear = new Date(now.getFullYear(), 0, 0);
    this.dayOfYear = Math.floor((now.getTime() - startOfYear.getTime()) / 86400000);
    this.declRad = 23.44 * DEG_TO_RAD * Math.sin(((2 * Math.PI) / 365) * (this.dayOfYear - 81));
    this.currentSolar = computeSolarAndSidereal(this.state.timeHours, this.dayOfYear, this.declRad);

    // 1. Multi-slice volumetric FBM cumulus/stratocumulus deck (6 altitude slices) + high wispy cirrus veil
    this.cloudSharedUniforms = {
      uTopColor: { value: new THREE.Color('#ffffff') },
      uBottomColor: { value: new THREE.Color('#aebcc9') },
      uFogColor: { value: new THREE.Color('#cde3f5') },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5).normalize() },
      uCamPos: { value: new THREE.Vector3(0, 400, 0) },
      uWindOffset: { value: new THREE.Vector2(0, 0) },
      uCoverage: { value: 0.0 },
      uFogDensity: { value: 0.000024 },
      uMaxDist: { value: 210000.0 },
    };

    const sliceGeo = new THREE.PlaneGeometry(420000, 420000, 24, 24);
    sliceGeo.rotateX(-Math.PI / 2);

    const sliceCount = 6;
    for (let i = 0; i < sliceCount; i++) {
      const frac = i / (sliceCount - 1);
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          ...this.cloudSharedUniforms,
          uSliceFrac: { value: frac },
        },
        vertexShader: CLOUD_SLICE_VERT,
        fragmentShader: CLOUD_SLICE_FRAG,
      });
      const mesh = new THREE.Mesh(sliceGeo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2 + i;
      this.cloudGroup.add(mesh);
      this.cloudSlices.push({ mesh, mat, frac });
    }

    this.cirrusMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTopColor: this.cloudSharedUniforms.uTopColor,
        uFogColor: this.cloudSharedUniforms.uFogColor,
        uCamPos: this.cloudSharedUniforms.uCamPos,
        uWindOffset: this.cloudSharedUniforms.uWindOffset,
        uMaxDist: { value: 230000.0 },
        uCirrusOpacity: { value: 0.22 },
      },
      vertexShader: CLOUD_SLICE_VERT,
      fragmentShader: CIRRUS_FRAG,
    });
    this.cirrusMesh = new THREE.Mesh(sliceGeo, this.cirrusMat);
    this.cirrusMesh.frustumCulled = false;
    this.cirrusMesh.renderOrder = 1;
    this.cloudGroup.add(this.cirrusMesh);
    this.scene.add(this.cloudGroup);

    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // 2. 3D rain streaks around cockpit camera
    const dropCount = 380;
    this.rainPos = new Float32Array(dropCount * 6);
    for (let i = 0; i < dropCount; i++) {
      this.rainDrops.push({
        x: (rand() - 0.5) * 52,
        y: (rand() - 0.5) * 30,
        z: (rand() - 0.5) * 52,
        speed: 14 + rand() * 10,
      });
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rainMat = new THREE.LineBasicMaterial({
      color: '#cfe3f5',
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(rainGeo, this.rainMat);
    this.rainLines.frustumCulled = false;
    this.scene.add(this.rainLines);

    this.applyAtmosphereVisuals(new THREE.Vector3(0, 400, 0), new THREE.Vector3(), 0.016);
  }

  get preset(): WeatherPreset {
    if (this.metarOverride) return this.metarOverride;
    return WEATHER_PRESETS[Math.max(0, Math.min(9, Math.round(this.state.level)))];
  }

  /** Effective meteorological visibility in meters, honoring user's CAVOK / max visibility cap */
  getEffectiveVisibilityM(): number {
    const p = this.preset;
    const capM = this.state.maxVisibilityKm * 1000;
    if (!this.metarOverride && this.state.level === 0) {
      return capM;
    }
    if (this.metarOverride && (this.state.liveMetar?.raw.includes('CAVOK') || (this.state.liveMetar?.visibilityM ?? 0) >= 9999)) {
      return capM;
    }
    return Math.min(p.visibilityM, capM);
  }

  /** Recommended camera.far (m) matched to visibility so GPU frustum culling skips invisible chunks */
  getRecommendedFarM(): number {
    const effVis = this.getEffectiveVisibilityM();
    return Math.min(220000, Math.max(24000, effVis * 2.15));
  }

  /** Smooth 0 (day) .. 1 (full night) factor for street lamps & vehicle headlights */
  getNightFactor(): number {
    return this.currentNightFactor;
  }

  getFogDensity(): number {
    return this.fog.density;
  }

  getSolarPosition(): SolarPosition {
    return this.currentSolar;
  }

  getSimTimeSec(): number {
    return this.simTime;
  }

  setLevel(level: number): void {
    this.metarOverride = null;
    this.state.liveMetar = null;
    this.state.qnhHpa = 1013;
    this.state.level = Math.max(0, Math.min(9, Math.round(level)));
    this.skyDirty = true;
  }

  setMaxVisibilityKm(km: number): void {
    this.state.maxVisibilityKm = Math.max(15, Math.min(140, Math.round(km)));
    this.skyDirty = true;
  }

  applyLiveMetar(metar: ParsedMetar, pragueTimeHours: number): void {
    this.metarOverride = metarToPreset(metar, 364);
    this.state.liveMetar = metar;
    this.state.level = metar.estimatedLevel;
    this.state.windSpeedKt = metar.windSpeedKt;
    this.state.windFromDeg = metar.windFromDeg;
    this.state.qnhHpa = metar.qnhHpa;
    this.state.timeHours = ((pragueTimeHours % 24) + 24) % 24;
    this.state.timeScale = 1;
    this.skyDirty = true;
  }

  setWindSpeedKt(kt: number): void {
    this.state.windSpeedKt = Math.max(0, Math.min(55, Math.round(kt)));
    if (this.metarOverride) {
      this.metarOverride = {
        ...this.metarOverride,
        baseWindKt: this.state.windSpeedKt,
        gustKt: this.state.windSpeedKt > 6 ? Math.round(this.state.windSpeedKt * 0.35) : 0,
      };
    }
  }

  setWindFromDeg(deg: number): void {
    this.state.windFromDeg = ((deg % 360) + 360) % 360;
  }

  setTimeHours(hours: number): void {
    this.state.timeHours = ((hours % 24) + 24) % 24;
    this.skyDirty = true;
  }

  sampleWind(x: number, y: number, z: number, aglM: number): WindSample {
    const p = this.preset;
    const shear = 0.68 + 0.32 * Math.min(1, Math.max(0, aglM) / 80);

    const baseWindKt = this.state.windSpeedKt;
    const gustKt = this.metarOverride
      ? this.metarOverride.gustKt
      : baseWindKt > 6
        ? Math.round(baseWindKt * 0.35)
        : 0;
    const turbulence = Math.max(Math.min(1, baseWindKt / 42) * 0.72, p.rainIntensity * 0.65);

    const gustWave =
      0.5 +
      0.32 * Math.sin(this.simTime * 0.42 + x * 0.0003) +
      0.18 * Math.sin(this.simTime * 1.13 + z * 0.0004);
    const speedKt = (baseWindKt + gustKt * gustWave) * shear;
    const speedMps = speedKt * KT_TO_MPS;

    const dirJitter = turbulence * 12 * Math.sin(this.simTime * 0.27);
    const fromDeg = ((this.state.windFromDeg + dirJitter) % 360 + 360) % 360;
    const fromRad = fromDeg * DEG_TO_RAD;

    let wx = -Math.sin(fromRad) * speedMps;
    let wz = Math.cos(fromRad) * speedMps;
    let wy = 0;

    if (turbulence > 0.01) {
      const turbScale = turbulence * (0.3 + 0.7 * Math.min(1, aglM / 35));
      const t = this.simTime;
      wx += turbScale * 3.8 * (Math.sin(t * 1.9 + y * 0.03) * 0.6 + Math.cos(t * 3.1 + z * 0.01) * 0.4);
      wz += turbScale * 3.8 * (Math.cos(t * 1.7 + x * 0.01) * 0.6 + Math.sin(t * 2.8 + y * 0.03) * 0.4);
      wy += turbScale * 3.4 * (Math.sin(t * 2.3 + x * 0.008 + z * 0.008) * 0.7 + Math.cos(t * 4.1) * 0.3);
    }

    return { x: wx, y: wy, z: wz, speedKt, fromDeg };
  }

  update(dt: number, cameraPos: THREE.Vector3, aircraftVel: THREE.Vector3): void {
    this.simTime += dt;
    if (this.state.timeScale > 0) {
      this.state.timeHours = (this.state.timeHours + (dt * this.state.timeScale) / 3600) % 24;
    }

    const p = this.preset;
    this.lightningFlash = Math.max(0, this.lightningFlash - dt * 5.2);
    if (p.lightningRate > 0) {
      this.nextLightningIn -= dt;
      if (this.nextLightningIn <= 0) {
        this.lightningFlash = 0.75 + Math.random() * 0.45;
        const meanInterval = 60 / p.lightningRate;
        this.nextLightningIn = meanInterval * (0.35 + Math.random() * 1.3);
      }
    } else {
      this.nextLightningIn = 3;
    }

    this.applyAtmosphereVisuals(cameraPos, aircraftVel, dt);
  }

  private applyAtmosphereVisuals(cameraPos: THREE.Vector3, aircraftVel: THREE.Vector3, dt: number): void {
    const p = this.preset;
    const h = this.state.timeHours;
    const stormDark = p.cloudDarkness;

    // Only recompute sky vertex colors & lighting when sun angle, weather, or lightning actually changed
    const needSkyUpdate =
      this.skyDirty ||
      Math.abs(h - this.lastSkyHour) > 0.004 ||
      Math.abs(stormDark - this.lastSkyDark) > 0.001 ||
      Math.abs(this.lightningFlash - this.lastSkyFlash) > 0.005;

    let dayFactor = 1;
    let twilightFactor = 0;

    if (needSkyUpdate) {
      this.skyDirty = false;
      this.lastSkyHour = h;
      this.lastSkyDark = stormDark;
      this.lastSkyFlash = this.lightningFlash;

      this.currentSolar = computeSolarAndSidereal(h, this.dayOfYear, this.declRad);
      const sunElev = this.currentSolar.elevRad;

      dayFactor = Math.max(0, Math.min(1, (sunElev + 0.06) / 0.36));
      twilightFactor = Math.max(0, 1 - Math.abs(sunElev - 0.04) / 0.22);
      // Street lights & car headlights fade in smoothly through dusk (+5° -> -4.5° sun elev)
      this.currentNightFactor = Math.max(0, Math.min(1, (0.09 - sunElev) / 0.17));

      this.cZenith.copy(C_NIGHT_ZENITH).lerp(C_DAY_ZENITH, dayFactor);
      this.cHorizon.copy(C_NIGHT_HORIZON).lerp(C_DAY_HORIZON, dayFactor);
      if (twilightFactor > 0) {
        this.cZenith.lerp(C_DUSK_ZENITH, twilightFactor * 0.55);
        this.cHorizon.lerp(C_DUSK_HORIZON, twilightFactor * 0.72);
      }

      this.cTmp.copy(C_STORM_NIGHT).lerp(C_STORM_SKY, 0.25 + 0.75 * dayFactor);
      this.cZenith.lerp(this.cTmp, stormDark * 0.88);
      this.cHorizon.lerp(this.cTmp, stormDark * 0.85);

      if (this.lightningFlash > 0.01) {
        this.cHorizon.lerp(C_LIGHTNING_H, Math.min(0.85, this.lightningFlash * 0.7));
        this.cZenith.lerp(C_LIGHTNING_Z, Math.min(0.8, this.lightningFlash * 0.55));
      }

      const pos = this.skyGeo.attributes.position;
      const colAttr = this.skyGeo.attributes.color as THREE.BufferAttribute;
      const arr = colAttr.array as Float32Array;
      for (let i = 0; i < pos.count; i++) {
        const t = Math.max(0, Math.min(1, pos.getY(i) / this.skyRadius));
        this.cTmp.copy(this.cHorizon).lerp(this.cZenith, Math.pow(t, 0.55));
        arr[i * 3] = this.cTmp.r;
        arr[i * 3 + 1] = this.cTmp.g;
        arr[i * 3 + 2] = this.cTmp.b;
      }
      colAttr.needsUpdate = true;

      this.scene.background = this.cHorizon;
      this.fog.color.copy(this.cHorizon);
      const effVisM = this.getEffectiveVisibilityM();
      this.fog.density = Math.max(0.000009, 2.35 / effVisM);

      if (this.currentSolar.dirY > -0.05) {
        this.cSun.copy(C_SUN_DAY).lerp(C_SUN_TWILIGHT, twilightFactor * 0.75);
        this.sunLight.color.copy(this.cSun);
        this.sunLight.intensity = (0.25 + 1.25 * dayFactor) * (1 - stormDark * 0.65) + this.lightningFlash * 2.2;
      } else {
        this.sunLight.color.set('#7fa2d6');
        this.sunLight.intensity = 0.22 * (1 - stormDark * 0.5) + this.lightningFlash * 2.6;
      }

      // Modulate ground shadow intensity smoothly by solar elevation (time of day) & cloud cover
      const elevShadow = Math.max(0, Math.min(1, (sunElev - 0.015) / 0.35));
      const weatherShadow = Math.max(0, 1 - stormDark * 0.88);
      const shadowStrength = elevShadow * weatherShadow;
      this.sunLight.castShadow = shadowStrength > 0.06;
      this.sunLight.shadow.intensity = Math.min(0.92, shadowStrength * 0.92);

      this.hemiLight.color.copy(this.cZenith).lerp(this.cHorizon, 0.5);
      this.cGroundHemi.copy(C_GROUND_NIGHT).lerp(C_GROUND_DAY, dayFactor * (1 - stormDark * 0.5));
      this.hemiLight.groundColor.copy(this.cGroundHemi);
      this.hemiLight.intensity = 0.22 + 0.65 * dayFactor * (1 - stormDark * 0.35) + this.lightningFlash * 1.1;

      const cloudBright = 0.96 - stormDark * 0.55;
      const nightDim = 0.22 + 0.78 * dayFactor;
      const cVal = Math.min(1, cloudBright * nightDim + this.lightningFlash * 0.5);
      const u = this.cloudSharedUniforms;
      u.uTopColor.value.setRGB(
        cVal,
        cVal * (1 - twilightFactor * 0.14),
        cVal * (1 - twilightFactor * 0.26),
      );
      const bVal = cVal * (0.64 - stormDark * 0.18);
      u.uBottomColor.value.setRGB(
        bVal * (1 - twilightFactor * 0.04),
        bVal * (1 - twilightFactor * 0.08),
        Math.min(1, bVal * 1.08 * (1 - twilightFactor * 0.10)),
      );
      u.uFogColor.value.copy(this.cHorizon);
      u.uFogDensity.value = this.fog.density;
      u.uCoverage.value = p.cloudDensity;
      u.uSunDir.value.set(
        this.currentSolar.dirX,
        Math.max(0.08, this.currentSolar.dirY),
        this.currentSolar.dirZ,
      ).normalize();
      this.cirrusMat.uniforms.uCirrusOpacity.value =
        p.cloudDensity > 0.01 ? (0.14 + (1 - p.cloudDarkness) * 0.16) * (0.25 + 0.75 * dayFactor) : 0;
    }

    // Keep sunLight shadow frustum anchored around the aircraft (snapped to prevent shadow shimmer)
    const sol = this.currentSolar;
    const shadowR = Math.min(3400, Math.max(650, Math.round((cameraPos.y * 1.2 + 600) / 100) * 100));
    if (Math.abs(shadowR - this.lastShadowR) >= 200) {
      this.lastShadowR = shadowR;
      const sc = this.sunLight.shadow.camera;
      sc.left = -shadowR;
      sc.right = shadowR;
      sc.top = shadowR;
      sc.bottom = -shadowR;
      sc.updateProjectionMatrix();
    }
    const snap = Math.max(8, Math.round(shadowR / 96));
    const tx = Math.round(cameraPos.x / snap) * snap;
    const ty = Math.max(0, Math.round((cameraPos.y - 300) / 50) * 50);
    const tz = Math.round(cameraPos.z / snap) * snap;
    this.sunLight.target.position.set(tx, ty, tz);
    if (sol.dirY > -0.05) {
      const sDist = 5500;
      const sy = Math.max(0.11, sol.dirY);
      const hLen = Math.hypot(sol.dirX, sol.dirZ) || 1;
      const hScale = Math.sqrt(Math.max(0, 1 - sy * sy)) / hLen;
      this.sunLight.position.set(tx + sol.dirX * hScale * sDist, ty + sy * sDist, tz + sol.dirZ * hScale * sDist);
    } else {
      this.sunLight.position.set(tx - 2500, ty + 4500, tz - 3000);
    }

    // Multi-slice volumetric FBM cloud deck + high cirrus veil (back-to-front sorted by camera altitude)
    const showClouds = p.cloudDensity > 0.01;
    this.cloudGroup.visible = showClouds;
    if (showClouds) {
      const fromRad = this.state.windFromDeg * DEG_TO_RAD;
      const driftSpeed = Math.max(3, this.state.windSpeedKt * KT_TO_MPS) * 0.55;
      const driftX = Math.sin(fromRad) * driftSpeed * this.simTime;
      const driftZ = -Math.cos(fromRad) * driftSpeed * this.simTime;

      const u = this.cloudSharedUniforms;
      u.uCamPos.value.copy(cameraPos);
      u.uWindOffset.value.set(driftX, driftZ);
      u.uCoverage.value = p.cloudDensity;

      const thicknessM = 720 + p.cloudDensity * 760;
      for (let i = 0; i < this.cloudSlices.length; i++) {
        const s = this.cloudSlices[i];
        const sy = p.cloudBaseM + s.frac * thicknessM;
        s.mesh.position.set(cameraPos.x, sy, cameraPos.z);
        // Back-to-front draw order relative to camera altitude (works from below, inside, and FL350 above)
        const distY = Math.abs(sy - cameraPos.y);
        s.mesh.renderOrder = 10 - Math.min(8, Math.round((distY / 2200) * 8));
      }
      this.cirrusMesh.position.set(cameraPos.x, 9600, cameraPos.z);
      this.cirrusMesh.renderOrder = cameraPos.y > 9600 ? 11 : 1;
    }

    // 3D Rain streaks around cockpit
    this.rainLines.visible = p.rainIntensity > 0.05;
    if (this.rainLines.visible) {
      this.rainMat.opacity = Math.min(0.65, p.rainIntensity * 0.55);
      const fromRad = this.state.windFromDeg * DEG_TO_RAD;
      const wMps = p.baseWindKt * KT_TO_MPS;
      const relVx = -Math.sin(fromRad) * wMps - aircraftVel.x * 0.35;
      const relVz = Math.cos(fromRad) * wMps - aircraftVel.z * 0.35;
      const activeCount = Math.floor(this.rainDrops.length * p.rainIntensity);

      for (let i = 0; i < this.rainDrops.length; i++) {
        const d = this.rainDrops[i];
        const o = i * 6;
        if (i >= activeCount) {
          this.rainPos[o] = this.rainPos[o + 3] = 0;
          this.rainPos[o + 1] = this.rainPos[o + 4] = -99999;
          this.rainPos[o + 2] = this.rainPos[o + 5] = 0;
          continue;
        }
        d.x += relVx * dt;
        d.y -= d.speed * dt;
        d.z += relVz * dt;

        if (d.x > 26) d.x -= 52;
        if (d.x < -26) d.x += 52;
        if (d.z > 26) d.z -= 52;
        if (d.z < -26) d.z += 52;
        if (d.y < -15) d.y += 30;
        if (d.y > 15) d.y -= 30;

        const wx = cameraPos.x + d.x;
        const wy = cameraPos.y + d.y;
        const wz = cameraPos.z + d.z;
        const streakT = 0.032;
        this.rainPos[o] = wx;
        this.rainPos[o + 1] = wy;
        this.rainPos[o + 2] = wz;
        this.rainPos[o + 3] = wx - relVx * streakT;
        this.rainPos[o + 4] = wy + d.speed * streakT;
        this.rainPos[o + 5] = wz - relVz * streakT;
      }
      (this.rainLines.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }
}
