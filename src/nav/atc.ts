import { DEG_TO_RAD, M_TO_FT, M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { AircraftTelemetry } from '../physics/fdm';
import type { AirportData, FlightDestination, RegionMetadata } from '../world/types';
import { EUROPE_CONTROLLED_AIRPORTS } from '../world/europeAirports';
import { fmtAltOrFl, getFirAtXZ, type FiledIfrFlightPlan } from './europeRouting';
import type { ActiveNavLeg } from './flightPlan';

export interface ControlledFacility {
  icao: string;
  cityCz: string;
  twrName: string;
  twrFreq: string;
  appName: string;
  appFreq: string;
}

export const CONTROLLED_AIRPORTS: Record<string, ControlledFacility> = {
  ...EUROPE_CONTROLLED_AIRPORTS,
  LKPR: {
    icao: 'LKPR',
    cityCz: 'Praha',
    twrName: 'Praha Věž',
    twrFreq: '118.105',
    appName: 'Praha Přiblížení',
    appFreq: '127.575',
  },
  LKTB: {
    icao: 'LKTB',
    cityCz: 'Brno',
    twrName: 'Brno Věž',
    twrFreq: '119.605',
    appName: 'Brno Přiblížení',
    appFreq: '127.350',
  },
  LKMT: {
    icao: 'LKMT',
    cityCz: 'Ostrava',
    twrName: 'Ostrava Věž',
    twrFreq: '120.805',
    appName: 'Ostrava Přiblížení',
    appFreq: '119.375',
  },
  LKKV: {
    icao: 'LKKV',
    cityCz: 'Karlovy Vary',
    twrName: 'Vary Věž',
    twrFreq: '121.230',
    appName: 'Praha Radar',
    appFreq: '120.525',
  },
  LKPD: {
    icao: 'LKPD',
    cityCz: 'Pardubice',
    twrName: 'Pardubice Věž',
    twrFreq: '120.150',
    appName: 'Praha Radar',
    appFreq: '120.525',
  },
  LKVO: {
    icao: 'LKVO',
    cityCz: 'Vodochody',
    twrName: 'Vodochody Věž',
    twrFreq: '133.080',
    appName: 'Praha Přiblížení',
    appFreq: '127.575',
  },
  LKCS: {
    icao: 'LKCS',
    cityCz: 'Budějovice',
    twrName: 'Budějovice Věž',
    twrFreq: '129.680',
    appName: 'Praha Radar',
    appFreq: '120.525',
  },
  LKCV: {
    icao: 'LKCV',
    cityCz: 'Čáslav',
    twrName: 'Čáslav Věž',
    twrFreq: '127.800',
    appName: 'Praha Radar',
    appFreq: '120.525',
  },
  LKNA: {
    icao: 'LKNA',
    cityCz: 'Náměšť',
    twrName: 'Náměšť Věž',
    twrFreq: '123.350',
    appName: 'Brno Přiblížení',
    appFreq: '127.350',
  },
  LKKB: {
    icao: 'LKKB',
    cityCz: 'Kbely',
    twrName: 'Kbely Věž',
    twrFreq: '120.875',
    appName: 'Praha Přiblížení',
    appFreq: '127.575',
  },
};

const PRAHA_INFO = { name: 'Praha Info', freq: '126.100' };

export interface AtcMessage {
  id: number;
  sender: 'atc' | 'pilot' | 'sys';
  station: string;
  text: string;
}

export interface AtcConfirmResult {
  apHeadingDeg?: number;
  apAltitudeFt?: number;
  apSpeedKt?: number;
  apArmIls?: boolean;
  advanceWaypoint?: boolean;
}

export interface AtcPendingAction {
  kind: 'freq' | 'ack';
  buttonLabel: string;
  readback: string;
  nextStation?: string;
  nextFreq?: string;
  apHeadingDeg?: number;
  apAltitudeFt?: number;
  apSpeedKt?: number;
  apArmIls?: boolean;
  advanceWaypoint?: boolean;
  onConfirm?: () => void;
}

export interface AtcSnapshot {
  callsign: string;
  station: string;
  freq: string;
  messages: AtcMessage[];
  pending: AtcPendingAction | null;
}

type AtcPhase =
  | 'UNCONTROLLED'
  | 'GROUND_DEP'
  | 'CLIMBOUT'
  | 'ENROUTE'
  | 'APPROACH_VECTORS'
  | 'FINAL_TOWER'
  | 'LANDED';

function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function wrap180(deg: number): number {
  let d = ((deg % 360) + 540) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

function roundHdg5(deg: number): number {
  const h = Math.round(wrap360(deg) / 5) * 5;
  return h === 0 ? 360 : h > 360 ? h - 360 : h;
}

function fmtHdg(deg: number): string {
  return String(roundHdg5(deg)).padStart(3, '0');
}

function isCzechStation(station: string): boolean {
  return /^(?:Praha|Brno|Ostrava|Vary|Pardubice|Vodochody|Budějovice|Čáslav|Náměšť|Kbely|LK[A-Z]{2}\b)/i.test(
    station.trim(),
  );
}

type ApproachVectorStage = 'DOWNWIND' | 'BASE' | 'INTERCEPT' | 'FINAL';

interface ApproachVectorPlan {
  stage: ApproachVectorStage;
  headingDeg: number;
  altitudeFt: number;
  reasonCz: string;
  reasonEn: string;
  clearForApproach: boolean;
  distBeforeTdzNm: number;
  absCrossNm: number;
}

/**
 * Compute realistic IFR approach vectors for a destination runway:
 * - DOWNWIND: when behind/past threshold or too close off-centerline -> fly outbound abeam (~4.5 NM) to ~11.5 NM out
 * - BASE: when on approach side but laterally wide -> turn onto base leg aiming into the 30° intercept window
 * - INTERCEPT: when on approach side with clean 30° intercept geometry (>= 5 NM before TDZ) -> 30° (or 20°) ILS intercept
 * - FINAL: already aligned within 0.6 NM of extended centerline -> fine localizer heading
 */
function computeApproachVector(
  acX: number,
  acZ: number,
  destination: FlightDestination,
): ApproachVectorPlan {
  const rwyHdg = destination.headingDeg;
  const rwyRad = rwyHdg * DEG_TO_RAD;
  const dirX = Math.sin(rwyRad);
  const dirZ = -Math.cos(rwyRad);
  const rightX = -dirZ;
  const rightZ = dirX;

  const rx = acX - destination.x;
  const rz = acZ - destination.z;
  const distBeforeTdzNm = -(rx * dirX + rz * dirZ) * M_TO_NM;
  const crossNm = (rx * rightX + rz * rightZ) * M_TO_NM;
  const absCrossNm = Math.abs(crossNm);
  const side = crossNm >= 0 ? 1 : -1; // +1 = right of extended centerline, -1 = left

  const elevFt = destination.elevationM * M_TO_FT;
  const appLabelCz = destination.ilsId
    ? `ILS dráhy ${destination.runwayIdent}`
    : `osy dráhy ${destination.runwayIdent}`;
  const appLabelEn = destination.ilsId
    ? `ILS runway ${destination.runwayIdent}`
    : `runway ${destination.runwayIdent} centerline`;

  // Distance before TDZ where a 30° intercept from current position crosses the extended centerline
  // tan(30°) = 0.57735 -> along-track travel = absCrossNm / tan(30°) = absCrossNm * 1.732
  const interceptDistNm = distBeforeTdzNm - absCrossNm * 1.732;

  // 1. FINAL: already closely aligned with extended centerline on approach side
  if (distBeforeTdzNm >= 1.5 && distBeforeTdzNm <= 15 && absCrossNm <= 0.65) {
    const corrDeg = Math.min(15, absCrossNm * 22);
    const headingDeg = roundHdg5(wrap360(rwyHdg - side * corrDeg));
    const gsSafeAgl = Math.min(2400, Math.max(1500, distBeforeTdzNm * 260));
    const altitudeFt = Math.round((elevFt + gsSafeAgl) / 500) * 500;
    return {
      stage: 'FINAL',
      headingDeg,
      altitudeFt,
      reasonCz: `pro finále ${appLabelCz}`,
      reasonEn: `for final ${appLabelEn}`,
      clearForApproach: distBeforeTdzNm <= 13.5,
      distBeforeTdzNm,
      absCrossNm,
    };
  }

  // 2. INTERCEPT: clean 30° (or 20° when close) localizer intercept >= 4.8 NM before TDZ
  if (distBeforeTdzNm >= 6.0 && absCrossNm <= 4.4 && interceptDistNm >= 4.8) {
    const interceptAngle = absCrossNm < 1.25 ? 20 : 30;
    const headingDeg = roundHdg5(wrap360(rwyHdg - side * interceptAngle));
    // Hold altitude safely below the 3° glideslope (~318 ft/NM) at the intercept point
    const gsSafeAgl = Math.min(2600, Math.max(1800, interceptDistNm * 260));
    const altitudeFt = Math.round((elevFt + gsSafeAgl) / 500) * 500;
    return {
      stage: 'INTERCEPT',
      headingDeg,
      altitudeFt,
      reasonCz: `pro protnutí ${appLabelCz} (${interceptAngle}°)`,
      reasonEn: `to intercept ${appLabelEn} (${interceptAngle}°)`,
      clearForApproach: distBeforeTdzNm <= 14.5 && absCrossNm <= 3.6,
      distBeforeTdzNm,
      absCrossNm,
    };
  }

  // 3. BASE: on approach side far enough out (>= 8.5 NM), turn laterally toward the 30° intercept window
  if (distBeforeTdzNm >= 8.5 && (absCrossNm > 3.5 || interceptDistNm >= 3.5)) {
    const targetDistNm = Math.max(10.5, Math.min(14.5, distBeforeTdzNm - 1.2));
    const targetCrossNm = side * 2.2;
    const tx = destination.x - dirX * (targetDistNm * 1852) + rightX * (targetCrossNm * 1852);
    const tz = destination.z - dirZ * (targetDistNm * 1852) + rightZ * (targetCrossNm * 1852);
    const brg = wrap360(Math.atan2(tx - acX, -(tz - acZ)) * RAD_TO_DEG);
    const altitudeFt = Math.round((elevFt + 2800) / 500) * 500;
    return {
      stage: 'BASE',
      headingDeg: roundHdg5(brg),
      altitudeFt,
      reasonCz: `na základní zatáčku pro ${appLabelCz}`,
      reasonEn: `for base leg ${appLabelEn}`,
      clearForApproach: false,
      distBeforeTdzNm,
      absCrossNm,
    };
  }

  // 4. DOWNWIND: behind threshold or too close off-centerline -> fly outbound to abeam ~11.5 NM / 4.5 NM offset
  const downwindDistNm = 11.5;
  const downwindCrossNm = side * Math.max(4.5, Math.min(6.5, absCrossNm));
  const dwX = destination.x - dirX * (downwindDistNm * 1852) + rightX * (downwindCrossNm * 1852);
  const dwZ = destination.z - dirZ * (downwindDistNm * 1852) + rightZ * (downwindCrossNm * 1852);
  const dwBrg = wrap360(Math.atan2(dwX - acX, -(dwZ - acZ)) * RAD_TO_DEG);
  const altitudeFt = Math.round((elevFt + 3000) / 500) * 500;
  return {
    stage: 'DOWNWIND',
    headingDeg: roundHdg5(dwBrg),
    altitudeFt,
    reasonCz: `na polohu po větru pro ${appLabelCz}`,
    reasonEn: `for downwind ${appLabelEn}`,
    clearForApproach: false,
    distBeforeTdzNm,
    absCrossNm,
  };
}

function callsignForAircraft(aircraftId: string): string {
  if (aircraftId.includes('a320')) return 'CSA 320';
  if (aircraftId.includes('a220')) return 'CSA 220';
  if (aircraftId.includes('cj4')) return 'OK-CJ4';
  if (aircraftId.includes('bonanza')) return 'OK-A36';
  return 'OK-SIM';
}

/**
 * Lightweight Czech/ICAO text Radio & ATC controller:
 * - Automatically detects controlled airports (LKPR, LKTB, LKMT, LKKV, LKPD, LKVO, LKCS, LKCV, LKNA, LKKB).
 * - Issues departure clearances, climbout frequency handoffs (one-click/key [T] confirm),
 *   en-route vectoring toward active waypoints/destination, approach intercept vectors,
 *   tower handoff & landing clearance.
 */
export class AtcSystem {
  private readonly airports: AirportData[];
  private readonly meta: RegionMetadata;
  private callsign = 'OK-SIM';
  private station = PRAHA_INFO.name;
  private freq = PRAHA_INFO.freq;
  private phase: AtcPhase = 'UNCONTROLLED';
  private depFacility: ControlledFacility | null = null;
  private depX = 0;
  private depZ = 0;
  private depRwyIdent = '';

  private messages: AtcMessage[] = [];
  private nextMsgId = 1;
  private pending: AtcPendingAction | null = null;

  private filedPlan: FiledIfrFlightPlan | null = null;
  private currentFirIcao = 'LKAA';
  private handedOffToEnrouteAcc = false;
  private todStep = 0;
  private lastLegWpId = '';
  private proactiveOfferedWpId = '';
  private aircraftCruiseKt = 110;
  private lastSpeedWarnSec = -999;

  private lastVectorTimeSec = 0;
  private lastVectorHdg = -999;
  private lastApproachStage: ApproachVectorStage | null = null;
  private lastDestKey = '';
  private simTimeSec = 0;
  private handedOffToDestApp = false;
  private clearedApproach = false;
  private handedOffToDestTwr = false;
  private clearedToLand = false;
  private dirty = true;
  private hasNewAtcMsg = false;

  constructor(airports: AirportData[], meta: RegionMetadata) {
    this.airports = airports;
    this.meta = meta;
  }

  setAircraft(aircraftId: string, cruiseKt?: number): void {
    this.callsign = callsignForAircraft(aircraftId);
    if (cruiseKt !== undefined && Number.isFinite(cruiseKt)) {
      this.aircraftCruiseKt = cruiseKt;
    }
    this.dirty = true;
  }

  /**
   * Sector speed restriction (ICAO 250 kt IAS below FL100 + terminal approach speeds).
   * Returns undefined for slower GA/ultralight aircraft whose cruise speed is already below the limit.
   */
  private getSectorSpeedLimitKt(targetAltFt: number, stage?: ApproachVectorStage): number | undefined {
    if (stage === 'FINAL') return this.aircraftCruiseKt > 180 ? 170 : undefined;
    if (stage === 'INTERCEPT') return this.aircraftCruiseKt > 200 ? 190 : undefined;
    if (stage === 'DOWNWIND' || stage === 'BASE') return this.aircraftCruiseKt > 225 ? 220 : undefined;
    if (targetAltFt <= 10200 && this.aircraftCruiseKt > 250) return 250;
    return undefined;
  }

  /** File an IFR flight plan with ATC (from runway or airborne) and receive immediate IFR clearance */
  fileFlightPlan(
    plan: FiledIfrFlightPlan,
    acX: number,
    acZ: number,
    telemetry: AircraftTelemetry,
    qnhHpa: number,
    activeLeg: ActiveNavLeg | null,
  ): void {
    this.filedPlan = plan;
    const curFir = getFirAtXZ(acX, acZ, this.meta);
    this.currentFirIcao = curFir.icao;
    this.handedOffToEnrouteAcc = false;
    this.handedOffToDestApp = false;
    this.clearedApproach = false;
    this.handedOffToDestTwr = false;
    this.clearedToLand = false;
    this.todStep = 0;
    this.lastApproachStage = null;
    this.lastLegWpId = activeLeg?.waypoint.id ?? '';
    this.proactiveOfferedWpId = '';
    this.lastSpeedWarnSec = -999;
    this.lastDestKey = `${plan.destIcao}_${plan.destRunway}`;

    const nearAp = telemetry.onGround ? this.findNearestAirport(acX, acZ, 4500) : null;
    const fac = nearAp ? CONTROLLED_AIRPORTS[nearAp.icao] ?? null : null;
    if (telemetry.onGround) {
      if (fac && nearAp) {
        this.depFacility = fac;
        this.depX = acX;
        this.depZ = acZ;
        this.station = fac.twrName;
        this.freq = fac.twrFreq;
        this.phase = 'GROUND_DEP';
      } else {
        this.station = curFir.name;
        this.freq = curFir.freq;
        this.phase = 'GROUND_DEP';
      }
    } else if (this.phase === 'UNCONTROLLED') {
      this.station = curFir.name;
      this.freq = curFir.freq;
    }

    const cz = isCzechStation(this.station);
    const routeStr = plan.waypoints.length > 0
      ? plan.waypoints.map((w) => w.ident).join(' – ')
      : cz
        ? `přímo ${plan.destIcao}`
        : `direct ${plan.destIcao}`;
    const cruiseStr = fmtAltOrFl(plan.cruiseAltFt);
    const firStr = plan.firs.map((f) => f.icao).join(' → ');

    this.pushMsg(
      'pilot',
      this.callsign,
      cz
        ? `${this.station}, ${this.callsign}, podávám IFR letový plán do ${plan.destIcao} (dráha ${plan.destRunway}), trať ${routeStr}, ${cruiseStr}.`
        : `${this.station}, ${this.callsign}, request IFR clearance to ${plan.destIcao} (runway ${plan.destRunway}), via ${routeStr}, ${cruiseStr}.`,
    );

    if (telemetry.onGround) {
      const initAltFt = Math.min(
        plan.cruiseAltFt,
        Math.round(((nearAp?.elevationM ?? 350) * M_TO_FT + 3000) / 500) * 500,
      );
      const depHdg = roundHdg5(telemetry.headingDeg);
      const firstWp = plan.waypoints[0]?.ident ?? plan.destIcao;

      this.pushMsg(
        'atc',
        this.station,
        cz
          ? `${this.callsign}, povoleno do ${plan.destIcao} po trati ${routeStr} (${firStr}), cestovní ${cruiseStr}. Po vzletu kurz ${fmtHdg(depHdg)}°, stoupejte na ${initAltFt} ft, následně směr ${firstWp}, squawk ${plan.squawk}, QNH ${Math.round(qnhHpa)}.`
          : `${this.callsign}, cleared to ${plan.destIcao} via ${routeStr} (${firStr}), cruise ${cruiseStr}. After departure fly heading ${fmtHdg(depHdg)}°, climb to ${initAltFt} ft, then direct ${firstWp}, squawk ${plan.squawk}, QNH ${Math.round(qnhHpa)}.`,
      );
      this.pending = {
        kind: 'ack',
        buttonLabel: cz ? `✓ IFR povolení (${initAltFt} ft)` : `✓ IFR Clearance (${initAltFt} ft)`,
        readback: cz
          ? `Povoleno ${plan.destIcao} přes ${firstWp}, ${initAltFt} ft, squawk ${plan.squawk}, ${this.callsign}.`
          : `Cleared to ${plan.destIcao} via ${firstWp}, climb ${initAltFt} ft, squawk ${plan.squawk}, ${this.callsign}.`,
        apHeadingDeg: depHdg,
        apAltitudeFt: initAltFt,
      };
    } else {
      this.phase = 'ENROUTE';
      this.handedOffToEnrouteAcc = true;
      const nextWp = activeLeg?.waypoint.label ?? plan.waypoints[0]?.ident ?? plan.destIcao;
      const nextHdg = activeLeg ? roundHdg5(activeLeg.bearingDeg) : roundHdg5(telemetry.headingDeg);
      this.lastVectorHdg = nextHdg;
      this.lastVectorTimeSec = this.simTimeSec;

      this.pushMsg(
        'atc',
        this.station,
        cz
          ? `${this.callsign}, letový plán do ${plan.destIcao} přijat (${firStr}). Pokračujte směr ${nextWp} (kurz ${fmtHdg(nextHdg)}°), stoupejte na ${cruiseStr}, squawk ${plan.squawk}.`
          : `${this.callsign}, IFR flight plan to ${plan.destIcao} active (${firStr}). Proceed direct ${nextWp} (heading ${fmtHdg(nextHdg)}°), climb to ${cruiseStr}, squawk ${plan.squawk}.`,
      );
      this.pending = {
        kind: 'ack',
        buttonLabel: `✓ ${nextWp} / ${cruiseStr}`,
        readback: cz
          ? `Směr ${nextWp}, kurz ${fmtHdg(nextHdg)}°, ${cruiseStr}, squawk ${plan.squawk}, ${this.callsign}.`
          : `Direct ${nextWp}, heading ${fmtHdg(nextHdg)}°, ${cruiseStr}, squawk ${plan.squawk}, ${this.callsign}.`,
        apHeadingDeg: nextHdg,
        apAltitudeFt: plan.cruiseAltFt,
      };
    }
    this.dirty = true;
  }

  private findNearestAirport(x: number, z: number, maxDistM = 4500): AirportData | null {
    let best: AirportData | null = null;
    let bestD = maxDistM;
    for (let i = 0; i < this.airports.length; i++) {
      const a = this.airports[i];
      const d = Math.hypot(a.x - x, a.z - z);
      if (d < bestD) {
        bestD = d;
        best = a;
      }
    }
    return best;
  }

  private pushMsg(sender: 'atc' | 'pilot' | 'sys', station: string, text: string, silent = false): void {
    this.messages.push({ id: this.nextMsgId++, sender, station, text });
    if (this.messages.length > 18) {
      this.messages.splice(0, this.messages.length - 18);
    }
    if (sender === 'atc' && !silent) {
      this.hasNewAtcMsg = true;
    }
    this.dirty = true;
  }

  resetForFlight(
    x: number,
    z: number,
    airborne: boolean,
    headingDeg: number,
    windFromDeg: number,
    windSpeedKt: number,
    qnhHpa: number,
    destination: FlightDestination | null,
  ): void {
    this.messages = [];
    this.pending = null;
    this.hasNewAtcMsg = false;
    this.filedPlan = null;
    const startFir = getFirAtXZ(x, z, this.meta);
    this.currentFirIcao = startFir.icao;
    this.handedOffToEnrouteAcc = false;
    this.todStep = 0;
    this.lastLegWpId = '';
    this.lastVectorTimeSec = 0;
    this.lastVectorHdg = -999;
    this.lastApproachStage = null;
    this.lastDestKey = destination ? `${destination.icao}_${destination.runwayIdent}` : '';
    this.simTimeSec = 0;
    this.handedOffToDestApp = false;
    this.clearedApproach = false;
    this.handedOffToDestTwr = false;
    this.clearedToLand = false;

    const windCz = windSpeedKt < 2 ? 'bezvětří' : `vítr ${fmtHdg(windFromDeg)}°/${Math.round(windSpeedKt)} kt`;
    const windEn = windSpeedKt < 2 ? 'wind calm' : `wind ${fmtHdg(windFromDeg)}°/${Math.round(windSpeedKt)} kt`;

    if (!airborne) {
      const nearAp = this.findNearestAirport(x, z, 4000);
      const fac = nearAp ? CONTROLLED_AIRPORTS[nearAp.icao] ?? null : null;
      this.depFacility = fac;
      this.depX = x;
      this.depZ = z;

      if (fac && nearAp) {
        let rwyIdent = nearAp.runways[0]?.ends[0]?.ident ?? '';
        let bestDiff = 999;
        for (const r of nearAp.runways) {
          for (const e of r.ends) {
            const diff = Math.abs(wrap180(e.headingDeg - headingDeg));
            if (diff < bestDiff) {
              bestDiff = diff;
              rwyIdent = e.ident;
            }
          }
        }
        this.depRwyIdent = rwyIdent;
        this.station = fac.twrName;
        this.freq = fac.twrFreq;
        this.phase = 'GROUND_DEP';

        const cz = isCzechStation(fac.twrName);
        const initAltFt = Math.round((nearAp.elevationM * M_TO_FT + 3000) / 500) * 500;
        const depHdgNum = roundHdg5(headingDeg);
        const depHdg = fmtHdg(depHdgNum);
        this.pushMsg(
          'atc',
          fac.twrName,
          cz
            ? `${this.callsign}, ${fac.twrName}, ${windCz}, QNH ${Math.round(qnhHpa)}, dráha ${rwyIdent}, povolen vzlet. Po vzletu stoupejte na ${initAltFt} ft, kurz ${depHdg}°.`: `${this.callsign}, ${fac.twrName}, ${windEn}, QNH ${Math.round(qnhHpa)}, runway ${rwyIdent}, cleared for takeoff. Climb to ${initAltFt} ft, heading ${depHdg}°.`,
          true,
        );
        this.pending = {
          kind: 'ack',
          buttonLabel: cz ? '✓ Potvrdit vzlet' : '✓ Acknowledge T/O',
          readback: cz
            ? `Povolen vzlet dráha ${rwyIdent}, stoupám ${initAltFt} ft, ${this.callsign}.`
            : `Cleared for takeoff runway ${rwyIdent}, climbing ${initAltFt} ft, ${this.callsign}.`,
          apHeadingDeg: depHdgNum,
          apAltitudeFt: initAltFt,
        };
      } else {
        this.station = startFir.icao === 'LKAA' ? PRAHA_INFO.name : startFir.name;
        this.freq = startFir.icao === 'LKAA' ? PRAHA_INFO.freq : startFir.freq;
        this.phase = 'UNCONTROLLED';
        const cz = isCzechStation(this.station);
        const apLabel = nearAp ? `${nearAp.icao} (${nearAp.name})` : cz ? 'neřízený prostor' : 'uncontrolled airspace';
        this.pushMsg(
          'sys',
          this.station,
          cz
            ? `${apLabel} — neřízený provoz. Na frekvenci ${this.freq} je k dispozici ${this.station}.`
            : `${apLabel} — uncontrolled airspace. ${this.station} available on ${this.freq}.`,
          true,
        );
      }
    } else {
      const destFac = destination ? CONTROLLED_AIRPORTS[destination.icao] ?? null : null;
      const distToDestNm = destination ? Math.hypot(destination.x - x, destination.z - z) * M_TO_NM : 999;

      if (destination && distToDestNm < 10) {
        const twrName = destFac ? destFac.twrName : `${destination.icao} Traffic`;
        const twrFreq = destFac ? destFac.twrFreq : startFir.freq;
        this.station = twrName;
        this.freq = twrFreq;
        this.phase = 'FINAL_TOWER';
        this.handedOffToDestApp = true;
        this.clearedApproach = true;
        this.handedOffToDestTwr = true;
        this.clearedToLand = true;
        const cz = isCzechStation(twrName);
        this.pushMsg(
          'atc',
          twrName,
          cz
            ? `${this.callsign}, ${twrName}, ${windCz}, QNH ${Math.round(qnhHpa)}, dráha ${destination.runwayIdent}, povoleno přistání.`
            : `${this.callsign}, ${twrName}, ${windEn}, QNH ${Math.round(qnhHpa)}, runway ${destination.runwayIdent}, cleared to land.`,
          true,
        );
        this.pending = {
          kind: 'ack',
          buttonLabel: cz ? '✓ Potvrdit přistání' : '✓ Cleared to land',
          readback: cz
            ? `Povoleno přistání dráha ${destination.runwayIdent}, ${this.callsign}.`
            : `Cleared to land runway ${destination.runwayIdent}, ${this.callsign}.`,
          apArmIls: Boolean(destination.ilsId),
        };
      } else {
        this.station = startFir.name;
        this.freq = startFir.freq;
        this.phase = 'ENROUTE';
        const cz = isCzechStation(startFir.name);
        this.pushMsg(
          'atc',
          startFir.name,
          cz
            ? `${this.callsign}, ${startFir.name}, radarový kontakt, QNH ${Math.round(qnhHpa)}.`
            : `${this.callsign}, ${startFir.name}, radar contact, QNH ${Math.round(qnhHpa)}.`,
          true,
        );
      }
    }
    this.dirty = true;
  }

  /** Confirm pending ATC instruction or frequency change (one-click or hotkey [T]) and return AP targets */
  confirmPending(): AtcConfirmResult | null {
    if (!this.pending) return null;
    const action = this.pending;
    this.pending = null;
    this.pushMsg('pilot', this.callsign, action.readback);

    if (action.kind === 'freq' && action.nextStation && action.nextFreq) {
      this.station = action.nextStation;
      this.freq = action.nextFreq;
    }
    action.onConfirm?.();
    this.dirty = true;
    return {
      apHeadingDeg: action.apHeadingDeg,
      apAltitudeFt: action.apAltitudeFt,
      apSpeedKt: action.apSpeedKt,
      apArmIls: action.apArmIls,
      advanceWaypoint: action.advanceWaypoint,
    };
  }

  /** Request fresh vectoring / approach instructions from current station */
  requestVectors(
    acX: number,
    acZ: number,
    telemetry: AircraftTelemetry,
    destination: FlightDestination | null,
    activeLeg: ActiveNavLeg | null,
  ): void {
    const cz = isCzechStation(this.station);
    this.pushMsg(
      'pilot',
      this.callsign,
      cz ? `${this.station}, ${this.callsign}, žádám vektorování.` : `${this.station}, ${this.callsign}, request vectors.`,
    );
    const onFinalLeg = Boolean(destination) && (!activeLeg || activeLeg.isFinalDestination);
    const distDestNm = destination ? Math.hypot(destination.x - acX, destination.z - acZ) * M_TO_NM : 999;

    if (destination && onFinalLeg && distDestNm < 30) {
      const plan = computeApproachVector(acX, acZ, destination);
      const hdgStr = fmtHdg(plan.headingDeg);
      const turnRight = wrap180(plan.headingDeg - telemetry.headingDeg) >= 0;
      const turnCz = turnRight ? 'vpravo' : 'vlevo';
      const turnEn = turnRight ? 'right' : 'left';
      this.lastVectorHdg = plan.headingDeg;
      this.lastVectorTimeSec = this.simTimeSec;
      this.lastApproachStage = plan.stage;
      this.phase = 'APPROACH_VECTORS';

      const appClearCz = plan.clearForApproach
        ? `, povoleno ${destination.ilsId ? `přiblížení ILS dráha ${destination.runwayIdent}` : `vizuální přiblížení dráha ${destination.runwayIdent}`}`
        : '';
      const appClearEn = plan.clearForApproach
        ? `, cleared ${destination.ilsId ? `ILS approach runway ${destination.runwayIdent}` : `visual approach runway ${destination.runwayIdent}`}`
        : '';
      if (plan.clearForApproach) {
        this.clearedApproach = true;
      }

      this.pushMsg(
        'atc',
        this.station,
        cz
          ? `${this.callsign}, točte ${turnCz} kurz ${hdgStr}° ${plan.reasonCz}, udržujte ${plan.altitudeFt} ft${appClearCz}.`
          : `${this.callsign}, turn ${turnEn} heading ${hdgStr}° ${plan.reasonEn}, maintain ${plan.altitudeFt} ft${appClearEn}.`,
      );
      this.pending = {
        kind: 'ack',
        buttonLabel: plan.clearForApproach && destination.ilsId
          ? `✓ ILS ${hdgStr}° / ${plan.altitudeFt} ft`
          : cz
            ? `✓ Kurz ${hdgStr}° / ${plan.altitudeFt} ft`
            : `✓ HDG ${hdgStr}° / ${plan.altitudeFt} ft`,
        readback: cz
          ? `Točím ${turnCz} kurz ${hdgStr}°, ${plan.altitudeFt} ft${plan.clearForApproach ? ', povoleno přiblížení' : ''}, ${this.callsign}.`
          : `Turning ${turnEn} heading ${hdgStr}°, ${plan.altitudeFt} ft${plan.clearForApproach ? ', cleared approach' : ''}, ${this.callsign}.`,
        apHeadingDeg: plan.headingDeg,
        apAltitudeFt: plan.altitudeFt,
        apArmIls: plan.clearForApproach && Boolean(destination.ilsId),
      };
    } else if (destination || activeLeg) {
      const targetX = activeLeg ? activeLeg.waypoint.x : destination!.x;
      const targetZ = activeLeg ? activeLeg.waypoint.z : destination!.z;
      const targetLabel = activeLeg ? activeLeg.waypoint.label : `${destination!.icao} ${destination!.runwayIdent}`;
      const brg = wrap360(Math.atan2(targetX - acX, -(targetZ - acZ)) * RAD_TO_DEG);
      const distNm = Math.hypot(targetX - acX, targetZ - acZ) * M_TO_NM;
      const hdgNum = roundHdg5(brg);
      const hdgStr = fmtHdg(hdgNum);
      const tgtAltFt = Math.max(2500, Math.round(telemetry.altitudeFt / 500) * 500);
      this.lastVectorHdg = hdgNum;
      this.lastVectorTimeSec = this.simTimeSec;
      this.pushMsg(
        'atc',
        this.station,
        cz
          ? `${this.callsign}, točte kurz ${hdgStr}°, udržujte ${tgtAltFt} ft, směr ${targetLabel} (${distNm.toFixed(0)} NM).`
          : `${this.callsign}, fly heading ${hdgStr}°, maintain ${tgtAltFt} ft, direct ${targetLabel} (${distNm.toFixed(0)} NM).`,
      );
      this.pending = {
        kind: 'ack',
        buttonLabel: cz ? `✓ Kurz ${hdgStr}°` : `✓ HDG ${hdgStr}°`,
        readback: cz
          ? `Kurz ${hdgStr}°, ${tgtAltFt} ft, ${this.callsign}.`
          : `Heading ${hdgStr}°, ${tgtAltFt} ft, ${this.callsign}.`,
        apHeadingDeg: hdgNum,
        apAltitudeFt: tgtAltFt,
      };
    } else {
      this.pushMsg(
        'atc',
        this.station,
        cz
          ? `${this.callsign}, pokračujte dle vlastní navigace. Pro navedení na přistání vyberte cílové letiště v mapě [N].`
          : `${this.callsign}, resume own navigation. Select a destination airport on the map [N] for approach vectors.`,
      );
    }
    this.dirty = true;
  }

  update(
    dt: number,
    acX: number,
    acZ: number,
    telemetry: AircraftTelemetry,
    windFromDeg: number,
    windSpeedKt: number,
    qnhHpa: number,
    destination: FlightDestination | null,
    activeLeg: ActiveNavLeg | null,
  ): void {
    this.simTimeSec += dt;

    // Detect if user picked a new destination mid-flight
    const destKey = destination ? `${destination.icao}_${destination.runwayIdent}` : '';
    if (destKey !== this.lastDestKey) {
      this.lastDestKey = destKey;
      this.handedOffToDestApp = false;
      this.clearedApproach = false;
      this.handedOffToDestTwr = false;
      this.clearedToLand = false;
      this.lastVectorHdg = -999;
      this.lastApproachStage = null;
      if (destination && !telemetry.onGround && this.phase === 'UNCONTROLLED') {
        this.phase = 'ENROUTE';
      }
    }

    // 1. Liftoff from controlled airport -> climbout
    if (this.phase === 'GROUND_DEP' && !telemetry.onGround && telemetry.aglFt > 180) {
      this.phase = 'CLIMBOUT';
      this.pending = null;
    }

    // 2. Climbout from controlled airport -> handoff Tower -> Approach/Radar
    if (this.phase === 'CLIMBOUT' && this.depFacility && !this.pending) {
      const distFromDepNm = Math.hypot(acX - this.depX, acZ - this.depZ) * M_TO_NM;
      if (telemetry.aglFt > 850 || distFromDepNm > 2.8) {
        const fac = this.depFacility;
        const czTwr = isCzechStation(fac.twrName);
        const czApp = isCzechStation(fac.appName);
        this.phase = 'ENROUTE';
        this.pushMsg(
          'atc',
          fac.twrName,
          czTwr
            ? `${this.callsign}, po vzletu z dráhy ${this.depRwyIdent} kontaktujte ${fac.appName} na ${fac.appFreq}.`
            : `${this.callsign}, airborne runway ${this.depRwyIdent}, contact ${fac.appName} on ${fac.appFreq}.`,
        );
        this.pending = {
          kind: 'freq',
          buttonLabel: czTwr ? `✓ Přeladit ${fac.appFreq} (${fac.appName})` : `✓ Contact ${fac.appFreq} (${fac.appName})`,
          readback: czTwr ? `Přelaďuji ${fac.appFreq}, ${this.callsign}.` : `Contacting ${fac.appFreq}, ${this.callsign}.`,
          nextStation: fac.appName,
          nextFreq: fac.appFreq,
          onConfirm: () => {
            const onFinalDest = Boolean(destination) && (!activeLeg || activeLeg.isFinalDestination);
            const distDestNm = destination ? Math.hypot(destination.x - acX, destination.z - acZ) * M_TO_NM : 999;
            if (destination && onFinalDest && distDestNm < 24) {
              const plan = computeApproachVector(acX, acZ, destination);
              const hdgStr = fmtHdg(plan.headingDeg);
              const turnRight = wrap180(plan.headingDeg - telemetry.headingDeg) >= 0;
              this.lastVectorHdg = plan.headingDeg;
              this.lastVectorTimeSec = this.simTimeSec;
              this.lastApproachStage = plan.stage;
              this.phase = 'APPROACH_VECTORS';
              this.pushMsg(
                'atc',
                fac.appName,
                czApp
                  ? `${this.callsign}, ${fac.appName}, radarový kontakt. Točte ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}° ${plan.reasonCz}, udržujte ${plan.altitudeFt} ft.`
                  : `${this.callsign}, ${fac.appName}, radar contact. Turn ${turnRight ? 'right' : 'left'} heading ${hdgStr}° ${plan.reasonEn}, maintain ${plan.altitudeFt} ft.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: czApp ? `✓ Kurz ${hdgStr}° / ${plan.altitudeFt} ft` : `✓ HDG ${hdgStr}° / ${plan.altitudeFt} ft`,
                readback: czApp
                  ? `Kurz ${hdgStr}°, ${plan.altitudeFt} ft, ${this.callsign}.`
                  : `Heading ${hdgStr}°, ${plan.altitudeFt} ft, ${this.callsign}.`,
                apHeadingDeg: plan.headingDeg,
                apAltitudeFt: plan.altitudeFt,
              };
            } else {
              const nextLabel = activeLeg?.waypoint.label ?? (destination ? `${destination.icao} ${destination.runwayIdent}` : null);
              if (nextLabel) {
                const tx = activeLeg ? activeLeg.waypoint.x : destination!.x;
                const tz = activeLeg ? activeLeg.waypoint.z : destination!.z;
                const brgNum = roundHdg5(wrap360(Math.atan2(tx - acX, -(tz - acZ)) * RAD_TO_DEG));
                const brg = fmtHdg(brgNum);
                const climbAlt = this.filedPlan
                  ? Math.min(this.filedPlan.cruiseAltFt, 10000)
                  : Math.max(4000, Math.round((telemetry.altitudeFt + 1500) / 500) * 500);
                const altStr = fmtAltOrFl(climbAlt);
                const spdLim = this.getSectorSpeedLimitKt(climbAlt);
                const spdCz = spdLim ? `, max ${spdLim} kt pod FL100` : '';
                const spdEn = spdLim ? `, max ${spdLim} kt below FL100` : '';
                this.lastVectorHdg = brgNum;
                this.lastVectorTimeSec = this.simTimeSec;
                this.lastLegWpId = activeLeg?.waypoint.id ?? '';
                this.pushMsg(
                  'atc',
                  fac.appName,
                  czApp
                    ? `${this.callsign}, ${fac.appName}, radarový kontakt. Stoupejte na ${altStr}${spdCz}, točte kurz ${brg}° směr ${nextLabel}.`
                    : `${this.callsign}, ${fac.appName}, radar contact. Climb to ${altStr}${spdEn}, fly heading ${brg}° direct ${nextLabel}.`,
                );
                this.pending = {
                  kind: 'ack',
                  buttonLabel: czApp
                    ? `✓ Kurz ${brg}° / ${altStr}${spdLim ? ` / ${spdLim} kt` : ''}`
                    : `✓ HDG ${brg}° / ${altStr}${spdLim ? ` / ${spdLim} kt` : ''}`,
                  readback: czApp
                    ? `Stoupám ${altStr}${spdLim ? `, max ${spdLim} kt` : ''}, kurz ${brg}°, ${this.callsign}.`
                    : `Climbing ${altStr}${spdLim ? `, max ${spdLim} kt` : ''}, heading ${brg}°, ${this.callsign}.`,
                  apHeadingDeg: brgNum,
                  apAltitudeFt: climbAlt,
                  apSpeedKt: spdLim,
                };
              } else {
                this.pushMsg(
                  'atc',
                  fac.appName,
                  czApp
                    ? `${this.callsign}, ${fac.appName}, radarový kontakt, pokračujte dle vlastní navigace, QNH ${Math.round(qnhHpa)}.`
                    : `${this.callsign}, ${fac.appName}, radar contact, resume own navigation, QNH ${Math.round(qnhHpa)}.`,
                );
              }
            }
          },
        };
        return;
      }
    }

    // 3. Airborne destination / flight plan guidance
    if (!telemetry.onGround && (this.phase === 'ENROUTE' || this.phase === 'APPROACH_VECTORS' || this.phase === 'UNCONTROLLED')) {
      const onFinalLeg = Boolean(destination) && (!activeLeg || activeLeg.isFinalDestination);
      const distDestNm = destination ? Math.hypot(destination.x - acX, destination.z - acZ) * M_TO_NM : 999;
      const czCur = isCzechStation(this.station);

      if (destination) {
        const destFac = CONTROLLED_AIRPORTS[destination.icao] ?? null;

        // 3a. Entering destination controlled approach zone (< 24 NM) -> handoff to Destination Approach
        if (
          destFac &&
          distDestNm < 24 &&
          !this.handedOffToDestApp &&
          !this.pending &&
          this.freq !== destFac.appFreq &&
          this.freq !== destFac.twrFreq
        ) {
          this.handedOffToDestApp = true;
          this.phase = 'APPROACH_VECTORS';
          const czNext = isCzechStation(destFac.appName);
          this.pushMsg(
            'atc',
            this.station,
            czCur
              ? `${this.callsign}, pro přiblížení na ${destination.icao} kontaktujte ${destFac.appName} na ${destFac.appFreq}.`
              : `${this.callsign}, for approach into ${destination.icao} contact ${destFac.appName} on ${destFac.appFreq}.`,
          );
          this.pending = {
            kind: 'freq',
            buttonLabel: czCur ? `✓ Přeladit ${destFac.appFreq} (${destFac.appName})` : `✓ Contact ${destFac.appFreq} (${destFac.appName})`,
            readback: czCur ? `Přelaďuji ${destFac.appFreq}, ${this.callsign}.` : `Contacting ${destFac.appFreq}, ${this.callsign}.`,
            nextStation: destFac.appName,
            nextFreq: destFac.appFreq,
            onConfirm: () => {
              const ilsStrCz = destination.ilsId
                ? `ILS dráhy ${destination.runwayIdent}`
                : `vizuální přiblížení dráhy ${destination.runwayIdent}`;
              const ilsStrEn = destination.ilsId
                ? `ILS runway ${destination.runwayIdent}`
                : `visual approach runway ${destination.runwayIdent}`;
              if (onFinalLeg) {
                const plan = computeApproachVector(acX, acZ, destination);
                const hdgStr = fmtHdg(plan.headingDeg);
                const turnRight = wrap180(plan.headingDeg - telemetry.headingDeg) >= 0;
                const spdLim = this.getSectorSpeedLimitKt(plan.altitudeFt, plan.stage);
                const spdCz = spdLim ? `, rychlost ${spdLim} kt` : '';
                const spdEn = spdLim ? `, speed ${spdLim} knots` : '';
                this.lastVectorHdg = plan.headingDeg;
                this.lastVectorTimeSec = this.simTimeSec;
                this.lastApproachStage = plan.stage;
                const clearCz = plan.clearForApproach ? `, povoleno ${ilsStrCz}` : '';
                const clearEn = plan.clearForApproach ? `, cleared ${ilsStrEn}` : '';
                if (plan.clearForApproach) this.clearedApproach = true;
                this.pushMsg(
                  'atc',
                  destFac.appName,
                  czNext
                    ? `${this.callsign}, ${destFac.appName}, radarový kontakt, QNH ${Math.round(qnhHpa)}. Očekávejte ${ilsStrCz}, točte ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}° ${plan.reasonCz}, klesejte na ${plan.altitudeFt} ft${spdCz}${clearCz}.`
                    : `${this.callsign}, ${destFac.appName}, radar contact, QNH ${Math.round(qnhHpa)}. Expect ${ilsStrEn}, turn ${turnRight ? 'right' : 'left'} heading ${hdgStr}° ${plan.reasonEn}, descend to ${plan.altitudeFt} ft${spdEn}${clearEn}.`,
                );
                this.pending = {
                  kind: 'ack',
                  buttonLabel: plan.clearForApproach && destination.ilsId
                    ? `✓ ILS ${hdgStr}° / ${plan.altitudeFt} ft${spdLim ? ` / ${spdLim} kt` : ''}`
                    : czNext
                      ? `✓ Kurz ${hdgStr}° / ${plan.altitudeFt} ft${spdLim ? ` / ${spdLim} kt` : ''}`
                      : `✓ HDG ${hdgStr}° / ${plan.altitudeFt} ft${spdLim ? ` / ${spdLim} kt` : ''}`,
                  readback: czNext
                    ? `Kurz ${hdgStr}°, klesám ${plan.altitudeFt} ft${spdCz}, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`
                    : `Heading ${hdgStr}°, descending ${plan.altitudeFt} ft${spdEn}, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`,
                  apHeadingDeg: plan.headingDeg,
                  apAltitudeFt: plan.altitudeFt,
                  apSpeedKt: spdLim,
                  apArmIls: plan.clearForApproach && Boolean(destination.ilsId),
                };
              } else {
                const appAltFt = Math.round((destination.elevationM * M_TO_FT + 2500) / 500) * 500;
                const spdLim = this.getSectorSpeedLimitKt(appAltFt, 'DOWNWIND');
                const spdCz = spdLim ? `, rychlost ${spdLim} kt` : '';
                const spdEn = spdLim ? `, speed ${spdLim} knots` : '';
                this.pushMsg(
                  'atc',
                  destFac.appName,
                  czNext
                    ? `${this.callsign}, ${destFac.appName}, radarový kontakt, QNH ${Math.round(qnhHpa)}. Očekávejte ${ilsStrCz}, klesejte na ${appAltFt} ft${spdCz}.`
                    : `${this.callsign}, ${destFac.appName}, radar contact, QNH ${Math.round(qnhHpa)}. Expect ${ilsStrEn}, descend to ${appAltFt} ft${spdEn}.`,
                );
                this.pending = {
                  kind: 'ack',
                  buttonLabel: czNext
                    ? `✓ Klesám ${appAltFt} ft${spdLim ? ` / ${spdLim} kt` : ''}`
                    : `✓ Descend ${appAltFt} ft${spdLim ? ` / ${spdLim} kt` : ''}`,
                  readback: czNext
                    ? `Klesám ${appAltFt} ft${spdCz}, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`
                    : `Descending ${appAltFt} ft${spdEn}, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`,
                  apAltitudeFt: appAltFt,
                  apSpeedKt: spdLim,
                };
              }
            },
          };
          return;
        }

        const plan = computeApproachVector(acX, acZ, destination);

        // 3b. Structured ILS approach vectoring (DOWNWIND -> BASE -> 30° INTERCEPT -> FINAL) within 24 NM
        if (onFinalLeg && distDestNm < 24 && !this.clearedApproach && !this.pending) {
          this.phase = 'APPROACH_VECTORS';
          const stageChanged = plan.stage !== this.lastApproachStage;
          const hdgErr = Math.abs(wrap180(telemetry.headingDeg - plan.headingDeg));
          const vecDelta = Math.abs(wrap180(plan.headingDeg - this.lastVectorHdg));
          const dtVec = this.simTimeSec - this.lastVectorTimeSec;

          const shouldIssue =
            (stageChanged && dtVec > 6) ||
            (plan.clearForApproach && dtVec > 5) ||
            (dtVec > 20 && (hdgErr > 18 || vecDelta > 20));

          if (shouldIssue) {
            this.lastVectorHdg = plan.headingDeg;
            this.lastVectorTimeSec = this.simTimeSec;
            this.lastApproachStage = plan.stage;
            const turnRight = wrap180(plan.headingDeg - telemetry.headingDeg) >= 0;
            const hdgStr = fmtHdg(plan.headingDeg);
            const spdLim = this.getSectorSpeedLimitKt(plan.altitudeFt, plan.stage);
            const spdCz = spdLim ? `, rychlost ${spdLim} kt` : '';
            const spdEn = spdLim ? `, speed ${spdLim} knots` : '';
            const appStrCz = destination.ilsId
              ? `přiblížení ILS dráha ${destination.runwayIdent}`
              : `vizuální přiblížení dráha ${destination.runwayIdent}`;
            const appStrEn = destination.ilsId
              ? `ILS approach runway ${destination.runwayIdent}`
              : `visual approach runway ${destination.runwayIdent}`;

            if (plan.clearForApproach) {
              this.clearedApproach = true;
              this.pushMsg(
                'atc',
                this.station,
                czCur
                  ? `${this.callsign}, točte ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}° ${plan.reasonCz}, udržujte ${plan.altitudeFt} ft${spdCz}, povoleno ${appStrCz}.`
                  : `${this.callsign}, turn ${turnRight ? 'right' : 'left'} heading ${hdgStr}° ${plan.reasonEn}, maintain ${plan.altitudeFt} ft${spdEn}, cleared ${appStrEn}.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: destination.ilsId
                  ? `✓ ILS ${hdgStr}° / ${plan.altitudeFt} ft${spdLim ? ` / ${spdLim} kt` : ''}`
                  : czCur
                    ? `✓ Přiblížení ${hdgStr}°${spdLim ? ` / ${spdLim} kt` : ''}`
                    : `✓ Approach ${hdgStr}°${spdLim ? ` / ${spdLim} kt` : ''}`,
                readback: czCur
                  ? `Točím ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}°, ${plan.altitudeFt} ft${spdCz}, povoleno ${appStrCz}, ${this.callsign}.`
                  : `Turning ${turnRight ? 'right' : 'left'} heading ${hdgStr}°, ${plan.altitudeFt} ft${spdEn}, cleared ${appStrEn}, ${this.callsign}.`,
                apHeadingDeg: plan.headingDeg,
                apAltitudeFt: plan.altitudeFt,
                apSpeedKt: spdLim,
                apArmIls: Boolean(destination.ilsId),
              };
            } else {
              this.pushMsg(
                'atc',
                this.station,
                czCur
                  ? `${this.callsign}, točte ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}° ${plan.reasonCz}, udržujte ${plan.altitudeFt} ft${spdCz}.`
                  : `${this.callsign}, turn ${turnRight ? 'right' : 'left'} heading ${hdgStr}° ${plan.reasonEn}, maintain ${plan.altitudeFt} ft${spdEn}.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: czCur
                  ? `✓ Kurz ${hdgStr}° / ${plan.altitudeFt} ft${spdLim ? ` / ${spdLim} kt` : ''}`
                  : `✓ HDG ${hdgStr}° / ${plan.altitudeFt} ft${spdLim ? ` / ${spdLim} kt` : ''}`,
                readback: czCur
                  ? `Točím ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}°, ${plan.altitudeFt} ft${spdCz}, ${this.callsign}.`
                  : `Turning ${turnRight ? 'right' : 'left'} heading ${hdgStr}°, ${plan.altitudeFt} ft${spdEn}, ${this.callsign}.`,
                apHeadingDeg: plan.headingDeg,
                apAltitudeFt: plan.altitudeFt,
                apSpeedKt: spdLim,
              };
            }
            return;
          }
        }

        // 3c. Established / closing on final -> Handoff to Destination Tower + Landing clearance
        const alignedWithRwy = Math.abs(wrap180(telemetry.headingDeg - destination.headingDeg)) < 45;
        if (
          onFinalLeg &&
          plan.distBeforeTdzNm > 0.8 &&
          plan.distBeforeTdzNm < 9.5 &&
          plan.absCrossNm < 2.0 &&
          (this.clearedApproach || alignedWithRwy) &&
          !this.handedOffToDestTwr &&
          !this.pending
        ) {
          this.clearedApproach = true;
          this.handedOffToDestTwr = true;
          const windCz = windSpeedKt < 2 ? 'bezvětří' : `vítr ${fmtHdg(windFromDeg)}°/${Math.round(windSpeedKt)} kt`;
          const windEn = windSpeedKt < 2 ? 'wind calm' : `wind ${fmtHdg(windFromDeg)}°/${Math.round(windSpeedKt)} kt`;

          if (destFac && this.freq !== destFac.twrFreq) {
            const czTwr = isCzechStation(destFac.twrName);
            this.phase = 'FINAL_TOWER';
            this.pushMsg(
              'atc',
              this.station,
              czCur
                ? `${this.callsign}, na ose dráhy ${destination.runwayIdent} kontaktujte ${destFac.twrName} na ${destFac.twrFreq}.`
                : `${this.callsign}, established runway ${destination.runwayIdent}, contact ${destFac.twrName} on ${destFac.twrFreq}.`,
            );
            this.pending = {
              kind: 'freq',
              buttonLabel: czCur ? `✓ Přeladit ${destFac.twrFreq} (${destFac.twrName})` : `✓ Contact ${destFac.twrFreq} (${destFac.twrName})`,
              readback: czCur ? `Přelaďuji ${destFac.twrFreq}, ${this.callsign}.` : `Contacting ${destFac.twrFreq}, ${this.callsign}.`,
              nextStation: destFac.twrName,
              nextFreq: destFac.twrFreq,
              apArmIls: Boolean(destination.ilsId),
              onConfirm: () => {
                this.clearedToLand = true;
                this.pushMsg(
                  'atc',
                  destFac.twrName,
                  czTwr
                    ? `${this.callsign}, ${destFac.twrName}, ${windCz}, dráha ${destination.runwayIdent}, povoleno přistání.`
                    : `${this.callsign}, ${destFac.twrName}, ${windEn}, runway ${destination.runwayIdent}, cleared to land.`,
                );
                this.pending = {
                  kind: 'ack',
                  buttonLabel: czTwr ? '✓ Povoleno přistání' : '✓ Cleared to land',
                  readback: czTwr
                    ? `Povoleno přistání dráha ${destination.runwayIdent}, ${this.callsign}.`
                    : `Cleared to land runway ${destination.runwayIdent}, ${this.callsign}.`,
                };
              },
            };
            return;
          } else {
            this.phase = 'FINAL_TOWER';
            this.clearedToLand = true;
            const twrName = destFac ? destFac.twrName : `${destination.icao} Traffic`;
            const czTwr = isCzechStation(twrName);
            this.pushMsg(
              'atc',
              twrName,
              czTwr
                ? `${this.callsign}, ${windCz}, dráha ${destination.runwayIdent}, ${destFac ? 'povoleno přistání' : 'dráha volná, přistání dle uvážení'}.`
                : `${this.callsign}, ${windEn}, runway ${destination.runwayIdent}, ${destFac ? 'cleared to land' : 'runway clear, land at your discretion'}.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: czTwr ? '✓ Rozumím' : '✓ Roger',
              readback: czTwr
                ? `Finále dráha ${destination.runwayIdent}, ${this.callsign}.`
                : `Final runway ${destination.runwayIdent}, ${this.callsign}.`,
              apArmIls: Boolean(destination.ilsId),
            };
            return;
          }
        }
      }

      // 3d. En-route IFR guidance (outside 24 NM destination approach zone)
      if ((!onFinalLeg || distDestNm >= 24) && this.phase === 'ENROUTE' && !this.pending) {
        const curFir = getFirAtXZ(acX, acZ, this.meta);
        const czNextFir = isCzechStation(curFir.name);

        // 3d-i. Departure Approach -> En-route FIR ACC handoff (climb to filed cruise FL)
        const distFromDepNm = Math.hypot(acX - this.depX, acZ - this.depZ) * M_TO_NM;
        if (
          !this.handedOffToEnrouteAcc &&
          distDestNm > 28 &&
          (telemetry.altitudeFt > 6500 || distFromDepNm > 16) &&
          this.freq !== curFir.freq
        ) {
          this.handedOffToEnrouteAcc = true;
          this.currentFirIcao = curFir.icao;
          this.pushMsg(
            'atc',
            this.station,
            czCur
              ? `${this.callsign}, kontaktujte ${curFir.name} (${curFir.icao}) na ${curFir.freq}.`
              : `${this.callsign}, contact ${curFir.name} (${curFir.icao}) on ${curFir.freq}.`,
          );
          this.pending = {
            kind: 'freq',
            buttonLabel: czCur ? `✓ Přeladit ${curFir.freq} (${curFir.name})` : `✓ Contact ${curFir.freq} (${curFir.name})`,
            readback: czCur ? `Přelaďuji ${curFir.freq}, ${this.callsign}.` : `Contacting ${curFir.freq}, ${this.callsign}.`,
            nextStation: curFir.name,
            nextFreq: curFir.freq,
            onConfirm: () => {
              const targetAlt = this.filedPlan
                ? this.filedPlan.cruiseAltFt
                : Math.max(8000, Math.round((telemetry.altitudeFt + 2000) / 1000) * 1000);
              const altStr = fmtAltOrFl(targetAlt);
              const nextWp = activeLeg?.waypoint.label ?? (destination ? `${destination.icao} ${destination.runwayIdent}` : null);
              const nextHdg = activeLeg ? roundHdg5(activeLeg.bearingDeg) : undefined;
              if (nextHdg !== undefined) {
                this.lastVectorHdg = nextHdg;
                this.lastVectorTimeSec = this.simTimeSec;
              }
              this.pushMsg(
                'atc',
                curFir.name,
                czNextFir
                  ? `${this.callsign}, ${curFir.name}, radarový kontakt. Stoupejte na ${altStr}${nextWp && nextHdg !== undefined ? `, pokračujte na ${nextWp} (kurz ${fmtHdg(nextHdg)}°)` : ''}.`
                  : `${this.callsign}, ${curFir.name}, radar contact. Climb to ${altStr}${nextWp && nextHdg !== undefined ? `, proceed direct ${nextWp} (heading ${fmtHdg(nextHdg)}°)` : ''}.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: `✓ ${altStr}${nextHdg !== undefined ? ` / ${fmtHdg(nextHdg)}°` : ''}`,
                readback: czNextFir
                  ? `Stoupám ${altStr}${nextWp ? `, směr ${nextWp}` : ''}, ${this.callsign}.`
                  : `Climbing ${altStr}${nextWp ? `, direct ${nextWp}` : ''}, ${this.callsign}.`,
                apHeadingDeg: nextHdg,
                apAltitudeFt: targetAlt,
              };
            },
          };
          return;
        }

        // 3d-ii. Crossing into a new European FIR (e.g. LKAA -> LOVV -> LIPP -> LIRR)
        if (curFir.icao !== this.currentFirIcao && curFir.freq !== this.freq && distDestNm > 24) {
          this.currentFirIcao = curFir.icao;
          this.handedOffToEnrouteAcc = true;
          this.pushMsg(
            'atc',
            this.station,
            czCur
              ? `${this.callsign}, opouštíte náš sektor, kontaktujte ${curFir.name} (${curFir.icao}) na ${curFir.freq}.`
              : `${this.callsign}, leaving our airspace, contact ${curFir.name} (${curFir.icao}) on ${curFir.freq}.`,
          );
          this.pending = {
            kind: 'freq',
            buttonLabel: czCur ? `✓ Přeladit ${curFir.freq} (${curFir.name})` : `✓ Contact ${curFir.freq} (${curFir.name})`,
            readback: czCur ? `Přelaďuji ${curFir.freq}, na slyšenou, ${this.callsign}.` : `Contacting ${curFir.freq}, good day, ${this.callsign}.`,
            nextStation: curFir.name,
            nextFreq: curFir.freq,
            onConfirm: () => {
              const targetAlt = this.filedPlan && this.todStep === 0
                ? this.filedPlan.cruiseAltFt
                : Math.round(telemetry.altitudeFt / 500) * 500;
              const altStr = fmtAltOrFl(targetAlt);
              const nextWp = activeLeg?.waypoint.label ?? (destination ? `${destination.icao} ${destination.runwayIdent}` : null);
              const nextHdg = activeLeg ? roundHdg5(activeLeg.bearingDeg) : undefined;
              if (nextHdg !== undefined) {
                this.lastVectorHdg = nextHdg;
                this.lastVectorTimeSec = this.simTimeSec;
              }
              this.pushMsg(
                'atc',
                curFir.name,
                czNextFir
                  ? `${this.callsign}, ${curFir.name}, radarový kontakt, udržujte ${altStr}${nextWp && nextHdg !== undefined ? `, pokračujte na ${nextWp} (kurz ${fmtHdg(nextHdg)}°)` : ''}.`
                  : `${this.callsign}, ${curFir.name}, radar contact, maintain ${altStr}${nextWp && nextHdg !== undefined ? `, proceed direct ${nextWp} (heading ${fmtHdg(nextHdg)}°)` : ''}.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: `✓ ${curFir.icao}${nextHdg !== undefined ? ` / ${fmtHdg(nextHdg)}°` : ''}`,
                readback: czNextFir
                  ? `Rozumím, ${altStr}${nextWp ? `, směr ${nextWp}` : ''}, ${this.callsign}.`
                  : `Roger, ${altStr}${nextWp ? `, direct ${nextWp}` : ''}, ${this.callsign}.`,
                apHeadingDeg: nextHdg,
                apAltitudeFt: this.filedPlan && this.todStep === 0 ? targetAlt : undefined,
              };
            },
          };
          return;
        }

        // 3d-iii. Top of Descent (TOD) stepped descent before destination
        if (destination && distDestNm > 24) {
          const appBaseFt = Math.round((destination.elevationM * M_TO_FT + 3000) / 500) * 500;
          const todNm = Math.max(36, (telemetry.altitudeFt - appBaseFt) / 300 + 12);

          if (this.todStep === 0 && telemetry.altitudeFt > 13500 && distDestNm <= todNm) {
            this.todStep = 1;
            const descAlt = Math.max(appBaseFt + 4000, 11000);
            const descStr = fmtAltOrFl(descAlt);
            this.pushMsg(
              'atc',
              this.station,
              czCur
                ? `${this.callsign}, pro přiblížení na ${destination.icao} zahajte klesání na ${descStr}.`
                : `${this.callsign}, descend to ${descStr} for approach into ${destination.icao}.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: czCur ? `✓ Klesám ${descStr}` : `✓ Descend ${descStr}`,
              readback: czCur
                ? `Zahajuji klesání na ${descStr}, ${this.callsign}.`
                : `Descending to ${descStr}, ${this.callsign}.`,
              apAltitudeFt: descAlt,
            };
            return;
          }

          if (this.todStep < 2 && telemetry.altitudeFt > appBaseFt + 2800 && distDestNm <= Math.min(48, todNm * 0.68)) {
            this.todStep = 2;
            const descAlt = Math.max(appBaseFt + 1500, 6000);
            const descStr = fmtAltOrFl(descAlt);
            const spdLim = this.getSectorSpeedLimitKt(descAlt);
            const spdCz = spdLim ? `, max ${spdLim} kt pod FL100` : '';
            const spdEn = spdLim ? `, max ${spdLim} knots below FL100` : '';
            this.pushMsg(
              'atc',
              this.station,
              czCur
                ? `${this.callsign}, pokračujte v klesání na ${descStr}${spdCz}, QNH ${Math.round(qnhHpa)}.`
                : `${this.callsign}, descend to ${descStr}${spdEn}, QNH ${Math.round(qnhHpa)}.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: czCur
                ? `✓ Klesám ${descStr}${spdLim ? ` / ${spdLim} kt` : ''}`
                : `✓ Descend ${descStr}${spdLim ? ` / ${spdLim} kt` : ''}`,
              readback: czCur
                ? `Klesám na ${descStr}${spdLim ? `, max ${spdLim} kt` : ''}, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`
                : `Descending to ${descStr}${spdLim ? `, max ${spdLim} kt` : ''}, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`,
              apAltitudeFt: descAlt,
              apSpeedKt: spdLim,
            };
            return;
          }
        }

        // 3d-iiib. Proactive sector speed reminder when exceeding 250 kt IAS below FL100
        if (
          this.aircraftCruiseKt > 250 &&
          telemetry.altitudeFt < 9800 &&
          telemetry.iasKt > 262 &&
          this.simTimeSec - this.lastSpeedWarnSec > 45
        ) {
          this.lastSpeedWarnSec = this.simTimeSec;
          this.pushMsg(
            'atc',
            this.station,
            czCur
              ? `${this.callsign}, maximální rychlost v sektoru pod FL100 je 250 kt, snižte na 250 kt.`
              : `${this.callsign}, airspace speed limit below FL100 is 250 knots, reduce speed to 250 knots.`,
          );
          this.pending = {
            kind: 'ack',
            buttonLabel: czCur ? '✓ Snižuji na 250 kt' : '✓ Reduce 250 kt',
            readback: czCur
              ? `Snižuji na 250 kt, ${this.callsign}.`
              : `Reducing to 250 knots, ${this.callsign}.`,
            apSpeedKt: 250,
          };
          return;
        }

        // 3d-iv. Proactive next-waypoint clearance on approach, sequencing notification, or off-course correction
        if (activeLeg) {
          const vecHdg = roundHdg5(activeLeg.bearingDeg);
          const hdgErr = Math.abs(wrap180(telemetry.headingDeg - vecHdg));
          const legChanged = Boolean(this.lastLegWpId) && activeLeg.waypoint.id !== this.lastLegWpId;
          if (!this.lastLegWpId) {
            this.lastLegWpId = activeLeg.waypoint.id;
          }

          // Proactive early direct clearance to the NEXT waypoint while approaching an enroute waypoint
          const curDistNm = activeLeg.distM * M_TO_NM;
          const leadNm = Math.min(9.5, Math.max(3.8, telemetry.gsKt / 46));
          if (
            !activeLeg.isFinalDestination &&
            activeLeg.nextWaypoint &&
            activeLeg.nextBearingDeg !== undefined &&
            activeLeg.nextDistM !== undefined &&
            curDistNm <= leadNm &&
            this.proactiveOfferedWpId !== activeLeg.waypoint.id
          ) {
            const nextWp = activeLeg.nextWaypoint;
            const nextHdg = roundHdg5(activeLeg.nextBearingDeg);
            const nextDistNm = activeLeg.nextDistM * M_TO_NM;
            const turnRight = wrap180(nextHdg - telemetry.headingDeg) >= 0;
            const hdgStr = fmtHdg(nextHdg);
            const spdLim = this.getSectorSpeedLimitKt(telemetry.altitudeFt);
            const spdCz = spdLim && telemetry.iasKt > spdLim + 8 ? `, udržujte max ${spdLim} kt` : '';
            const spdEn = spdLim && telemetry.iasKt > spdLim + 8 ? `, maintain max ${spdLim} kt` : '';

            this.proactiveOfferedWpId = activeLeg.waypoint.id;
            this.lastVectorHdg = nextHdg;
            this.lastVectorTimeSec = this.simTimeSec;
            this.pushMsg(
              'atc',
              this.station,
              czCur
                ? `${this.callsign}, při přiblížení k ${activeLeg.waypoint.label} pokračujte přímo na ${nextWp.label} (${nextDistNm.toFixed(0)} NM), točte ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}°${spdCz}.`
                : `${this.callsign}, approaching ${activeLeg.waypoint.label}, cleared direct ${nextWp.label} (${nextDistNm.toFixed(0)} NM), turn ${turnRight ? 'right' : 'left'} heading ${hdgStr}°${spdEn}.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: `✓ Přímo ${nextWp.label} (${hdgStr}°)`,
              readback: czCur
                ? `Přímo ${nextWp.label}, kurz ${hdgStr}°, ${this.callsign}.`
                : `Direct ${nextWp.label}, heading ${hdgStr}°, ${this.callsign}.`,
              apHeadingDeg: nextHdg,
              apSpeedKt: spdLim && telemetry.iasKt > spdLim + 8 ? spdLim : undefined,
              advanceWaypoint: true,
              onConfirm: () => {
                this.lastLegWpId = nextWp.id;
              },
            };
            return;
          }

          if (legChanged) {
            this.lastLegWpId = activeLeg.waypoint.id;
            this.lastVectorHdg = vecHdg;
            this.lastVectorTimeSec = this.simTimeSec;
            const turnRight = wrap180(vecHdg - telemetry.headingDeg) >= 0;
            const hdgStr = fmtHdg(vecHdg);
            this.pushMsg(
              'atc',
              this.station,
              czCur
                ? `${this.callsign}, další bod ${activeLeg.waypoint.label} (${(activeLeg.distM * M_TO_NM).toFixed(0)} NM), točte ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}°.`: `${this.callsign}, proceed direct ${activeLeg.waypoint.label} (${(activeLeg.distM * M_TO_NM).toFixed(0)} NM), turn ${turnRight ? 'right' : 'left'} heading ${hdgStr}°.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: `✓ ${activeLeg.waypoint.label} (${hdgStr}°)`,
              readback: czCur
                ? `Směr ${activeLeg.waypoint.label}, kurz ${hdgStr}°, ${this.callsign}.`
                : `Direct ${activeLeg.waypoint.label}, heading ${hdgStr}°, ${this.callsign}.`,
              apHeadingDeg: vecHdg,
            };
            return;
          }

          if (
            this.simTimeSec - this.lastVectorTimeSec > 32 &&
            hdgErr > 22 &&
            Math.abs(wrap180(vecHdg - this.lastVectorHdg)) > 15
          ) {
            this.lastVectorHdg = vecHdg;
            this.lastVectorTimeSec = this.simTimeSec;
            const turnRight = wrap180(vecHdg - telemetry.headingDeg) >= 0;
            const hdgStr = fmtHdg(vecHdg);
            this.pushMsg(
              'atc',
              this.station,
              czCur
                ? `${this.callsign}, točte ${turnRight ? 'vpravo' : 'vlevo'} kurz ${hdgStr}°, směr ${activeLeg.waypoint.label} (${(activeLeg.distM * M_TO_NM).toFixed(0)} NM).`
                : `${this.callsign}, turn ${turnRight ? 'right' : 'left'} heading ${hdgStr}°, direct ${activeLeg.waypoint.label} (${(activeLeg.distM * M_TO_NM).toFixed(0)} NM).`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: czCur ? `✓ Kurz ${hdgStr}°` : `✓ HDG ${hdgStr}°`,
              readback: czCur
                ? `Kurz ${hdgStr}°, ${this.callsign}.`
                : `Heading ${hdgStr}°, ${this.callsign}.`,
              apHeadingDeg: vecHdg,
            };
            return;
          }
        }
      }
    }

    // 4. Touchdown & rollout completion
    if (this.phase === 'FINAL_TOWER' && this.clearedToLand && telemetry.onGround && telemetry.gsKt < 28) {
      this.phase = 'LANDED';
      this.pending = null;
      const cz = isCzechStation(this.station);
      this.pushMsg(
        'atc',
        this.station,
        cz
          ? `${this.callsign}, přistání v pořádku, uvolněte dráhu, hezký den.`
          : `${this.callsign}, vacate runway when able, welcome and have a nice day.`,
      );
    }
  }

  consumeDirty(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
    return true;
  }

  consumeNewAtcMessage(): boolean {
    if (!this.hasNewAtcMsg) return false;
    this.hasNewAtcMsg = false;
    return true;
  }

  getSnapshot(): AtcSnapshot {
    return {
      callsign: this.callsign,
      station: this.station,
      freq: this.freq,
      messages: this.messages,
      pending: this.pending,
    };
  }
}
