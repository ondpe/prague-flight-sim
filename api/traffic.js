/**
 * Vercel Serverless Function: /api/traffic?lat=50.08&lon=14.42&dist=85
 * Proxies live real-world ADS-B air traffic from adsb.lol / airplanes.live / OpenSky
 * with edge caching (30s) so the browser never hits CORS or tight rate limits.
 */
export default async function handler(req, res) {
  const lat = Number(req.query?.lat ?? 50.08);
  const lon = Number(req.query?.lon ?? 14.42);
  const dist = Math.max(20, Math.min(160, Math.round(Number(req.query?.dist ?? 85) || 85)));

  res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -85 || lat > 85 || lon < -180 || lon > 180) {
    return res.status(400).json({ error: 'Invalid lat/lon' });
  }

  const distSq = (aLat, aLon) => {
    const dLat = aLat - lat;
    const dLon = (aLon - lon) * Math.cos((lat * Math.PI) / 180);
    return dLat * dLat + dLon * dLon;
  };

  const normalizeReadsb = (acList) => {
    const out = [];
    for (const a of acList) {
      if (!a || typeof a.lat !== 'number' || typeof a.lon !== 'number') continue;
      if (a.alt_baro === 'ground' || a.alt_geom === 'ground') continue;
      const altFt = typeof a.alt_baro === 'number' ? a.alt_baro : typeof a.alt_geom === 'number' ? a.alt_geom : 0;
      if (altFt < 300) continue;
      const gsKt = typeof a.gs === 'number' ? a.gs : 180;
      if (gsKt < 35) continue;
      const trackDeg = typeof a.track === 'number' ? a.track : typeof a.true_heading === 'number' ? a.true_heading : 0;
      const vsiFpm = typeof a.baro_rate === 'number' ? a.baro_rate : typeof a.geom_rate === 'number' ? a.geom_rate : 0;
      const callsign = String(a.flight || a.r || a.hex || '').trim().toUpperCase();
      if (!callsign) continue;
      out.push({
        hex: String(a.hex || callsign),
        callsign,
        type: String(a.t || '').trim().toUpperCase(),
        lat: a.lat,
        lon: a.lon,
        altFt: Math.round(altFt),
        gsKt: Math.round(gsKt),
        trackDeg: Math.round(((trackDeg % 360) + 360) % 360),
        vsiFpm: Math.round(vsiFpm),
      });
    }
    out.sort((a, b) => distSq(a.lat, a.lon) - distSq(b.lat, b.lon));
    return out.slice(0, 28);
  };

  const readsbEndpoints = [
    { name: 'adsb.lol', url: `https://api.adsb.lol/v2/lat/${lat.toFixed(3)}/lon/${lon.toFixed(3)}/dist/${dist}` },
    { name: 'airplanes.live', url: `https://api.airplanes.live/v2/point/${lat.toFixed(3)}/lon/${lon.toFixed(3)}/${dist}` },
  ];
  // Fix airplanes.live path format (/v2/point/{lat}/{lon}/{dist})
  readsbEndpoints[1].url = `https://api.airplanes.live/v2/point/${lat.toFixed(3)}/${lon.toFixed(3)}/${dist}`;

  for (const ep of readsbEndpoints) {
    try {
      const r = await fetch(ep.url, {
        headers: { 'User-Agent': 'SimpleFlightSim3D/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(5500),
      });
      if (r.ok) {
        const json = await r.json();
        const ac = Array.isArray(json?.ac) ? json.ac : [];
        return res.status(200).json({
          source: ep.name,
          fetchedAt: new Date().toISOString(),
          aircraft: normalizeReadsb(ac),
        });
      }
    } catch {
      // Try next upstream provider
    }
  }

  // Secondary fallback: OpenSky Network bounding box
  try {
    const dLat = dist / 60;
    const dLon = dLat / Math.max(0.25, Math.cos((lat * Math.PI) / 180));
    const url =
      `https://opensky-network.org/api/states/all?lamin=${(lat - dLat).toFixed(3)}` +
      `&lomin=${(lon - dLon).toFixed(3)}&lamax=${(lat + dLat).toFixed(3)}&lomax=${(lon + dLon).toFixed(3)}`;
    const r = await fetch(url, {
      headers: { 'User-Agent': 'SimpleFlightSim3D/1.0' },
      signal: AbortSignal.timeout(5500),
    });
    if (r.ok) {
      const json = await r.json();
      const states = Array.isArray(json?.states) ? json.states : [];
      const out = [];
      for (const s of states) {
        if (!Array.isArray(s) || s[8] === true) continue; // skip on_ground
        const aLon = s[5];
        const aLat = s[6];
        const baroM = s[7] ?? s[13];
        const velMps = s[9];
        const trk = s[10];
        const vRateMps = s[11] ?? 0;
        if (typeof aLat !== 'number' || typeof aLon !== 'number' || typeof baroM !== 'number') continue;
        const altFt = baroM * 3.28084;
        if (altFt < 300) continue;
        const callsign = String(s[1] || s[0] || '').trim().toUpperCase();
        if (!callsign) continue;
        out.push({
          hex: String(s[0] || callsign),
          callsign,
          type: '',
          lat: aLat,
          lon: aLon,
          altFt: Math.round(altFt),
          gsKt: Math.round((typeof velMps === 'number' ? velMps : 110) * 1.94384),
          trackDeg: Math.round((((typeof trk === 'number' ? trk : 0) % 360) + 360) % 360),
          vsiFpm: Math.round(vRateMps * 196.85),
        });
      }
      out.sort((a, b) => distSq(a.lat, a.lon) - distSq(b.lat, b.lon));
      return res.status(200).json({
        source: 'opensky',
        fetchedAt: new Date().toISOString(),
        aircraft: out.slice(0, 28),
      });
    }
  } catch {
    // Fall through
  }

  return res.status(502).json({ error: 'Live ADS-B traffic unavailable' });
}
