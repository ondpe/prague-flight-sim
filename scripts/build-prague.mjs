/**
 * Offline data pipeline for the ENTIRE Czech Republic (510 x 310 km).
 * Fetches real open data once and saves compact static assets into public/data/prague/:
 *   1. AWS Mapzen Terrarium DEM tiles (z=9) -> elevation.bin (511x311 Int16 decimeters) + metadata.json
 *   2. OurAirports CSV (all CZ airports) + verified CZ AIP ILS/PAPI -> airports.json
 *   3. OpenFreeMap (OSM) vector tiles:
 *      - z=14 around all Czech paved airports -> taxiways.json (aprons & taxiway centerlines)
 *      - z=9 across all of Czechia -> water, forest, urban, motorways/trunks/primary roads
 *      - z=12 around Greater Prague -> crisp highway/primary/secondary road geometry
 *      - z=14 in Prague, Brno & Ostrava -> 20,000 real 3D OSM buildings -> buildings.bin (18 bytes/building)
 *   4. Aeroklub ČR OpenAir file (CZ_low) -> airspaces.json (all Czech CTR, TMA, P, R, Q, ATZ)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';

const OUT_DIR = path.resolve('public/data/prague');

// Geographic center of the Czech Republic (~Havlíčkův Brod / Číhošť)
const ORIGIN_LAT = 49.82;
const ORIGIN_LON = 15.47;
const HALF_SIZE_X = 255000; // 510 km East–West (Aš 12.0°E .. Jablunkov 18.9°E)
const HALF_SIZE_Z = 155000; // 310 km North–South (Lipno/Mikulov 48.4°N .. Krkonoše/Šluknov 51.2°N)
const GRID_X = 511;         // 1000 m spacing
const GRID_Z = 311;         // 1000 m spacing (~316k terrain triangles, 310 KB)

const DEM_ZOOM = 9;
const REGION_MVT_ZOOM = 9;
const PRAGUE_ROAD_ZOOM = 12;
const BLDG_ZOOM = 14;

const METERS_PER_DEG_LAT = 111320;
const METERS_PER_DEG_LON = 111320 * Math.cos((ORIGIN_LAT * Math.PI) / 180);

// Verified Czech eAIP ILS + PAPI metadata across the Czech Republic
const ILS_OVERRIDES = {
  LKPR: {
    '06': { ident: 'PH', freqMhz: 111.15, glideslopeDeg: 3.0, papi: true },
    '24': { ident: 'PR', freqMhz: 109.10, glideslopeDeg: 3.0, papi: true },
    '12': { ident: 'PA', freqMhz: 109.95, glideslopeDeg: 3.0, papi: true },
    '30': { ident: 'PG', freqMhz: 109.50, glideslopeDeg: 3.0, papi: true },
  },
  LKTB: {
    '27': { ident: 'BO', freqMhz: 111.50, glideslopeDeg: 3.0, papi: true },
    '28': { ident: 'BO', freqMhz: 111.50, glideslopeDeg: 3.0, papi: true },
    '09': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
    '10': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKMT: {
    '22': { ident: 'OSV', freqMhz: 110.95, glideslopeDeg: 3.0, papi: true },
    '04': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKPD: {
    '27': { ident: 'PK', freqMhz: 109.35, glideslopeDeg: 3.0, papi: true },
    '09': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKKV: {
    '29': { ident: 'KVY', freqMhz: 111.55, glideslopeDeg: 3.0, papi: true },
    '11': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKVO: {
    '10': { ident: 'VO', freqMhz: 110.30, glideslopeDeg: 3.0, papi: true },
    '28': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKCV: {
    '13': { ident: 'CL', freqMhz: 108.90, glideslopeDeg: 3.0, papi: true },
    '31': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKCS: {
    '27': { ident: 'CB', freqMhz: 109.70, glideslopeDeg: 3.0, papi: true },
    '09': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKKU: {
    '20C': { ident: 'KU', freqMhz: 110.75, glideslopeDeg: 3.0, papi: true },
    '20': { ident: 'KU', freqMhz: 110.75, glideslopeDeg: 3.0, papi: true },
    '02C': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
    '02': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKNA: {
    '30': { ident: 'NA', freqMhz: 110.50, glideslopeDeg: 3.0, papi: true },
    '12': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKKB: {
    '06': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
    '24': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
};

function latLonToXZ(lat, lon) {
  const x = (lon - ORIGIN_LON) * METERS_PER_DEG_LON;
  const north = (lat - ORIGIN_LAT) * METERS_PER_DEG_LAT;
  return [x, -north];
}

function xzToLatLon(x, z) {
  const lat = ORIGIN_LAT + (-z) / METERS_PER_DEG_LAT;
  const lon = ORIGIN_LON + x / METERS_PER_DEG_LON;
  return [lat, lon];
}

function latLonToTileFloat(lat, lon, z) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return [x, y];
}

function tilePixelToLatLon(tx, ty, px, py, extent, z) {
  const n = 2 ** z;
  const lon = ((tx + px / extent) / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n)));
  const lat = (latRad * 180) / Math.PI;
  return [lat, lon];
}

async function fetchBuffer(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'CzechFlightSim/0.3 (open-data-builder)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function mapConcurrent(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

function parseCsvLine(line) {
  const out = [];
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

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  const headers = parseCsvLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = cols[j] ?? '';
    }
    rows.push(obj);
  }
  return rows;
}

function polygonArea(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(area) * 0.5;
}

function simplifyDP(pts, tol) {
  if (pts.length <= 2) return pts;
  const tolSq = tol * tol;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];

  while (stack.length > 0) {
    const [a, b] = stack.pop();
    const ax = pts[a][0], az = pts[a][1];
    const bx = pts[b][0], bz = pts[b][1];
    const dx = bx - ax, dz = bz - az;
    const lenSq = dx * dx + dz * dz;
    let maxDistSq = -1;
    let maxIdx = -1;

    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0], pz = pts[i][1];
      let t = lenSq > 0 ? ((px - ax) * dx + (pz - az) * dz) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = px - (ax + t * dx);
      const ez = pz - (az + t * dz);
      const dSq = ex * ex + ez * ez;
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }
    if (maxDistSq > tolSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([a, maxIdx], [maxIdx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

function tileRangeForBox(minX, maxX, minZ, maxZ, z) {
  const [minLat, minLon] = xzToLatLon(minX, maxZ);
  const [maxLat, maxLon] = xzToLatLon(maxX, minZ);
  const [txMinF, tyMinF] = latLonToTileFloat(maxLat, minLon, z);
  const [txMaxF, tyMaxF] = latLonToTileFloat(minLat, maxLon, z);
  return {
    txMin: Math.floor(txMinF),
    txMax: Math.floor(txMaxF),
    tyMin: Math.floor(tyMinF),
    tyMax: Math.floor(tyMaxF),
  };
}

/** 1. Fetch AWS Terrarium DEM tiles (z=9) & build 511x311 Czech elevation grid */
async function buildElevation() {
  const { txMin, txMax, tyMin, tyMax } = tileRangeForBox(-HALF_SIZE_X, HALF_SIZE_X, -HALF_SIZE_Z, HALF_SIZE_Z, DEM_ZOOM);
  const coords = [];
  for (let tx = txMin; tx <= txMax; tx++) {
    for (let ty = tyMin; ty <= tyMax; ty++) coords.push([tx, ty]);
  }
  console.log(`Downloading ${coords.length} AWS Terrarium DEM tiles z=${DEM_ZOOM}...`);

  const tiles = new Map();
  await mapConcurrent(coords, 12, async ([tx, ty]) => {
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${DEM_ZOOM}/${tx}/${ty}.png`;
    const buf = await fetchBuffer(url);
    tiles.set(`${tx}_${ty}`, PNG.sync.read(buf));
  });

  function sampleTerrarium(lat, lon) {
    const [fx, fy] = latLonToTileFloat(lat, lon, DEM_ZOOM);
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    const png = tiles.get(`${tx}_${ty}`);
    if (!png) return 350;
    const px = Math.min(255, Math.max(0, Math.floor((fx - tx) * 256)));
    const py = Math.min(255, Math.max(0, Math.floor((fy - ty) * 256)));
    const idx = (py * png.width + px) * 4;
    const r = png.data[idx];
    const g = png.data[idx + 1];
    const b = png.data[idx + 2];
    return r * 256 + g + b / 256 - 32768;
  }

  const heights = new Float32Array(GRID_X * GRID_Z);
  const stepX = (HALF_SIZE_X * 2) / (GRID_X - 1);
  const stepZ = (HALF_SIZE_Z * 2) / (GRID_Z - 1);
  for (let iz = 0; iz < GRID_Z; iz++) {
    const z = -HALF_SIZE_Z + iz * stepZ;
    for (let ix = 0; ix < GRID_X; ix++) {
      const x = -HALF_SIZE_X + ix * stepX;
      const [lat, lon] = xzToLatLon(x, z);
      heights[iz * GRID_X + ix] = sampleTerrarium(lat, lon);
    }
  }
  return { heights, stepX, stepZ };
}

function sampleGrid(heights, stepX, stepZ, x, z) {
  const gx = (x + HALF_SIZE_X) / stepX;
  const gz = (z + HALF_SIZE_Z) / stepZ;
  const ix = Math.max(0, Math.min(GRID_X - 2, Math.floor(gx)));
  const iz = Math.max(0, Math.min(GRID_Z - 2, Math.floor(gz)));
  const fx = Math.max(0, Math.min(1, gx - ix));
  const fz = Math.max(0, Math.min(1, gz - iz));
  const h00 = heights[iz * GRID_X + ix];
  const h10 = heights[iz * GRID_X + ix + 1];
  const h01 = heights[(iz + 1) * GRID_X + ix];
  const h11 = heights[(iz + 1) * GRID_X + ix + 1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

/** 2. Fetch OurAirports CSV and extract all Czech airports with runways */
async function buildAirports(heights, stepX, stepZ) {
  console.log('Downloading OurAirports airports.csv and runways.csv...');
  const [airportsBuf, runwaysBuf] = await Promise.all([
    fetchBuffer('https://davidmegginson.github.io/ourairports-data/airports.csv'),
    fetchBuffer('https://davidmegginson.github.io/ourairports-data/runways.csv'),
  ]);
  const airportRows = parseCsv(airportsBuf.toString('utf8'));
  const runwayRows = parseCsv(runwaysBuf.toString('utf8'));

  const inRegion = new Map();
  for (const a of airportRows) {
    if (a.iso_country !== 'CZ') continue;
    if (a.type === 'heliport' || a.type === 'closed' || a.type === 'balloonport') continue;
    const lat = Number(a.latitude_deg);
    const lon = Number(a.longitude_deg);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const [x, z] = latLonToXZ(lat, lon);
    if (Math.abs(x) <= HALF_SIZE_X - 2000 && Math.abs(z) <= HALF_SIZE_Z - 2000) {
      inRegion.set(a.ident, {
        icao: a.ident,
        name: a.name,
        type: a.type,
        lat,
        lon,
        x: Math.round(x),
        z: Math.round(z),
        elevationM: a.elevation_ft ? Number(a.elevation_ft) * 0.3048 : sampleGrid(heights, stepX, stepZ, x, z),
        runways: [],
      });
    }
  }

  for (const r of runwayRows) {
    if (r.closed === '1') continue;
    const ap = inRegion.get(r.airport_ident);
    if (!ap) continue;
    const leLat = Number(r.le_latitude_deg);
    const leLon = Number(r.le_longitude_deg);
    const heLat = Number(r.he_latitude_deg);
    const heLon = Number(r.he_longitude_deg);
    if (!Number.isFinite(leLat) || !Number.isFinite(heLat) || (leLat === 0 && heLat === 0)) continue;

    const [leX, leZ] = latLonToXZ(leLat, leLon);
    const [heX, heZ] = latLonToXZ(heLat, heLon);
    const dx = heX - leX;
    const dz = heZ - leZ;
    const lengthM = Math.hypot(dx, dz);
    if (lengthM < 300) continue;

    const widthM = r.width_ft ? Math.max(18, Number(r.width_ft) * 0.3048) : 30;
    const leElevM = r.le_elevation_ft ? Number(r.le_elevation_ft) * 0.3048 : ap.elevationM;
    const heElevM = r.he_elevation_ft ? Number(r.he_elevation_ft) * 0.3048 : ap.elevationM;
    const elevM = Math.round(((leElevM + heElevM) * 0.5) * 10) / 10;

    const leHeadingDeg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
    const heHeadingDeg = (leHeadingDeg + 180) % 360;
    const surf = (r.surface || '').toUpperCase();
    const paved = /ASP|CON|BIT|PEM|TAR/.test(surf);

    const apIls = ILS_OVERRIDES[ap.icao] || {};
    const leOv = apIls[r.le_ident] || null;
    const heOv = apIls[r.he_ident] || null;

    ap.runways.push({
      id: `${r.le_ident}/${r.he_ident}`,
      surface: paved ? 'paved' : 'grass',
      lengthM: Math.round(lengthM),
      widthM: Math.round(widthM),
      elevationM: elevM,
      ends: [
        {
          ident: r.le_ident,
          x: Math.round(leX * 10) / 10,
          z: Math.round(leZ * 10) / 10,
          headingDeg: Math.round(leHeadingDeg * 10) / 10,
          papi: leOv ? Boolean(leOv.papi) : paved && lengthM >= 1100,
          ils: leOv && leOv.freqMhz
            ? { ident: leOv.ident, freqMhz: leOv.freqMhz, glideslopeDeg: leOv.glideslopeDeg }
            : null,
        },
        {
          ident: r.he_ident,
          x: Math.round(heX * 10) / 10,
          z: Math.round(heZ * 10) / 10,
          headingDeg: Math.round(heHeadingDeg * 10) / 10,
          papi: heOv ? Boolean(heOv.papi) : paved && lengthM >= 1100,
          ils: heOv && heOv.freqMhz
            ? { ident: heOv.ident, freqMhz: heOv.freqMhz, glideslopeDeg: heOv.glideslopeDeg }
            : null,
        },
      ],
    });
  }

  const priority = ['LKPR', 'LKTB', 'LKMT', 'LKPD', 'LKKV', 'LKCS', 'LKVO', 'LKKU'];
  const airports = [...inRegion.values()]
    .filter((a) => a.runways.length > 0)
    .sort((a, b) => {
      const pa = priority.indexOf(a.icao);
      const pb = priority.indexOf(b.icao);
      if (pa !== -1 || pb !== -1) return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
      return a.icao.localeCompare(b.icao);
    });

  for (const ap of airports) {
    const avgElev =
      Math.round((ap.runways.reduce((s, r) => s + r.elevationM, 0) / ap.runways.length) * 10) / 10;
    for (const r of ap.runways) r.elevationM = avgElev;
  }

  console.log(`Found ${airports.length} Czech airports with runways`);
  return airports;
}

function flattenRunways(heights, stepX, stepZ, airports) {
  for (const ap of airports) {
    for (const rwy of ap.runways) {
      const [e0, e1] = rwy.ends;
      const cx = (e0.x + e1.x) * 0.5;
      const cz = (e0.z + e1.z) * 0.5;
      const dx = e1.x - e0.x;
      const dz = e1.z - e0.z;
      const len = Math.hypot(dx, dz);
      const ux = dx / len;
      const uz = dz / len;
      const rx = -uz;
      const rz = ux;

      const halfLen = len * 0.5 + 520;
      const halfWid = rwy.widthM * 0.5 + 480;
      const blendDist = 900;
      const maxR = Math.hypot(halfLen + blendDist, halfWid + blendDist);

      const ixMin = Math.max(0, Math.floor((cx - maxR + HALF_SIZE_X) / stepX));
      const ixMax = Math.min(GRID_X - 1, Math.ceil((cx + maxR + HALF_SIZE_X) / stepX));
      const izMin = Math.max(0, Math.floor((cz - maxR + HALF_SIZE_Z) / stepZ));
      const izMax = Math.min(GRID_Z - 1, Math.ceil((cz + maxR + HALF_SIZE_Z) / stepZ));

      for (let iz = izMin; iz <= izMax; iz++) {
        const z = -HALF_SIZE_Z + iz * stepZ;
        for (let ix = ixMin; ix <= ixMax; ix++) {
          const x = -HALF_SIZE_X + ix * stepX;
          const vx = x - cx;
          const vz = z - cz;
          const along = Math.abs(vx * ux + vz * uz);
          const across = Math.abs(vx * rx + vz * rz);
          const dAlong = Math.max(0, along - halfLen);
          const dAcross = Math.max(0, across - halfWid);
          const dist = Math.hypot(dAlong, dAcross);
          if (dist < blendDist) {
            const t = dist / blendDist;
            const w = 0.5 * (1 + Math.cos(Math.PI * t));
            const idx = iz * GRID_X + ix;
            heights[idx] = heights[idx] * (1 - w) + rwy.elevationM * w;
          }
        }
      }
    }
  }
}

const tileCache = new Map();
async function fetchVectorTile(template, z, tx, ty) {
  const key = `${z}_${tx}_${ty}`;
  if (tileCache.has(key)) return tileCache.get(key);
  const url = template.replace('{z}', String(z)).replace('{x}', String(tx)).replace('{y}', String(ty));
  const raw = await fetchBuffer(url);
  const buf = raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
  const tile = new VectorTile(new PbfReader(buf));
  tileCache.set(key, tile);
  return tile;
}

/** 3a. High-precision z=14 airport taxiways & aprons across ALL Czech paved + key VFR airports */
async function buildAirportGroundNetworks(template, airports, heights, stepX, stepZ) {
  const targetAirports = airports.filter(
    (a) => a.runways.some((r) => r.surface === 'paved') || ['LKLT', 'LKTC', 'LKBU', 'LKHO'].includes(a.icao),
  );

  const tileSet = new Map();
  for (const ap of targetAirports) {
    const padM = ap.icao === 'LKPR' ? 3200 : ap.type === 'large_airport' || ap.type === 'medium_airport' ? 2200 : 1500;
    const box = tileRangeForBox(ap.x - padM, ap.x + padM, ap.z - padM, ap.z + padM, 14);
    for (let tx = box.txMin; tx <= box.txMax; tx++) {
      for (let ty = box.tyMin; ty <= box.tyMax; ty++) {
        tileSet.set(`${tx}_${ty}`, [tx, ty]);
      }
    }
  }

  const tileCoords = [...tileSet.values()];
  console.log(`Downloading ${tileCoords.length} z=14 airport detail tiles for ${targetAirports.length} Czech airports...`);

  const aprons = [];
  const taxiways = [];

  const nearestTargetAirport = (x, z) => {
    let best = null;
    let bestD = Infinity;
    for (const ap of targetAirports) {
      const maxR = ap.icao === 'LKPR' ? 3600 : 2500;
      const d = Math.hypot(x - ap.x, z - ap.z);
      if (d < maxR && d < bestD) {
        bestD = d;
        best = ap;
      }
    }
    return best;
  };

  await mapConcurrent(tileCoords, 16, async ([tx, ty]) => {
    const tile = await fetchVectorTile(template, 14, tx, ty);
    const layer = tile.layers.aeroway;
    if (!layer) return;

    for (let i = 0; i < layer.length; i++) {
      const feat = layer.feature(i);
      const cls = feat.properties.class;

      if (feat.type === 3 && cls === 'apron') {
        const geom = feat.loadGeometry();
        for (const ring of geom) {
          if (!ring || ring.length < 4) continue;
          let signedArea = 0;
          for (let k = 0; k < ring.length - 1; k++) {
            signedArea += (ring[k + 1].x - ring[k].x) * (ring[k + 1].y + ring[k].y);
          }
          if (signedArea > 0) continue;

          const pts = [];
          let sx = 0, sz = 0;
          for (const pt of ring) {
            const [lat, lon] = tilePixelToLatLon(tx, ty, pt.x, pt.y, feat.extent, 14);
            const [x, z] = latLonToXZ(lat, lon);
            pts.push([Math.round(x * 2) / 2, Math.round(z * 2) / 2]);
            sx += x;
            sz += z;
          }
          const ap = nearestTargetAirport(sx / pts.length, sz / pts.length);
          if (!ap) continue;
          const simp = simplifyDP(pts, 1.5);
          if (simp.length < 4 || polygonArea(simp) < 120) continue;
          const elev = ap.runways[0]?.elevationM ?? ap.elevationM;
          const flat = [];
          for (const [px, pz] of simp) flat.push(px, pz);
          aprons.push({ icao: ap.icao, elev, pts: flat });
        }
      }

      if (feat.type === 2 && cls === 'taxiway') {
        const geom = feat.loadGeometry();
        for (const line of geom) {
          if (!line || line.length < 2) continue;
          const pts = [];
          let sx = 0, sz = 0;
          for (const pt of line) {
            const [lat, lon] = tilePixelToLatLon(tx, ty, pt.x, pt.y, feat.extent, 14);
            const [x, z] = latLonToXZ(lat, lon);
            pts.push([Math.round(x * 2) / 2, Math.round(z * 2) / 2]);
            sx += x;
            sz += z;
          }
          const ap = nearestTargetAirport(sx / pts.length, sz / pts.length);
          if (!ap) continue;
          const simp = simplifyDP(pts, 1.2);
          if (simp.length < 2) continue;
          const elev = ap.runways[0]?.elevationM ?? ap.elevationM;
          const width = ap.type === 'large_airport' ? 22 : ap.type === 'medium_airport' ? 16 : 11;
          const flat = [];
          for (const [px, pz] of simp) flat.push(px, pz);
          taxiways.push({ icao: ap.icao, elev, w: width, pts: flat });
        }
      }
    }
  });

  const flattenPoint = (cx, cz, elev, radius, blend) => {
    const maxR = radius + blend;
    const ixMin = Math.max(0, Math.floor((cx - maxR + HALF_SIZE_X) / stepX));
    const ixMax = Math.min(GRID_X - 1, Math.ceil((cx + maxR + HALF_SIZE_X) / stepX));
    const izMin = Math.max(0, Math.floor((cz - maxR + HALF_SIZE_Z) / stepZ));
    const izMax = Math.min(GRID_Z - 1, Math.ceil((cz + maxR + HALF_SIZE_Z) / stepZ));
    for (let iz = izMin; iz <= izMax; iz++) {
      const z = -HALF_SIZE_Z + iz * stepZ;
      for (let ix = ixMin; ix <= ixMax; ix++) {
        const x = -HALF_SIZE_X + ix * stepX;
        const d = Math.hypot(x - cx, z - cz);
        if (d < maxR) {
          const t = Math.max(0, (d - radius) / blend);
          const w = 0.5 * (1 + Math.cos(Math.PI * t));
          const idx = iz * GRID_X + ix;
          heights[idx] = heights[idx] * (1 - w) + elev * w;
        }
      }
    }
  };

  for (const tw of taxiways) {
    for (let i = 0; i < tw.pts.length; i += 8) {
      flattenPoint(tw.pts[i], tw.pts[i + 1], tw.elev, 420, 700);
    }
  }
  for (const apr of aprons) {
    for (let i = 0; i < apr.pts.length; i += 8) {
      flattenPoint(apr.pts[i], apr.pts[i + 1], apr.elev, 450, 700);
    }
  }

  console.log(`Extracted z=14 Czech airport detail: aprons=${aprons.length}, taxiways=${taxiways.length}`);
  return { aprons, taxiways };
}

/** 3b. Regional Czech OSM landuse/roads (z=9) + crisp Prague roads (z=12) + 3D buildings in Prague/Brno/Ostrava */
async function buildOsmWorld(template, heights, stepX, stepZ) {
  const water = [];
  const forest = [];
  const urban = [];
  const aeroway = [];
  const roads = [];

  const [pragueX, pragueZ] = latLonToXZ(50.087, 14.42);
  const INNER_PRAGUE_M = 25000;

  // A) Full Czech Republic at z=9
  const regBox = tileRangeForBox(-HALF_SIZE_X, HALF_SIZE_X, -HALF_SIZE_Z, HALF_SIZE_Z, REGION_MVT_ZOOM);
  const regCoords = [];
  for (let tx = regBox.txMin; tx <= regBox.txMax; tx++) {
    for (let ty = regBox.tyMin; ty <= regBox.tyMax; ty++) regCoords.push([tx, ty]);
  }
  console.log(`Downloading ${regCoords.length} OpenFreeMap Czech regional tiles z=${REGION_MVT_ZOOM}...`);

  await mapConcurrent(regCoords, 12, async ([tx, ty]) => {
    const tile = await fetchVectorTile(template, REGION_MVT_ZOOM, tx, ty);

    const extractPolygons = (layerName, filterFn, minAreaM2, dpTolM, target) => {
      const layer = tile.layers[layerName];
      if (!layer) return;
      for (let i = 0; i < layer.length; i++) {
        const feat = layer.feature(i);
        if (feat.type !== 3) continue;
        if (!filterFn(feat.properties)) continue;
        const geom = feat.loadGeometry();
        for (const ring of geom) {
          const pts = [];
          let inBounds = false;
          for (const pt of ring) {
            const [lat, lon] = tilePixelToLatLon(tx, ty, pt.x, pt.y, feat.extent, REGION_MVT_ZOOM);
            const [x, z] = latLonToXZ(lat, lon);
            if (Math.abs(x) <= HALF_SIZE_X && Math.abs(z) <= HALF_SIZE_Z) inBounds = true;
            pts.push([
              Math.max(-HALF_SIZE_X, Math.min(HALF_SIZE_X, Math.round(x))),
              Math.max(-HALF_SIZE_Z, Math.min(HALF_SIZE_Z, Math.round(z))),
            ]);
          }
          if (!inBounds || pts.length < 4) continue;
          const simp = simplifyDP(pts, dpTolM);
          if (simp.length < 4) continue;
          if (polygonArea(simp) < minAreaM2) continue;
          const flat = [];
          for (const [px, pz] of simp) flat.push(px, pz);
          target.push(flat);
        }
      }
    };

    extractPolygons('water', () => true, 65000, 40, water);
    extractPolygons('landcover', (p) => p.class === 'wood', 650000, 95, forest);
    extractPolygons(
      'landuse',
      (p) => p.class === 'residential' || p.class === 'industrial' || p.class === 'commercial',
      380000,
      80,
      urban,
    );

    const tr = tile.layers.transportation;
    if (tr) {
      for (let i = 0; i < tr.length; i++) {
        const feat = tr.feature(i);
        if (feat.type !== 2) continue;
        const cls = feat.properties.class;
        if (cls !== 'motorway' && cls !== 'trunk' && cls !== 'primary') continue;
        const geom = feat.loadGeometry();
        for (const line of geom) {
          const pts = [];
          let inBounds = false;
          let allInsidePrague = true;
          for (const pt of line) {
            const [lat, lon] = tilePixelToLatLon(tx, ty, pt.x, pt.y, feat.extent, REGION_MVT_ZOOM);
            const [x, z] = latLonToXZ(lat, lon);
            if (Math.abs(x) <= HALF_SIZE_X && Math.abs(z) <= HALF_SIZE_Z) inBounds = true;
            if (Math.abs(x - pragueX) > INNER_PRAGUE_M || Math.abs(z - pragueZ) > INNER_PRAGUE_M) {
              allInsidePrague = false;
            }
            pts.push([
              Math.max(-HALF_SIZE_X, Math.min(HALF_SIZE_X, Math.round(x))),
              Math.max(-HALF_SIZE_Z, Math.min(HALF_SIZE_Z, Math.round(z))),
            ]);
          }
          if (!inBounds || allInsidePrague || pts.length < 2) continue;
          const simp = simplifyDP(pts, 28);
          if (simp.length < 2) continue;
          const flat = [];
          for (const [px, pz] of simp) flat.push(px, pz);
          roads.push({ c: cls === 'motorway' ? 'm' : cls === 'trunk' ? 't' : 'p', p: flat });
        }
      }
    }
  });

  // B) Crisp Prague road geometry at z=12 (±25 km around Prague)
  const rdBox = tileRangeForBox(
    pragueX - INNER_PRAGUE_M,
    pragueX + INNER_PRAGUE_M,
    pragueZ - INNER_PRAGUE_M,
    pragueZ + INNER_PRAGUE_M,
    PRAGUE_ROAD_ZOOM,
  );
  const rdCoords = [];
  for (let tx = rdBox.txMin; tx <= rdBox.txMax; tx++) {
    for (let ty = rdBox.tyMin; ty <= rdBox.tyMax; ty++) rdCoords.push([tx, ty]);
  }
  console.log(`Downloading ${rdCoords.length} OpenFreeMap Prague road tiles z=${PRAGUE_ROAD_ZOOM}...`);

  await mapConcurrent(rdCoords, 12, async ([tx, ty]) => {
    const tile = await fetchVectorTile(template, PRAGUE_ROAD_ZOOM, tx, ty);
    const tr = tile.layers.transportation;
    if (!tr) return;
    for (let i = 0; i < tr.length; i++) {
      const feat = tr.feature(i);
      if (feat.type !== 2) continue;
      const cls = feat.properties.class;
      if (cls !== 'motorway' && cls !== 'trunk' && cls !== 'primary' && cls !== 'secondary') continue;
      const geom = feat.loadGeometry();
      for (const line of geom) {
        const pts = [];
        let inCore = false;
        for (const pt of line) {
          const [lat, lon] = tilePixelToLatLon(tx, ty, pt.x, pt.y, feat.extent, PRAGUE_ROAD_ZOOM);
          const [x, z] = latLonToXZ(lat, lon);
          if (Math.abs(x - pragueX) <= INNER_PRAGUE_M && Math.abs(z - pragueZ) <= INNER_PRAGUE_M) inCore = true;
          pts.push([Math.round(x), Math.round(z)]);
        }
        if (!inCore || pts.length < 2) continue;
        const simp = simplifyDP(pts, 10);
        if (simp.length < 2) continue;
        const flat = [];
        for (const [px, pz] of simp) flat.push(px, pz);
        const c = cls === 'motorway' ? 'm' : cls === 'trunk' ? 't' : cls === 'primary' ? 'p' : 's';
        roads.push({ c, p: flat });
      }
    }
  });

  // C) Real 3D OSM buildings in Prague (14k), Brno (3k), and Ostrava (3k) — 18 bytes/building binary!
  const cityBoxes = [
    { name: 'Prague', lat: 50.087, lon: 14.38, rx: 13500, rz: 9500, cap: 14000 },
    { name: 'Brno', lat: 49.195, lon: 16.61, rx: 6500, rz: 5500, cap: 3200 },
    { name: 'Ostrava', lat: 49.82, lon: 18.25, rx: 6500, rz: 5500, cap: 2800 },
  ];

  const keptBuildings = [];
  for (const city of cityBoxes) {
    const [ccx, ccz] = latLonToXZ(city.lat, city.lon);
    const box = tileRangeForBox(ccx - city.rx, ccx + city.rx, ccz - city.rz, ccz + city.rz, BLDG_ZOOM);
    const coords = [];
    for (let tx = box.txMin; tx <= box.txMax; tx++) {
      for (let ty = box.tyMin; ty <= box.tyMax; ty++) coords.push([tx, ty]);
    }
    console.log(`Downloading ${coords.length} z=14 building tiles for ${city.name}...`);

    const raw = [];
    await mapConcurrent(coords, 16, async ([tx, ty]) => {
      const tile = await fetchVectorTile(template, BLDG_ZOOM, tx, ty);
      const layer = tile.layers.building;
      if (!layer) return;

      for (let i = 0; i < layer.length; i++) {
        const feat = layer.feature(i);
        if (feat.type !== 3) continue;
        const geom = feat.loadGeometry();
        const rh = Number(feat.properties.render_height) || 0;

        for (const ring of geom) {
          if (!ring || ring.length < 4) continue;
          let signedArea = 0;
          for (let k = 0; k < ring.length - 1; k++) {
            signedArea += (ring[k + 1].x - ring[k].x) * (ring[k + 1].y + ring[k].y);
          }
          if (signedArea > 0) continue;

          const pts = [];
          let sx = 0, sz = 0;
          for (let k = 0; k < ring.length - 1; k++) {
            const [lat, lon] = tilePixelToLatLon(tx, ty, ring[k].x, ring[k].y, feat.extent, BLDG_ZOOM);
            const [x, z] = latLonToXZ(lat, lon);
            pts.push([x, z]);
            sx += x;
            sz += z;
          }
          if (pts.length < 3) continue;
          const cx = sx / pts.length;
          const cz = sz / pts.length;
          if (Math.abs(cx - ccx) > city.rx || Math.abs(cz - ccz) > city.rz) continue;

          let bestLenSq = 0;
          let yaw = 0;
          for (let k = 0; k < pts.length; k++) {
            const p0 = pts[k];
            const p1 = pts[(k + 1) % pts.length];
            const dx = p1[0] - p0[0];
            const dz = p1[1] - p0[1];
            const lSq = dx * dx + dz * dz;
            if (lSq > bestLenSq) {
              bestLenSq = lSq;
              yaw = Math.atan2(dz, dx);
            }
          }
          const cosA = Math.cos(-yaw);
          const sinA = Math.sin(-yaw);
          let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
          for (const [px, pz] of pts) {
            const rx = px - cx;
            const rz = pz - cz;
            const u = rx * cosA - rz * sinA;
            const v = rx * sinA + rz * cosA;
            if (u < minU) minU = u;
            if (u > maxU) maxU = u;
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
          const w = Math.min(240, Math.max(5, maxU - minU));
          const d = Math.min(240, Math.max(5, maxV - minV));
          const footprint = w * d;
          if (footprint < 140 && rh < 12) continue;

          const distCenter = Math.hypot(cx - ccx, cz - ccz);
          const centerBoost = distCenter < 3500 ? 6 : distCenter < 7000 ? 3 : 0;
          const hashH = Math.abs(Math.round(cx * 0.13 + cz * 0.29)) % 9;
          const h = rh >= 4 ? Math.min(180, rh) : footprint > 1400 ? 11 + (hashH % 5) : 9 + centerBoost + hashH;
          const baseY = sampleGrid(heights, stepX, stepZ, cx, cz);
          const score = footprint * 0.45 + h * h * 6 + (distCenter < 8000 ? 300 : 0);
          raw.push({ cx, cz, baseY, w, d, h, yaw, score, isCenter: distCenter < 4200 ? 1 : 0 });
        }
      }
    });

    raw.sort((a, b) => b.score - a.score);
    keptBuildings.push(...raw.slice(0, city.cap));
  }

  // Binary format (20 bytes/building, 4-byte aligned):
  // Int32 cx(m), Int32 cz(m), Int16 baseY(dm), Int16 w(dm), Int16 d(dm), Int16 h(dm), Int16 yaw(mrad), Int16 flags
  const bldgRawBuf = Buffer.alloc(keptBuildings.length * 20);
  for (let i = 0; i < keptBuildings.length; i++) {
    const b = keptBuildings[i];
    const o = i * 20;
    bldgRawBuf.writeInt32LE(Math.round(b.cx), o);
    bldgRawBuf.writeInt32LE(Math.round(b.cz), o + 4);
    bldgRawBuf.writeInt16LE(Math.round(b.baseY * 10), o + 8);
    bldgRawBuf.writeInt16LE(Math.round(b.w * 10), o + 10);
    bldgRawBuf.writeInt16LE(Math.round(b.d * 10), o + 12);
    bldgRawBuf.writeInt16LE(Math.round(b.h * 10), o + 14);
    bldgRawBuf.writeInt16LE(Math.round(b.yaw * 1000), o + 16);
    bldgRawBuf.writeInt16LE(b.isCenter, o + 18);
  }

  console.log(
    `Extracted CZ OSM: water=${water.length}, forest=${forest.length}, urban=${urban.length}, roads=${roads.length}, 3D buildings=${keptBuildings.length}`,
  );
  return { landuse: { water, forest, urban, aeroway, roads }, bldgRawBuf };
}

function parseOpenAirCoord(str) {
  const m = /(\d+):(\d+):([\d.]+)\s*([NS])\s+(\d+):(\d+):([\d.]+)\s*([EW])/i.exec(str);
  if (!m) return null;
  let lat = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600;
  if (m[4].toUpperCase() === 'S') lat = -lat;
  let lon = Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600;
  if (m[8].toUpperCase() === 'W') lon = -lon;
  return [lat, lon];
}

/** 4. Download & parse ALL Czech Airspaces (Aeroklub ČR OpenAir file) */
async function buildAirspaces() {
  const indexHtml = (await fetchBuffer('https://airspace.aeroklub.cz/docs/public/')).toString('utf8');
  const match = /href="(CZ_low_[^"]+\.txt)"/.exec(indexHtml);
  const fileName = match ? match[1] : 'CZ_low_26-04-01.txt';
  const url = `https://airspace.aeroklub.cz/docs/public/${fileName}`;
  console.log(`Downloading all Czech airspaces from ${url}...`);
  const text = (await fetchBuffer(url)).toString('utf8');

  const airspaces = [];
  let cur = null;
  let arcCenter = null;
  let arcDir = 1;

  const flush = () => {
    if (!cur || cur.pts.length < 3) return;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of cur.pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (maxX < -HALF_SIZE_X || minX > HALF_SIZE_X || maxZ < -HALF_SIZE_Z || minZ > HALF_SIZE_Z) return;

    const simp = simplifyDP(cur.pts, 140);
    const flat = [];
    for (const [x, z] of simp) flat.push(Math.round(x), Math.round(z));
    airspaces.push({
      cls: cur.cls,
      name: cur.name,
      lower: cur.lower,
      upper: cur.upper,
      freq: cur.freq || undefined,
      cx: Math.round((minX + maxX) * 0.5),
      cz: Math.round((minZ + maxZ) * 0.5),
      pts: flat,
    });
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\*.*$/, '').trim();
    if (!line) continue;

    if (line.startsWith('AC ')) {
      flush();
      cur = { cls: line.slice(3).trim(), name: '', lower: 'GND', upper: '', freq: '', pts: [] };
      arcCenter = null;
      arcDir = 1;
    } else if (!cur) {
      continue;
    } else if (line.startsWith('AN ')) {
      cur.name = line.slice(3).trim();
    } else if (line.startsWith('AL ')) {
      cur.lower = line.slice(3).trim();
    } else if (line.startsWith('AH ')) {
      cur.upper = line.slice(3).trim();
    } else if (line.startsWith('AF ')) {
      cur.freq = line.slice(3).trim();
    } else if (line.startsWith('V ')) {
      const rest = line.slice(2).trim();
      if (rest.startsWith('D=')) {
        arcDir = rest.includes('-') ? -1 : 1;
      } else if (rest.startsWith('X=')) {
        const ll = parseOpenAirCoord(rest.slice(2));
        if (ll) arcCenter = latLonToXZ(ll[0], ll[1]);
      }
    } else if (line.startsWith('DP ')) {
      const ll = parseOpenAirCoord(line.slice(3));
      if (ll) cur.pts.push(latLonToXZ(ll[0], ll[1]));
    } else if (line.startsWith('DC ') && arcCenter) {
      const radiusNm = parseFloat(line.slice(3));
      if (Number.isFinite(radiusNm) && radiusNm > 0) {
        const rM = radiusNm * 1852;
        const steps = 28;
        for (let k = 0; k < steps; k++) {
          const ang = (k / steps) * Math.PI * 2;
          cur.pts.push([arcCenter[0] + Math.cos(ang) * rM, arcCenter[1] + Math.sin(ang) * rM]);
        }
      }
    } else if (line.startsWith('DB ') && arcCenter) {
      const parts = line.slice(3).split(',');
      if (parts.length === 2) {
        const ll1 = parseOpenAirCoord(parts[0]);
        const ll2 = parseOpenAirCoord(parts[1]);
        if (ll1 && ll2) {
          const p1 = latLonToXZ(ll1[0], ll1[1]);
          const p2 = latLonToXZ(ll2[0], ll2[1]);
          const r = Math.hypot(p1[0] - arcCenter[0], p1[1] - arcCenter[1]);
          let a1 = Math.atan2(p1[1] - arcCenter[1], p1[0] - arcCenter[0]);
          let a2 = Math.atan2(p2[1] - arcCenter[1], p2[0] - arcCenter[0]);
          let delta = a2 - a1;
          if (arcDir > 0) {
            while (delta <= 0) delta += Math.PI * 2;
          } else {
            while (delta >= 0) delta -= Math.PI * 2;
          }
          const steps = Math.max(6, Math.min(32, Math.ceil((Math.abs(delta) * 180) / Math.PI / 8)));
          for (let k = 0; k <= steps; k++) {
            const a = a1 + (delta * k) / steps;
            cur.pts.push([arcCenter[0] + Math.cos(a) * r, arcCenter[1] + Math.sin(a) * r]);
          }
        }
      }
    }
  }
  flush();

  for (const a of airspaces) {
    if (/\bCTR\b/i.test(a.name)) a.cls = 'CTR';
    else if (/\bTMA\b/i.test(a.name)) a.cls = 'TMA';
    else if (/\bATZ\b/i.test(a.name)) a.cls = 'ATZ';
  }

  console.log(`Parsed ${airspaces.length} Czech airspaces across all of Czechia`);
  return airspaces;
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });

  const tjBuf = await fetchBuffer('https://tiles.openfreemap.org/planet');
  const tj = JSON.parse(tjBuf.toString('utf8'));
  const mvtTemplate = tj.tiles[0];

  const { heights, stepX, stepZ } = await buildElevation();
  const airports = await buildAirports(heights, stepX, stepZ);
  flattenRunways(heights, stepX, stepZ, airports);
  const airportGround = await buildAirportGroundNetworks(mvtTemplate, airports, heights, stepX, stepZ);

  const int16 = new Int16Array(heights.length);
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    if (h < minElev) minElev = h;
    if (h > maxElev) maxElev = h;
    int16[i] = Math.round(h * 10);
  }
  await fs.writeFile(path.join(OUT_DIR, 'elevation.bin'), Buffer.from(int16.buffer));
  await fs.writeFile(
    path.join(OUT_DIR, 'metadata.json'),
    JSON.stringify(
      {
        region: 'Česká republika (510×310 km)',
        originLat: ORIGIN_LAT,
        originLon: ORIGIN_LON,
        halfSizeX: HALF_SIZE_X,
        halfSizeZ: HALF_SIZE_Z,
        gridX: GRID_X,
        gridZ: GRID_Z,
        stepX,
        stepZ,
        elevationScale: 0.1,
        minElevM: Math.round(minElev * 10) / 10,
        maxElevM: Math.round(maxElev * 10) / 10,
      },
      null,
      2,
    ),
  );
  await fs.writeFile(path.join(OUT_DIR, 'airports.json'), JSON.stringify({ airports }, null, 2));
  await fs.writeFile(path.join(OUT_DIR, 'taxiways.json'), JSON.stringify(airportGround));

  const [{ landuse, bldgRawBuf }, airspaces] = await Promise.all([
    buildOsmWorld(mvtTemplate, heights, stepX, stepZ),
    buildAirspaces(),
  ]);

  await fs.writeFile(path.join(OUT_DIR, 'landuse.json'), JSON.stringify(landuse));
  await fs.writeFile(path.join(OUT_DIR, 'buildings.bin'), bldgRawBuf);
  await fs.writeFile(path.join(OUT_DIR, 'airspaces.json'), JSON.stringify({ airspaces }));

  console.log(`Done! Elevation range: ${minElev.toFixed(1)} m .. ${maxElev.toFixed(1)} m`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
