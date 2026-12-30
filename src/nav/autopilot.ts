import type { AircraftSpec } from '../aircraft/types';
import { DEG_TO_RAD, G, M_TO_FT, MPS_TO_FPM, RAD_TO_DEG } from '../physics/atmosphere';
import type { AircraftTelemetry, ControlInputs, FlightDynamicsModel } from '../physics/fdm';
import type { IlsStation } from '../world/types';
import type { ActiveNavLeg } from './flightPlan';

export type ApLateralMode = 'OFF' | 'HDG' | 'NAV' | 'ILS';
export type ApVerticalMode = 'ALT' | 'VS';
export type ApAprPhase = 'OFF' | 'OUTBOUND' | 'INTERCEPT' | 'LOC' | 'GS' | 'FLARE' | 'ROLLOUT';

export interface AutopilotState {
  available: boolean;
  hasIls: boolean;
  hasAutothrottle: boolean;
  engaged: boolean;
  lateralMode: ApLateralMode;
  verticalMode: ApVerticalMode;
  aprPhase: ApAprPhase;
  hdgBugDeg: number;
  altBugFt: number;
  maxAltFt: number;
  vsBugFpm: number;
  atEngaged: boolean;
  spdBugKt: number;
  /** Short FMA string for HUD (e.g. "AP · HDG 245° · ALT 3000" or "AP · HDG 245° · V/S +1200") */
  fmaText: string;
  /** Helpful pilot cue (e.g. target approach speed on aircraft without autothrottle) */
  cueText: string;
}

