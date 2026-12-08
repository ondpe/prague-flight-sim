import { DEG_TO_RAD, M_TO_FT, M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { AircraftTelemetry } from '../physics/fdm';
import type { AirportData, FlightDestination } from '../world/types';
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

  private lastVectorTimeSec = 0;
  private lastVectorHdg = -999;
  private lastDestKey = '';
  private simTimeSec = 0;
  private handedOffToDestApp = false;
  private clearedApproach = false;
  private handedOffToDestTwr = false;
  private clearedToLand = false;
  private dirty = true;

  constructor(airports: AirportData[]) {
    this.airports = airports;
  }

  setAircraft(aircraftId: string): void {
    this.callsign = callsignForAircraft(aircraftId);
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
    this.lastVectorTimeSec = 0;
    this.lastVectorHdg = -999;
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
    if (destination || activeLeg) {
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
            const nextLabel = activeLeg?.waypoint.label ?? (destination ? `${destination.icao} ${destination.runwayIdent}` : null);
            if (nextLabel) {
              const tx = activeLeg ? activeLeg.waypoint.x : destination!.x;
              const tz = activeLeg ? activeLeg.waypoint.z : destination!.z;
              const brgNum = roundHdg5(wrap360(Math.atan2(tx - acX, -(tz - acZ)) * RAD_TO_DEG));
              const brg = fmtHdg(brgNum);
              const cruiseAlt = Math.max(4000, Math.round((telemetry.altitudeFt + 1500) / 500) * 500);
              this.lastVectorHdg = brgNum;
              this.lastVectorTimeSec = this.simTimeSec;
              this.pushMsg(
                'atc',
                fac.appName,
                `${this.callsign}, ${fac.appName}, radarový kontakt. Stoupejte na ${cruiseAlt} ft, točte kurz ${brg}° směr ${nextLabel}.`,
              );
              this.pending = {
                kind: 'ack',
                buttonLabel: `✓ Kurz ${brg}° / ${cruiseAlt} ft`,
                readback: `Stoupám ${cruiseAlt} ft, kurz ${brg}°, ${this.callsign}.`,
                apHeadingDeg: brgNum,
                apAltitudeFt: cruiseAlt,
              };
            } else {
              this.pushMsg(
                'atc',
                fac.appName,
                `${this.callsign}, ${fac.appName}, radarový kontakt, pokračujte dle vlastní navigace, QNH ${Math.round(qnhHpa)}.`,
              );
            }
          },
        };
        return;
      }
    }

    // 3. Airborne destination / flight plan guidance
    if (!telemetry.onGround && (this.phase === 'ENROUTE' || this.phase === 'APPROACH_VECTORS' || this.phase === 'UNCONTROLLED')) {
      if (destination) {
        const distDestNm = Math.hypot(destination.x - acX, destination.z - acZ) * M_TO_NM;
        const destFac = CONTROLLED_AIRPORTS[destination.icao] ?? null;

        // 3a. Entering destination controlled approach zone (< 22 NM) -> handoff to Destination Approach
        if (
          destFac &&
          distDestNm < 22 &&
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
              const appAltFt = Math.round((destination.elevationM * M_TO_FT + 2500) / 500) * 500;
              const ilsStr = destination.ilsId ? `ILS dráhy ${destination.runwayIdent}` : `vizuální přiblížení dráhy ${destination.runwayIdent}`;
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
            },
          };
          return;
        }

        // Compute geometry relative to destination runway extended centerline
        const rwyRad = destination.headingDeg * DEG_TO_RAD;
        const dirX = Math.sin(rwyRad);
        const dirZ = -Math.cos(rwyRad);
        const rx = acX - destination.x;
        const rz = acZ - destination.z;
        const alongM = rx * dirX + rz * dirZ; // negative = on approach side
        const crossM = rx * -dirZ + rz * dirX; // signed lateral offset from centerline
        const onApproachSide = alongM < -1200;
        const absCrossNm = Math.abs(crossM) * M_TO_NM;

        // 3b. Approach intercept vectoring (< 16 NM, when on final leg or no intermediate waypoints left)
        const onFinalLeg = !activeLeg || activeLeg.isFinalDestination;
        if (onFinalLeg && distDestNm < 16 && distDestNm > 7.5 && !this.clearedApproach && !this.pending) {
          this.phase = 'APPROACH_VECTORS';
          // Aim for 7.5 NM final fix on extended centerline
          const iafX = destination.x - dirX * (7.5 * 1852);
          const iafZ = destination.z - dirZ * (7.5 * 1852);
          const brgToIaf = wrap360(Math.atan2(iafX - acX, -(iafZ - acZ)) * RAD_TO_DEG);
          const vecHdg = roundHdg5(brgToIaf);
          const hdgErr = Math.abs(wrap180(telemetry.headingDeg - vecHdg));

          if (
            this.simTimeSec - this.lastVectorTimeSec > 26 &&
            (hdgErr > 18 || Math.abs(wrap180(vecHdg - this.lastVectorHdg)) > 20)
          ) {
            this.lastVectorHdg = vecHdg;
            this.lastVectorTimeSec = this.simTimeSec;
            const turnDir = wrap180(vecHdg - telemetry.headingDeg) >= 0 ? 'vpravo' : 'vlevo';
            const appAltFt = Math.round((destination.elevationM * M_TO_FT + 2200) / 500) * 500;
            const hdgStr = fmtHdg(vecHdg);
            this.pushMsg(
              'atc',
              this.station,
              `${this.callsign}, točte ${turnDir} kurz ${hdgStr}° pro navedení na osu dráhy ${destination.runwayIdent}, udržujte ${appAltFt} ft.`,
            );
            this.pending = {
              kind: 'ack',
              buttonLabel: `✓ Kurz ${hdgStr}°`,
              readback: `Točím ${turnDir} kurz ${hdgStr}°, ${appAltFt} ft, ${this.callsign}.`,
              apHeadingDeg: vecHdg,
              apAltitudeFt: appAltFt,
            };
            return;
          }
        }

        // 3c. Cleared for Approach + Handoff to Destination Tower (< 10.5 NM on approach side)
        if (
          onFinalLeg &&
          distDestNm < 10.5 &&
          onApproachSide &&
          absCrossNm < 3.5 &&
          !this.handedOffToDestTwr &&
          !this.pending
        ) {
          this.clearedApproach = true;
          this.handedOffToDestTwr = true;
          const appStr = destination.ilsId
            ? `přiblížení ILS dráha ${destination.runwayIdent}`
            : `vizuální přiblížení dráha ${destination.runwayIdent}`;
          const windTxt =
            windSpeedKt < 2 ? 'bezvětří' : `vítr ${fmtHdg(windFromDeg)}°/${Math.round(windSpeedKt)} kt`;

          if (destFac && this.freq !== destFac.twrFreq) {
            this.phase = 'FINAL_TOWER';
            this.pushMsg(
              'atc',
              this.station,
              `${this.callsign}, povoleno ${appStr}. Kontaktujte ${destFac.twrName} na ${destFac.twrFreq}.`,
            );
            this.pending = {
              kind: 'freq',
              buttonLabel: `✓ Přeladit ${destFac.twrFreq} (${destFac.twrName})`,
              readback: `Povoleno ${appStr}, přelaďuji ${destFac.twrFreq}, ${this.callsign}.`,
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

      // 3d. En-route vectoring toward active flight-plan waypoint (when > 16 NM from destination)
      if (activeLeg && this.phase === 'ENROUTE' && !this.pending && this.simTimeSec - this.lastVectorTimeSec > 32) {
        const vecHdg = roundHdg5(activeLeg.bearingDeg);
        const hdgErr = Math.abs(wrap180(telemetry.headingDeg - vecHdg));
        if (hdgErr > 22 && Math.abs(wrap180(vecHdg - this.lastVectorHdg)) > 15) {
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
