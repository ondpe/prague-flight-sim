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

const PRAHA_RADAR = { name: 'Praha Radar', freq: '120.525' };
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
  apArmIls?: boolean;
}

export interface AtcPendingAction {
  kind: 'freq' | 'ack';
  buttonLabel: string;
  readback: string;
  nextStation?: string;
  nextFreq?: string;
  apHeadingDeg?: number;
  apAltitudeFt?: number;
  apArmIls?: boolean;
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

type ApproachVectorStage = 'DOWNWIND' | 'BASE' | 'INTERCEPT' | 'FINAL';

interface ApproachVectorPlan {
  stage: ApproachVectorStage;
  headingDeg: number;
  altitudeFt: number;
  reasonCz: string;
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
  const appLabel = destination.ilsId
    ? `ILS dráhy ${destination.runwayIdent}`
    : `osy dráhy ${destination.runwayIdent}`;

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
      reasonCz: `pro finále ${appLabel}`,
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
      reasonCz: `pro protnutí ${appLabel} (${interceptAngle}°)`,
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
      reasonCz: `na základní zatáčku pro ${appLabel}`,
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
    reasonCz: `na polohu po větru pro ${appLabel}`,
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

  constructor(airports: AirportData[], meta: RegionMetadata) {
    this.airports = airports;
    this.meta = meta;
  }

