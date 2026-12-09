import * as THREE from 'three';
import { DEG_TO_RAD } from '../physics/atmosphere';

export interface SolarPosition {
  dirX: number;
  dirY: number;
  dirZ: number;
  elevRad: number;
  azRad: number;
  lstDeg: number;
}

/**
 * Compute real astronomical Sun direction in simulator world coordinates (+X East, +Y Up, -Z North)
 * and Local Sidereal Time (LST) for the given local solar hour, calendar day, and observer lat/lon.
 */
export function computeSolarAndSidereal(
  timeHours: number,
  dayOfYear: number,
  declRad: number,
  latDeg = 49.82,
  lonDeg = 14.42,
): SolarPosition {
  const latRad = latDeg * DEG_TO_RAD;
  // Local hour angle: 0 at local solar noon (12.2h CET for Prague), negative morning (East), positive afternoon (West)
  const haRad = ((timeHours - 12.2) / 12) * Math.PI;

  const sinElev =
    Math.sin(latRad) * Math.sin(declRad) +
    Math.cos(latRad) * Math.cos(declRad) * Math.cos(haRad);
  const elevRad = Math.asin(Math.max(-1, Math.min(1, sinElev)));
  const cosElev = Math.max(1e-5, Math.cos(elevRad));

  // Real astronomical azimuth: 0 = North (-Z), 90° = East (+X), 180° = South (+Z), 270° = West (-X)
  const sinAz = (-Math.cos(declRad) * Math.sin(haRad)) / cosElev;
  const cosAz = (Math.sin(declRad) - Math.sin(latRad) * sinElev) / (Math.cos(latRad) * cosElev);
  const azRad = Math.atan2(sinAz, cosAz);

  const dirX = Math.cos(elevRad) * Math.sin(azRad);
  const dirY = Math.sin(elevRad);
  const dirZ = -Math.cos(elevRad) * Math.cos(azRad);

  // Approximate Local Sidereal Time (degrees): Sun RA advances ~0.9856°/day from vernal equinox (day 80)
  const sunRaDeg = (((dayOfYear - 80) * 0.985647) % 360 + 360) % 360;
  const lstDeg = ((sunRaDeg + (timeHours - 12.2) * 15 + (lonDeg - 14.42)) % 360 + 360) % 360;

  return { dirX, dirY, dirZ, elevRad, azRad, lstDeg };
}

/** Real bright navigational & constellation stars: [RA_hours, Dec_deg, magnitude, colorHex] */
const BRIGHT_STARS: [number, number, number, string][] = [
  // Brightest 1st magnitude stars
  [6.752, -16.716, -1.46, '#cadfff'], // Sirius
  [18.616, 38.784, 0.03, '#dcebff'],  // Vega
  [5.278, 45.998, 0.08, '#fff2c6'],   // Capella
  [14.261, 19.182, -0.05, '#ffcc88'], // Arcturus
  [5.242, -8.202, 0.13, '#bcd6ff'],   // Rigel
  [7.655, 5.225, 0.34, '#fff6df'],    // Procyon
  [5.919, 7.407, 0.45, '#ff9c66'],    // Betelgeuse
  [19.846, 8.868, 0.76, '#e5efff'],   // Altair
  [4.599, 16.509, 0.87, '#ffaa6e'],   // Aldebaran
  [13.420, -11.161, 0.98, '#b8d2ff'], // Spica
  [16.490, -26.432, 1.06, '#ff8652'], // Antares
  [7.755, 28.026, 1.14, '#ffd79b'],   // Pollux
  [20.691, 45.280, 1.25, '#e8f1ff'],  // Deneb
  [10.140, 11.967, 1.36, '#c6ddff'],  // Regulus
  [7.577, 31.888, 1.58, '#e3eeff'],   // Castor
  // Polaris & Ursa Major (Big Dipper)
  [2.530, 89.264, 1.98, '#fff4d6'],   // Polaris
  [11.062, 61.751, 1.79, '#ffd7a1'],  // Dubhe
  [11.031, 56.382, 2.37, '#dcebff'],  // Merak
  [11.897, 53.695, 2.44, '#e0eeff'],  // Phecda
  [12.257, 57.033, 3.31, '#e6f1ff'],  // Megrez
  [12.900, 55.960, 1.77, '#dceaff'],  // Alioth
  [13.399, 54.925, 2.23, '#e3eeff'],  // Mizar
  [13.792, 49.313, 1.86, '#bed6ff'],  // Alkaid
  // Orion belt & shoulders
  [5.419, 6.350, 1.64, '#bcd5ff'],    // Bellatrix
  [5.533, -0.299, 2.23, '#b8d2ff'],   // Mintaka
  [5.603, -1.202, 1.69, '#b8d2ff'],   // Alnilam
  [5.679, -1.943, 1.77, '#bcd5ff'],   // Alnitak
  [5.796, -9.670, 2.06, '#c2d9ff'],   // Saiph
  // Cassiopeia W
  [0.153, 59.150, 2.27, '#fff2d2'],   // Caph
  [0.675, 56.537, 2.23, '#ffd296'],   // Schedar
  [0.945, 60.717, 2.15, '#c4dcff'],   // Gamma Cas
  [1.430, 60.235, 2.68, '#e6f0ff'],   // Ruchbah
  [1.907, 63.670, 3.38, '#c6ddff'],   // Segin
  // Summer Triangle & Cygnus
  [19.512, 27.960, 3.08, '#ffd49b'],  // Albireo
];

