import { DEG_TO_RAD, M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { FlightDestination, RegionMetadata } from '../world/types';

export interface FirSpec {
  icao: string;
  name: string;
  freq: string;
  lat: number;
  lon: number;
}

export interface NavFixSpec {
  ident: string;
  lat: number;
  lon: number;
}

export interface GeneratedRouteWaypoint {
  ident: string;
  x: number;
  z: number;
  lat: number;
  lon: number;
  firIcao: string;
}

export interface FiledIfrFlightPlan {
  originIcao: string;
  destIcao: string;
  destRunway: string;
  cruiseAltFt: number;
  squawk: string;
  waypoints: GeneratedRouteWaypoint[];
  firs: FirSpec[];
  totalDistNm: number;
}

/** Major European ACC / FIR control centers (nearest-center Voronoi regions) */
export const EUROPEAN_FIRS: FirSpec[] = [
  { icao: 'LKAA', name: 'Praha Radar', freq: '120.525', lat: 49.85, lon: 15.35 },
  { icao: 'LOVV', name: 'Wien Radar', freq: '128.705', lat: 47.65, lon: 14.30 },
  { icao: 'LZBB', name: 'Bratislava Radar', freq: '120.905', lat: 48.65, lon: 19.30 },
  { icao: 'EDMM', name: 'München Radar', freq: '125.875', lat: 48.80, lon: 11.40 },
  { icao: 'EDGG', name: 'Langen Radar', freq: '127.055', lat: 50.40, lon: 8.60 },
  { icao: 'EDWW', name: 'Bremen Radar', freq: '123.930', lat: 52.85, lon: 11.30 },
  { icao: 'EPWW', name: 'Warszawa Radar', freq: '127.455', lat: 52.10, lon: 19.40 },
  { icao: 'LHCC', name: 'Budapest Radar', freq: '133.205', lat: 47.20, lon: 19.50 },
  { icao: 'LSAS', name: 'Swiss Radar', freq: '133.405', lat: 46.85, lon: 8.20 },
  { icao: 'LIMM', name: 'Milano Radar', freq: '126.305', lat: 45.35, lon: 9.20 },
  { icao: 'LIPP', name: 'Padova Radar', freq: '124.150', lat: 45.60, lon: 12.20 },
  { icao: 'LIRR', name: 'Roma Radar', freq: '124.205', lat: 41.60, lon: 13.00 },
  { icao: 'LIBB', name: 'Brindisi Radar', freq: '125.175', lat: 40.30, lon: 16.90 },
  { icao: 'LDZO', name: 'Zagreb Radar', freq: '120.705', lat: 45.30, lon: 15.80 },
  { icao: 'LFEE', name: 'Reims Control', freq: '132.455', lat: 48.70, lon: 5.30 },
  { icao: 'LFFF', name: 'Paris Control', freq: '125.705', lat: 48.60, lon: 2.10 },
  { icao: 'LFMM', name: 'Marseille Control', freq: '126.755', lat: 44.10, lon: 5.50 },
  { icao: 'EHAA', name: 'Amsterdam Radar', freq: '124.305', lat: 52.30, lon: 5.20 },
  { icao: 'EBBU', name: 'Brussels Control', freq: '128.805', lat: 50.65, lon: 4.50 },
  { icao: 'EGTT', name: 'London Control', freq: '127.105', lat: 52.10, lon: -1.30 },
  { icao: 'EGPX', name: 'Scottish Control', freq: '129.225', lat: 56.90, lon: -3.50 },
  { icao: 'EISN', name: 'Shannon Control', freq: '131.155', lat: 53.20, lon: -7.50 },
  { icao: 'LECB', name: 'Barcelona Control', freq: '127.705', lat: 41.40, lon: 1.90 },
  { icao: 'LECM', name: 'Madrid Control', freq: '133.755', lat: 40.50, lon: -3.70 },
  { icao: 'LPPC', name: 'Lisboa Control', freq: '125.555', lat: 39.20, lon: -8.60 },
  { icao: 'LGGG', name: 'Athens Control', freq: '124.475', lat: 38.40, lon: 23.40 },
  { icao: 'EKDK', name: 'København Control', freq: '126.055', lat: 55.80, lon: 11.40 },
  { icao: 'ESAA', name: 'Sweden Control', freq: '126.655', lat: 59.10, lon: 16.50 },
  { icao: 'ENOR', name: 'Norway Control', freq: '120.455', lat: 60.40, lon: 10.50 },
  { icao: 'EFIN', name: 'Helsinki Radar', freq: '121.305', lat: 60.80, lon: 24.80 },
];

/** Curated network of real European IFR 5-letter waypoints and VOR/DME navaids */
export const EUROPEAN_NAV_FIXES: NavFixSpec[] = [
  // Czechia
  { ident: 'VOZ', lat: 49.532, lon: 14.875 },
  { ident: 'BALTU', lat: 49.045, lon: 14.432 },
  { ident: 'MIKOV', lat: 48.795, lon: 16.652 },
  { ident: 'BNO', lat: 49.150, lon: 16.692 },
  { ident: 'OKG', lat: 50.065, lon: 12.406 },
  { ident: 'ARTUP', lat: 50.562, lon: 13.790 },
  { ident: 'RASIM', lat: 50.618, lon: 14.985 },
  { ident: 'LOMKI', lat: 49.948, lon: 17.890 },
  { ident: 'DEDOM', lat: 49.455, lon: 13.105 },
  // Austria & Alps
  { ident: 'TULSI', lat: 47.625, lon: 12.115 },
  { ident: 'RTT', lat: 47.431, lon: 11.940 },
  { ident: 'VIW', lat: 48.111, lon: 16.571 },
  { ident: 'GRZ', lat: 46.955, lon: 15.449 },
  { ident: 'KFT', lat: 46.649, lon: 14.337 },
  { ident: 'SBG', lat: 47.818, lon: 12.987 },
  { ident: 'VENEN', lat: 48.550, lon: 15.120 },
  // Germany
  { ident: 'ERUKI', lat: 49.365, lon: 11.610 },
  { ident: 'DKB', lat: 49.143, lon: 10.238 },
  { ident: 'TGO', lat: 48.618, lon: 9.259 },
  { ident: 'PSA', lat: 49.862, lon: 9.348 },
  { ident: 'FUL', lat: 50.592, lon: 9.572 },
  { ident: 'WRB', lat: 51.506, lon: 9.111 },
  { ident: 'MAG', lat: 52.100, lon: 11.630 },
  { ident: 'DRN', lat: 51.015, lon: 13.598 },
  { ident: 'HAM', lat: 53.685, lon: 10.205 },
  { ident: 'KPT', lat: 47.746, lon: 10.350 },
  // Switzerland
  { ident: 'TRA', lat: 47.689, lon: 8.437 },
  { ident: 'WIL', lat: 47.178, lon: 7.906 },
  { ident: 'MOLUS', lat: 46.445, lon: 6.445 },
  { ident: 'ODINA', lat: 45.950, lon: 9.050 },
  // Italy
  { ident: 'BZO', lat: 46.464, lon: 11.322 },
  { ident: 'VIC', lat: 45.550, lon: 11.650 },
  { ident: 'CHI', lat: 45.071, lon: 12.281 },
  { ident: 'BOA', lat: 44.537, lon: 11.290 },
  { ident: 'FRZ', lat: 43.838, lon: 11.201 },
  { ident: 'ANC', lat: 43.617, lon: 13.362 },
  { ident: 'TAQ', lat: 42.215, lon: 11.732 },
  { ident: 'LAT', lat: 41.541, lon: 12.918 },
  { ident: 'TEA', lat: 41.251, lon: 14.072 },
  { ident: 'SOR', lat: 40.627, lon: 14.376 },
  { ident: 'BAR', lat: 41.139, lon: 16.760 },
  { ident: 'BRN', lat: 40.658, lon: 17.947 },
  { ident: 'PAL', lat: 38.181, lon: 13.099 },
  { ident: 'CAT', lat: 37.467, lon: 15.066 },
  { ident: 'GEN', lat: 44.424, lon: 8.855 },
  { ident: 'TOP', lat: 44.925, lon: 7.861 },
  // France & Benelux
  { ident: 'DIK', lat: 49.861, lon: 6.130 },
  { ident: 'REM', lat: 49.312, lon: 4.045 },
  { ident: 'CLM', lat: 48.845, lon: 3.014 },
  { ident: 'MOU', lat: 46.706, lon: 3.631 },
  { ident: 'MTL', lat: 44.555, lon: 4.780 },
  { ident: 'NIZ', lat: 43.658, lon: 7.216 },
  { ident: 'LGL', lat: 48.791, lon: 0.530 },
  { ident: 'PAM', lat: 52.335, lon: 5.092 },
  { ident: 'NIK', lat: 51.165, lon: 4.184 },
  // UK & Ireland
  { ident: 'DET', lat: 51.304, lon: 0.597 },
  { ident: 'BPK', lat: 51.750, lon: -0.107 },
  { ident: 'DTY', lat: 52.180, lon: -1.114 },
  { ident: 'TNT', lat: 53.054, lon: -1.670 },
  { ident: 'POL', lat: 53.744, lon: -2.103 },
  { ident: 'TLA', lat: 55.499, lon: -3.353 },
  { ident: 'PTH', lat: 56.439, lon: -3.372 },
  { ident: 'ADN', lat: 57.310, lon: -2.267 },
  { ident: 'INS', lat: 57.542, lon: -4.047 },
  { ident: 'WIK', lat: 58.459, lon: -3.093 },
  { ident: 'DUB', lat: 53.499, lon: -6.307 },
  // Spain, Portugal, Greece, Balkans, Poland, Hungary, Scandinavia
  { ident: 'BCN', lat: 41.307, lon: 2.108 },
  { ident: 'ZMR', lat: 41.530, lon: -5.640 },
  { ident: 'RBO', lat: 40.854, lon: -3.247 },
  { ident: 'LIS', lat: 38.887, lon: -9.163 },
  { ident: 'ZAG', lat: 45.896, lon: 16.068 },
  { ident: 'BUD', lat: 47.437, lon: 19.256 },
  { ident: 'WAR', lat: 52.166, lon: 20.967 },
  { ident: 'KRA', lat: 50.078, lon: 19.785 },
  { ident: 'KOR', lat: 37.940, lon: 22.930 },
  { ident: 'KAS', lat: 55.591, lon: 12.614 },
  { ident: 'ARS', lat: 59.586, lon: 17.919 },
  { ident: 'OSL', lat: 60.194, lon: 11.100 },
  { ident: 'HEL', lat: 60.317, lon: 24.963 },
];

/** Resolve which European FIR / ACC controls the given geographic coordinate */
export function getFirAtLatLon(lat: number, lon: number): FirSpec {
  const cosLat = Math.cos(lat * DEG_TO_RAD);
  let best = EUROPEAN_FIRS[0];
  let bestD2 = Infinity;
  for (let i = 0; i < EUROPEAN_FIRS.length; i++) {
    const f = EUROPEAN_FIRS[i];
    const dLat = f.lat - lat;
    const dLon = (f.lon - lon) * cosLat;
    const d2 = dLat * dLat + dLon * dLon;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = f;
    }
  }
  return best;
}

