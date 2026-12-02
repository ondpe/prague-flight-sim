import { DEG_TO_RAD, M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { AirportData, IlsStation } from '../world/types';

export interface IlsReading {
  station: IlsStation;
  inRange: boolean;
  locValid: boolean;
  gsValid: boolean;
  /** Localizer deviation [-1..+1]: positive = centerline is to the RIGHT (fly right) */
  locNorm: number;
  /** Glideslope deviation [-1..+1]: positive = glideslope is ABOVE aircraft (fly up) */
  gsNorm: number;
  locDeg: number;
  gsDeg: number;
  dmeNm: number;
}

export function buildIlsStations(airports: AirportData[]): IlsStation[] {
  const stations: IlsStation[] = [];
  for (const ap of airports) {
    for (const rwy of ap.runways) {
      for (const end of rwy.ends) {
        if (!end.ils) continue;
        const rad = end.headingDeg * DEG_TO_RAD;
        const dirX = Math.sin(rad);
        const dirZ = -Math.cos(rad);
        // Pilot's right when facing landing direction (dirX, dirZ): ( -dirZ, dirX )
        const rightX = -dirZ;
        const rightZ = dirX;

        const tdzOffset = Math.min(300, rwy.lengthM * 0.15);
        stations.push({
          id: `${ap.icao}_${end.ident}`,
          label: `${ap.icao} RWY ${end.ident} (${end.ils.ident} ${end.ils.freqMhz.toFixed(2)} MHz)`,
          icao: ap.icao,
          runwayIdent: end.ident,
          ident: end.ils.ident,
          freqMhz: end.ils.freqMhz,
          glideslopeDeg: end.ils.glideslopeDeg,
          thrX: end.x,
          thrZ: end.z,
          tdzX: end.x + dirX * tdzOffset,
          tdzZ: end.z + dirZ * tdzOffset,
          elevationM: rwy.elevationM,
          lengthM: rwy.lengthM,
          courseDeg: end.headingDeg,
          dirX,
          dirZ,
          rightX,
          rightZ,
        });
      }
    }
  }
  return stations;
}

export function computeIlsReading(
  station: IlsStation,
  aircraftX: number,
  aircraftY: number,
  aircraftZ: number,
): IlsReading {
  // Vector from touchdown point to aircraft
  const rx = aircraftX - station.tdzX;
  const rz = aircraftZ - station.tdzZ;

  // Distance ahead of touchdown (positive when approaching from before threshold)
  const distBeforeTdz = -(rx * station.dirX + rz * station.dirZ);
  // Lateral offset (positive = aircraft is to the RIGHT of centerline)
  const lateralOffsetM = rx * station.rightX + rz * station.rightZ;

  // Slant DME distance to touchdown point
  const dh = aircraftY - (station.elevationM + 15); // ~50 ft threshold crossing height
  const slantM = Math.hypot(rx, rz, dh);
  const dmeNm = slantM * M_TO_NM;

  // Localizer antenna sits behind the far end of the runway
  const distToLocAntenna = distBeforeTdz + station.lengthM;
  // Angle of aircraft from centerline: positive lateralOffset => aircraft right => needle shifts LEFT (negative = fly left)
  const locDeg =
    distToLocAntenna > 50 ? Math.atan2(-lateralOffsetM, distToLocAntenna) * RAD_TO_DEG : 0;

  // Glideslope angle from TDZ: positive gsDeg => aircraft BELOW glideslope => diamond UP (fly up)
  const elevAngleDeg =
    distBeforeTdz > 20 ? Math.atan2(dh, distBeforeTdz) * RAD_TO_DEG : station.glideslopeDeg;
  const gsDeg = station.glideslopeDeg - elevAngleDeg;

  const inRange = dmeNm <= 20 && distBeforeTdz > -station.lengthM;
  const locValid = inRange && Math.abs(locDeg) <= 35;
  const gsValid = inRange && distBeforeTdz > 50 && Math.abs(locDeg) <= 10 && Math.abs(gsDeg) <= 6;

  return {
    station,
    inRange,
    locValid,
    gsValid,
    // Full-scale deflection: ±2.5 deg LOC, ±0.7 deg GS (standard ICAO ILS sensitivity)
    locNorm: Math.max(-1, Math.min(1, locDeg / 2.5)),
    gsNorm: Math.max(-1, Math.min(1, gsDeg / 0.7)),
    locDeg,
    gsDeg,
    dmeNm,
  };
}
