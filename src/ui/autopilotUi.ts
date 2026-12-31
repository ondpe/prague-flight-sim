import type { AutopilotController } from '../nav/autopilot';
import { makeFloatingPanel } from './floatingPanel';
import type { ActiveNavLeg } from '../nav/flightPlan';
import type { AircraftTelemetry } from '../physics/fdm';
import type { IlsStation } from '../world/types';

export interface AutopilotUiCallbacks {
  getTelemetry: () => AircraftTelemetry;
  getThrottle?: () => number;
  getActiveIls: () => IlsStation | null;
  getActiveNavLeg: () => ActiveNavLeg | null;
  onSkipWaypoint?: () => void;
  onStateChanged?: () => void;
}

/**
 * Compact floating Autopilot control panel (desktop & touch-friendly).
 * Automatically adapts to each aircraft's onboard AP capabilities (HDG, ALT, NAV, ILS APR, A/T).
 */
export class AutopilotPanel {
  private readonly el: HTMLElement;
  private readonly ap: AutopilotController;
  private readonly cb: AutopilotUiCallbacks;

  private readonly btnMaster: HTMLButtonElement;
  private readonly btnHdg: HTMLButtonElement;
  private readonly valHdg: HTMLButtonElement;
  private readonly valAlt: HTMLButtonElement;
  private readonly btnNav: HTMLButtonElement;
  private readonly btnSkipWp: HTMLButtonElement;
  private readonly btnIls: HTMLButtonElement;
  private readonly atWrap: HTMLElement;
  private readonly btnAt: HTMLButtonElement;
  private readonly valSpd: HTMLButtonElement;
  private readonly btnConfirm: HTMLButtonElement;

  open = false;
  private lastKey = '';
  private pendingHdg: number | null = null;
  private pendingAlt: number | null = null;
  private pendingSpd: number | null = null;

  constructor(ap: AutopilotController, callbacks: AutopilotUiCallbacks) {
    this.ap = ap;
    this.cb = callbacks;

    document.getElementById('ap-panel')?.remove();
    this.el = document.createElement('div');
    this.el.id = 'ap-panel';
    this.el.className = 'ap-panel hidden';
    this.el.innerHTML = `
      <div class="ap-row">
        <button id="ap-master" class="bar-btn ap-btn" title="Zapnout / vypnout autopilota [Z]">AP</button>

        <div class="ap-group">
          <button id="ap-hdg-mode" class="bar-btn ap-btn" title="Režim udržování kurzu (klikem vypne HDG při zachování A/T)">HDG</button>
          <button id="ap-hdg-m10" class="bar-btn ap-step" title="Kurz −10°">−10</button>
          <button id="ap-hdg-m1" class="bar-btn ap-step" title="Kurz −1°">−1</button>
          <button id="ap-hdg-val" class="bar-btn ap-val" title="Klikem přednastavit aktuální kurz">240°</button>
          <button id="ap-hdg-p1" class="bar-btn ap-step" title="Kurz +1°">+1</button>
          <button id="ap-hdg-p10" class="bar-btn ap-step" title="Kurz +10°">+10</button>
        </div>

        <div class="ap-group">
          <button id="ap-alt-m5" class="bar-btn ap-step" title="Výška −500 ft">−500</button>
          <button id="ap-alt-m1" class="bar-btn ap-step" title="Výška −100 ft">−100</button>
          <button id="ap-alt-val" class="bar-btn ap-val" title="Klikem přednastavit aktuální výšku">3000</button>
          <button id="ap-alt-p1" class="bar-btn ap-step" title="Výška +100 ft">+100</button>
          <button id="ap-alt-p5" class="bar-btn ap-step" title="Výška +500 ft">+500</button>
        </div>

        <div class="ap-group">
          <button id="ap-nav-mode" class="bar-btn ap-btn" title="NAV: sleduje waypointy a cíl letového plánu">NAV</button>
          <button id="ap-wp-skip" class="bar-btn ap-step hidden" title="Přeskočit aktivní waypoint">⏭</button>
        </div>

        <button id="ap-ils-mode" class="bar-btn ap-btn" title="ILS APR: natočí na průsečík osy v hladině a přistane">ILS</button>

        <div id="ap-at-wrap" class="ap-group hidden">
          <button id="ap-at-btn" class="bar-btn ap-btn" title="Autothrottle (automatický plyn)">A/T</button>
          <button id="ap-spd-m10" class="bar-btn ap-step" title="Rychlost −10 kt">−</button>
          <button id="ap-spd-val" class="bar-btn ap-val" title="Cílová rychlost A/T">140</button>
          <button id="ap-spd-p10" class="bar-btn ap-step" title="Rychlost +10 kt">+</button>
        </div>

        <button id="ap-confirm" class="bar-btn ap-step ap-confirm-btn" disabled title="Potvrdit přednastavené hodnoty do AP">↵</button>
        <button id="ap-close" class="bar-btn icon-btn" title="Skrýt panel AP [Z]">✕</button>
      </div>
    `;
    document.body.appendChild(this.el);

    this.btnMaster = this.el.querySelector('#ap-master') as HTMLButtonElement;
    this.btnHdg = this.el.querySelector('#ap-hdg-mode') as HTMLButtonElement;
    this.valHdg = this.el.querySelector('#ap-hdg-val') as HTMLButtonElement;
    this.valAlt = this.el.querySelector('#ap-alt-val') as HTMLButtonElement;
    this.btnNav = this.el.querySelector('#ap-nav-mode') as HTMLButtonElement;
    this.btnSkipWp = this.el.querySelector('#ap-wp-skip') as HTMLButtonElement;
    this.btnIls = this.el.querySelector('#ap-ils-mode') as HTMLButtonElement;
    this.atWrap = this.el.querySelector('#ap-at-wrap') as HTMLElement;
    this.btnAt = this.el.querySelector('#ap-at-btn') as HTMLButtonElement;
    this.valSpd = this.el.querySelector('#ap-spd-val') as HTMLButtonElement;
    this.btnConfirm = this.el.querySelector('#ap-confirm') as HTMLButtonElement;

    this.bindUi();
    makeFloatingPanel({
      id: 'ap-panel',
      el: this.el,
      resizeMode: 'scale',
      minScale: 0.72,
      maxScale: 1.45,
    });
    this.sync();
  }