function wrap180(deg: number): number {
  let d = ((deg % 360) + 540) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Multi-aircraft Cascaded Autopilot:
 * - Master AP switch activates the system; inside it HDG, NAV, ILS, and A/T are toggleable modes.
 * - Lateral: OFF (manual roll), Heading Select (HDG), Flight Plan (NAV), or smart ILS Approach (ILS).
 * - Vertical: Altitude Hold (ALT) + Vertical Speed Hold (VS) + Glideslope tracking (GS) + touchdown flare.
 * - Optional Autothrottle (A/T) + automatic gear/flap config on ILS final for jet airliners/business jets.
 */
export class AutopilotController {
  readonly state: AutopilotState = {
    available: false,
    hasIls: false,
    hasAutothrottle: false,
    engaged: false,
    lateralMode: 'OFF',
    verticalMode: 'ALT',
    aprPhase: 'OFF',
    hdgBugDeg: 240,
    altBugFt: 3000,
    maxAltFt: 39000,
    vsBugFpm: 0,
    atEngaged: false,
    spdBugKt: 110,
    fmaText: '',
    cueText: '',
  };

  private spec: AircraftSpec;
  private pitchIntegral = 0;
  private thrIntegral = 0.5;
  private lastThrottleCmd = 0.5;
  private engageBlend = 1;
  private smoothBankCmd = 0;
  private smoothPitchCmd = 0;
  private hdgPreselected = false;
  private altPreselected = false;
  private spdPreselected = false;

  constructor(spec: AircraftSpec) {
    this.spec = spec;
    this.setAircraft(spec);
  }

  setAircraft(spec: AircraftSpec): void {
    this.spec = spec;
    const ap = spec.autopilot;
    this.state.available = Boolean(ap);
    this.state.hasIls = Boolean(ap?.hasIlsApproach);
    this.state.hasAutothrottle = Boolean(ap?.hasAutothrottle);
    this.state.maxAltFt = spec.serviceCeilingFt;
    this.state.altBugFt = clamp(this.state.altBugFt, 500, spec.serviceCeilingFt);
    this.state.spdBugKt = Math.round(spec.speedsKt.cruise * 0.85);
    this.resetPreselections();
    this.disengage();
  }

  /** Clear pre-selected bugs (called on new flight/spawn so first AP engage captures current flight state) */
  resetPreselections(): void {
    this.hdgPreselected = false;
    this.altPreselected = false;
    this.spdPreselected = false;
  }

  disengage(keepAutothrottle = false, telemetry?: AircraftTelemetry): void {
    this.state.engaged = false;
    this.state.lateralMode = 'OFF';
    this.state.verticalMode = 'ALT';
    this.state.aprPhase = 'OFF';
    if (keepAutothrottle && this.state.hasAutothrottle && this.state.atEngaged) {
      if (telemetry && !telemetry.onGround) {
        this.state.spdBugKt = Math.round(
          clamp(telemetry.iasKt, this.spec.speedsKt.approach, this.spec.speedsKt.vno * 0.96),
        );
      }
    } else {
      this.state.atEngaged = false;
      this.thrIntegral = 0.5;
    }
    this.state.fmaText = '';
    this.state.cueText = '';
    this.pitchIntegral = 0;
    this.engageBlend = 1;
    this.smoothBankCmd = 0;
    this.smoothPitchCmd = 0;
  }

  engage(telemetry: AircraftTelemetry, currentThrottle?: number): boolean {
    if (!this.state.available) return false;
    if (telemetry.onGround) return false;
    const ap = this.spec.autopilot!;
    this.state.engaged = true;
    this.state.lateralMode = 'HDG';
    this.state.aprPhase = 'OFF';

    // Capture current flown configuration first for a bumpless handoff (no abrupt pitch/bank/throttle jerks)
    if (!this.hdgPreselected) {
      this.state.hdgBugDeg = Math.round(wrap360(telemetry.headingDeg));
    }
    if (this.altPreselected) {
      this.state.verticalMode = 'ALT';
    } else if (Math.abs(telemetry.vsiFpm) >= 150) {
      this.state.verticalMode = 'VS';
      this.state.vsBugFpm =
        Math.round(clamp(telemetry.vsiFpm, -ap.maxDescentFpm, ap.maxClimbFpm) / 100) * 100;
      this.state.altBugFt = clamp(Math.round(telemetry.altitudeFt / 100) * 100, 500, this.state.maxAltFt);
    } else {
      this.state.verticalMode = 'ALT';
      this.state.vsBugFpm = 0;
      this.state.altBugFt = clamp(Math.round(telemetry.altitudeFt / 100) * 100, 500, this.state.maxAltFt);
    }

    this.pitchIntegral = clamp(telemetry.pitchDeg - 1.8, -4.5, 6.5);
    this.smoothBankCmd = telemetry.rollDeg;
    this.smoothPitchCmd = telemetry.pitchDeg;
    this.engageBlend = 0;

    if (this.state.hasAutothrottle) {
      const initThr = clamp(currentThrottle ?? this.lastThrottleCmd, 0.05, 0.96);
      this.thrIntegral = initThr;
      this.lastThrottleCmd = initThr;
      this.state.atEngaged = true;
      if (!this.spdPreselected) {
        this.state.spdBugKt = Math.round(
          clamp(telemetry.iasKt, this.spec.speedsKt.approach * 1.05, this.spec.speedsKt.vno * 0.94),
        );
      }
    }
    return true;
  }

  toggle(telemetry: AircraftTelemetry, currentThrottle?: number): boolean {
    if (this.state.engaged) {
      this.disengage(false);
      return false;
    }
    return this.engage(telemetry, currentThrottle);
  }

  /**
   * 3-step autopilot key [Z] progression:
   * 1. Both AP & A/T OFF -> Engage AP (HDG + ALT/VS + A/T if available)
   * 2. AP ON (HDG/NAV/ILS) -> Disengage lateral/vertical flight controls, keeping A/T locked to current IAS
   * 3. AP OFF & A/T ON -> Disengage A/T completely
   */
  stepToggle(telemetry: AircraftTelemetry, currentThrottle?: number): 'engaged' | 'at_only' | 'off' {
    if (!this.state.available) return 'off';
    if (this.state.engaged) {
      const keepAt = this.state.hasAutothrottle && this.state.atEngaged;
      this.disengage(keepAt, telemetry);
      return keepAt ? 'at_only' : 'off';
    }
    if (this.state.atEngaged) {
      this.disengage(false);
      return 'off';
    }
    const ok = this.engage(telemetry, currentThrottle);
    return ok ? 'engaged' : 'off';
  }

  setHeadingBug(deg: number): void {
    this.state.hdgBugDeg = Math.round(wrap360(deg));
    this.hdgPreselected = true;
    if (this.state.engaged && (this.state.lateralMode === 'ILS' || this.state.lateralMode === 'NAV')) {
      this.state.lateralMode = 'HDG';
      this.state.aprPhase = 'OFF';
    }
  }

  nudgeHeading(deltaDeg: number): void {
    this.setHeadingBug(this.state.hdgBugDeg + deltaDeg);
  }

  setAltitudeBug(ft: number): void {
    this.state.altBugFt = clamp(Math.round(ft / 100) * 100, 500, this.state.maxAltFt);
    this.altPreselected = true;
    this.state.verticalMode = 'ALT';
  }

  nudgeAltitude(deltaFt: number): void {
    this.setAltitudeBug(this.state.altBugFt + deltaFt);
  }

  setSpeedBug(kt: number): void {
    this.state.spdBugKt = clamp(
      Math.round(kt),
      Math.round(this.spec.speedsKt.approach),
      Math.round(this.spec.speedsKt.vno * 0.96),
    );
    this.spdPreselected = true;
  }

  nudgeSpeed(deltaKt: number): void {
    this.setSpeedBug(this.state.spdBugKt + deltaKt);
  }

  toggleAutothrottle(telemetry: AircraftTelemetry, currentThrottle?: number): boolean {
    if (!this.state.hasAutothrottle) return false;
    if (telemetry.onGround && !this.state.atEngaged) return false;
    this.state.atEngaged = !this.state.atEngaged;
    if (this.state.atEngaged) {
      if (!this.spdPreselected) {
        this.state.spdBugKt = Math.round(
          clamp(telemetry.iasKt, this.spec.speedsKt.approach * 1.05, this.spec.speedsKt.vno * 0.94),
        );
      }
      const initThr = clamp(currentThrottle ?? this.lastThrottleCmd, 0.05, 0.96);
      this.thrIntegral = initThr;
      this.lastThrottleCmd = initThr;
    }
    return this.state.atEngaged;
  }

  setLateralMode(
    mode: ApLateralMode,
    telemetry: AircraftTelemetry,
    ilsStation: IlsStation | null,
    activeLeg: ActiveNavLeg | null = null,
    currentThrottle?: number,
  ): void {
    if (!this.state.available) return;
    if (mode === 'OFF') {
      this.disengage(true, telemetry);
      return;
    }
    if (mode === 'ILS' && (!this.state.hasIls || !ilsStation)) return;
    if (mode === 'NAV' && !activeLeg) return;

    if (!this.state.engaged) {
      if (!this.engage(telemetry, currentThrottle)) return;
    }
    this.state.lateralMode = mode;
    if (mode === 'ILS') {
      this.state.aprPhase = 'INTERCEPT';
    } else {
      this.state.aprPhase = 'OFF';
    }
  }

  /** Smooth, FADEC-like rate-limited autothrottle step (never slams throttle) */
  private stepAutothrottle(dt: number, telemetry: AircraftTelemetry, inputs: ControlInputs, targetKt: number): void {
    let safeTargetKt = targetKt;
    if (telemetry.flapDeg > 2) {
      safeTargetKt = Math.min(safeTargetKt, this.spec.speedsKt.vfe * 0.92);
    }
    const spdErr = safeTargetKt - telemetry.iasKt;
    this.thrIntegral = clamp(this.thrIntegral + spdErr * dt * 0.0085, 0.06, 0.95);
    const desiredThr = clamp(this.thrIntegral + spdErr * 0.017, 0.04, 1.0);
    // Rate-limit thrust lever movement (~0.12/s) and soften during initial engage blend
    const maxRate = 0.12 * (0.35 + 0.65 * this.engageBlend);
    const curThr = this.lastThrottleCmd;
    const nextThr = clamp(curThr + clamp(desiredThr - curThr, -maxRate * dt, maxRate * dt), 0.04, 1.0);
    this.lastThrottleCmd = nextThr;
    inputs.throttle = nextThr;
  }

  /**
   * Run one autopilot guidance & inner-loop control step.
   * Writes directly to `inputs` (pitch, roll, trim, yaw, autoYaw, and optionally throttle/gear/flaps).
   */
  update(
    dt: number,
    fdm: FlightDynamicsModel,
    telemetry: AircraftTelemetry,
    inputs: ControlInputs,
    ilsStation: IlsStation | null,
    activeLeg: ActiveNavLeg | null = null,
  ): void {
    const ap = this.spec.autopilot;
    if (!ap) {
      this.state.fmaText = '';
      this.state.cueText = '';
      return;
    }

    if (fdm.crashed) {
      this.disengage();
      return;
    }

    // Track live throttle while A/T is inactive so activation always starts seamlessly from current lever position
    if (!this.state.atEngaged) {
      this.lastThrottleCmd = inputs.throttle;
    }

    // Independent Autothrust (A/T) when AP lateral/vertical is OFF (e.g. manual flying with A/T)
    if (!this.state.engaged) {
      if (telemetry.onGround && this.state.atEngaged) {
        this.state.atEngaged = false;
      }
      if (this.state.hasAutothrottle && this.state.atEngaged && !telemetry.onGround) {
        this.engageBlend = Math.min(1, this.engageBlend + dt * 0.45);
        this.stepAutothrottle(dt, telemetry, inputs, this.state.spdBugKt);
        this.state.fmaText = `A/THR ${Math.round(this.state.spdBugKt)} kt`;
      } else {
        this.state.fmaText = '';
      }
      this.state.cueText = '';
      return;
    }

    this.engageBlend = Math.min(1, this.engageBlend + dt * 0.45);

    // Fall back cleanly to HDG+ALT if ILS or Flight Plan is no longer active
    if (this.state.lateralMode === 'ILS' && !ilsStation) {
      this.state.lateralMode = 'HDG';
      this.state.aprPhase = 'OFF';
    }
    if (this.state.lateralMode === 'NAV' && !activeLeg) {
      this.state.hdgBugDeg = Math.round(wrap360(telemetry.headingDeg));
      this.state.lateralMode = 'HDG';
      this.state.aprPhase = 'OFF';
    }

    // Ensure coordinated turns while AP is flying
    inputs.autoYaw = true;

    const maxBank = ap.maxBankDeg;
    const gsMps = Math.max(20, Math.hypot(fdm.velocity.x, fdm.velocity.z));
    const groundTrackDeg =
      gsMps > 8 ? wrap360(Math.atan2(fdm.velocity.x, -fdm.velocity.z) * RAD_TO_DEG) : telemetry.headingDeg;
    const windDriftDeg = wrap180(groundTrackDeg - telemetry.headingDeg);

    let targetBankDeg = 0;
    let targetAltFt = this.state.altBugFt;
    let targetVsiFpm: number | null = null;
    let directTargetPitchDeg: number | null = null;
    let targetSpeedOverrideKt: number | null = null;
    this.state.cueText = '';

    const vertFma =
      this.state.verticalMode === 'VS'
        ? `V/S ${this.state.vsBugFpm >= 0 ? '+' : ''}${this.state.vsBugFpm}`
        : `ALT ${this.state.altBugFt}`;

    // =========================================================================
    // 1. LATERAL & VERTICAL NAVIGATION OUTER LOOP
    // =========================================================================
    if (this.state.lateralMode === 'OFF') {
      targetBankDeg = telemetry.rollDeg;
      this.state.fmaText = `AP · ${vertFma}${this.state.atEngaged ? ' · A/T' : ''}`;
    } else if (this.state.lateralMode === 'HDG') {
      const hdgErr = wrap180(this.state.hdgBugDeg - telemetry.headingDeg);
      targetBankDeg = clamp(hdgErr * 0.82, -maxBank, maxBank);
      this.state.fmaText = `AP · HDG ${String(this.state.hdgBugDeg).padStart(3, '0')}° · ${vertFma}`;
    } else if (this.state.lateralMode === 'NAV' && activeLeg) {
      const wp = activeLeg.waypoint;
      if (activeLeg.isFinalDestination && activeLeg.distM < 1800) {
        // Hold runway/current heading once overhead the destination airport instead of circling
        this.state.hdgBugDeg = Math.round(wrap360(telemetry.headingDeg));
        this.state.lateralMode = 'HDG';
        this.state.fmaText = `AP · HDG ${String(this.state.hdgBugDeg).padStart(3, '0')}° · ${vertFma}`;
        this.state.cueText = `Nad cílem ${wp.label}`;
      } else {
        // Track direct bearing + gentle cross-track intercept onto the flight-plan leg
        const legDx = wp.x - activeLeg.fromX;
        const legDz = wp.z - activeLeg.fromZ;
        const legLen = Math.hypot(legDx, legDz);
        let desiredTrack = activeLeg.bearingDeg;

        if (legLen > 1500 && activeLeg.distM > 2500) {
          const ux = legDx / legLen;
          const uz = legDz / legLen;
          // Right-hand normal in XZ plane (+X East, -Z North)
          const rx = -uz;
          const rz = ux;
          const xtkM = (fdm.position.x - activeLeg.fromX) * rx + (fdm.position.z - activeLeg.fromZ) * rz;
          const legCourseDeg = wrap360(Math.atan2(legDx, -legDz) * RAD_TO_DEG);
          // Blend toward the leg centerline when reasonably close; otherwise fly direct-to
          if (Math.abs(xtkM) < 6000) {
            const xtkCorr = clamp(-xtkM / 110, -28, 28);
            desiredTrack = wrap360(legCourseDeg + xtkCorr);
          }
        }

        const hdgErr = wrap180(desiredTrack - windDriftDeg * 0.9 - telemetry.headingDeg);
        targetBankDeg = clamp(hdgErr * 1.35, -maxBank, maxBank);
        const brgStr = String(Math.round(activeLeg.bearingDeg) % 360).padStart(3, '0');
        const distKm = (activeLeg.distM / 1000).toFixed(1);
        this.state.fmaText = `AP · NAV ${wp.label} ${brgStr}° · ${vertFma}`;
        this.state.cueText =
          activeLeg.isFinalDestination && ilsStation && activeLeg.distM < 22000
            ? `Cíl ${wp.label} (${distKm} km) · můžeš zapnout ILS`
            : `NAV → ${wp.label} (${distKm} km) [${activeLeg.index + 1}/${activeLeg.total}]`;
      }
    } else if (this.state.lateralMode === 'ILS' && ilsStation) {
      // Runway-aligned coordinates relative to touchdown point (TDZ)
      const rx = fdm.position.x - ilsStation.tdzX;
      const rz = fdm.position.z - ilsStation.tdzZ;
      // Positive distBeforeTdz = aircraft is on the approach side ahead of TDZ
      const distBeforeTdz = -(rx * ilsStation.dirX + rz * ilsStation.dirZ);
      // Positive lateralOffsetM = aircraft is to the RIGHT of centerline (when facing landing course)
      const lateralOffsetM = rx * ilsStation.rightX + rz * ilsStation.rightZ;
      const vLatMps = fdm.velocity.x * ilsStation.rightX + fdm.velocity.z * ilsStation.rightZ;

      const courseErrDeg = wrap180(groundTrackDeg - ilsStation.courseDeg);

      // Compute physical turn radius at current speed & max AP bank angle
      const bankRad = Math.max(12, maxBank) * DEG_TO_RAD;
      const turnRadiusM = clamp((gsMps * gsMps) / (G * Math.tan(bankRad)), 380, 3200);

      // Minimum distance before TDZ needed to cleanly complete the final turn onto the localizer
      const minFinalM = Math.max(4000, 3.1 * turnRadiusM);
      const safeFloorFt = Math.ceil((ilsStation.elevationM * M_TO_FT + 1700) / 100) * 100;
      const gsTan = Math.tan(ilsStation.glideslopeDeg * DEG_TO_RAD);
      const gsAltAtAcM = ilsStation.elevationM + 15 + Math.max(0, distBeforeTdz) * gsTan;
      const gsAltAtAcFt = gsAltAtAcM * M_TO_FT;

      // Determine / transition ILS approach phase
      const flareAglFt = this.spec.massKg > 5000 ? 52 : 28;
      if (telemetry.onGround && (this.state.aprPhase === 'GS' || this.state.aprPhase === 'FLARE' || this.state.aprPhase === 'ROLLOUT')) {
        this.state.aprPhase = 'ROLLOUT';
      } else if (
        (this.state.aprPhase === 'GS' || this.state.aprPhase === 'FLARE') &&
        telemetry.aglFt <= flareAglFt &&
        distBeforeTdz < 950 &&
        distBeforeTdz > -800
      ) {
        this.state.aprPhase = 'FLARE';
      } else if (this.state.aprPhase !== 'GS' && this.state.aprPhase !== 'FLARE' && this.state.aprPhase !== 'ROLLOUT') {
        const alreadyAligned = Math.abs(lateralOffsetM) < 420 && Math.abs(courseErrDeg) < 35;
        const neededDistForDirect = minFinalM + Math.abs(lateralOffsetM) * 0.85;

        if (this.state.aprPhase === 'OUTBOUND') {
          // Stay outbound until we have plenty of room to turn back and intercept final cleanly
          if (distBeforeTdz > Math.max(7500, 4.4 * turnRadiusM + Math.abs(lateralOffsetM) * 0.45)) {
            this.state.aprPhase = 'INTERCEPT';
          }
        } else if (!alreadyAligned && distBeforeTdz < neededDistForDirect) {
          // Too close or behind threshold to make the final turn -> fly outbound at cruise level first!
          this.state.aprPhase = 'OUTBOUND';
        } else if (
          Math.abs(lateralOffsetM) < Math.max(240, 0.045 * Math.max(1000, distBeforeTdz)) &&
          Math.abs(courseErrDeg) < 22 &&
          distBeforeTdz > 1200
        ) {
          this.state.aprPhase = 'LOC';
        } else {
          this.state.aprPhase = 'INTERCEPT';
        }
      }

      // Check Glideslope capture when aligned on Localizer
      if (this.state.aprPhase === 'LOC' && distBeforeTdz > 700 && distBeforeTdz < 29000) {
        const gsErrM = gsAltAtAcM - fdm.position.y;
        // Capture from below (within 40 m) or if slightly above GS (< 180 m) inside 12 NM
        if (gsErrM <= 42 && gsErrM >= -220) {
          this.state.aprPhase = 'GS';
        }
      }

      // Execute phase-specific lateral & vertical guidance
      if (this.state.aprPhase === 'OUTBOUND') {
        // Hold safe flight level and fly downwind away from runway with enough lateral spacing to turn back
        const side = lateralOffsetM >= 0 ? 1 : -1;
        const desiredLatM = side * Math.max(2200, 2.2 * turnRadiusM);
        const latDiff = desiredLatM - lateralOffsetM;
        const outboundCourse = wrap360(ilsStation.courseDeg + 180);
        // When facing outbound (opposite of course), +right is -ilsRight
        const corrDeg = clamp(-latDiff / 60, -28, 28);
        const desiredTrack = wrap360(outboundCourse + corrDeg);
        const hdgErr = wrap180(desiredTrack - windDriftDeg * 0.8 - telemetry.headingDeg);
        targetBankDeg = clamp(hdgErr * 1.35, -maxBank, maxBank);

        targetAltFt = Math.max(this.state.altBugFt, safeFloorFt);
        this.state.cueText = 'Odlet na bod zachycení ILS';
      } else if (this.state.aprPhase === 'INTERCEPT') {
        // Hold flight level (clamped below GS capture altitude if user is way too high) and turn to intercept ILS cleanly
        const aimInterceptDist = Math.max(minFinalM, distBeforeTdz - Math.abs(lateralOffsetM) * 0.9);
        const gsAtAimFt = (ilsStation.elevationM + 15 + aimInterceptDist * gsTan) * M_TO_FT;
        const maxCaptureAltFt = Math.max(safeFloorFt, Math.round((gsAtAimFt - 150) / 100) * 100);
        targetAltFt = Math.max(safeFloorFt, Math.min(this.state.altBugFt, maxCaptureAltFt));

        // Lead-turn lateral intercept: anticipate roll-out distance using lateral closure rate & turn radius
        const leadSec = clamp((turnRadiusM / gsMps) * 0.65, 3.0, 14.0);
        const predictedLatM = lateralOffsetM + vLatMps * leadSec;
        const captureBandM = Math.max(1150, 1.55 * turnRadiusM);
        // Max 42° intercept angle ensures smooth roll-in onto final without overshooting
        const interceptDeg = clamp(-predictedLatM / captureBandM, -1, 1) * 42;
        const desiredTrack = wrap360(ilsStation.courseDeg + interceptDeg);
        const hdgErr = wrap180(desiredTrack - windDriftDeg * 0.85 - telemetry.headingDeg);
        targetBankDeg = clamp(hdgErr * 1.4, -maxBank, maxBank);

        // Slow gently toward maneuvering/approach speed as we turn onto final
        targetSpeedOverrideKt = this.spec.speedsKt.approach * 1.24;
        this.state.cueText = this.state.hasAutothrottle
          ? `Průsečík ILS (${Math.round(distBeforeTdz / 1852)} NM)`
          : `ILS průsečík · drž ~${Math.round(this.spec.speedsKt.approach * 1.2)} kt`;
      } else if (this.state.aprPhase === 'LOC') {
        // Precise localizer centerline tracking while holding flight level awaiting glideslope
        const aimCaptureFt = Math.max(safeFloorFt, Math.round((gsAltAtAcFt - 100) / 100) * 100);
        targetAltFt = Math.min(this.state.altBugFt, Math.max(safeFloorFt, aimCaptureFt));

        const leadLat = lateralOffsetM + vLatMps * 4.5;
        const corrDeg = clamp(-leadLat / 18, -22, 22);
        const desiredTrack = wrap360(ilsStation.courseDeg + corrDeg);
        const hdgErr = wrap180(desiredTrack - windDriftDeg * 0.9 - telemetry.headingDeg);
        targetBankDeg = clamp(hdgErr * 1.45, -Math.min(18, maxBank), Math.min(18, maxBank));

        targetSpeedOverrideKt = this.spec.speedsKt.approach * 1.15;
        this.state.cueText = this.state.hasAutothrottle
          ? 'Osa zachycena · čekám na GS'
          : `Osa OK · zpomal na ~${Math.round(this.spec.speedsKt.approach * 1.1)} kt`;
      } else if (this.state.aprPhase === 'GS') {
        // Full ILS final: tight localizer + 3° glideslope tracking
        const leadLat = lateralOffsetM + vLatMps * 3.8;
        const corrDeg = clamp(-leadLat / Math.max(9, distBeforeTdz * 0.0025), -18, 18);
        const desiredTrack = wrap360(ilsStation.courseDeg + corrDeg);
        const hdgErr = wrap180(desiredTrack - windDriftDeg * 0.95 - telemetry.headingDeg);
        targetBankDeg = clamp(hdgErr * 1.5, -Math.min(16, maxBank), Math.min(16, maxBank));

        // Geometric 3° descent rate + altitude error correction
        const nominalDescentFpm = -gsMps * gsTan * MPS_TO_FPM;
        const gsErrFt = gsAltAtAcFt - telemetry.altitudeFt;
        targetVsiFpm = clamp(nominalDescentFpm + gsErrFt * 4.2, -ap.maxDescentFpm, 450);

        // Configure landing gear & flaps on final for autothrottle aircraft
        const appKt = this.spec.speedsKt.approach;
        if (this.state.hasAutothrottle) {
          targetSpeedOverrideKt = distBeforeTdz < 5500 ? appKt * 1.03 : appKt * 1.12;
          if (distBeforeTdz < 8000 && this.spec.retractableGear) inputs.gearDown = true;
          if (distBeforeTdz < 8000 && this.spec.speedBrakes?.hasArmedMode && inputs.speedBrakeMode === 'retracted') {
            inputs.speedBrakeMode = 'armed';
          }
          const maxNotch = this.spec.flapDetentsDeg.length - 1;
          if (maxNotch > 0 && telemetry.iasKt < this.spec.speedsKt.vfe * 0.95) {
            if (distBeforeTdz < 4800) inputs.flapNotch = maxNotch;
            else if (distBeforeTdz < 9000) inputs.flapNotch = Math.max(inputs.flapNotch, Math.ceil(maxNotch * 0.5));
          }
          this.state.cueText = `Finále ${(Math.max(0, distBeforeTdz) / 1852).toFixed(1)} NM · GS`;
        } else {
          // Helpful cue for manual-throttle GA/UL aircraft
          const gearCue = this.spec.retractableGear && !inputs.gearDown ? ' · VYSUŇ PODVOZEK!' : '';
          this.state.cueText = `Finále · drž ~${Math.round(appKt * 1.04)} kt${gearCue}`;
        }
      } else if (this.state.aprPhase === 'FLARE') {
        // Level wings, align nose with runway heading, gently arrest descent for smooth touchdown
        const rwyHdgErr = wrap180(ilsStation.courseDeg - telemetry.headingDeg);
        targetBankDeg = clamp(rwyHdgErr * 0.4, -4, 4);
        inputs.yaw = clamp(rwyHdgErr * 0.045, -0.5, 0.5);
        targetVsiFpm = -125;
        if (this.state.hasAutothrottle) {
          inputs.throttle = 0;
        }
        this.state.cueText = this.state.hasAutothrottle ? 'Podrovnání (FLARE)' : 'FLARE · stáhni plyn na volnoběh!';
      } else if (this.state.aprPhase === 'ROLLOUT') {
        // Maintain runway centerline during rollout and brake to stop on autothrottle aircraft
        const rwyHdgErr = wrap180(ilsStation.courseDeg - telemetry.headingDeg);
        const latCorr = clamp(-lateralOffsetM * 0.025, -0.45, 0.45);
        inputs.yaw = clamp(rwyHdgErr * 0.06 + latCorr, -0.8, 0.8);
        inputs.pitch = 0;
        inputs.roll = 0;
        if (this.state.hasAutothrottle) {
          inputs.throttle = 0;
          inputs.brakeLeft = 0.75;
          inputs.brakeRight = 0.75;
        }
        this.state.fmaText = `AP · ILS ROLLOUT`;
        this.state.cueText = 'Dojezd po dráze';
        if (telemetry.gsKt < 14) {
          inputs.brakeLeft = 0;
          inputs.brakeRight = 0;
          this.disengage();
        }
        return;
      }

      const phaseLabel =
        this.state.aprPhase === 'OUTBOUND'
          ? 'OUT'
          : this.state.aprPhase === 'INTERCEPT'
            ? 'INT'
            : this.state.aprPhase;
      this.state.fmaText = `AP · ILS ${ilsStation.icao} ${ilsStation.runwayIdent} [${phaseLabel}]`;
    }

    // =========================================================================
    // 2. VERTICAL OUTER LOOP (ALT HOLD -> VSI -> TARGET PITCH)
    // =========================================================================
    if (targetVsiFpm === null) {
      if (this.state.verticalMode === 'VS') {
        targetVsiFpm = this.state.vsBugFpm;
      } else {
        const altErrFt = targetAltFt - telemetry.altitudeFt;
        targetVsiFpm = clamp(altErrFt * 2.4, -ap.maxDescentFpm, ap.maxClimbFpm);
      }
    }

    // Airspeed stall protection: prevent AP from pitching nose up into a stall when throttle is too low
    const minSafeKt = this.spec.speedsKt.vs1 * (1 - fdm.flapNormalized * 0.14) * 1.16;
    if (telemetry.iasKt < minSafeKt && targetVsiFpm > -250) {
      const deficit = (minSafeKt - telemetry.iasKt) / Math.max(8, minSafeKt * 0.25);
      targetVsiFpm = Math.min(targetVsiFpm, -350 * clamp(deficit, 0, 1.5));
    }

    const vsiErrFpm = targetVsiFpm - telemetry.vsiFpm;
    this.pitchIntegral = clamp(this.pitchIntegral + vsiErrFpm * dt * 0.0022, -4.5, 6.5);
    const computedPitchDeg = clamp(
      1.8 + vsiErrFpm * 0.0085 + this.pitchIntegral,
      this.state.aprPhase === 'FLARE' ? 1.5 : -9.0,
      this.state.aprPhase === 'FLARE' ? 8.5 : 13.5,
    );
    const targetPitchDeg = directTargetPitchDeg ?? computedPitchDeg;

    // Smooth rate-limited bank & pitch targets so turns & level-offs feel like a real flight director
    const maxBankRateDegS = (this.state.hasAutothrottle ? 4.5 : 6.0) * (0.4 + 0.6 * this.engageBlend);
    const bankDelta = clamp(
      (targetBankDeg - this.smoothBankCmd) * Math.min(1, dt * 1.8),
      -maxBankRateDegS * dt,
      maxBankRateDegS * dt,
    );
    this.smoothBankCmd += bankDelta;

    const maxPitchRateDegS = (this.state.aprPhase === 'FLARE' ? 4.0 : 2.2) * (0.35 + 0.65 * this.engageBlend);
    const pitchDelta = clamp(
      (targetPitchDeg - this.smoothPitchCmd) * Math.min(1, dt * 2.1),
      -maxPitchRateDegS * dt,
      maxPitchRateDegS * dt,
    );
    this.smoothPitchCmd += pitchDelta;

    // =========================================================================
    // 3. INNER-LOOP ATTITUDE PD CONTROLLERS (SCALE-INVARIANT ACROSS ALL AIRCRAFT)
    // =========================================================================
    const rollRateDegS = -fdm.angularVelocity.z * RAD_TO_DEG;
    const pitchRateDegS = fdm.angularVelocity.x * RAD_TO_DEG;

    const bankErr = this.smoothBankCmd - telemetry.rollDeg;
    const pitchErr = this.smoothPitchCmd - telemetry.pitchDeg;

    const cmdRoll = clamp(bankErr * 0.025 - rollRateDegS * 0.022, -0.55, 0.55);
    const cmdPitch = clamp(pitchErr * 0.048 - pitchRateDegS * 0.032, -0.60, 0.70);

    if (this.state.lateralMode !== 'OFF') {
      inputs.roll = cmdRoll;
    } else {
      this.smoothBankCmd = telemetry.rollDeg;
    }
    inputs.pitch = cmdPitch;

    // Slowly offload steady-state pitch command to elevator trim for smooth handoff on AP disconnect
    if (this.state.aprPhase !== 'FLARE') {
      inputs.trim = clamp(inputs.trim + cmdPitch * dt * 0.16, -0.9, 0.9);
    }

    // =========================================================================
    // 4. OPTIONAL AUTOTHROTTLE (A/T) FOR JETS
    // =========================================================================
    if (this.state.hasAutothrottle && this.state.atEngaged && this.state.aprPhase !== 'FLARE') {
      const targetKt = targetSpeedOverrideKt ?? this.state.spdBugKt;
      this.stepAutothrottle(dt, telemetry, inputs, targetKt);
    }
  }
}
