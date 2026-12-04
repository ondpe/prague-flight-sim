import type { FlightControls } from './controls';

const RAD_TO_DEG = 180 / Math.PI;

export function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const smallTouch = (navigator.maxTouchPoints ?? 0) > 0 && Math.min(window.innerWidth, window.innerHeight) <= 1024;
  return coarse || smallTouch;
}

const ICO_PAUSE = `<svg class="ui-ico" viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
const ICO_PLAY = `<svg class="ui-ico" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
const ICO_CALIB = `<svg class="ui-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>`;
const ICO_BRAKE = `<svg class="ui-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/></svg>`;
const ICO_ROTATE = `<svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/><path d="M21 12a9 9 0 0 1-9 9"/></svg>`;

export interface MobileControllerCallbacks {
  onEnableAudio?: () => void;
  onModeChange?: (enabled: boolean) => void;
  onPauseToggle?: () => void;
}

/**
 * Landscape Mobile PWA Cockpit & Gyroscope Controller:
 * - Reads `DeviceMotionEvent.accelerationIncludingGravity` mapped into landscape screen coordinates
 *   (gimbal-lock free at all holding angles, auto-detects iOS vs Android gravity sign).
 * - Left thumb zone: pause toggle + vertical throttle slider + elevator trim.
 * - Right thumb zone: gyro calibrate, flaps +/-, retractable gear, parking brake, hold-to-brake.
 * - Handles iOS sensor permission, Wake Lock API, fullscreen/orientation lock, and portrait warning.
 */
export class MobileFlightController {
  private readonly controls: FlightControls;
  private readonly callbacks: MobileControllerCallbacks;

  private readonly rootEl: HTMLElement;
  private readonly startOverlay: HTMLElement;
  private readonly rotateOverlay: HTMLElement;

  private readonly barHandle: HTMLElement;
  private readonly btnPause: HTMLButtonElement;
  private readonly throttleTrack: HTMLElement;
  private readonly throttleFill: HTMLElement;
  private readonly throttleKnob: HTMLElement;
  private readonly throttleVal: HTMLElement;
  private readonly btnCalib: HTMLButtonElement;
  private readonly btnFlapUp: HTMLButtonElement;
  private readonly btnFlapDn: HTMLButtonElement;
  private readonly flapVal: HTMLElement;
  private readonly btnGear: HTMLButtonElement;
  private readonly btnSpeedBrake: HTMLButtonElement;
  private readonly btnPark: HTMLButtonElement;
  private readonly btnBrake: HTMLButtonElement;
  private readonly startStatusEl: HTMLElement;

  enabled = false;
  private paused = false;
  private topBarOpen = false;
  private topBarHideTimer: number | null = null;
  private gyroListening = false;
  private gyroHasSignal = false;
  private needsAutoCalibrate = true;

  // Low-pass filtered screen-space gravity unit vector
  private gx = 0;
  private gy = -1;
  private gz = 0;
  private gravitySign = 1; // auto-calibrated so normal upright hold has gy < 0
  private neutralPitchDeg = 38;
  private neutralRollDeg = 0;
  private rawPitchDeg = 38;
  private rawRollDeg = 0;

  private throttlePointerId: number | null = null;
  private brakePointerId: number | null = null;
  private wakeLock: { release: () => Promise<void> } | null = null;
  private lastUiSync = '';

