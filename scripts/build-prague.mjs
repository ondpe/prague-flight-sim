/**
 * Offline data pipeline for the Prague 60x60 km flight-sim region.
 * Fetches real open data once and saves compact static assets into public/data/prague/:
 *   1. AWS Mapzen Terrarium DEM tiles -> elevation.bin (Int16 decimeters) + metadata.json
 *   2. OurAirports CSV + verified CZ AIP ILS/PAPI data -> airports.json
 *   3. OpenFreeMap (OSM) vector tiles -> landuse.json (water, forest, urban, aeroway, roads)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';

const OUT_DIR = path.resolve('public/data/prague');

// Local ENU origin: LKPR (Václav Havel Airport Prague) ARP
const ORIGIN_LAT = 50.100833;
const ORIGIN_LON = 14.260000;
const HALF_SIZE_M = 30000; // 60 x 60 km region
const GRID_SIZE = 301;     // 200 m grid spacing (~180k triangles)
const TILE_ZOOM = 11;

const METERS_PER_DEG_LAT = 111320;
const METERS_PER_DEG_LON = 111320 * Math.cos((ORIGIN_LAT * Math.PI) / 180);

// Verified Czech eAIP ILS + PAPI metadata for Prague-area runways
const ILS_OVERRIDES = {
  LKPR: {
    '06': { ident: 'PH', freqMhz: 111.15, glideslopeDeg: 3.0, papi: true },
    '24': { ident: 'PR', freqMhz: 109.10, glideslopeDeg: 3.0, papi: true },
    '12': { ident: 'PA', freqMhz: 109.95, glideslopeDeg: 3.0, papi: true },
    '30': { ident: 'PG', freqMhz: 109.50, glideslopeDeg: 3.0, papi: true },
  },
  LKVO: {
    '10': { ident: 'VO', freqMhz: 110.30, glideslopeDeg: 3.0, papi: true },
    '28': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
  LKKB: {
    '06': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
    '24': { ident: null, freqMhz: null, glideslopeDeg: 3.0, papi: true },
  },
};

/** WGS84 -> Three.js local ENU: X = East, Z = -North (meters) */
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
    headers: { 'User-Agent': 'PragueFlightSim/0.1 (open-data-builder)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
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

function simplifyPoints(pts, tolSq) {
  if (pts.length <= 3) return pts;
  const out = [pts[0]];
  let last = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const dx = pts[i][0] - last[0];
    const dz = pts[i][1] - last[1];
    if (dx * dx + dz * dz >= tolSq) {
      out.push(pts[i]);
      last = pts[i];
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** 1. Fetch AWS Terrarium DEM tiles & build uniform elevation grid */
async function buildElevation() {
  const [minLat, minLon] = xzToLatLon(-HALF_SIZE_M, HALF_SIZE_M);
  const [maxLat, maxLon] = xzToLatLon(HALF_SIZE_M, -HALF_SIZE_M);

  const [txMinF, tyMinF] = latLonToTileFloat(maxLat, minLon, TILE_ZOOM);
  const [txMaxF, tyMaxF] = latLonToTileFloat(minLat, maxLon, TILE_ZOOM);
  const txMin = Math.floor(txMinF);
  const txMax = Math.floor(txMaxF);
  const tyMin = Math.floor(tyMinF);
  const tyMax = Math.floor(tyMaxF);

  console.log(`Downloading AWS Terrarium DEM tiles z=${TILE_ZOOM} x=[${txMin}..${txMax}] y=[${tyMin}..${tyMax}]...`);
  const tiles = new Map();
  const jobs = [];
  for (let tx = txMin; tx <= txMax; tx++) {
    for (let ty = tyMin; ty <= tyMax; ty++) {
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${TILE_ZOOM}/${tx}/${ty}.png`;
      jobs.push(
        fetchBuffer(url).then((buf) => {
          const png = PNG.sync.read(buf);
          tiles.set(`${tx}_${ty}`, png);
        }),
      );
    }
  }
  await Promise.all(jobs);

  function sampleTerrarium(lat, lon) {
    const [fx, fy] = latLonToTileFloat(lat, lon, TILE_ZOOM);
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    const png = tiles.get(`${tx}_${ty}`);
    if (!png) return 300;
    const px = Math.min(255, Math.max(0, Math.floor((fx - tx) * 256)));
    const py = Math.min(255, Math.max(0, Math.floor((fy - ty) * 256)));
    const idx = (py * png.width + px) * 4;
    const r = png.data[idx];
    const g = png.data[idx + 1];
    const b = png.data[idx + 2];
    return r * 256 + g + b / 256 - 32768;
  }

  const heights = new Float32Array(GRID_SIZE * GRID_SIZE);
  const step = (HALF_SIZE_M * 2) / (GRID_SIZE - 1);
  for (let iz = 0; iz < GRID_SIZE; iz++) {
    const z = -HALF_SIZE_M + iz * step;
    for (let ix = 0; ix < GRID_SIZE; ix++) {
      const x = -HALF_SIZE_M + ix * step;
      const [lat, lon] = xzToLatLon(x, z);
      heights[iz * GRID_SIZE + ix] = sampleTerrarium(lat, lon);
    }
  }
  return { heights, step, txMin, txMax, tyMin, tyMax };
}

/** Sample bilinearly from height grid */
function sampleGrid(heights, step, x, z) {
  const gx = (x + HALF_SIZE_M) / step;
  const gz = (z + HALF_SIZE_M) / step;
  const ix = Math.max(0, Math.min(GRID_SIZE - 2, Math.floor(gx)));
  const iz = Math.max(0, Math.min(GRID_SIZE - 2, Math.floor(gz)));
  const fx = Math.max(0, Math.min(1, gx - ix));
  const fz = Math.max(0, Math.min(1, gz - iz));
  const h00 = heights[iz * GRID_SIZE + ix];
  const h10 = heights[iz * GRID_SIZE + ix + 1];
  const h01 = heights[(iz + 1) * GRID_SIZE + ix];
  const h11 = heights[(iz + 1) * GRID_SIZE + ix + 1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

/** 2. Fetch OurAirports CSV and build Prague airports + runways + ILS/PAPI */
async function buildAirports(heights, step) {
  console.log('Downloading OurAirports airports.csv and runways.csv...');
  const [airportsBuf, runwaysBuf] = await Promise.all([
    fetchBuffer('https://davidmegginson.github.io/ourairports-data/airports.csv'),
    fetchBuffer('https://davidmegginson.github.io/ourairports-data/runways.csv'),
  ]);
  const airportRows = parseCsv(airportsBuf.toString('utf8'));
  const runwayRows = parseCsv(runwaysBuf.toString('utf8'));

  const inRegion = new Map();
  for (const a of airportRows) {
    if (a.type === 'heliport' || a.type === 'closed' || a.type === 'balloonport') continue;
    const lat = Number(a.latitude_deg);
    const lon = Number(a.longitude_deg);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const [x, z] = latLonToXZ(lat, lon);
    if (Math.abs(x) <= HALF_SIZE_M - 1500 && Math.abs(z) <= HALF_SIZE_M - 1500) {
      inRegion.set(a.ident, {
        icao: a.ident,
        name: a.name,
        type: a.type,
        lat,
        lon,
        x: Math.round(x),
        z: Math.round(z),
        elevationM: a.elevation_ft ? Number(a.elevation_ft) * 0.3048 : sampleGrid(heights, step, x, z),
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
    // Use flat average elevation per runway for crisp, predictable touchdown & terrain blending
    const elevM = Math.round(((leElevM + heElevM) * 0.5) * 10) / 10;

    // Heading from LE toward HE (0° = North = -Z, 90° = East = +X)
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
          papi: leOv ? Boolean(leOv.papi) : paved && lengthM >= 1200,
          ils: leOv && leOv.freqMhz
            ? { ident: leOv.ident, freqMhz: leOv.freqMhz, glideslopeDeg: leOv.glideslopeDeg }
            : null,
        },
        {
          ident: r.he_ident,
          x: Math.round(heX * 10) / 10,
          z: Math.round(heZ * 10) / 10,
          headingDeg: Math.round(heHeadingDeg * 10) / 10,
          papi: heOv ? Boolean(heOv.papi) : paved && lengthM >= 1200,
          ils: heOv && heOv.freqMhz
            ? { ident: heOv.ident, freqMhz: heOv.freqMhz, glideslopeDeg: heOv.glideslopeDeg }
            : null,
        },
      ],
    });
  }

  const airports = [...inRegion.values()]
    .filter((a) => a.runways.length > 0)
    .sort((a, b) => (a.icao === 'LKPR' ? -1 : b.icao === 'LKPR' ? 1 : a.icao.localeCompare(b.icao)));

  // Unify runway elevations within each airport so crossing/adjacent runways (e.g., LKPR 06/24 & 12/30)
  // sit on one smooth plateau with no vertical step.
  for (const ap of airports) {
    const avgElev =
      Math.round((ap.runways.reduce((s, r) => s + r.elevationM, 0) / ap.runways.length) * 10) / 10;
    for (const r of ap.runways) r.elevationM = avgElev;
  }

  console.log(`Found ${airports.length} airports with runways:`, airports.map((a) => `${a.icao}(${a.runways.length})`).join(', '));
  return airports;
}

/** Smoothly flatten terrain heightmap underneath every runway */
function flattenRunways(heights, step, airports) {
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

      const halfLen = len * 0.5 + 220;
      const halfWid = rwy.widthM * 0.5 + 160;
      const blendDist = 480;
      const maxR = Math.hypot(halfLen + blendDist, halfWid + blendDist);

      const ixMin = Math.max(0, Math.floor((cx - maxR + HALF_SIZE_M) / step));
      const ixMax = Math.min(GRID_SIZE - 1, Math.ceil((cx + maxR + HALF_SIZE_M) / step));
      const izMin = Math.max(0, Math.floor((cz - maxR + HALF_SIZE_M) / step));
      const izMax = Math.min(GRID_SIZE - 1, Math.ceil((cz + maxR + HALF_SIZE_M) / step));

      for (let iz = izMin; iz <= izMax; iz++) {
        const z = -HALF_SIZE_M + iz * step;
        for (let ix = ixMin; ix <= ixMax; ix++) {
          const x = -HALF_SIZE_M + ix * step;
          const vx = x - cx;
          const vz = z - cz;
          const along = Math.abs(vx * ux + vz * uz);
          const across = Math.abs(vx * rx + vz * rz);
          const dAlong = Math.max(0, along - halfLen);
          const dAcross = Math.max(0, across - halfWid);
          const dist = Math.hypot(dAlong, dAcross);
          if (dist < blendDist) {
            const t = dist / blendDist;
            const w = 0.5 * (1 + Math.cos(Math.PI * t)); // 1 inside -> 0 outside
            const idx = iz * GRID_SIZE + ix;
            heights[idx] = heights[idx] * (1 - w) + rwy.elevationM * w;
          }
        }
      }
    }
  }
}

/** 3. Fetch OpenFreeMap MVT vector tiles and extract Prague water/forest/urban/aeroway/roads */
async function buildLanduse(txMin, txMax, tyMin, tyMax) {
  const tjBuf = await fetchBuffer('https://tiles.openfreemap.org/planet');
  const tj = JSON.parse(tjBuf.toString('utf8'));
  const template = tj.tiles[0];
  console.log(`Downloading OpenFreeMap MVT tiles z=${TILE_ZOOM} from ${template}...`);

  const water = [];
  const forest = [];
  const urban = [];
  const aeroway = [];
  const roads = [];

  const jobs = [];
  for (let tx = txMin; tx <= txMax; tx++) {
    for (let ty = tyMin; ty <= tyMax; ty++) {
      const url = template.replace('{z}', String(TILE_ZOOM)).replace('{x}', String(tx)).replace('{y}', String(ty));
      jobs.push(
        fetchBuffer(url).then((raw) => {
          // Handle optional gzip compression
          const buf = raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
          const tile = new VectorTile(new PbfReader(buf));

          const extractPolygons = (layerName, filterFn, minAreaM2, simplifyM, target) => {
            const layer = tile.layers[layerName];
            if (!layer) return;
            for (let i = 0; i < layer.length; i++) {
              const feat = layer.feature(i);
              if (feat.type !== 3) continue; // Polygon only
              if (!filterFn(feat.properties)) continue;
              const geom = feat.loadGeometry();
              // In MVT, exterior rings have positive signed area (clockwise in screen coords)
              // For simplicity and speed we keep exterior rings large enough to matter visually
              for (const ring of geom) {
                const pts = [];
                let inBounds = false;
                for (const pt of ring) {
                  const [lat, lon] = tilePixelToLatLon(tx, ty, pt.x, pt.y, feat.extent, TILE_ZOOM);
                  const [x, z] = latLonToXZ(lat, lon);
                  const cx = Math.max(-HALF_SIZE_M, Math.min(HALF_SIZE_M, Math.round(x)));
                  const cz = Math.max(-HALF_SIZE_M, Math.min(HALF_SIZE_M, Math.round(z)));
                  if (Math.abs(x) <= HALF_SIZE_M && Math.abs(z) <= HALF_SIZE_M) inBounds = true;
                  pts.push([cx, cz]);
                }
                if (!inBounds || pts.length < 4) continue;
                const simp = simplifyPoints(pts, simplifyM * simplifyM);
                if (simp.length < 4) continue;
                if (polygonArea(simp) < minAreaM2) continue;
                // Flat [x0,z0,x1,z1,...] encoding keeps JSON compact
                const flat = [];
                for (const [px, pz] of simp) flat.push(px, pz);
                target.push(flat);
              }
            }
          };

          extractPolygons('water', () => true, 12000, 18, water);
          extractPolygons('landcover', (p) => p.class === 'wood', 45000, 35, forest);
          extractPolygons(
            'landuse',
            (p) => p.class === 'residential' || p.class === 'industrial' || p.class === 'commercial',
            45000,
            35,
            urban,
          );
          extractPolygons('aeroway', (p) => p.class === 'apron' || p.class === 'taxiway' || p.class === 'runway', 4000, 12, aeroway);

          const tr = tile.layers.transportation;
          if (tr) {
            for (let i = 0; i < tr.length; i++) {
              const feat = tr.feature(i);
              if (feat.type !== 2) continue; // LineString only
              const cls = feat.properties.class;
              if (cls !== 'motorway' && cls !== 'trunk') continue;
              const geom = feat.loadGeometry();
              for (const line of geom) {
                const pts = [];
                let inBounds = false;
                for (const pt of line) {
                  const [lat, lon] = tilePixelToLatLon(tx, ty, pt.x, pt.y, feat.extent, TILE_ZOOM);
                  const [x, z] = latLonToXZ(lat, lon);
                  if (Math.abs(x) <= HALF_SIZE_M && Math.abs(z) <= HALF_SIZE_M) inBounds = true;
                  pts.push([
                    Math.max(-HALF_SIZE_M, Math.min(HALF_SIZE_M, Math.round(x))),
                    Math.max(-HALF_SIZE_M, Math.min(HALF_SIZE_M, Math.round(z))),
                  ]);
                }
                if (!inBounds || pts.length < 2) continue;
                const simp = simplifyPoints(pts, 25 * 25);
                if (simp.length < 2) continue;
                const flat = [];
                for (const [px, pz] of simp) flat.push(px, pz);
                roads.push({ c: cls === 'motorway' ? 'm' : 't', p: flat });
              }
            }
          }
        }),
      );
    }
  }
  await Promise.all(jobs);

  console.log(
    `Extracted OSM features: water=${water.length}, forest=${forest.length}, urban=${urban.length}, aeroway=${aeroway.length}, roads=${roads.length}`,
  );
  return { water, forest, urban, aeroway, roads };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });

  const { heights, step, txMin, txMax, tyMin, tyMax } = await buildElevation();
  const airports = await buildAirports(heights, step);
  flattenRunways(heights, step, airports);

  // Save elevation.bin (Int16Array in decimeters)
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
        region: 'Prague (LKPR)',
        originLat: ORIGIN_LAT,
        originLon: ORIGIN_LON,
        halfSizeM: HALF_SIZE_M,
        gridSize: GRID_SIZE,
        stepM: step,
        elevationScale: 0.1,
        minElevM: Math.round(minElev * 10) / 10,
        maxElevM: Math.round(maxElev * 10) / 10,
      },
      null,
      2,
    ),
  );
  await fs.writeFile(path.join(OUT_DIR, 'airports.json'), JSON.stringify({ airports }, null, 2));

  const landuse = await buildLanduse(txMin, txMax, tyMin, tyMax);
  await fs.writeFile(path.join(OUT_DIR, 'landuse.json'), JSON.stringify(landuse));

  console.log(`Done! Elevation range: ${minElev.toFixed(1)} m .. ${maxElev.toFixed(1)} m`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