/** Resolve which European FIR / ACC controls a world (x, z) position */
export function getFirAtXZ(x: number, z: number, meta: RegionMetadata): FirSpec {
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos(meta.originLat * DEG_TO_RAD);
  const lat = meta.originLat - z / mPerLat;
  const lon = meta.originLon + x / mPerLon;
  return getFirAtLatLon(lat, lon);
}

let dynamicEuropeanNavaids: NavFixSpec[] = [];

/** Merge dynamically fetched European ICAO VOR/DME navaids into the IFR route planner */
export function setDynamicEuropeanNavaids(fixes: NavFixSpec[]): void {
  dynamicEuropeanNavaids = fixes;
}

/** Format altitude as Flight Level (FLxxx) above 5000 ft, or feet below */
export function fmtAltOrFl(altFt: number): string {
  const rounded = Math.round(altFt / 500) * 500;
  if (rounded >= 6000) {
    return `FL${String(Math.round(rounded / 100)).padStart(3, '0')}`;
  }
  return `${rounded} ft`;
}

/** Real-world terrain-safe valley/sea approach corridors for mountainous European airports */
const REAL_APPROACH_CORRIDORS: Record<string, { ident: string; lat: number; lon: number }[]> = {
  // Innsbruck RWY 26: Famous LOC/DME East Inn Valley approach (Rattenberg -> Absam -> OEJ final, clears Karwendel Alps)
  LOWI_26: [
    { ident: 'RTT', lat: 47.431, lon: 11.940 },
    { ident: 'AB', lat: 47.291, lon: 11.503 },
    { ident: 'OEJ', lat: 47.269, lon: 11.418 },
  ],
  // Innsbruck RWY 08: Inn Valley West corridor
  LOWI_08: [
    { ident: 'KTI', lat: 47.274, lon: 11.020 },
    { ident: 'INN08', lat: 47.258, lon: 11.245 },
  ],
  // Bolzano RWY 01: Adige Valley approach from South
  LIPB_01: [
    { ident: 'TRN', lat: 46.070, lon: 11.120 },
    { ident: 'BZO01', lat: 46.365, lon: 11.300 },
  ],
  // Bolzano RWY 19: Isarco Valley from North
  LIPB_19: [
    { ident: 'BRX', lat: 46.690, lon: 11.610 },
    { ident: 'BZO19', lat: 46.535, lon: 11.355 },
  ],
  // Salzburg RWY 15: North plain approach avoiding Untersberg massif
  LOWS_15: [
    { ident: 'SBG', lat: 47.960, lon: 12.900 },
    { ident: 'SI15', lat: 47.880, lon: 12.962 },
  ],
  // Nice RWY 04L/04R: Mediterranean sea approach clear of Maritime Alps
  LFMN_04L: [
    { ident: 'MUS', lat: 43.515, lon: 7.050 },
    { ident: 'NC04', lat: 43.588, lon: 7.125 },
  ],
  LFMN_04R: [
    { ident: 'MUS', lat: 43.515, lon: 7.050 },
    { ident: 'NC04', lat: 43.588, lon: 7.125 },
  ],
  // Geneva RWY 22 & 04: Lake Geneva corridor between Jura and Alps
  LSGG_22: [
    { ident: 'SPR', lat: 46.405, lon: 6.435 },
    { ident: 'GV22', lat: 46.310, lon: 6.235 },
  ],
  LSGG_04: [
    { ident: 'PAS', lat: 46.055, lon: 5.935 },
    { ident: 'GV04', lat: 46.165, lon: 6.025 },
  ],
  // Palermo RWY 25: Sea approach clear of Monte Pellegrino
  LICJ_25: [
    { ident: 'PRS', lat: 38.245, lon: 13.340 },
    { ident: 'PM25', lat: 38.200, lon: 13.215 },
  ],
};

