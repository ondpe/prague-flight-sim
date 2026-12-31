import type { AircraftSpec } from '../aircraft/types';
import type { AircraftTelemetry, ControlInputs } from '../physics/fdm';

const ALT_CALLOUTS_FT = [500, 400, 300, 200, 100, 50, 40, 30, 20, 10] as const;

function hasGlassCockpit(spec: AircraftSpec): boolean {
  return spec.id === 'airbusA320' || spec.id === 'airbusA220' || Boolean(spec.autopilot) || spec.id === 'sharkUl';
}

/**
 * Audio-only cockpit voice callout system:
 * - Takeoff roll: "V1", "Rotate", "Positive climb"
 * - Landing approach (glass-cockpit aircraft only): Radio altimeter height callouts (500..10 ft AGL)
 *   + "Retard" at 20 ft if thrust levers are still above idle
 */
export class CockpitCallouts {
  private v1Called = false;
  private rotateCalled = false;
  private positiveClimbCalled = false;
  private wasOnGroundForTakeoff = true;
  private wasAirborneHigh = false;
  private lastAglFt = 0;
  private calledHeights = new Set<number>();
  private retardCooldownSec = 0;
  private preferredVoice: SpeechSynthesisVoice | null = null;

  constructor() {
    document.getElementById('callout-pill')?.remove();

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const pickVoice = () => {
        const voices = window.speechSynthesis.getVoices();
        this.preferredVoice =
          voices.find((v) => /^en[-_](US|GB)/i.test(v.lang) && /male|david|daniel|google us english/i.test(v.name)) ??
          voices.find((v) => /^en/i.test(v.lang)) ??
          null;
      };
      pickVoice();
      window.speechSynthesis.addEventListener?.('voiceschanged', pickVoice);
    }
  }

  reset(initialAglFt = 0): void {
    this.v1Called = false;
    this.rotateCalled = false;
    this.positiveClimbCalled = initialAglFt > 50;
    this.wasOnGroundForTakeoff = initialAglFt <= 50;
    this.wasAirborneHigh = initialAglFt > 180;
    this.lastAglFt = initialAglFt;
    this.calledHeights.clear();
    this.retardCooldownSec = 0;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  update(
    dt: number,
    spec: AircraftSpec,
    t: AircraftTelemetry,
    inputs: ControlInputs,
    audioEnabled: boolean,
    paused: boolean,
    crashed = false,
  ): void {
    if (paused || crashed) return;

    if (this.retardCooldownSec > 0) {
      this.retardCooldownSec = Math.max(0, this.retardCooldownSec - dt);
    }

    const aglFt = t.aglFt;

    // 1. Takeoff roll callouts: V1 & Rotate
    if (t.onGround) {
      this.wasOnGroundForTakeoff = true;
      this.positiveClimbCalled = false;
      if (inputs.throttle > 0.55 && t.iasKt > 20) {
        const vr = Math.round(spec.speedsKt.vs1 * 1.18);
        const v1 = Math.round(vr * 0.90);
        if (!this.v1Called && t.iasKt >= v1) {
          this.v1Called = true;
          this.speak('V one', audioEnabled);
        }
        if (!this.rotateCalled && t.iasKt >= vr) {
          this.rotateCalled = true;
          this.speak('Rotate', audioEnabled);
        }
      } else if (t.iasKt < 15) {
        // Ready for next takeoff once slowed down
        this.v1Called = false;
        this.rotateCalled = false;
      }

      // Reset landing callouts after touchdown
      if (this.wasAirborneHigh && t.iasKt < 45) {
        this.wasAirborneHigh = false;
        this.calledHeights.clear();
      }
      this.lastAglFt = aglFt;
      return;
    }

    // 2. Liftoff: "Positive climb" once safely climbing after takeoff
    if (this.wasOnGroundForTakeoff && !this.positiveClimbCalled && aglFt >= 35 && t.vsiFpm > 250) {
      this.positiveClimbCalled = true;
      this.wasOnGroundForTakeoff = false;
      this.speak('Positive climb', audioEnabled);
    }

    // 3. Airborne: arm landing callouts once climbing past 220 ft AGL
    if (aglFt > 220) {
      this.wasAirborneHigh = true;
    }
    if (aglFt > 650) {
      this.calledHeights.clear();
    }

    // 4. Landing radio-altimeter callouts on descent (glass-cockpit aircraft only, audio only)
    if (hasGlassCockpit(spec) && this.wasAirborneHigh && t.vsiFpm < -60 && aglFt <= 540) {
      for (const h of ALT_CALLOUTS_FT) {
        if (this.lastAglFt > h && aglFt <= h && !this.calledHeights.has(h)) {
          this.calledHeights.add(h);
          const spoken = h >= 100 ? `${h / 100} hundred` : String(h);
          this.speak(spoken, audioEnabled);
          break;
        }
      }

      // Airbus-style "Retard" callout at <= 22 ft AGL when thrust levers are still above idle
      if (aglFt <= 22 && inputs.throttle > 0.08 && this.retardCooldownSec <= 0) {
        this.retardCooldownSec = 1.65;
        this.speak('Retard', audioEnabled);
      }
    }

    this.lastAglFt = aglFt;
  }

  private speak(speechText: string, audioEnabled: boolean): void {
    if (!audioEnabled) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const utter = new SpeechSynthesisUtterance(speechText);
      utter.lang = 'en-US';
      utter.rate = 1.18;
      utter.pitch = 0.92;
      utter.volume = 0.85;
      if (this.preferredVoice) utter.voice = this.preferredVoice;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    } catch {
      // Speech synthesis blocked or unavailable
    }
  }
}