  setAircraft(aircraftId: string): void {
    this.callsign = callsignForAircraft(aircraftId);
    this.dirty = true;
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
    this.lastDestKey = `${plan.destIcao}_${plan.destRunway}`;

    const routeStr = plan.waypoints.length > 0
      ? plan.waypoints.map((w) => w.ident).join(' – ')
      : `přímo ${plan.destIcao}`;
    const cruiseStr = fmtAltOrFl(plan.cruiseAltFt);
    const firStr = plan.firs.map((f) => f.icao).join(' → ');

    this.pushMsg(
      'pilot',
      this.callsign,
      `${this.station}, ${this.callsign}, podávám IFR letový plán do ${plan.destIcao} (dráha ${plan.destRunway}), trať ${routeStr}, ${cruiseStr}.`,
    );

    if (telemetry.onGround) {
      const nearAp = this.findNearestAirport(acX, acZ, 4500);
      const fac = nearAp ? CONTROLLED_AIRPORTS[nearAp.icao] ?? null : null;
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

      const initAltFt = Math.min(
        plan.cruiseAltFt,
        Math.round(((nearAp?.elevationM ?? 350) * M_TO_FT + 3000) / 500) * 500,
      );
      const depHdg = roundHdg5(telemetry.headingDeg);
      const firstWp = plan.waypoints[0]?.ident ?? plan.destIcao;

      this.pushMsg(
        'atc',
        this.station,
        `${this.callsign}, povoleno do ${plan.destIcao} po trati ${routeStr} (${firStr}), cestovní ${cruiseStr}. Po vzletu kurz ${fmtHdg(depHdg)}°, stoupejte na ${initAltFt} ft, následně směr ${firstWp}, squawk ${plan.squawk}, QNH ${Math.round(qnhHpa)}.`,
      );
      this.pending = {
        kind: 'ack',
        buttonLabel: `✓ IFR povolení (${initAltFt} ft)`,
        readback: `Povoleno ${plan.destIcao} přes ${firstWp}, ${initAltFt} ft, squawk ${plan.squawk}, ${this.callsign}.`,
        apHeadingDeg: depHdg,
        apAltitudeFt: initAltFt,
      };
    } else {
      // Airborne filing: tune current FIR ACC if uncontrolled
      if (this.phase === 'UNCONTROLLED') {
        this.station = curFir.name;
        this.freq = curFir.freq;
      }
      this.phase = 'ENROUTE';
      this.handedOffToEnrouteAcc = true;
      const nextWp = activeLeg?.waypoint.label ?? plan.waypoints[0]?.ident ?? plan.destIcao;
      const nextHdg = activeLeg ? roundHdg5(activeLeg.bearingDeg) : roundHdg5(telemetry.headingDeg);
      this.lastVectorHdg = nextHdg;
      this.lastVectorTimeSec = this.simTimeSec;

      this.pushMsg(
        'atc',
        this.station,
        `${this.callsign}, letový plán do ${plan.destIcao} přijat (${firStr}). Pokračujte směr ${nextWp} (kurz ${fmtHdg(nextHdg)}°), stoupejte na ${cruiseStr}, squawk ${plan.squawk}.`,
      );
      this.pending = {
        kind: 'ack',
        buttonLabel: `✓ ${nextWp} / ${cruiseStr}`,
        readback: `Směr ${nextWp}, kurz ${fmtHdg(nextHdg)}°, ${cruiseStr}, squawk ${plan.squawk}, ${this.callsign}.`,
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

  private pushMsg(sender: 'atc' | 'pilot' | 'sys', station: string, text: string): void {
    this.messages.push({ id: this.nextMsgId++, sender, station, text });
    if (this.messages.length > 18) {
      this.messages.splice(0, this.messages.length - 18);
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
    this.filedPlan = null;
    this.currentFirIcao = getFirAtXZ(x, z, this.meta).icao;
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

    const windTxt =
      windSpeedKt < 2 ? 'bezvětří' : `vítr ${fmtHdg(windFromDeg)}°/${Math.round(windSpeedKt)} kt`;

    if (!airborne) {
      const nearAp = this.findNearestAirport(x, z, 4000);
      const fac = nearAp ? CONTROLLED_AIRPORTS[nearAp.icao] ?? null : null;
      this.depFacility = fac;
      this.depX = x;
      this.depZ = z;

      if (fac && nearAp) {
        // Determine runway ident closest to current heading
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

        const initAltFt = Math.round((nearAp.elevationM * M_TO_FT + 3000) / 500) * 500;
        const depHdgNum = roundHdg5(headingDeg);
        const depHdg = fmtHdg(depHdgNum);
        this.pushMsg(
          'atc',
          fac.twrName,
          `${this.callsign}, ${fac.twrName}, ${windTxt}, QNH ${Math.round(qnhHpa)}, dráha ${rwyIdent}, povolen vzlet. Po vzletu stoupejte na ${initAltFt} ft, kurz ${depHdg}°.`,
        );
        this.pending = {
          kind: 'ack',
          buttonLabel: '✓ Potvrdit vzlet',
          readback: `Povolen vzlet dráha ${rwyIdent}, stoupám ${initAltFt} ft, ${this.callsign}.`,
          apHeadingDeg: depHdgNum,
          apAltitudeFt: initAltFt,
        };
      } else {
        this.station = PRAHA_INFO.name;
        this.freq = PRAHA_INFO.freq;
        this.phase = 'UNCONTROLLED';
        const apLabel = nearAp ? `${nearAp.icao} (${nearAp.name})` : 'neřízený prostor';
        this.pushMsg(
          'sys',
          PRAHA_INFO.name,
          `${apLabel} — neřízený provoz. Na frekvenci ${PRAHA_INFO.freq} je k dispozici ${PRAHA_INFO.name}.`,
        );
      }
    } else {
      // Airborne start (final approach or en-route)
      const destFac = destination ? CONTROLLED_AIRPORTS[destination.icao] ?? null : null;
      const distToDestNm = destination ? Math.hypot(destination.x - x, destination.z - z) * M_TO_NM : 999;

      if (destination && distToDestNm < 10) {
        const twrName = destFac ? destFac.twrName : `${destination.icao} Provoz`;
        const twrFreq = destFac ? destFac.twrFreq : PRAHA_INFO.freq;
        this.station = twrName;
        this.freq = twrFreq;
        this.phase = 'FINAL_TOWER';
        this.handedOffToDestApp = true;
        this.clearedApproach = true;
        this.handedOffToDestTwr = true;
        this.clearedToLand = true;
        this.pushMsg(
          'atc',
          twrName,
          `${this.callsign}, ${twrName}, ${windTxt}, QNH ${Math.round(qnhHpa)}, dráha ${destination.runwayIdent}, povoleno přistání.`,
        );
        this.pending = {
          kind: 'ack',
          buttonLabel: '✓ Potvrdit přistání',
          readback: `Povoleno přistání dráha ${destination.runwayIdent}, ${this.callsign}.`,
          apArmIls: Boolean(destination.ilsId),
        };
      } else {
        this.station = PRAHA_RADAR.name;
        this.freq = PRAHA_RADAR.freq;
        this.phase = 'ENROUTE';
        this.pushMsg(
          'atc',
          PRAHA_RADAR.name,
          `${this.callsign}, ${PRAHA_RADAR.name}, radarový kontakt, QNH ${Math.round(qnhHpa)}.`,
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
      apArmIls: action.apArmIls,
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
    this.pushMsg('pilot', this.callsign, `${this.station}, ${this.callsign}, žádám vektorování.`);
    const onFinalLeg = Boolean(destination) && (!activeLeg || activeLeg.isFinalDestination);
    const distDestNm = destination ? Math.hypot(destination.x - acX, destination.z - acZ) * M_TO_NM : 999;

    if (destination && onFinalLeg && distDestNm < 30) {
      const plan = computeApproachVector(acX, acZ, destination);
      const hdgStr = fmtHdg(plan.headingDeg);
      const turnDir = wrap180(plan.headingDeg - telemetry.headingDeg) >= 0 ? 'vpravo' : 'vlevo';
      this.lastVectorHdg = plan.headingDeg;
      this.lastVectorTimeSec = this.simTimeSec;
      this.lastApproachStage = plan.stage;
      this.phase = 'APPROACH_VECTORS';

      const appClearTxt = plan.clearForApproach
        ? `, povoleno ${destination.ilsId ? `přiblížení ILS dráha ${destination.runwayIdent}` : `vizuální přiblížení dráha ${destination.runwayIdent}`}`
        : '';
      if (plan.clearForApproach) {
        this.clearedApproach = true;
      }

      this.pushMsg(
        'atc',
        this.station,
        `${this.callsign}, točte ${turnDir} kurz ${hdgStr}° ${plan.reasonCz}, udržujte ${plan.altitudeFt} ft${appClearTxt}.`,
      );
      this.pending = {
        kind: 'ack',
        buttonLabel: plan.clearForApproach && destination.ilsId
          ? `✓ ILS ${hdgStr}° / ${plan.altitudeFt} ft`
          : `✓ Kurz ${hdgStr}° / ${plan.altitudeFt} ft`,
        readback: `Točím ${turnDir} kurz ${hdgStr}°, ${plan.altitudeFt} ft${plan.clearForApproach ? ', povoleno přiblížení' : ''}, ${this.callsign}.`,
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
        `${this.callsign}, točte kurz ${hdgStr}°, udržujte ${tgtAltFt} ft, směr ${targetLabel} (${distNm.toFixed(0)} NM).`,
      );
      this.pending = {
        kind: 'ack',
        buttonLabel: `✓ Kurz ${hdgStr}°`,
        readback: `Kurz ${hdgStr}°, ${tgtAltFt} ft, ${this.callsign}.`,
        apHeadingDeg: hdgNum,
        apAltitudeFt: tgtAltFt,
      };
    } else {
      this.pushMsg(
        'atc',
        this.station,
        `${this.callsign}, pokračujte dle vlastní navigace. Pro navedení na přistání vyberte cílové letiště v mapě [N].`,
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
        this.phase = 'ENROUTE';
        this.pushMsg(
          'atc',
          fac.twrName,
          `${this.callsign}, po vzletu z dráhy ${this.depRwyIdent} kontaktujte ${fac.appName} na ${fac.appFreq}.`,
        );
        this.pending = {
          kind: 'freq',
          buttonLabel: `✓ Přeladit ${fac.appFreq} (${fac.appName})`,
          readback: `Přelaďuji ${fac.appFreq}, ${this.callsign}.`,
          nextStation: fac.appName,
          nextFreq: fac.appFreq,
          onConfirm: () => {
            const onFinalDest = Boolean(destination) && (!activeLeg || activeLeg.isFinalDestination);
            const distDestNm = destination ? Math.hypot(destination.x - acX, destination.z - acZ) * M_TO_NM : 999;
            if (destination && onFinalDest && distDestNm < 24) {
              const plan = computeApproachVector(acX, acZ, destination);
              const hdgStr = fmtHdg(plan.headingDeg);
              const turnDir = wrap180(plan.headingDeg - telemetry.headingDeg) >= 0 ? 'vpravo' : 'vlevo';
              this.lastVectorHdg = plan.headingDeg;
              this.lastVectorTimeSec = this.simTimeSec;
              this.lastApproachStage = plan.stage;
              this.phase = 'APPROACH_VECTORS';
              this.pushMsg(
                'atc',
                fac.appName,
                `${this.callsign}, ${fac.appName}, radarový kontakt. Točte ${turnDir} kurz ${hdgStr}° ${plan.reasonCz}, udržujte ${plan.altitudeFt} ft.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: `✓ Kurz ${hdgStr}° / ${plan.altitudeFt} ft`,
                readback: `Kurz ${hdgStr}°, ${plan.altitudeFt} ft, ${this.callsign}.`,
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
                this.lastVectorHdg = brgNum;
                this.lastVectorTimeSec = this.simTimeSec;
                this.lastLegWpId = activeLeg?.waypoint.id ?? '';
                this.pushMsg(
                  'atc',
                  fac.appName,
                  `${this.callsign}, ${fac.appName}, radarový kontakt. Stoupejte na ${altStr}, točte kurz ${brg}° směr ${nextLabel}.`,
                );
                this.pending = {
                  kind: 'ack',
                  buttonLabel: `✓ Kurz ${brg}° / ${altStr}`,
                  readback: `Stoupám ${altStr}, kurz ${brg}°, ${this.callsign}.`,
                  apHeadingDeg: brgNum,
                  apAltitudeFt: climbAlt,
                };
              } else {
                this.pushMsg(
                  'atc',
                  fac.appName,
                  `${this.callsign}, ${fac.appName}, radarový kontakt, pokračujte dle vlastní navigace, QNH ${Math.round(qnhHpa)}.`,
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
          this.pushMsg(
            'atc',
            this.station,
            `${this.callsign}, pro přiblížení na ${destination.icao} kontaktujte ${destFac.appName} na ${destFac.appFreq}.`,
          );
          this.pending = {
            kind: 'freq',
            buttonLabel: `✓ Přeladit ${destFac.appFreq} (${destFac.appName})`,
            readback: `Přelaďuji ${destFac.appFreq}, ${this.callsign}.`,
            nextStation: destFac.appName,
            nextFreq: destFac.appFreq,
            onConfirm: () => {
              const ilsStr = destination.ilsId
                ? `ILS dráhy ${destination.runwayIdent}`
                : `vizuální přiblížení dráhy ${destination.runwayIdent}`;
              if (onFinalLeg) {
                const plan = computeApproachVector(acX, acZ, destination);
                const hdgStr = fmtHdg(plan.headingDeg);
                const turnDir = wrap180(plan.headingDeg - telemetry.headingDeg) >= 0 ? 'vpravo' : 'vlevo';
                this.lastVectorHdg = plan.headingDeg;
                this.lastVectorTimeSec = this.simTimeSec;
                this.lastApproachStage = plan.stage;
                const clearTxt = plan.clearForApproach ? `, povoleno ${ilsStr}` : '';
                if (plan.clearForApproach) this.clearedApproach = true;
                this.pushMsg(
                  'atc',
                  destFac.appName,
                  `${this.callsign}, ${destFac.appName}, radarový kontakt, QNH ${Math.round(qnhHpa)}. Očekávejte ${ilsStr}, točte ${turnDir} kurz ${hdgStr}° ${plan.reasonCz}, klesejte na ${plan.altitudeFt} ft${clearTxt}.`,
                );
                this.pending = {
                  kind: 'ack',
                  buttonLabel: plan.clearForApproach && destination.ilsId
                    ? `✓ ILS ${hdgStr}° / ${plan.altitudeFt} ft`
                    : `✓ Kurz ${hdgStr}° / ${plan.altitudeFt} ft`,
                  readback: `Kurz ${hdgStr}°, klesám ${plan.altitudeFt} ft, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`,
                  apHeadingDeg: plan.headingDeg,
                  apAltitudeFt: plan.altitudeFt,
                  apArmIls: plan.clearForApproach && Boolean(destination.ilsId),
                };
              } else {
                const appAltFt = Math.round((destination.elevationM * M_TO_FT + 2500) / 500) * 500;
                this.pushMsg(
                  'atc',
                  destFac.appName,
                  `${this.callsign}, ${destFac.appName}, radarový kontakt, QNH ${Math.round(qnhHpa)}. Očekávejte ${ilsStr}, klesejte na ${appAltFt} ft.`,
                );
                this.pending = {
                  kind: 'ack',
                  buttonLabel: `✓ Klesám ${appAltFt} ft`,
                  readback: `Klesám ${appAltFt} ft, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`,
                  apAltitudeFt: appAltFt,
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
            const turnDir = wrap180(plan.headingDeg - telemetry.headingDeg) >= 0 ? 'vpravo' : 'vlevo';
            const hdgStr = fmtHdg(plan.headingDeg);
            const appStr = destination.ilsId
              ? `přiblížení ILS dráha ${destination.runwayIdent}`
              : `vizuální přiblížení dráha ${destination.runwayIdent}`;

            if (plan.clearForApproach) {
              this.clearedApproach = true;
              this.pushMsg(
                'atc',
                this.station,
                `${this.callsign}, točte ${turnDir} kurz ${hdgStr}° ${plan.reasonCz}, udržujte ${plan.altitudeFt} ft, povoleno ${appStr}.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: destination.ilsId
                  ? `✓ ILS ${hdgStr}° / ${plan.altitudeFt} ft`
                  : `✓ Přiblížení ${hdgStr}°`,
                readback: `Točím ${turnDir} kurz ${hdgStr}°, ${plan.altitudeFt} ft, povoleno ${appStr}, ${this.callsign}.`,
                apHeadingDeg: plan.headingDeg,
                apAltitudeFt: plan.altitudeFt,
                apArmIls: Boolean(destination.ilsId),
              };
            } else {
              this.pushMsg(
                'atc',
                this.station,
                `${this.callsign}, točte ${turnDir} kurz ${hdgStr}° ${plan.reasonCz}, udržujte ${plan.altitudeFt} ft.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: `✓ Kurz ${hdgStr}° / ${plan.altitudeFt} ft`,
                readback: `Točím ${turnDir} kurz ${hdgStr}°, ${plan.altitudeFt} ft, ${this.callsign}.`,
                apHeadingDeg: plan.headingDeg,
                apAltitudeFt: plan.altitudeFt,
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
          const windTxt =
            windSpeedKt < 2 ? 'bezvětří' : `vítr ${fmtHdg(windFromDeg)}°/${Math.round(windSpeedKt)} kt`;

          if (destFac && this.freq !== destFac.twrFreq) {
            this.phase = 'FINAL_TOWER';
            this.pushMsg(
              'atc',
              this.station,
              `${this.callsign}, na ose dráhy ${destination.runwayIdent} kontaktujte ${destFac.twrName} na ${destFac.twrFreq}.`,
            );
            this.pending = {
              kind: 'freq',
              buttonLabel: `✓ Přeladit ${destFac.twrFreq} (${destFac.twrName})`,
              readback: `Přelaďuji ${destFac.twrFreq}, ${this.callsign}.`,
              nextStation: destFac.twrName,
              nextFreq: destFac.twrFreq,
              apArmIls: Boolean(destination.ilsId),
              onConfirm: () => {
                this.clearedToLand = true;
                this.pushMsg(
                  'atc',
                  destFac.twrName,
                  `${this.callsign}, ${destFac.twrName}, ${windTxt}, dráha ${destination.runwayIdent}, povoleno přistání.`,
                );
                this.pending = {
                  kind: 'ack',
                  buttonLabel: '✓ Povoleno přistání',
                  readback: `Povoleno přistání dráha ${destination.runwayIdent}, ${this.callsign}.`,
                };
              },
            };
            return;
          } else {
            // Already on tower or uncontrolled destination
            this.phase = 'FINAL_TOWER';
            this.clearedToLand = true;
            const twrName = destFac ? destFac.twrName : `${destination.icao} Provoz`;
            this.pushMsg(
              'atc',
              twrName,
              `${this.callsign}, ${windTxt}, dráha ${destination.runwayIdent}, ${destFac ? 'povoleno přistání' : 'dráha volná, přistání dle uvážení'}.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: '✓ Rozumím',
              readback: `Finále dráha ${destination.runwayIdent}, ${this.callsign}.`,
              apArmIls: Boolean(destination.ilsId),
            };
            return;
          }
        }
      }

      // 3d. En-route IFR guidance (outside 24 NM destination approach zone)
      if ((!onFinalLeg || distDestNm >= 24) && this.phase === 'ENROUTE' && !this.pending) {
        const curFir = getFirAtXZ(acX, acZ, this.meta);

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
            `${this.callsign}, kontaktujte ${curFir.name} (${curFir.icao}) na ${curFir.freq}.`,
          );
          this.pending = {
            kind: 'freq',
            buttonLabel: `✓ Přeladit ${curFir.freq} (${curFir.name})`,
            readback: `Přelaďuji ${curFir.freq}, ${this.callsign}.`,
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
                `${this.callsign}, ${curFir.name}, radarový kontakt. Stoupejte na ${altStr}${nextWp && nextHdg !== undefined ? `, pokračujte na ${nextWp} (kurz ${fmtHdg(nextHdg)}°)` : ''}.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: `✓ ${altStr}${nextHdg !== undefined ? ` / ${fmtHdg(nextHdg)}°` : ''}`,
                readback: `Stoupám ${altStr}${nextWp ? `, směr ${nextWp}` : ''}, ${this.callsign}.`,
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
            `${this.callsign}, opouštíte náš sektor, kontaktujte ${curFir.name} (${curFir.icao}) na ${curFir.freq}.`,
          );
          this.pending = {
            kind: 'freq',
            buttonLabel: `✓ Přeladit ${curFir.freq} (${curFir.name})`,
            readback: `Přelaďuji ${curFir.freq}, na slyšenou, ${this.callsign}.`,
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
                `${this.callsign}, ${curFir.name}, radarový kontakt, udržujte ${altStr}${nextWp && nextHdg !== undefined ? `, pokračujte na ${nextWp} (kurz ${fmtHdg(nextHdg)}°)` : ''}.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: `✓ ${curFir.icao}${nextHdg !== undefined ? ` / ${fmtHdg(nextHdg)}°` : ''}`,
                readback: `Rozumím, ${altStr}${nextWp ? `, směr ${nextWp}` : ''}, ${this.callsign}.`,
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
              `${this.callsign}, pro přiblížení na ${destination.icao} zahajte klesání na ${descStr}.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: `✓ Klesám ${descStr}`,
              readback: `Zahajuji klesání na ${descStr}, ${this.callsign}.`,
              apAltitudeFt: descAlt,
            };
            return;
          }

          if (this.todStep < 2 && telemetry.altitudeFt > appBaseFt + 2800 && distDestNm <= Math.min(48, todNm * 0.68)) {
            this.todStep = 2;
            const descAlt = Math.max(appBaseFt + 1500, 6000);
            const descStr = fmtAltOrFl(descAlt);
            this.pushMsg(
              'atc',
              this.station,
              `${this.callsign}, pokračujte v klesání na ${descStr}, QNH ${Math.round(qnhHpa)}.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: `✓ Klesám ${descStr}`,
              readback: `Klesám na ${descStr}, QNH ${Math.round(qnhHpa)}, ${this.callsign}.`,
              apAltitudeFt: descAlt,
            };
            return;
          }
        }

        // 3d-iv. Waypoint sequencing notification or off-course correction along flight plan
        if (activeLeg) {
          const vecHdg = roundHdg5(activeLeg.bearingDeg);
          const hdgErr = Math.abs(wrap180(telemetry.headingDeg - vecHdg));
          const legChanged = Boolean(this.lastLegWpId) && activeLeg.waypoint.id !== this.lastLegWpId;
          if (!this.lastLegWpId) {
            this.lastLegWpId = activeLeg.waypoint.id;
          }

          if (legChanged) {
            this.lastLegWpId = activeLeg.waypoint.id;
            this.lastVectorHdg = vecHdg;
            this.lastVectorTimeSec = this.simTimeSec;
            const turnDir = wrap180(vecHdg - telemetry.headingDeg) >= 0 ? 'vpravo' : 'vlevo';
            const hdgStr = fmtHdg(vecHdg);
            this.pushMsg(
              'atc',
              this.station,
              `${this.callsign}, další bod ${activeLeg.waypoint.label} (${(activeLeg.distM * M_TO_NM).toFixed(0)} NM), točte ${turnDir} kurz ${hdgStr}°.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: `✓ ${activeLeg.waypoint.label} (${hdgStr}°)`,
              readback: `Směr ${activeLeg.waypoint.label}, kurz ${hdgStr}°, ${this.callsign}.`,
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
            const turnDir = wrap180(vecHdg - telemetry.headingDeg) >= 0 ? 'vpravo' : 'vlevo';
            const hdgStr = fmtHdg(vecHdg);
            this.pushMsg(
              'atc',
              this.station,
              `${this.callsign}, točte ${turnDir} kurz ${hdgStr}°, směr ${activeLeg.waypoint.label} (${(activeLeg.distM * M_TO_NM).toFixed(0)} NM).`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: `✓ Kurz ${hdgStr}°`,
              readback: `Kurz ${hdgStr}°, ${this.callsign}.`,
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
      this.pushMsg(
        'atc',
        this.station,
        `${this.callsign}, přistání v pořádku, uvolněte dráhu, hezký den.`,
      );
    }
  }

  consumeDirty(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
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