  constructor(controls: FlightControls, callbacks: MobileControllerCallbacks = {}) {
    this.controls = controls;
    this.callbacks = callbacks;

    document.getElementById('mobile-cockpit')?.remove();
    document.getElementById('mobile-start-overlay')?.remove();
    document.getElementById('rotate-overlay')?.remove();

    this.rootEl = document.createElement('div');
    this.rootEl.id = 'mobile-cockpit';
    this.rootEl.className = 'mobile-cockpit hidden';
    this.rootEl.innerHTML = `
      <button id="mobile-bar-handle" class="mobile-bar-handle" type="button" aria-label="Otevřít horní lištu" title="Otevřít menu">
        <span class="mobile-bar-pill"></span>
      </button>

      <div class="mob-side mob-left">
        <button id="mob-pause" class="mob-btn mob-pause" title="Pauza / Pokračovat">${ICO_PAUSE}</button>
        <div id="mob-thr-track" class="mob-thr-track" title="Tah motoru">
          <div id="mob-thr-fill" class="mob-thr-fill"></div>
          <div id="mob-thr-knob" class="mob-thr-knob"></div>
          <span id="mob-thr-val" class="mob-thr-val">0%</span>
        </div>
        <div class="mob-trim-row">
          <button id="mob-trim-up" class="mob-btn mob-mini" title="Trim nahoru">▲</button>
          <button id="mob-trim-dn" class="mob-btn mob-mini" title="Trim dolů">▼</button>
        </div>
      </div>

      <div class="mob-side mob-right">
        <button id="mob-calib" class="mob-btn mob-calib" title="Kalibrovat neutrál gyroskopu">${ICO_CALIB}</button>
        <div class="mob-flap-box">
          <button id="mob-flap-dn" class="mob-btn mob-mini" title="Klapky −">−</button>
          <span id="mob-flap-val" class="mob-flap-val">0°</span>
          <button id="mob-flap-up" class="mob-btn mob-mini" title="Klapky +">+</button>
        </div>
        <button id="mob-gear" class="mob-btn mob-gear hidden" title="Podvozek">◎ DN</button>
        <button id="mob-spdb" class="mob-btn mob-spdb hidden" title="Speed brakes / spoilery (RET / ARM / EXT)">⇕ RET</button>
        <button id="mob-park" class="mob-btn mob-park" title="Parkovací brzda">🅿</button>
        <button id="mob-brake" class="mob-btn mob-brake" title="Podržet pro brzdění">${ICO_BRAKE}<span>BRZDA</span></button>
      </div>
    `;
    document.body.appendChild(this.rootEl);

    this.startOverlay = document.createElement('div');
    this.startOverlay.id = 'mobile-start-overlay';
    this.startOverlay.className = 'mobile-start-overlay hidden';
    this.startOverlay.innerHTML = `
      <div class="mobile-start-card">
        <div class="mobile-start-title">Mobilní kokpit (Gyroskop)</div>
        <div class="mobile-start-sub">
          Nakláněj telefon v <b>landscape</b> režimu pro řízení.<br/>
          Vlevo plyn & pauza, vpravo klapky a brzdy • Menu u horní hrany.
        </div>
        <div class="mobile-start-actions">
          <button id="mob-start-go" class="bar-btn mob-go-btn">✈ Letět (aktivovat gyroskop)</button>
          <button id="mob-start-skip" class="bar-btn">Pokračovat bez gyroskopu</button>
        </div>
        <div id="mob-start-status" class="wx-sub"></div>
      </div>
    `;
    document.body.appendChild(this.startOverlay);

    this.rotateOverlay = document.createElement('div');
    this.rotateOverlay.id = 'rotate-overlay';
    this.rotateOverlay.className = 'rotate-overlay';
    this.rotateOverlay.innerHTML = `
      <div class="rotate-card">
        ${ICO_ROTATE}
        <strong>Otoč telefon na šířku</strong>
        <span>Simulátor je navržen pro ovládání v landscape režimu</span>
      </div>
    `;
    document.body.appendChild(this.rotateOverlay);

    this.barHandle = this.rootEl.querySelector('#mobile-bar-handle') as HTMLElement;
    this.btnPause = this.rootEl.querySelector('#mob-pause') as HTMLButtonElement;
    this.throttleTrack = this.rootEl.querySelector('#mob-thr-track') as HTMLElement;
    this.throttleFill = this.rootEl.querySelector('#mob-thr-fill') as HTMLElement;
    this.throttleKnob = this.rootEl.querySelector('#mob-thr-knob') as HTMLElement;
    this.throttleVal = this.rootEl.querySelector('#mob-thr-val') as HTMLElement;
    this.btnCalib = this.rootEl.querySelector('#mob-calib') as HTMLButtonElement;
    this.btnFlapUp = this.rootEl.querySelector('#mob-flap-up') as HTMLButtonElement;
    this.btnFlapDn = this.rootEl.querySelector('#mob-flap-dn') as HTMLButtonElement;
    this.flapVal = this.rootEl.querySelector('#mob-flap-val') as HTMLElement;
    this.btnGear = this.rootEl.querySelector('#mob-gear') as HTMLButtonElement;
    this.btnSpeedBrake = this.rootEl.querySelector('#mob-spdb') as HTMLButtonElement;
    this.btnPark = this.rootEl.querySelector('#mob-park') as HTMLButtonElement;
    this.btnBrake = this.rootEl.querySelector('#mob-brake') as HTMLButtonElement;
    this.startStatusEl = this.startOverlay.querySelector('#mob-start-status') as HTMLElement;

    this.bindTouchControls();
    this.bindTopBarAutoHide();
    this.bindLifecycle();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.btnPause.classList.toggle('warn', paused);
    this.btnPause.innerHTML = paused ? ICO_PLAY : ICO_PAUSE;
  }