interface OrbitalElements {
  /** Semi-major axis (AU) */
  a: number;
  /** Eccentricity */
  e: number;
  /** Inclination (deg) */
  i: number;
  /** Longitude of ascending node (deg) */
  omegaNode: number;
  /** Argument of perihelion (deg) */
  omegaPeri: number;
  /** Mean anomaly at J2000.0 (deg) */
  m0: number;
  /** Mean motion (deg/day) */
  n: number;
  color: string;
  size: number;
  brightness: number;
}

/** Real J2000.0 Keplerian orbital elements for Earth & the 5 naked-eye planets */
const EARTH_ORBIT: OrbitalElements = {
  a: 1.000001, e: 0.016709, i: 0.0, omegaNode: 0.0, omegaPeri: 102.937, m0: 357.529, n: 0.98560028,
  color: '#ffffff', size: 1, brightness: 1,
};

const PLANET_ORBITS: OrbitalElements[] = [
  // Mercury
  { a: 0.387098, e: 0.205635, i: 7.0049, omegaNode: 48.331, omegaPeri: 29.124, m0: 174.795, n: 4.09233445, color: '#e2dcd0', size: 7.5, brightness: 0.85 },
  // Venus (brightest evening/morning star)
  { a: 0.723330, e: 0.006773, i: 3.3947, omegaNode: 76.680, omegaPeri: 54.884, m0: 50.416, n: 1.60213034, color: '#fff8e3', size: 12.5, brightness: 1.35 },
  // Mars (unmistakable rusty orange-red)
  { a: 1.523688, e: 0.093405, i: 1.8497, omegaNode: 49.558, omegaPeri: 286.502, m0: 19.373, n: 0.52402068, color: '#ff8e5c', size: 9.5, brightness: 1.0 },
  // Jupiter (very bright creamy gold)
  { a: 5.20256, e: 0.048498, i: 1.3030, omegaNode: 100.464, omegaPeri: 273.867, m0: 20.020, n: 0.08308529, color: '#ffecc4', size: 11.5, brightness: 1.25 },
  // Saturn (pale golden)
  { a: 9.55475, e: 0.055546, i: 2.4889, omegaNode: 113.665, omegaPeri: 339.392, m0: 317.020, n: 0.03344414, color: '#f6d89c', size: 9.0, brightness: 0.92 },
];

/** Solve Kepler's equation and return heliocentric ecliptic (x, y, z) in AU */
function solveHeliocentric(el: OrbitalElements, daysSinceJ2000: number): [number, number, number] {
  const M = ((el.m0 + el.n * daysSinceJ2000) % 360) * DEG_TO_RAD;
  let E = M + el.e * Math.sin(M) * (1 + el.e * Math.cos(M));
  // 2 Newton-Raphson iterations suffice for sub-arcminute precision
  for (let k = 0; k < 2; k++) {
    E -= (E - el.e * Math.sin(E) - M) / (1 - el.e * Math.cos(E));
  }
  const xv = el.a * (Math.cos(E) - el.e);
  const yv = el.a * Math.sqrt(1 - el.e * el.e) * Math.sin(E);

  const v = Math.atan2(yv, xv);
  const r = Math.hypot(xv, yv);
  const N = el.omegaNode * DEG_TO_RAD;
  const w = el.omegaPeri * DEG_TO_RAD;
  const inc = el.i * DEG_TO_RAD;
  const u = v + w;

  const cosN = Math.cos(N), sinN = Math.sin(N);
  const cosU = Math.cos(u), sinU = Math.sin(u);
  const cosI = Math.cos(inc), sinI = Math.sin(inc);

  const x = r * (cosN * cosU - sinN * sinU * cosI);
  const y = r * (sinN * cosU + cosN * sinU * cosI);
  const z = r * (sinU * sinI);
  return [x, y, z];
}

