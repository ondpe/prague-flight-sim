import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'public/data/prague');

const DEG_TO_RAD = Math.PI / 180;
const M_PER_LAT = 111320;

function latLonToTile(lat, lon, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = lat * DEG_TO_RAD;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [x, y];
}

function tilePixelToLatLon(tx, ty, px, py, extent, z) {
  const n = 2 ** z;
  const lon = ((tx + px / extent) / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n)));
  const lat = (latRad * 180) / Math.PI;
  return [lat, lon];
}

function simplifyDP(pts, eps) {
  if (pts.length <= 2) return pts;
  const epsSq = eps * eps;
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
    let maxD2 = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0], pz = pts[i][1];
      let d2;
      if (lenSq < 1e-9) {
        d2 = (px - ax) ** 2 + (pz - az) ** 2;
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
        const cx = ax + dx * t, cz = az + dz * t;
        d2 = (px - cx) ** 2 + (pz - cz) ** 2;
      }
      if (d2 > maxD2) {
        maxD2 = d2;
        idx = i;
      }
    }
    if (maxD2 > epsSq && idx !== -1) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    a += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
  }
  return Math.abs(a) * 0.5;
}

async function mapConcurrent(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

async function fetchVectorTile(template, z, tx, ty) {
  const url = template.replace('{z}', String(z)).replace('{x}', String(tx)).replace('{y}', String(ty));
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (res.status === 204 || res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let buf = Buffer.from(await res.arrayBuffer());
      if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        buf = zlib.gunzipSync(buf);
      }
      return new VectorTile(new PbfReader(buf));
    } catch {
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  return null;
}

/** Extract all European airports (ICAO, lat, lon, elevM, runways) directly from src/world/europeAirports.ts */
async function loadEuropeanAirportSpecs() {
  const src = await fs.readFile(path.join(ROOT, 'src/world/europeAirports.ts'), 'utf8');
  const startIdx = src.indexOf('const EUROPEAN_AIRPORT_SPECS');
  const endIdx = src.indexOf('\n];', startIdx);
  const block = src.slice(startIdx, endIdx + 3);

  const airports = [];
  const apRegex = /icao:\s*'([A-Z0-9]+)'[\s\S]*?lat:\s*([-0-9.]+),\s*\n\s*lon:\s*([-0-9.]+),\s*\n\s*elevationM:\s*([-0-9.]+),[\s\S]*?runways:\s*\[([\s\S]*?)\n\s*\],/g;
  let m;
  while ((m = apRegex.exec(block)) !== null) {
    const icao = m[1];
    const lat = Number(m[2]);
    const lon = Number(m[3]);
    const elevM = Number(m[4]);
    const rwyBlock = m[5];
    const runways = [];
    const rRegex = /lengthM:\s*([-0-9.]+),\s*\n\s*widthM:\s*([-0-9.]+),\s*\n\s*headingDeg:\s*([-0-9.]+),([\s\S]*?)(?=endA:)/g;
    let rm;
    while ((rm = rRegex.exec(rwyBlock)) !== null) {
      const extra = rm[4];
      const latM = /centerLat:\s*([-0-9.]+)/.exec(extra);
      const lonM = /centerLon:\s*([-0-9.]+)/.exec(extra);
      runways.push({
        lengthM: Number(rm[1]),
        widthM: Number(rm[2]),
        headingDeg: Number(rm[3]),
        lat: latM ? Number(latM[1]) : lat,
        lon: lonM ? Number(lonM[1]) : lon,
      });
    }
    airports.push({ icao, lat, lon, elevM, runways });
  }
  return airports;
}

async function buildEuropeanAirportsDetail(meta) {
  const mPerLon = M_PER_LAT * Math.cos(meta.originLat * DEG_TO_RAD);
  const latLonToXZ = (lat, lon) => [
    (lon - meta.originLon) * mPerLon,
    -(lat - meta.originLat) * M_PER_LAT,
  ];

  const tjRes = await fetch('https://tiles.openfreemap.org/planet');
  const tj = await tjRes.json();
  const template = tj.tiles[0];

  const specs = await loadEuropeanAirportSpecs();
  console.log(`Parsed ${specs.length} European airports from src/world/europeAirports.ts`);

  // Precompute airport world centers & runway strips for clearance checks
  const airports = specs.map((ap) => {
    const [x, z] = latLonToXZ(ap.lat, ap.lon);
    const rwys = ap.runways.map((r) => {
      const [rx, rz] = latLonToXZ(r.lat, r.lon);
      const rad = r.headingDeg * DEG_TO_RAD;
      const dx = Math.sin(rad);
      const dz = -Math.cos(rad);
      return { cx: rx, cz: rz, dx, dz, halfL: r.lengthM * 0.5, halfW: r.widthM * 0.5 };
    });
    const maxRwyL = ap.runways.reduce((a, r) => Math.max(a, r.lengthM), 2000);
    const padM = maxRwyL >= 3200 ? 2700 : 1900;
    return { ...ap, x, z, rwys, padM };
  });

  // Collect unique z=14 tiles around every European airport
  const tileMap = new Map();
  for (const ap of airports) {
    const dLat = ap.padM / M_PER_LAT;
    const dLon = ap.padM / (M_PER_LAT * Math.cos(ap.lat * DEG_TO_RAD));
    const [txMin, tyMin] = latLonToTile(ap.lat + dLat, ap.lon - dLon, 14);
    const [txMax, tyMax] = latLonToTile(ap.lat - dLat, ap.lon + dLon, 14);
    for (let tx = txMin; tx <= txMax; tx++) {
      for (let ty = tyMin; ty <= tyMax; ty++) {
        tileMap.set(`${tx}_${ty}`, [tx, ty]);
      }
    }
  }
  const tileCoords = [...tileMap.values()];
  console.log(`Fetching ${tileCoords.length} z=14 OpenFreeMap tiles for ${airports.length} European airports...`);

  const aprons = [];
  const taxiways = [];
  const rawBldgsByIcao = new Map();

  const nearestAirport = (wx, wz) => {
    let best = null;
    let bestD = Infinity;
    for (const ap of airports) {
      const d = Math.hypot(wx - ap.x, wz - ap.z);
      if (d < ap.padM + 400 && d < bestD) {
        bestD = d;
        best = ap;
      }
    }
    return best;
  };

  const isInsideRunway = (ap, wx, wz, marginM) => {
    for (const r of ap.rwys) {
      const rx = wx - r.cx;
      const rz = wz - r.cz;
      const along = rx * r.dx + rz * r.dz;
      if (Math.abs(along) > r.halfL + marginM) continue;
      const across = Math.abs(rx * -r.dz + rz * r.dx);
      if (across < r.halfW + marginM) return true;
    }
    return false;
  };

  let fetchedCount = 0;
  await mapConcurrent(tileCoords, 18, async ([tx, ty]) => {
    const tile = await fetchVectorTile(template, 14, tx, ty);
    fetchedCount++;
    if (fetchedCount % 120 === 0) {
      console.log(`  ... ${fetchedCount}/${tileCoords.length} tiles`);
    }
    if (!tile) return;

    // 1. Real OSM aeroway (aprons & taxiways)
    const aero = tile.layers.aeroway;
    if (aero) {
      for (let i = 0; i < aero.length; i++) {
        const feat = aero.feature(i);
        const cls = feat.properties.class;

        if (feat.type === 3 && cls === 'apron') {
          for (const ring of feat.loadGeometry()) {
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
              pts.push([Math.round(x), Math.round(z)]);
              sx += x;
              sz += z;
            }
            const ap = nearestAirport(sx / pts.length, sz / pts.length);
            if (!ap) continue;
            const simp = simplifyDP(pts, 2.5);
            if (simp.length < 4 || polygonArea(simp) < 250) continue;
            const flat = [];
            for (const [px, pz] of simp) flat.push(px, pz);
            aprons.push({ icao: ap.icao, elev: ap.elevM, pts: flat });
          }
        }

        if (feat.type === 2 && cls === 'taxiway') {
          for (const line of feat.loadGeometry()) {
            if (!line || line.length < 2) continue;
            const pts = [];
            let sx = 0, sz = 0;
            for (const pt of line) {
              const [lat, lon] = tilePixelToLatLon(tx, ty, pt.x, pt.y, feat.extent, 14);
              const [x, z] = latLonToXZ(lat, lon);
              pts.push([Math.round(x), Math.round(z)]);
              sx += x;
              sz += z;
            }
            const ap = nearestAirport(sx / pts.length, sz / pts.length);
            if (!ap) continue;
            const simp = simplifyDP(pts, 2.0);
            if (simp.length < 2) continue;
            const flat = [];
            for (const [px, pz] of simp) flat.push(px, pz);
            taxiways.push({ icao: ap.icao, elev: ap.elevM, w: 20, pts: flat });
          }
        }
      }
    }

    // 2. Real OSM terminal & airport hub buildings (large footprints / towers right inside airport perimeter)
    const bLayer = tile.layers.building;
    if (bLayer) {
      for (let i = 0; i < bLayer.length; i++) {
        const feat = bLayer.feature(i);
        if (feat.type !== 3) continue;
        const rh = Number(feat.properties.render_height ?? feat.properties.height ?? 0);
        for (const ring of feat.loadGeometry()) {
          if (!ring || ring.length < 4) continue;
          const pts = [];
          let sx = 0, sz = 0;
          for (let k = 0; k < ring.length - 1; k++) {
            const [lat, lon] = tilePixelToLatLon(tx, ty, ring[k].x, ring[k].y, feat.extent, 14);
            const [x, z] = latLonToXZ(lat, lon);
            pts.push([x, z]);
            sx += x;
            sz += z;
          }
          if (pts.length < 3) continue;
          const cx = sx / pts.length;
          const cz = sz / pts.length;
          const ap = nearestAirport(cx, cz);
          if (!ap) continue;
          // Only buildings close to airport core
          if (Math.hypot(cx - ap.x, cz - ap.z) > Math.min(2000, ap.padM * 0.85)) continue;

          // Oriented bounding box along longest edge
          let bestLenSq = 0;
          let ux = 1, uz = 0;
          for (let k = 0; k < pts.length; k++) {
            const n = (k + 1) % pts.length;
            const dx = pts[n][0] - pts[k][0];
            const dz = pts[n][1] - pts[k][1];
            const l2 = dx * dx + dz * dz;
            if (l2 > bestLenSq) {
              bestLenSq = l2;
              const l = Math.sqrt(l2);
              ux = dx / l;
              uz = dz / l;
            }
          }
          const vx = -uz, vz = ux;
          let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
          for (const [px, pz] of pts) {
            const du = (px - cx) * ux + (pz - cz) * uz;
            const dv = (px - cx) * vx + (pz - cz) * vz;
            if (du < minU) minU = du;
            if (du > maxU) maxU = du;
            if (dv < minV) minV = dv;
            if (dv > maxV) maxV = dv;
          }
          const w = Math.min(340, Math.max(8, maxU - minU));
          const d = Math.min(240, Math.max(8, maxV - minV));
          const area = w * d;
          const h = rh >= 6 ? Math.min(95, rh) : area >= 4000 ? 18 : 13;
          if (area < 900 && h < 26) continue;
          if (isInsideRunway(ap, cx, cz, Math.max(w, d) * 0.5 + 38)) continue;

          const yaw = Math.atan2(uz, ux);
          let list = rawBldgsByIcao.get(ap.icao);
          if (!list) {
            list = [];
            rawBldgsByIcao.set(ap.icao, list);
          }
          list.push({
            icao: ap.icao,
            x: Math.round(cx),
            z: Math.round(cz),
            y: Math.round(ap.elevM),
            w: Math.round(w),
            d: Math.round(d),
            h: Math.round(h),
            yaw: Math.round(yaw * 100) / 100,
            score: area + h * h * 20,
          });
        }
      }
    }
  });

  // Deduplicate & cap airport terminal/hub buildings to top 16 per airport (clean, compact, real OSM footprints)
  const buildings = [];
  for (const [, list] of rawBldgsByIcao) {
    list.sort((a, b) => b.score - a.score);
    const kept = [];
    for (const b of list) {
      if (kept.length >= 16) break;
      const dup = kept.some((k) => Math.hypot(k.x - b.x, k.z - b.z) < 18);
      if (dup) continue;
      kept.push(b);
      buildings.push({
        icao: b.icao,
        x: b.x,
        z: b.z,
        y: b.y,
        w: b.w,
        d: b.d,
        h: b.h,
        yaw: b.yaw,
      });
    }
  }

  const outObj = { aprons, taxiways, buildings };
  const outPath = path.join(DATA_DIR, 'europe_taxiways.json');
  const jsonStr = JSON.stringify(outObj);
  await fs.writeFile(outPath, jsonStr);
  console.log(
    `Wrote europe_taxiways.json: aprons=${aprons.length}, taxiways=${taxiways.length}, buildings=${buildings.length} (${(jsonStr.length / 1024).toFixed(0)} KB)`,
  );
}

