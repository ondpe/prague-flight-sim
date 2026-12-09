import type { AircraftSpec } from '../aircraft/types';
import type { AircraftTelemetry, ControlInputs } from '../physics/fdm';

const ALT_CALLOUTS_FT = [500, 400, 300, 200, 100, 50, 40, 30, 20, 10] as const;

/**
 * Cockpit voice & visual callout system:
 * - Takeoff roll: "V1" (at ~88% Vr for jets/fast aircraft) and "Rotate" (at Vr)
 * - Landing approach: Radio altimeter height callouts (500..10 ft AGL) + "Retard" at 20 ft if throttle > idle
 */
export class CockpitCallouts {
  private readonly pillEl: HTMLElement;
  private hideTimer: number | null = null;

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
    this.pillEl = document.createElement('div');
    this.pillEl.id = 'callout-pill';
    this.pillEl.className = 'callout-pill hidden';
    document.body.appendChild(this.pillEl);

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
    this.pillEl.classList.add('hidden');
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
          this.trigger('V1', 'V one', audioEnabled, false);
        }
        if (!this.rotateCalled && t.iasKt >= vr) {
          this.rotateCalled = true;
          this.trigger('ROTATE', 'Rotate', audioEnabled, false);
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
      this.trigger('POSITIVE CLIMB', 'Positive climb', audioEnabled, false);
    }

    // 3. Airborne: arm landing callouts once climbing past 220 ft AGL
    if (aglFt > 220) {
      this.wasAirborneHigh = true;
    }
    if (aglFt > 650) {
      this.calledHeights.clear();
    }

    // 3. Landing radio-altimeter callouts on descent
    if (this.wasAirborneHigh && t.vsiFpm < -60 && aglFt <= 540) {
      for (const h of ALT_CALLOUTS_FT) {
        if (this.lastAglFt > h && aglFt <= h && !this.calledHeights.has(h)) {
          this.calledHeights.add(h);
          const spoken =
            h >= 100
              ? `${h / 100} hundred`
              : String(h);
          this.trigger(`${h}`, spoken, audioEnabled, false);
          break;
        }
      }

      // Airbus-style "Retard" callout at <= 22 ft AGL when thrust levers are still above idle
      if (aglFt <= 22 && inputs.throttle > 0.08 && this.retardCooldownSec <= 0) {
        this.retardCooldownSec = 1.65;
        this.trigger('RETARD', 'Retard', audioEnabled, true);
      }
    }

    this.lastAglFt = aglFt;
  }

  private trigger(label: string, speechText: string, audioEnabled: boolean, warn: boolean): void {
    this.pillEl.textContent = label;
    this.pillEl.classList.toggle('warn', warn);
    this.pillEl.classList.remove('hidden');
    if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      this.pillEl.classList.add('hidden');
    }, 1500);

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
