/**
 * Vercel Serverless Function: /api/metar?icao=LKPR
 * Proxies official live METAR from aviationweather.gov (with VATSIM fallback)
 * so the browser never hits CORS restrictions.
 */
export default async function handler(req, res) {
  const icao = String(req.query?.icao || 'LKPR')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4) || 'LKPR';

  res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=300');
  res.setHeader('Access-Control-Allow-Origin', '*');

  try {
    const awRes = await fetch(
      `https://aviationweather.gov/api/data/metar?ids=${icao}&format=json`,
      { headers: { 'User-Agent': 'PragueFlightSim/1.0' } },
    );
    if (awRes.ok) {
      const json = await awRes.json();
      if (Array.isArray(json) && json[0]?.rawOb) {
        return res.status(200).json({
          source: 'aviationweather.gov',
          icao,
          raw: json[0].rawOb,
          fetchedAt: new Date().toISOString(),
        });
      }
    }
  } catch {
    // Fall through to VATSIM mirror
  }

  try {
    const vatRes = await fetch(`https://metar.vatsim.net/metar.php?id=${icao}`);
    if (vatRes.ok) {
      const raw = (await vatRes.text()).trim();
      if (raw.length >= 10) {
        return res.status(200).json({
          source: 'metar.vatsim.net',
          icao,
          raw,
          fetchedAt: new Date().toISOString(),
        });
      }
    }
  } catch {
    // Fall through to error
  }

  return res.status(502).json({ error: 'Failed to fetch live METAR' });
}