/** Return terrain-safe real-world approach corridor fixes for mountainous airports if available */
export function getRealApproachWaypoints(
  icao: string,
  runwayIdent: string,
  meta: RegionMetadata,
): { ident: string; x: number; z: number }[] | null {
  const key = `${icao.toUpperCase()}_${runwayIdent.toUpperCase()}`;
  const fixes = REAL_APPROACH_CORRIDORS[key];
  if (!fixes) return null;
  const mPerLon = 111320 * Math.cos(meta.originLat * DEG_TO_RAD);
  return fixes.map((f) => ({
    ident: f.ident,
    x: Math.round((f.lon - meta.originLon) * mPerLon),
    z: Math.round(-(f.lat - meta.originLat) * 111320),
  }));
}

/** Estimate Minimum Off-Route Altitude (MORA, ft) along a European route corridor for terrain clearance */
function estimateRouteMoraFt(
  originX: number,
  originZ: number,
  destX: number,
  destZ: number,
  meta: RegionMetadata,
): number {
  const mPerLon = 111320 * Math.cos(meta.originLat * DEG_TO_RAD);
  let maxMoraFt = 5000;
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const x = originX + (destX - originX) * t;
    const z = originZ + (destZ - originZ) * t;
    const lat = meta.originLat - z / 111320;
    const lon = meta.originLon + x / mPerLon;

    // High Alps (Switzerland, Tyrol, Dolomites, Mont Blanc, Hohe Tauern)
    if (lat >= 45.3 && lat <= 47.7 && lon >= 6.0 && lon <= 14.8) {
      maxMoraFt = Math.max(maxMoraFt, 15000);
    } else if (lat >= 42.2 && lat <= 43.3 && lon >= -1.5 && lon <= 2.8) {
      // Pyrenees
      maxMoraFt = Math.max(maxMoraFt, 13000);
    } else if (
      (lat >= 44.0 && lat <= 47.9 && lon >= 5.2 && lon <= 16.0) ||
      (lat >= 48.6 && lat <= 49.4 && lon >= 19.2 && lon <= 20.8)
    ) {
      // Alpine foothills & High Tatras
      maxMoraFt = Math.max(maxMoraFt, 10000);
    } else if (
      (lat >= 56.2 && lat <= 58.2 && lon >= -5.8 && lon <= -2.8) ||
      (lat >= 40.5 && lat <= 44.3 && lon >= 11.0 && lon <= 15.8) ||
      (lat >= 59.5 && lat <= 64.0 && lon >= 5.5 && lon <= 11.5)
    ) {
      // Scottish Highlands, Apennines, Norwegian mountains
      maxMoraFt = Math.max(maxMoraFt, 8500);
    }
  }
  return maxMoraFt;
}

