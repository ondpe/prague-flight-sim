import type { WeatherPreset } from './weather';

export interface ParsedMetar {
  raw: string;
  source: string;
  icao: string;
  windFromDeg: number;
  windVariable: boolean;
  windSpeedKt: number;
  windGustKt: number;
  visibilityM: number;
  cloudDensity: number;
  cloudBaseAglFt: number;
  cloudCoverText: string;
  cloudDarkness: number;
  rainIntensity: number;
  lightningRate: number;
  turbulence: number;
  qnhHpa: number;
  tempC: number | null;
  dewpointC: number | null;
  weatherText: string;
  estimatedLevel: number;
}

/** Return current local wall-clock time in Prague (Europe/Prague) as fractional hours [0..24) */
export function getPragueTimeHours(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Prague',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const h = get('hour') % 24;
  const m = get('minute');
  const s = get('second');
  return h + m / 60 + s / 3600;
}

/** Parse standard ICAO METAR string (e.g. "METAR LKPR 020900Z 17005KT 5000 BR BKN006 OVC008 M05/M06 Q1033") */
export function parseMetar(rawInput: string, source = 'live'): ParsedMetar {
  const raw = rawInput.trim().replace(/\s+/g, ' ');
  const tokens = raw.split(' ');
  const icao = tokens.find((t) => /^[A-Z]{4}$/.test(t) && t !== 'METAR' && t !== 'SPECI') ?? 'LKPR';

  // 1. Wind: dddss(Ggg)KT or VRBssKT or dddssMPS
  let windFromDeg = 250;
  let windVariable = false;
  let windSpeedKt = 0;
  let windGustKt = 0;
  for (const t of tokens) {
    const m = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$/.exec(t);
    if (m) {
      if (m[1] === 'VRB') {
        windVariable = true;
        windFromDeg = 250;
      } else {
        windFromDeg = Number(m[1]) % 360;
      }
      const mult = m[4] === 'MPS' ? 1.94384 : 1;
      windSpeedKt = Math.round(Number(m[2]) * mult);
      windGustKt = m[3] ? Math.max(0, Math.round(Number(m[3]) * mult) - windSpeedKt) : 0;
      break;
    }
  }

  // 2. Visibility
  let cavok = tokens.includes('CAVOK');
  let visibilityM = cavok ? 36000 : 18000;
  if (!cavok) {
    for (const t of tokens) {
      if (t === '9999') {
        visibilityM = 28000;
        break;
      }
      if (/^\d{4}$/.test(t) && !t.startsWith('0000')) {
        const v = Number(t);
        if (v >= 50 && v <= 9999) {
          visibilityM = Math.max(450, v);
          break;
        }
      }
    }
  }

  // 3. Weather phenomena (TS, RA, DZ, SN, FG, BR, HZ)
  let rainIntensity = 0;
  let lightningRate = 0;
  let hasFog = false;
  let hasMist = false;
  const wxTokens: string[] = [];

  for (const t of tokens) {
    if (!/^([+-]|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|BR|FG|FU|VA|DU|SA|HZ|SQ|FC)+$/.test(t)) {
      continue;
    }
    wxTokens.push(t);
    const heavy = t.startsWith('+');
    const light = t.startsWith('-');
    if (t.includes('TS')) {
      lightningRate = Math.max(lightningRate, heavy ? 9 : 4.5);
      rainIntensity = Math.max(rainIntensity, heavy ? 0.95 : 0.65);
    }
    if (t.includes('RA') || t.includes('SH')) {
      rainIntensity = Math.max(rainIntensity, heavy ? 0.92 : light ? 0.28 : 0.6);
    }
    if (t.includes('DZ') || t.includes('SN') || t.includes('SG')) {
      rainIntensity = Math.max(rainIntensity, heavy ? 0.7 : light ? 0.2 : 0.42);
    }
    if (t.includes('FG')) hasFog = true;
    if (t.includes('BR') || t.includes('HZ')) hasMist = true;
  }
  if (hasFog) visibilityM = Math.min(visibilityM, 1400);

  // 4. Clouds: FEW/SCT/BKN/OVC/VV + height in 100s ft AGL
  let cloudDensity = cavok ? 0.0 : 0.05;
  let cloudBaseAglFt = 6500;
  let cloudCoverText = cavok ? 'CAVOK' : 'Jasno';
  const coverMap: Record<string, { density: number; label: string }> = {
    FEW: { density: 0.2, label: 'FEW' },
    SCT: { density: 0.45, label: 'SCT' },
    BKN: { density: 0.78, label: 'BKN' },
    OVC: { density: 0.96, label: 'OVC' },
    VV: { density: 1.0, label: 'VV' },
  };
  let foundCloud = false;
  for (const t of tokens) {
    const m = /^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)(CB|TCU)?$/.exec(t);
    if (!m) continue;
    const info = coverMap[m[1]];
    const baseFt = m[2] === '///' ? 500 : Number(m[2]) * 100;
    if (info.density >= cloudDensity) {
      cloudDensity = info.density;
      cloudCoverText = `${info.label} ${baseFt} ft`;
    }
    if (!foundCloud || (info.density >= 0.45 && baseFt < cloudBaseAglFt)) {
      cloudBaseAglFt = Math.max(200, baseFt);
      foundCloud = true;
    }
    if (m[3] === 'CB') {
      lightningRate = Math.max(lightningRate, 2.5);
    }
  }
  if (tokens.includes('NSC') || tokens.includes('SKC') || tokens.includes('NCD')) {
    cloudDensity = 0;
    cloudCoverText = 'Bez význ. oblačnosti';
  }

  // 5. Temperature / Dewpoint (e.g. M05/M06 or 14/08)
  let tempC: number | null = null;
  let dewpointC: number | null = null;
  for (const t of tokens) {
    const m = /^(M?\d{2})\/(M?\d{2})$/.exec(t);
    if (m) {
      const parseT = (s: string) => (s.startsWith('M') ? -Number(s.slice(1)) : Number(s));
      tempC = parseT(m[1]);
      dewpointC = parseT(m[2]);
      break;
    }
  }

  // 6. QNH (hPa)
  let qnhHpa = 1013;
  for (const t of tokens) {
    const m = /^Q(\d{4})$/.exec(t);
    if (m) {
      qnhHpa = Number(m[1]);
      break;
    }
  }

  // Derive realistic cloud darkness, turbulence, and closest 0..9 weather scale level
  const cloudDarkness = Math.min(
    0.92,
    cloudDensity * 0.42 +
      (hasFog || hasMist ? 0.16 : 0) +
      rainIntensity * 0.32 +
      (lightningRate > 0 ? 0.25 : 0),
  );
  const turbulence = Math.min(
    1,
    Math.max(0, (windSpeedKt - 6) / 36) * 0.55 +
      (windGustKt / 20) * 0.45 +
      (lightningRate > 0 ? 0.35 : 0),
  );

  // Estimate closest 0..9 severity level for display
  let estimatedLevel = 0;
  if (lightningRate >= 6 || windSpeedKt >= 36) estimatedLevel = 9;
  else if (lightningRate > 0 || windSpeedKt >= 30) estimatedLevel = 8;
  else if (rainIntensity >= 0.65 || visibilityM <= 2500) estimatedLevel = 7;
  else if (rainIntensity >= 0.25 || visibilityM <= 5000) estimatedLevel = 6;
  else if (cloudDensity >= 0.85 || windSpeedKt >= 18) estimatedLevel = 5;
  else if (windSpeedKt >= 14 || cloudDensity >= 0.65) estimatedLevel = 4;
  else if (cloudDensity >= 0.4 || windSpeedKt >= 10) estimatedLevel = 3;
  else if (cloudDensity >= 0.18 || windSpeedKt >= 6) estimatedLevel = 2;
  else if (!cavok && windSpeedKt >= 3) estimatedLevel = 1;

  return {
    raw,
    source,
    icao,
    windFromDeg,
    windVariable,
    windSpeedKt,
    windGustKt,
    visibilityM,
    cloudDensity,
    cloudBaseAglFt,
    cloudCoverText,
    cloudDarkness,
    rainIntensity,
    lightningRate,
    turbulence,
    qnhHpa,
    tempC,
    dewpointC,
    weatherText: wxTokens.length > 0 ? wxTokens.join(' ') : cavok ? 'CAVOK' : 'Bez srážek',
    estimatedLevel,
  };
}

