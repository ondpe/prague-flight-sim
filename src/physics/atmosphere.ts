/** Standard ISA atmosphere & aviation unit conversions */

export const G = 9.80665;
export const RHO_0 = 1.225; // Sea-level air density (kg/m^3)
export const P_0 = 1013.25; // Sea-level standard pressure (hPa)
export const T_0 = 288.15;  // Sea-level temperature (K)
export const LAPSE = 0.0065; // K/m

export const MPS_TO_KT = 1.94384449;
export const KT_TO_MPS = 1 / MPS_TO_KT;
export const M_TO_FT = 3.2808399;
export const FT_TO_M = 1 / M_TO_FT;
export const M_TO_NM = 1 / 1852;
export const MPS_TO_FPM = M_TO_FT * 60;
export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;

export interface AtmosphereSample {
  density: number;
  pressureHpa: number;
  temperatureK: number;
  densityRatio: number;
}

export function sampleISA(altitudeM: number): AtmosphereSample {
  const h = Math.max(-500, Math.min(11000, altitudeM));
  const temperatureK = T_0 - LAPSE * h;
  const tempRatio = temperatureK / T_0;
  const pressureHpa = P_0 * Math.pow(tempRatio, 5.25588);
  const densityRatio = Math.pow(tempRatio, 4.25588);
  return {
    density: RHO_0 * densityRatio,
    pressureHpa,
    temperatureK,
    densityRatio,
  };
}

/** Convert true airspeed (m/s) to indicated airspeed (m/s) via density ratio */
export function tasToIas(tasMps: number, density: number): number {
  return tasMps * Math.sqrt(Math.max(0.05, density / RHO_0));
}