  setTopBarOpen(open: boolean): void {
    this.topBarOpen = open && this.enabled;
    document.body.classList.toggle('mobile-bar-open', this.topBarOpen);
    this.clearTopBarTimer();
    if (this.topBarOpen) {
      this.scheduleTopBarAutoHide();
    }
  }

  private clearTopBarTimer(): void {
    if (this.topBarHideTimer !== null) {
      window.clearTimeout(this.topBarHideTimer);
      this.topBarHideTimer = null;
    }
  }

  private scheduleTopBarAutoHide(): void {
    this.clearTopBarTimer();
    this.topBarHideTimer = window.setTimeout(() => {
      if (!this.enabled || !this.topBarOpen) return;
      const active = document.activeElement;
      const topBar = document.getElementById('top-bar');
      // Don't auto-close while a native <select> picker in top-bar is actively focused
      if (active && topBar?.contains(active) && active.tagName === 'SELECT') {
        this.scheduleTopBarAutoHide();
        return;
      }
      this.setTopBarOpen(false);
    }, 6000);
  }

  private bindTopBarAutoHide(): void {
    const topBar = document.getElementById('top-bar');

    // Open bar by tapping the top-edge handle
    this.barHandle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.setTopBarOpen(true);
    });

    // Also open bar if user taps anywhere along the top 42px edge of the viewport,
    // or close it if user taps outside #top-bar while open.
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.enabled) return;
        const target = e.target as Node | null;
        if (topBar && target && topBar.contains(target)) {
          this.scheduleTopBarAutoHide();
          return;
        }
        if (this.topBarOpen) {
          this.setTopBarOpen(false);
          return;
        }
        // Tapping near top edge of the screen outside side controls opens the top bar
        const viewport = document.getElementById('viewport');
        if (e.clientY <= 44 && viewport && target && (target === viewport || viewport.contains(target))) {
          this.setTopBarOpen(true);
        }
      },
      { passive: true },
    );

    // Keep auto-hide timer fresh during interaction; auto-close shortly after button click/select change
    if (topBar) {
      topBar.addEventListener('change', () => {
        if (this.enabled && this.topBarOpen) {
          this.clearTopBarTimer();
          this.topBarHideTimer = window.setTimeout(() => this.setTopBarOpen(false), 350);
        }
      });
      topBar.addEventListener('click', (e) => {
        if (!this.enabled || !this.topBarOpen) return;
        const btn = (e.target as HTMLElement | null)?.closest('button');
        if (btn && (btn.id === 'btn-nav' || btn.id === 'btn-ap' || btn.id === 'btn-weather' || btn.id === 'btn-reset')) {
          this.clearTopBarTimer();
          this.topBarHideTimer = window.setTimeout(() => this.setTopBarOpen(false), 120);
        } else {
          this.scheduleTopBarAutoHide();
        }
      });
    }
  }

  setEnabled(on: boolean, showPromptIfNeeded = true): void {
    this.enabled = on;
    this.controls.mobileActive = on;
    document.body.classList.toggle('mobile-mode', on);
    this.rootEl.classList.toggle('hidden', !on);
    this.setTopBarOpen(false);

    if (on) {
      this.controls.state.autoYaw = true;
      if (showPromptIfNeeded && !this.gyroListening) {
        this.startOverlay.classList.remove('hidden');
      }
      this.syncUi(0, 1);
    } else {
      this.startOverlay.classList.add('hidden');
      this.controls.gyroActive = false;
      this.controls.touchBrake = false;
      this.controls.touchTrimDir = 0;
      this.releaseWakeLock();
    }
    this.callbacks.onModeChange?.(on);
  }

  toggle(): boolean {
    this.setEnabled(!this.enabled, true);
    return this.enabled;
  }

  calibrate(): void {
    if (!this.gyroHasSignal) {
      this.needsAutoCalibrate = true;
      return;
    }
    this.neutralPitchDeg = this.rawPitchDeg;
    this.neutralRollDeg = this.rawRollDeg;
    this.btnCalib.classList.add('active');
    setTimeout(() => this.btnCalib.classList.remove('active'), 350);
  }

  private async activateGyroAndSession(): Promise<void> {
    this.startStatusEl.textContent = 'Aktivuji senzory…';

    // Request iOS 13+ DeviceMotion permission inside direct user gesture
    const dmAny = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
    if (typeof dmAny !== 'undefined' && typeof dmAny.requestPermission === 'function') {
      try {
        const res = await dmAny.requestPermission();
        if (res !== 'granted') {
          this.startStatusEl.textContent = 'Přístup k senzorům zamítnut (povol v Nastavení Safari).';
          return;
        }
      } catch (err) {
        this.startStatusEl.textContent = `Nelze povolit senzory (${String(err).slice(0, 32)})`;
        return;
      }
    }

    this.startGyroListener();
    this.needsAutoCalibrate = true;
    this.controls.gyroActive = true;
    this.controls.state.autoYaw = true;
    this.startOverlay.classList.add('hidden');

    // Unlock audio, Wake Lock & landscape orientation lock (best-effort)
    this.callbacks.onEnableAudio?.();
    void this.requestWakeLock();
    try {
      const orient = screen.orientation as unknown as { lock?: (mode: string) => Promise<void> };
      await orient?.lock?.('landscape');
    } catch {
      // iOS Safari & desktop browsers reject orientation.lock — handled by CSS portrait overlay
    }
  }

  private startGyroListener(): void {
    if (this.gyroListening) return;
    this.gyroListening = true;
    window.addEventListener('devicemotion', this.onDeviceMotion, { passive: true });
  }

  private readonly onDeviceMotion = (e: DeviceMotionEvent): void => {
    if (!this.enabled || !this.controls.gyroActive) return;
    const acc = e.accelerationIncludingGravity;
    if (!acc || acc.x === null || acc.y === null || acc.z === null) return;

    const ax = acc.x;
    const ay = acc.y;
    const az = acc.z;
    const mag = Math.hypot(ax, ay, az);
    if (mag < 2) return;

    // Determine landscape screen orientation angle (90 = Dynamic Island / top on LEFT, 270 = top on RIGHT)
    const rawAngle =
      typeof screen.orientation?.angle === 'number'
        ? screen.orientation.angle
        : ((window as unknown as { orientation?: number }).orientation ?? 90);
    const angle = ((rawAngle % 360) + 360) % 360;

    // Map device accelerometer axes to landscape screen coordinates (sx=right, sy=up, sz=out toward eyes):
    // Portrait device axes: +X = right edge, +Y = top edge (Dynamic Island), +Z = out of screen.
    // Rotating phone 90° CCW (angle=90, top on LEFT): +X points UP (+sy), +Y points LEFT (-sx).
    // Rotating phone 90° CW  (angle=270, top on RIGHT): +X points DOWN (-sy), +Y points RIGHT (+sx).
    let sx: number;
    let sy: number;
    let sz: number;
    if (angle === 270) {
      sx = ay;
      sy = -ax;
      sz = az;
    } else if (angle === 0) {
      sx = ax;
      sy = ay;
      sz = az;
    } else if (angle === 180) {
      sx = -ax;
      sy = -ay;
      sz = az;
    } else {
      // Standard landscape (angle === 90, top edge on the LEFT)
      sx = -ay;
      sy = ax;
      sz = az;
    }

    // Auto-detect iOS vs Android gravity sign on first calibration:
    // We normalize the vector so it ALWAYS points DOWN toward Earth (sy < 0 when held upright).
    // On iOS CoreMotion, accelerationIncludingGravity already points DOWN -> sy < 0 -> gravitySign = +1.
    // On Android W3C, it points UP (reaction force) -> sy > 0 -> gravitySign = -1.
    if (this.needsAutoCalibrate && Math.abs(sy) > 1.5) {
      this.gravitySign = sy > 0 ? -1 : 1;
    }

    const inv = this.gravitySign / mag;
    const nx = sx * inv;
    const ny = sy * inv;
    const nz = sz * inv;

    // Smooth low-pass filter to remove hand tremor while preserving crisp control feel
    const alpha = this.gyroHasSignal ? 0.24 : 1.0;
    this.gx += (nx - this.gx) * alpha;
    this.gy += (ny - this.gy) * alpha;
    this.gz += (nz - this.gz) * alpha;
    this.gyroHasSignal = true;

    // Gimbal-lock-free roll & pitch from screen-space DOWN gravity vector:
    // - Tilt right edge DOWN -> gx > 0 -> positive roll (right bank / right steer)
    // - Tilt top edge TOWARD user -> gz increases -> positive pitch (pull stick / nose up)
    // - Tilt bottom edge TOWARD user -> gz decreases -> negative pitch (push stick / nose down)
    this.rawRollDeg = Math.atan2(this.gx, Math.max(0.15, -this.gy)) * RAD_TO_DEG;
    this.rawPitchDeg = Math.atan2(this.gz, Math.hypot(this.gx, this.gy)) * RAD_TO_DEG;

    if (this.needsAutoCalibrate) {
      this.neutralPitchDeg = this.rawPitchDeg;
      this.neutralRollDeg = this.rawRollDeg;
      this.needsAutoCalibrate = false;
    }

    const dRoll = this.rawRollDeg - this.neutralRollDeg;
    const dPitch = this.rawPitchDeg - this.neutralPitchDeg;

    const maxRollDeg = 30;
    const maxPitchDeg = 22;
    this.controls.gyroRoll = Math.max(-1, Math.min(1, dRoll / maxRollDeg));
    this.controls.gyroPitch = Math.max(-1, Math.min(1, dPitch / maxPitchDeg));
  };

  private bindTouchControls(): void {
    // Start overlay buttons
    (this.startOverlay.querySelector('#mob-start-go') as HTMLButtonElement).addEventListener('click', () => {
      void this.activateGyroAndSession();
    });
    (this.startOverlay.querySelector('#mob-start-skip') as HTMLButtonElement).addEventListener('click', () => {
      this.startOverlay.classList.add('hidden');
      this.controls.gyroActive = false;
      this.callbacks.onEnableAudio?.();
      void this.requestWakeLock();
    });

    // Pause / Resume toggle
    this.btnPause.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onPauseToggle?.();
    });

    // Vertical Throttle Slider (multitouch-safe via pointer capture)
    const updateThrottleFromClientY = (clientY: number) => {
      const rect = this.throttleTrack.getBoundingClientRect();
      const pad = 10;
      const t = 1 - (clientY - (rect.top + pad)) / Math.max(1, rect.height - pad * 2);
      this.controls.state.throttle = Math.max(0, Math.min(1, t));
    };

    this.throttleTrack.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.throttlePointerId = e.pointerId;
      this.throttleTrack.setPointerCapture(e.pointerId);
      updateThrottleFromClientY(e.clientY);
    });
    this.throttleTrack.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.throttlePointerId) return;
      e.preventDefault();
      updateThrottleFromClientY(e.clientY);
    });
    const endThrottle = (e: PointerEvent) => {
      if (e.pointerId === this.throttlePointerId) {
        this.throttlePointerId = null;
      }
    };
    this.throttleTrack.addEventListener('pointerup', endThrottle);
    this.throttleTrack.addEventListener('pointercancel', endThrottle);

    // Elevator trim hold buttons
    const bindTrimHold = (el: HTMLButtonElement, dir: number) => {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        this.controls.touchTrimDir = dir;
        el.classList.add('active');
      });
      const stop = () => {
        if (this.controls.touchTrimDir === dir) this.controls.touchTrimDir = 0;
        el.classList.remove('active');
      };
      el.addEventListener('pointerup', stop);
      el.addEventListener('pointercancel', stop);
    };
    bindTrimHold(this.rootEl.querySelector('#mob-trim-up') as HTMLButtonElement, 1);
    bindTrimHold(this.rootEl.querySelector('#mob-trim-dn') as HTMLButtonElement, -1);

    // Calibrate gyro neutral
    this.btnCalib.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (!this.gyroListening) {
        void this.activateGyroAndSession();
      } else {
        this.controls.gyroActive = true;
        this.calibrate();
      }
    });

    // Flaps + / -
    this.btnFlapUp.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.controls.state.flapNotch = Math.min(this.controls.maxFlapNotch, this.controls.state.flapNotch + 1);
    });
    this.btnFlapDn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.controls.state.flapNotch = Math.max(0, this.controls.state.flapNotch - 1);
    });

    // Retractable gear toggle
    this.btnGear.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.controls.retractableGear) {
        this.controls.state.gearDown = !this.controls.state.gearDown;
      }
    });

    this.btnSpeedBrake.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.controls.cycleSpeedBrakes();
    });

    // Parking brake toggle
    this.btnPark.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.controls.state.parkingBrake = !this.controls.state.parkingBrake;
    });

    // Hold-to-brake pad (multitouch-safe)
    this.btnBrake.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.brakePointerId = e.pointerId;
      this.btnBrake.setPointerCapture(e.pointerId);
      this.controls.touchBrake = true;
      this.btnBrake.classList.add('active');
    });
    const endBrake = (e: PointerEvent) => {
      if (e.pointerId !== this.brakePointerId) return;
      this.brakePointerId = null;
      this.controls.touchBrake = false;
      this.btnBrake.classList.remove('active');
    };
    this.btnBrake.addEventListener('pointerup', endBrake);
    this.btnBrake.addEventListener('pointercancel', endBrake);
  }

  private bindLifecycle(): void {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.enabled) {
        void this.requestWakeLock();
      }
    });
  }

  private async requestWakeLock(): Promise<void> {
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request: (type: string) => Promise<{ release: () => Promise<void> }> };
      };
      if (nav.wakeLock) {
        this.wakeLock = await nav.wakeLock.request('screen');
      }
    } catch {
      // Ignore if Wake Lock is unsupported or denied
    }
  }

  private releaseWakeLock(): void {
    if (this.wakeLock) {
      void this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
  }

  /** Sync visual state of mobile side controls (diffed so DOM stays cheap at 60 FPS) */
  syncUi(flapDeg: number, gearPos: number, speedBrakePos = 0, speedBrakeGroundActive = false): void {
    if (!this.enabled) return;
    const thrPct = Math.round(this.controls.state.throttle * 100);
    const pFlag = this.paused ? 1 : 0;
    const park = this.controls.state.parkingBrake ? 1 : 0;
    const flapR = Math.round(flapDeg);
    const gearVis = this.controls.retractableGear ? 1 : 0;
    const gearTxt = gearPos > 0.9 ? 'DN' : gearPos < 0.1 ? 'UP' : '…';

    const sbVis = this.controls.hasSpeedBrakes ? 1 : 0;
    const sbMode = this.controls.state.speedBrakeMode;
    const sbPct = Math.round(speedBrakePos * 100);
    const sbState =
      speedBrakeGroundActive && sbPct > 20
        ? 'GND'
        : sbMode === 'extended'
          ? 'EXT'
          : sbMode === 'armed'
            ? 'ARM'
            : 'RET';

    const key = `${thrPct}_${pFlag}_${park}_${flapR}_${gearVis}_${gearTxt}_${sbVis}_${sbState}`;
    if (key === this.lastUiSync) return;
    this.lastUiSync = key;

    this.throttleFill.style.height = `${thrPct}%`;
    this.throttleKnob.style.bottom = `calc(${thrPct}% - 10px)`;
    this.throttleVal.textContent = `${thrPct}%`;

    this.flapVal.textContent = `${flapR}°`;
    this.flapVal.classList.toggle('active', flapR > 0);

    this.btnPark.classList.toggle('warn', park === 1);

    this.btnGear.classList.toggle('hidden', gearVis === 0);
    if (gearVis === 1) {
      this.btnGear.textContent = `◎ ${gearTxt}`;
      this.btnGear.classList.toggle('ok', gearTxt === 'DN');
    }

    this.btnSpeedBrake.classList.toggle('hidden', sbVis === 0);
    if (sbVis === 1) {
      this.btnSpeedBrake.textContent = `⇕ ${sbState}`;
      this.btnSpeedBrake.classList.toggle('active', sbState === 'ARM');
      this.btnSpeedBrake.classList.toggle('warn', sbState === 'EXT' || sbState === 'GND');
    }
  }
}