/** Convert ParsedMetar into a WeatherPreset override using exact METAR physical values */
export function metarToPreset(m: ParsedMetar, fieldElevM = 364): WeatherPreset {
  return {
    level: m.estimatedLevel,
    name: `METAR ${m.icao}`,
    baseWindKt: m.windSpeedKt,
    gustKt: m.windGustKt,
    turbulence: m.turbulence,
    visibilityM: m.visibilityM,
    cloudDensity: m.cloudDensity,
    cloudBaseM: fieldElevM + m.cloudBaseAglFt * 0.3048,
    cloudDarkness: m.cloudDarkness,
    rainIntensity: m.rainIntensity,
    lightningRate: m.lightningRate,
  };
}

/** Fetch live METAR for LKPR (tries Vercel /api/metar first, falls back to CORS-enabled VATSIM mirror) */
export async function fetchLiveMetar(icao = 'LKPR'): Promise<ParsedMetar> {
  // 1. Try Vercel serverless proxy (/api/metar)
  try {
    const res = await fetch(`./api/metar?icao=${encodeURIComponent(icao)}`);
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data = (await res.json()) as { raw?: string; source?: string };
      if (data.raw && data.raw.length >= 10) {
        return parseMetar(data.raw, data.source ?? 'aviationweather.gov');
      }
    }
  } catch {
    // Fall back to direct VATSIM endpoint
  }

  // 2. Direct CORS-enabled VATSIM METAR endpoint
  const vatRes = await fetch(`https://metar.vatsim.net/metar.php?id=${encodeURIComponent(icao)}`);
  if (!vatRes.ok) {
    throw new Error(`METAR HTTP ${vatRes.status}`);
  }
  const raw = (await vatRes.text()).trim();
  if (raw.length < 10) {
    throw new Error('Prázdná odpověď METAR');
  }
  return parseMetar(raw, 'metar.vatsim.net');
}

/** Determine current meteorological season in Prague timezone (winter / spring / summer / autumn) */
export function getPragueSeason(now = new Date()): 'spring' | 'summer' | 'autumn' | 'winter' {
  try {
    const mStr = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Prague',
      month: 'numeric',
    }).format(now);
    const month = Number(mStr);
    if (month === 12 || month <= 2) return 'winter';
    if (month >= 3 && month <= 5) return 'spring';
    if (month >= 6 && month <= 8) return 'summer';
    return 'autumn';
  } catch {
    const m = now.getMonth() + 1;
    if (m === 12 || m <= 2) return 'winter';
    if (m >= 3 && m <= 5) return 'spring';
    if (m >= 6 && m <= 8) return 'summer';
    return 'autumn';
  }
}