/** Download Natural Earth 1:50m GeoJSON clipped & simplified to Europe for a crisp overview map */
async function buildEuropeOutline() {
  const MIN_LAT = 34.0, MAX_LAT = 63.0;
  const MIN_LON = -12.0, MAX_LON = 32.5;

  const inEuropeBbox = (coords) => {
    for (const [lon, lat] of coords) {
      if (lat >= MIN_LAT && lat <= MAX_LAT && lon >= MIN_LON && lon <= MAX_LON) return true;
    }
    return false;
  };

  const clipAndSimplify = (ring, eps, isClosed) => {
    // Keep vertices within padded European box so polygons don't explode outside Europe
    const filtered = [];
    for (const [lon, lat] of ring) {
      const cLat = Math.max(MIN_LAT - 2, Math.min(MAX_LAT + 2, lat));
      const cLon = Math.max(MIN_LON - 2, Math.min(MAX_LON + 2, lon));
      filtered.push([cLat, cLon]);
    }
    const simp = simplifyDP(filtered, eps);
    if (simp.length < (isClosed ? 4 : 2)) return null;
    const flat = [];
    for (const [lat, lon] of simp) {
      flat.push(Math.round(lat * 100) / 100, Math.round(lon * 100) / 100);
    }
    return flat;
  };

  const base = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson';
  console.log('Downloading Natural Earth 1:10m Europe coastlines, borders, lakes & rivers...');
  const [landJson, borderJson, lakesJson, riversJson] = await Promise.all([
    fetch(`${base}/ne_10m_land.geojson`).then((r) => r.json()),
    fetch(`${base}/ne_10m_admin_0_boundary_lines_land.geojson`).then((r) => r.json()),
    fetch(`${base}/ne_10m_lakes.geojson`).then((r) => r.json()),
    fetch(`${base}/ne_10m_rivers_lake_centerlines.geojson`).then((r) => r.json()),
  ]);

  const extractPolys = (fc, eps) => {
    const out = [];
    for (const f of fc.features) {
      const g = f.geometry;
      if (!g) continue;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      for (const poly of polys) {
        const outer = poly[0];
        if (!outer || !inEuropeBbox(outer)) continue;
        const flat = clipAndSimplify(outer, eps, true);
        if (flat) out.push(flat);
      }
    }
    return out;
  };

  const extractLines = (fc, eps) => {
    const out = [];
    for (const f of fc.features) {
      const g = f.geometry;
      if (!g) continue;
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      for (const line of lines) {
        if (!line || !inEuropeBbox(line)) continue;
        const flat = clipAndSimplify(line, eps, false);
        if (flat) out.push(flat);
      }
    }
    return out;
  };

  const land = extractPolys(landJson, 0.012);
  const lakes = extractPolys(lakesJson, 0.012);
  const borders = extractLines(borderJson, 0.015);
  const rivers = extractLines(riversJson, 0.018);

  const outObj = { land, lakes, borders, rivers };
  const outPath = path.join(DATA_DIR, 'europe_outline.json');
  const jsonStr = JSON.stringify(outObj);
  await fs.writeFile(outPath, jsonStr);
  console.log(
    `Wrote europe_outline.json: land=${land.length}, lakes=${lakes.length}, borders=${borders.length}, rivers=${rivers.length} (${(jsonStr.length / 1024).toFixed(0)} KB)`,
  );
}

async function main() {
  const meta = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'metadata.json'), 'utf8'));
  await Promise.all([buildEuropeanAirportsDetail(meta), buildEuropeOutline()]);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