/**
 * Generate a realistic European IFR flight plan from current position/airport to destination:
 * - Selects an appropriate ICAO semicircular cruise level (odd Eastbound, even Westbound) with MORA terrain clearance
 * - Chains real European 5-letter waypoints / VORs smoothly along the route corridor
 * - Computes the exact ordered list of traversed FIRs (e.g. LKAA -> LOVV -> LIPP -> LIRR)
 */
export function generateIfrFlightPlan(
  originX: number,
  originZ: number,
  originIcao: string,
  destination: FlightDestination,
  meta: RegionMetadata,
  serviceCeilingFt = 36000,
): FiledIfrFlightPlan {
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos(meta.originLat * DEG_TO_RAD);
  const toXZ = (lat: number, lon: number): [number, number] => [
    Math.round((lon - meta.originLon) * mPerLon),
    Math.round(-(lat - meta.originLat) * mPerLat),
  ];

  const dx = destination.x - originX;
  const dz = destination.z - originZ;
  const totalDistM = Math.hypot(dx, dz);
  const totalDistNm = totalDistM * M_TO_NM;
  const routeTrackDeg = ((Math.atan2(dx, -dz) * RAD_TO_DEG) + 360) % 360;
  const eastbound = routeTrackDeg < 180;

  // Choose realistic cruise altitude scaled by distance, enforcing minimum terrain clearance (MORA)
  const routeMoraFt = estimateRouteMoraFt(originX, originZ, destination.x, destination.z, meta);
  let baseFl: number;
  if (totalDistNm < 55) baseFl = 50;
  else if (totalDistNm < 120) baseFl = 90;
  else if (totalDistNm < 220) baseFl = 180;
  else if (totalDistNm < 380) baseFl = 280;
  else baseFl = 350;

  baseFl = Math.max(baseFl, Math.ceil(routeMoraFt / 1000) * 10);
  const maxCruiseFl = Math.max(50, Math.floor((serviceCeilingFt - 1500) / 1000) * 10);
  baseFl = Math.min(baseFl, maxCruiseFl);

  // Adjust FL parity (odd tens for eastbound 000-179°, even tens for westbound 180-359°)
  let flTens = Math.round(baseFl / 10);
  if (baseFl >= 60) {
    const isOdd = flTens % 2 === 1;
    if (eastbound && !isOdd) flTens = flTens * 10 + 10 <= maxCruiseFl ? flTens + 1 : Math.max(5, flTens - 1);
    else if (!eastbound && isOdd) flTens = flTens * 10 + 10 <= maxCruiseFl ? flTens + 1 : Math.max(6, flTens - 1);
  }
  const cruiseAltFt = Math.min(serviceCeilingFt, flTens * 1000);

  // Project all fixes and find those inside a smooth route corridor
  const ux = totalDistM > 1 ? dx / totalDistM : 0;
  const uz = totalDistM > 1 ? dz / totalDistM : -1;
  const rx = -uz;
  const rz = ux;

  const targetCount = totalDistNm < 70 ? 1 : totalDistNm < 180 ? 2 : totalDistNm < 360 ? 3 : totalDistNm < 600 ? 4 : 5;
  const maxCrossM = Math.max(45000, Math.min(135000, totalDistM * 0.16));
  const minMarginM = Math.min(35000, totalDistM * 0.12);

  interface FixCand {
    fix: NavFixSpec;
    x: number;
    z: number;
    alongM: number;
    absCrossM: number;
  }

  const candidates: FixCand[] = [];
  const allFixes = dynamicEuropeanNavaids.length > 0
    ? [...EUROPEAN_NAV_FIXES, ...dynamicEuropeanNavaids]
    : EUROPEAN_NAV_FIXES;
  for (const fix of allFixes) {
    const [fx, fz] = toXZ(fix.lat, fix.lon);
    const vx = fx - originX;
    const vz = fz - originZ;
    const alongM = vx * ux + vz * uz;
    const absCrossM = Math.abs(vx * rx + vz * rz);
    if (alongM > minMarginM && alongM < totalDistM - minMarginM && absCrossM <= maxCrossM) {
      candidates.push({ fix, x: fx, z: fz, alongM, absCrossM });
    }
  }

  // Pick one best fix per evenly spaced route segment
  const chosen: GeneratedRouteWaypoint[] = [];
  const usedIdents = new Set<string>();

  for (let s = 1; s <= targetCount; s++) {
    const targetAlong = (totalDistM * s) / (targetCount + 1);
    const segTol = totalDistM / (targetCount + 1.4);
    let best: FixCand | null = null;
    let bestScore = Infinity;

    for (const c of candidates) {
      if (usedIdents.has(c.fix.ident)) continue;
      const alongErr = Math.abs(c.alongM - targetAlong);
      if (alongErr > segTol) continue;
      const score = alongErr * 0.75 + c.absCrossM * 1.35;
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }

    if (best) {
      usedIdents.add(best.fix.ident);
      chosen.push({
        ident: best.fix.ident,
        x: best.x,
        z: best.z,
        lat: best.fix.lat,
        lon: best.fix.lon,
        firIcao: getFirAtLatLon(best.fix.lat, best.fix.lon).icao,
      });
    }
  }

  // Sort strictly by along-track progress
  chosen.sort((a, b) => {
    const aa = (a.x - originX) * ux + (a.z - originZ) * uz;
    const bb = (b.x - originX) * ux + (b.z - originZ) * uz;
    return aa - bb;
  });

  // Sample ordered FIRs traversed along the entire route (every ~35 km)
  const firs: FirSpec[] = [];
  const seenFir = new Set<string>();
  const sampleSteps = Math.max(6, Math.ceil(totalDistM / 35000));
  for (let i = 0; i <= sampleSteps; i++) {
    const t = i / sampleSteps;
    const sx = originX + dx * t;
    const sz = originZ + dz * t;
    const fir = getFirAtXZ(sx, sz, meta);
    if (!seenFir.has(fir.icao)) {
      seenFir.add(fir.icao);
      firs.push(fir);
    }
  }

  // Deterministic realistic octal squawk code (e.g. 4215)
  const hash = Math.abs(Math.round(originX * 0.013 + destination.x * 0.017 + destination.z * 0.023));
  const d1 = 2 + (hash % 5);
  const d2 = (hash >> 3) % 8;
  const d3 = (hash >> 6) % 8;
  const d4 = (hash >> 9) % 8;
  const squawk = `${d1}${d2}${d3}${d4}`;

  return {
    originIcao,
    destIcao: destination.icao,
    destRunway: destination.runwayIdent,
    cruiseAltFt,
    squawk,
    waypoints: chosen,
    firs,
    totalDistNm,
  };
}