/** Convert J2000 equatorial (RA rad, Dec rad) to unit vector on our equatorial sky sphere */
function eqToSphereVec(raRad: number, decRad: number): [number, number, number] {
  const cosD = Math.cos(decRad);
  return [cosD * Math.cos(raRad), Math.sin(decRad), -cosD * Math.sin(raRad)];
}

/**
 * Procedural Celestial Sky:
 * - Accurate daytime Sun disc + atmospheric corona aligned with WeatherSystem sunLight
 * - 2,200+ procedural & real navigational stars (with subtle Milky Way band & spectral colors)
 * - 5 real naked-eye planets computed from J2000 Keplerian orbits for today's date (no labels)
 */
export class CelestialSky {
  readonly group = new THREE.Group();
  private readonly celestialSphere = new THREE.Group();
  private readonly starMat: THREE.ShaderMaterial;
  private readonly planetMat: THREE.ShaderMaterial;
  private readonly sunMesh: THREE.Mesh;
  private readonly sunMat: THREE.ShaderMaterial;

  private readonly tmpQuatLat = new THREE.Quaternion();
  private readonly tmpQuatLst = new THREE.Quaternion();
  private readonly axisX = new THREE.Vector3(1, 0, 0);
  private readonly axisY = new THREE.Vector3(0, 1, 0);

  constructor(pixelRatio: number) {
    const pr = Math.min(2, pixelRatio);

    // 1. Equatorial starfield (real bright stars + procedural background + subtle Milky Way)
    const procCount = 2200;
    const totalStars = BRIGHT_STARS.length + procCount;
    const starPos = new Float32Array(totalStars * 3);
    const starCol = new Float32Array(totalStars * 3);
    const starSize = new Float32Array(totalStars);
    const starPhase = new Float32Array(totalStars);

    const tmpC = new THREE.Color();
    let idx = 0;

    for (const [raH, decD, mag, hex] of BRIGHT_STARS) {
      const [x, y, z] = eqToSphereVec(raH * 15 * DEG_TO_RAD, decD * DEG_TO_RAD);
      starPos[idx * 3] = x;
      starPos[idx * 3 + 1] = y;
      starPos[idx * 3 + 2] = z;
      tmpC.set(hex);
      starCol[idx * 3] = tmpC.r;
      starCol[idx * 3 + 1] = tmpC.g;
      starCol[idx * 3 + 2] = tmpC.b;
      starSize[idx] = Math.max(2.6, (5.2 - mag) * 1.45) * pr;
      starPhase[idx] = idx * 1.37;
      idx++;
    }

    let seed = 424242;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const spectralHex = ['#b6d2ff', '#d6e6ff', '#f5f8ff', '#fff8e8', '#ffe4b8', '#ffc48a'];
    for (let i = 0; i < procCount; i++) {
      let raRad: number;
      let decRad: number;
      if (i < 520) {
        // Subtle Milky Way galactic band (~62.9° inclination to celestial equator)
        const galL = rand() * Math.PI * 2;
        const galB = (rand() + rand() + rand() - 1.5) * 0.22;
        const gx = Math.cos(galB) * Math.cos(galL);
        const gy = Math.sin(galB);
        const gz = Math.cos(galB) * Math.sin(galL);
        // Rotate galactic plane into equatorial frame
        const tilt = 62.9 * DEG_TO_RAD;
        const rx = gx;
        const ry = gy * Math.cos(tilt) - gz * Math.sin(tilt);
        const rz = gy * Math.sin(tilt) + gz * Math.cos(tilt);
        raRad = Math.atan2(rz, rx) + 282.85 * DEG_TO_RAD;
        decRad = Math.asin(Math.max(-1, Math.min(1, ry)));
      } else {
        raRad = rand() * Math.PI * 2;
        decRad = Math.asin(rand() * 2 - 1);
      }

      const [x, y, z] = eqToSphereVec(raRad, decRad);
      starPos[idx * 3] = x;
      starPos[idx * 3 + 1] = y;
      starPos[idx * 3 + 2] = z;

      const sIdx = Math.floor(Math.pow(rand(), 0.85) * spectralHex.length);
      tmpC.set(spectralHex[Math.min(spectralHex.length - 1, sIdx)]);
      const dim = 0.48 + Math.pow(rand(), 2.2) * 0.52;
      starCol[idx * 3] = tmpC.r * dim;
      starCol[idx * 3 + 1] = tmpC.g * dim;
      starCol[idx * 3 + 2] = tmpC.b * dim;
      starSize[idx] = (1.35 + Math.pow(rand(), 3.2) * 3.1) * pr;
      starPhase[idx] = rand() * Math.PI * 2;
      idx++;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSize, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhase, 1));