  clearPending(): void {
    this.pendingHdg = null;
    this.pendingAlt = null;
    this.pendingSpd = null;
    this.lastKey = '';
    this.sync();
  }

  /** Pre-stage heading, altitude, and/or speed from an accepted ATC clearance; pilot commits with ↵ */
  stageFromAtc(hdgDeg?: number, altFt?: number, spdKt?: number): void {
    if (hdgDeg !== undefined) {
      const wrapped = Math.round(((hdgDeg % 360) + 360) % 360);
      this.pendingHdg = wrapped === this.ap.state.hdgBugDeg ? null : wrapped;
    }
    if (altFt !== undefined) {
      const clamped = Math.max(500, Math.min(this.ap.state.maxAltFt, Math.round(altFt / 100) * 100));
      this.pendingAlt = clamped === this.ap.state.altBugFt ? null : clamped;
    }
    if (spdKt !== undefined && this.ap.state.hasAutothrottle) {
      const clampedSpd = Math.max(50, Math.min(420, Math.round(spdKt / 5) * 5));
      this.pendingSpd = clampedSpd === this.ap.state.spdBugKt ? null : clampedSpd;
    }
    this.lastKey = '';
    this.sync();
  }

  private hasPending(): boolean {
    return this.pendingHdg !== null || this.pendingAlt !== null || this.pendingSpd !== null;
  }

  setOpen(open: boolean): void {
    this.open = open && this.ap.state.available;
    this.el.classList.toggle('hidden', !this.open);
    if (this.open) this.sync();
  }

  toggleOpen(): boolean {
    if (!this.ap.state.available) return false;
    this.setOpen(!this.open);
    return this.open;
  }

