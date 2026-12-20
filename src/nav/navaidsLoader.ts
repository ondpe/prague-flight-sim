import { DEG_TO_RAD } from '../physics/atmosphere';
import type { RegionMetadata } from '../world/types';
import { EUROPEAN_NAV_FIXES, setDynamicEuropeanNavaids } from './europeRouting';

export type NavaidKind = 'VOR' | 'VORDME' | 'DME' | 'NDB' | 'FIX';

export interface EuropeanNavaid {
  ident: string;
  type: NavaidKind;
  /** Frequency in kHz (e.g. 114300 for 114.30 MHz VOR, or 372 for 372 kHz NDB) */
  freqKhz?: number;
  lat: number;
  lon: number;
  x: number;
  z: number;
}

const CACHE_KEY = 'sfs3d-eu-navaids-v1';
const CACHE_TTL_MS = 14 * 24 * 3600 * 1000;
const OURAIRPORTS_NAVAIDS_URL =
  'https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/navaids.csv';

type CompactRow = [string, number, number, number, number]; // [ident, kindIdx, freqKhz, lat*1000, lon*1000]
const KIND_MAP: NavaidKind[] = ['VOR', 'VORDME', 'DME', 'NDB', 'FIX'];

function projectToXZ(lat: number, lon: number, meta: RegionMetadata): [number, number] {
  const mPerLon = 111320 * Math.cos(meta.originLat * DEG_TO_RAD);
  return [(lon - meta.originLon) * mPerLon, (meta.originLat - lat) * 111320];
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function buildFinalList(rows: CompactRow[], meta: RegionMetadata): EuropeanNavaid[] {
  const out: EuropeanNavaid[] = [];
  const seenFix = new Set<string>();

  for (const fix of EUROPEAN_NAV_FIXES) {
    const [x, z] = projectToXZ(fix.lat, fix.lon, meta);
    const kind: NavaidKind = fix.ident.length === 5 ? 'FIX' : 'VORDME';
    out.push({ ident: fix.ident, type: kind, lat: fix.lat, lon: fix.lon, x, z });
    seenFix.add(`${fix.ident}_${Math.round(fix.lat)}_${Math.round(fix.lon)}`);
  }

  const routingExtras: { ident: string; lat: number; lon: number }[] = [];
  for (const r of rows) {
    const [ident, kindIdx, freqKhz, lat1k, lon1k] = r;
    const lat = lat1k / 1000;
    const lon = lon1k / 1000;
    const key = `${ident}_${Math.round(lat)}_${Math.round(lon)}`;
    if (seenFix.has(key)) continue;
    seenFix.add(key);

    const type = KIND_MAP[kindIdx] ?? 'VOR';
    const [x, z] = projectToXZ(lat, lon, meta);
    out.push({
      ident,
      type,
      freqKhz: freqKhz > 0 ? freqKhz : undefined,
      lat,
      lon,
      x,
      z,
    });
    if (type === 'VOR' || type === 'VORDME') {
      routingExtras.push({ ident, lat, lon });
    }
  }

  setDynamicEuropeanNavaids(routingExtras);
  return out;
}

/**
 * Loads real official ICAO European VOR / VOR-DME / VORTAC / DME / NDB navaids on the fly
 * from OurAirports' Public Domain dataset, cached compactly in localStorage (~65 KB).
 * Always returns curated 5-letter IFR fixes immediately even if offline.
 */
export async function loadEuropeanNavaids(meta: RegionMetadata): Promise<EuropeanNavaid[]> {
  // 1. Check localStorage cache first
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { ts: number; rows: CompactRow[] };
      if (parsed && Array.isArray(parsed.rows) && parsed.rows.length > 200 && Date.now() - parsed.ts < CACHE_TTL_MS) {
        return buildFinalList(parsed.rows, meta);
      }
    }
  } catch {
    // Ignore cache read errors
  }

  // 2. Fetch OurAirports navaids.csv on the fly (CORS-open Public Domain)
  try {
    const res = await fetch(OURAIRPORTS_NAVAIDS_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const lines = text.split(/\r?\n/);
    if (lines.length < 2) return buildFinalList([], meta);

    const header = parseCsvLine(lines[0]);
    const idxIdent = header.indexOf('ident');
    const idxType = header.indexOf('type');
    const idxFreq = header.indexOf('frequency_khz');
    const idxLat = header.indexOf('latitude_deg');
    const idxLon = header.indexOf('longitude_deg');
    if (idxIdent < 0 || idxType < 0 || idxLat < 0 || idxLon < 0) {
      return buildFinalList([], meta);
    }

    const rows: CompactRow[] = [];
    const dedupe = new Set<string>();
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const cols = parseCsvLine(line);
      const lat = Number(cols[idxLat]);
      const lon = Number(cols[idxLon]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      // European bounding box
      if (lat < 34.5 || lat > 70.5 || lon < -11.5 || lon > 33.0) continue;

      const ident = (cols[idxIdent] ?? '').trim().toUpperCase();
      if (!/^[A-Z0-9]{2,5}$/.test(ident)) continue;

      const rawType = (cols[idxType] ?? '').trim().toUpperCase();
      let kindIdx = -1;
      if (rawType === 'VOR-DME' || rawType === 'VORTAC' || rawType === 'TACAN') kindIdx = 1;
      else if (rawType === 'VOR') kindIdx = 0;
      else if (rawType === 'DME') kindIdx = 2;
      else if (rawType === 'NDB' || rawType === 'NDB-DME') kindIdx = 3;
      if (kindIdx < 0) continue;

      const lat1k = Math.round(lat * 1000);
      const lon1k = Math.round(lon * 1000);
      const dKey = `${ident}_${Math.round(lat * 4)}_${Math.round(lon * 4)}`;
      if (dedupe.has(dKey)) continue;
      dedupe.add(dKey);

      const freqKhz = Math.round(Number(cols[idxFreq]) || 0);
      rows.push([ident, kindIdx, freqKhz, lat1k, lon1k]);
    }

    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), rows }));
    } catch {
      // Ignore quota errors
    }

    return buildFinalList(rows, meta);
  } catch {
    return buildFinalList([], meta);
  }
}