    this.starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: {
        uAlpha: { value: 0 },
        uTime: { value: 0 },
      },
      vertexShader: `
        attribute float aSize;
        attribute float aPhase;
        attribute vec3 color;
        uniform float uTime;
        varying vec3 vColor;
        varying float vTwinkle;
        varying float vWorldY;
        void main() {
          vColor = color;
          vTwinkle = 0.82 + 0.18 * sin(uTime * 2.4 + aPhase * 7.0);
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldY = normalize(worldPos.xyz - cameraPosition).y;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
          gl_PointSize = aSize;
        }
      `,
      fragmentShader: `
        uniform float uAlpha;
        varying vec3 vColor;
        varying float vTwinkle;
        varying float vWorldY;
        void main() {
          // Fade stars cleanly near & below the horizon
          float horiz = smoothstep(-0.01, 0.08, vWorldY);
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          float core = exp(-d * d * 18.0);
          float a = core * uAlpha * vTwinkle * horiz;
          if (a < 0.008) discard;
          gl_FragColor = vec4(vColor, a);
        }
      `,
    });
    const starPoints = new THREE.Points(starGeo, this.starMat);
    starPoints.frustumCulled = false;
    starPoints.renderOrder = -2;
    this.celestialSphere.add(starPoints);

    // 2. Real Keplerian Planets for current Julian Date (no labels!)
    const now = new Date();
    const jd = now.getTime() / 86400000 + 2440587.5;
    const daysSinceJ2000 = jd - 2451545.0;
    const obliq = 23.4393 * DEG_TO_RAD;
    const cosO = Math.cos(obliq);
    const sinO = Math.sin(obliq);
    const [ex, ey, ez] = solveHeliocentric(EARTH_ORBIT, daysSinceJ2000);

    const pPos = new Float32Array(PLANET_ORBITS.length * 3);
    const pCol = new Float32Array(PLANET_ORBITS.length * 3);
    const pSize = new Float32Array(PLANET_ORBITS.length);

    PLANET_ORBITS.forEach((pl, i) => {
      const [px, py, pz] = solveHeliocentric(pl, daysSinceJ2000);
      const gx = px - ex;
      const gy = py - ey;
      const gz = pz - ez;
      // Geocentric ecliptic -> equatorial J2000
      const eqX = gx;
      const eqY = gy * cosO - gz * sinO;
      const eqZ = gy * sinO + gz * cosO;
      const raRad = Math.atan2(eqY, eqX);
      const decRad = Math.atan2(eqZ, Math.hypot(eqX, eqY));
      const [sx, sy, sz] = eqToSphereVec(raRad, decRad);
      pPos[i * 3] = sx;
      pPos[i * 3 + 1] = sy;
      pPos[i * 3 + 2] = sz;
      tmpC.set(pl.color);
      pCol[i * 3] = tmpC.r * pl.brightness;
      pCol[i * 3 + 1] = tmpC.g * pl.brightness;
      pCol[i * 3 + 2] = tmpC.b * pl.brightness;
      pSize[i] = pl.size * pr;
    });

    const planetGeo = new THREE.BufferGeometry();
    planetGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    planetGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
    planetGeo.setAttribute('aSize', new THREE.BufferAttribute(pSize, 1));

    this.planetMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: {
        uAlpha: { value: 0 },
      },
      vertexShader: `
        attribute float aSize;
        attribute vec3 color;
        varying vec3 vColor;
        varying float vWorldY;
        void main() {
          vColor = color;
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldY = normalize(worldPos.xyz - cameraPosition).y;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
          gl_PointSize = aSize;
        }
      `,
      fragmentShader: `
        uniform float uAlpha;
        varying vec3 vColor;
        varying float vWorldY;
        void main() {
          float horiz = smoothstep(-0.005, 0.045, vWorldY);
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          // Crisp steady planetary disc + soft atmospheric halo (no twinkle)
          float disc = smoothstep(0.24, 0.08, d);
          float halo = exp(-d * d * 10.0) * 0.55;
          float a = clamp(disc + halo, 0.0, 1.0) * uAlpha * horiz;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor, a);
        }
      `,
    });
    const planetPoints = new THREE.Points(planetGeo, this.planetMat);
    planetPoints.frustumCulled = false;
    planetPoints.renderOrder = -1;
    this.celestialSphere.add(planetPoints);
    this.group.add(this.celestialSphere);

    // 3. Daytime Sun disc + warm atmospheric corona
    const sunGeo = new THREE.PlaneGeometry(1, 1);
    this.sunMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: {
        uColor: { value: new THREE.Color('#fff8e6') },
        uGlowColor: { value: new THREE.Color('#ffd38c') },
        uIntensity: { value: 1.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform vec3 uGlowColor;
        uniform float uIntensity;
        varying vec2 vUv;
        void main() {
          float d = length(vUv - vec2(0.5)) * 2.0;
          if (d > 1.0) discard;
          float disc = smoothstep(0.14, 0.09, d);
          float innerGlow = exp(-d * d * 9.0) * 0.65;
          float outerCorona = exp(-d * 3.2) * 0.35 * (1.0 - d);
          vec3 col = mix(uGlowColor, uColor, clamp(disc + innerGlow * 0.6, 0.0, 1.0));
          float a = clamp(disc + innerGlow + outerCorona, 0.0, 1.0) * uIntensity;
          if (a < 0.005) discard;
          gl_FragColor = vec4(col, a);
        }
      `,
    });
    this.sunMesh = new THREE.Mesh(sunGeo, this.sunMat);
    this.sunMesh.frustumCulled = false;
    this.sunMesh.renderOrder = -1;
    this.group.add(this.sunMesh);
  }

  update(
    cameraPos: THREE.Vector3,
    skyRadius: number,
    solar: SolarPosition,
    stormDark: number,
    simTimeSec: number,
    latDeg = 49.82,
  ): void {
    this.group.position.copy(cameraPos);
    const r = skyRadius * 0.86;

    // Rotate equatorial star & planet sphere by LST (around celestial pole) and observer latitude
    // In eqToSphereVec: RA=0 -> +X, RA=90° -> -Z, Dec=+90° (North Celestial Pole) -> +Y.
    // To put North Celestial Pole at North (-Z) elevated by latDeg, and Meridian (HA=0) at South (+Z):
    this.celestialSphere.scale.setScalar(r);
    this.tmpQuatLat.setFromAxisAngle(this.axisX, -(90 - latDeg) * DEG_TO_RAD);
    this.tmpQuatLst.setFromAxisAngle(this.axisY, (solar.lstDeg + 90) * DEG_TO_RAD);
    this.celestialSphere.quaternion.copy(this.tmpQuatLat).multiply(this.tmpQuatLst);

    // Smooth twilight/night visibility (planets emerge slightly earlier in twilight than faint stars)
    const clearSky = Math.max(0.05, 1 - stormDark * 0.92);
    const starVis = Math.max(0, Math.min(1, (-solar.elevRad - 0.02) / 0.15)) * clearSky;
    const planetVis = Math.max(0, Math.min(1, (0.04 - solar.elevRad) / 0.12)) * clearSky;

    this.starMat.uniforms.uAlpha.value = starVis;
    this.starMat.uniforms.uTime.value = simTimeSec;
    this.planetMat.uniforms.uAlpha.value = planetVis;
    this.celestialSphere.visible = planetVis > 0.01;

    // Daytime Sun disc & corona positioned at exact astronomical sun direction
    const sunAbove = Math.max(0, Math.min(1, (solar.elevRad + 0.03) / 0.08));
    const sunVis = sunAbove * Math.max(0.05, 1 - stormDark * 0.88);
    this.sunMesh.visible = sunVis > 0.01;
    if (this.sunMesh.visible) {
      this.sunMesh.position.set(solar.dirX * r, solar.dirY * r, solar.dirZ * r);
      this.sunMesh.lookAt(cameraPos);
      // Scale angular diameter (~11° full corona, ~0.9° bright solar disc)
      const quadSize = r * 0.24;
      this.sunMesh.scale.set(quadSize, quadSize, 1);

      const lowSun = Math.max(0, Math.min(1, 1 - solar.elevRad / 0.24));
      (this.sunMat.uniforms.uColor.value as THREE.Color).setRGB(1.0, 0.98 - lowSun * 0.22, 0.92 - lowSun * 0.55);
      (this.sunMat.uniforms.uGlowColor.value as THREE.Color).setRGB(1.0, 0.82 - lowSun * 0.34, 0.52 - lowSun * 0.36);
      this.sunMat.uniforms.uIntensity.value = sunVis;
    }
  }
}