  private bindUi(): void {
    const notify = () => {
      this.sync();
      this.cb.onStateChanged?.();
    };

    const stageHdg = (deg: number) => {
      const wrapped = Math.round(((deg % 360) + 360) % 360);
      this.pendingHdg = wrapped === this.ap.state.hdgBugDeg ? null : wrapped;
      this.sync();
    };

    const stageAlt = (ft: number) => {
      const clamped = Math.max(500, Math.min(this.ap.state.maxAltFt, Math.round(ft / 100) * 100));
      this.pendingAlt = clamped === this.ap.state.altBugFt ? null : clamped;
      this.sync();
    };

    const stageSpd = (kt: number) => {
      const clamped = Math.max(50, Math.min(420, Math.round(kt)));
      this.pendingSpd = clamped === this.ap.state.spdBugKt ? null : clamped;
      this.sync();
    };

    this.btnMaster.addEventListener('click', () => {
      this.btnMaster.blur();
      this.ap.toggle(this.cb.getTelemetry(), this.cb.getThrottle?.());
      notify();
    });

    this.btnHdg.addEventListener('click', () => {
      this.btnHdg.blur();
      if (this.ap.state.engaged && this.ap.state.lateralMode === 'HDG') {
        this.ap.setLateralMode('OFF', this.cb.getTelemetry(), this.cb.getActiveIls(), this.cb.getActiveNavLeg());
      } else {
        this.ap.setLateralMode(
          'HDG',
          this.cb.getTelemetry(),
          this.cb.getActiveIls(),
          this.cb.getActiveNavLeg(),
          this.cb.getThrottle?.(),
        );
      }
      notify();
    });

    (this.el.querySelector('#ap-hdg-m10') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageHdg((this.pendingHdg ?? this.ap.state.hdgBugDeg) - 10);
    });
    (this.el.querySelector('#ap-hdg-m1') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageHdg((this.pendingHdg ?? this.ap.state.hdgBugDeg) - 1);
    });
    (this.el.querySelector('#ap-hdg-p1') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageHdg((this.pendingHdg ?? this.ap.state.hdgBugDeg) + 1);
    });
    (this.el.querySelector('#ap-hdg-p10') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageHdg((this.pendingHdg ?? this.ap.state.hdgBugDeg) + 10);
    });
    this.valHdg.addEventListener('click', () => {
      this.valHdg.blur();
      stageHdg(this.cb.getTelemetry().headingDeg);
    });

    (this.el.querySelector('#ap-alt-m5') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageAlt((this.pendingAlt ?? this.ap.state.altBugFt) - 500);
    });
    (this.el.querySelector('#ap-alt-m1') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageAlt((this.pendingAlt ?? this.ap.state.altBugFt) - 100);
    });
    (this.el.querySelector('#ap-alt-p1') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageAlt((this.pendingAlt ?? this.ap.state.altBugFt) + 100);
    });
    (this.el.querySelector('#ap-alt-p5') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageAlt((this.pendingAlt ?? this.ap.state.altBugFt) + 500);
    });
    this.valAlt.addEventListener('click', () => {
      this.valAlt.blur();
      stageAlt(this.cb.getTelemetry().altitudeFt);
    });

    this.btnNav.addEventListener('click', () => {
      this.btnNav.blur();
      const leg = this.cb.getActiveNavLeg();
      if (this.ap.state.engaged && this.ap.state.lateralMode === 'NAV') {
        this.ap.setLateralMode('OFF', this.cb.getTelemetry(), this.cb.getActiveIls(), leg);
      } else if (leg) {
        this.ap.setLateralMode('NAV', this.cb.getTelemetry(), this.cb.getActiveIls(), leg, this.cb.getThrottle?.());
      }
      notify();
    });

    this.btnSkipWp.addEventListener('click', () => {
      this.btnSkipWp.blur();
      this.cb.onSkipWaypoint?.();
      notify();
    });

    this.btnIls.addEventListener('click', () => {
      this.btnIls.blur();
      const ils = this.cb.getActiveIls();
      if (this.ap.state.engaged && this.ap.state.lateralMode === 'ILS') {
        this.ap.setLateralMode('OFF', this.cb.getTelemetry(), ils, this.cb.getActiveNavLeg());
      } else if (ils) {
        this.ap.setLateralMode('ILS', this.cb.getTelemetry(), ils, this.cb.getActiveNavLeg(), this.cb.getThrottle?.());
      }
      notify();
    });

    this.btnAt.addEventListener('click', () => {
      this.btnAt.blur();
      if (this.pendingSpd !== null) {
        this.ap.setSpeedBug(this.pendingSpd);
        this.pendingSpd = null;
      }
      this.ap.toggleAutothrottle(this.cb.getTelemetry(), this.cb.getThrottle?.());
      notify();
    });
    (this.el.querySelector('#ap-spd-m10') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageSpd((this.pendingSpd ?? this.ap.state.spdBugKt) - 10);
    });
    (this.el.querySelector('#ap-spd-p10') as HTMLButtonElement).addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      stageSpd((this.pendingSpd ?? this.ap.state.spdBugKt) + 10);
    });
    this.valSpd.addEventListener('click', () => {
      this.valSpd.blur();
      stageSpd(this.cb.getTelemetry().iasKt);
    });

    this.btnConfirm.addEventListener('click', () => {
      this.btnConfirm.blur();
      if (!this.hasPending()) return;
      if (this.pendingHdg !== null) {
        this.ap.setHeadingBug(this.pendingHdg);
        this.pendingHdg = null;
      }
      if (this.pendingAlt !== null) {
        this.ap.setAltitudeBug(this.pendingAlt);
        this.pendingAlt = null;
      }
      if (this.pendingSpd !== null) {
        this.ap.setSpeedBug(this.pendingSpd);
        this.pendingSpd = null;
      }
      notify();
    });

    (this.el.querySelector('#ap-close') as HTMLButtonElement).addEventListener('click', () => {
      this.setOpen(false);
    });
  }

  sync(): void {
    const s = this.ap.state;
    const ils = this.cb.getActiveIls();
    const leg = this.cb.getActiveNavLeg();
    const key = `${s.available}_${s.engaged}_${s.lateralMode}_${s.aprPhase}_${s.hdgBugDeg}_${s.altBugFt}_${s.hasAutothrottle}_${s.atEngaged}_${s.spdBugKt}_${this.pendingHdg ?? ''}_${this.pendingAlt ?? ''}_${this.pendingSpd ?? ''}_${ils?.id ?? ''}_${leg?.waypoint.id ?? ''}_${s.cueText}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    if (!s.available && this.open) {
      this.setOpen(false);
      return;
    }

    const dispHdg = this.pendingHdg ?? s.hdgBugDeg;
    const dispAlt = this.pendingAlt ?? s.altBugFt;
    const dispSpd = this.pendingSpd ?? s.spdBugKt;
    const pending = this.hasPending();

    this.btnMaster.classList.toggle('active', s.engaged);
    this.btnHdg.classList.toggle('active', s.engaged && s.lateralMode === 'HDG');
    this.valHdg.textContent = `${String(dispHdg).padStart(3, '0')}°`;
    this.valHdg.classList.toggle('pending', this.pendingHdg !== null);
    this.valAlt.textContent = `${dispAlt}`;
    this.valAlt.classList.toggle('pending', this.pendingAlt !== null);

    this.btnNav.disabled = !leg;
    this.btnNav.classList.toggle('active', s.engaged && s.lateralMode === 'NAV');
    this.btnNav.title = leg
      ? `NAV: letět na ${leg.waypoint.label} (${(leg.distM / 1000).toFixed(1)} km)`
      : 'Nejdřív vyber cíl nebo přidej waypoint v mapě [N]';

    const canSkip = leg !== null && (leg.index < leg.total - 1 || !leg.isFinalDestination);
    this.btnSkipWp.classList.toggle('hidden', !canSkip);

    this.btnIls.disabled = !ils || !s.hasIls;
    this.btnIls.classList.toggle('active', s.engaged && s.lateralMode === 'ILS');
    this.btnIls.title = ils
      ? `ILS ${ils.icao} ${ils.runwayIdent} (${ils.freqMhz.toFixed(2)} MHz) — zachytit osu a přistát`
      : 'Nejdřív naladit ILS v horní liště nebo mapě';

    this.atWrap.classList.toggle('hidden', !s.hasAutothrottle);
    this.btnAt.classList.toggle('active', s.atEngaged);
    this.valSpd.textContent = `${dispSpd}`;
    this.valSpd.classList.toggle('pending', this.pendingSpd !== null);

    this.btnConfirm.disabled = !pending;
    this.btnConfirm.classList.toggle('pending', pending);
  }
}
