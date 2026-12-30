import type { ControlInputs } from '../physics/fdm';

export interface ControlCallbacks {
  onPauseToggle: () => void;
  onReset: () => void;
  onNavMapToggle: () => void;
  onPointerLockChange: (locked: boolean) => void;
  onApToggle?: () => void;
  onHudToggle?: () => void;
  onAtcConfirm?: () => void;
  onSimRateCycle?: () => void;
  onNdRangeCycle?: (zoomOut: boolean) => void;
  onAudioToggle?: () => void;
  onFullscreenToggle?: () => void;
  isAutopilotEngaged?: () => boolean;
}

export class FlightControls {
  readonly state: ControlInputs = {
    pitch: 0,
    roll: 0,
    yaw: 0,
    trim: 0,
    engineOn: true,
    throttle: 0,
    reverseThrust: 0,
    flapNotch: 0,
    gearDown: true,
    speedBrakeMode: 'retracted',
    brakeLeft: 0,
    brakeRight: 0,
    parkingBrake: false,
    autoYaw: true,
    landingLights: true,
  };

  /** Virtual stick state [-1..1] driven by mouse pointer lock, arrows, or mobile gyroscope */
  stickPitch = 0;
  stickRoll = 0;
  pointerLocked = false;
  maxFlapNotch = 4;
  retractableGear = false;
  hasSpeedBrakes = false;
  hasSpeedBrakeArmed = false;
  hasReverser = false;
  private lastOnGround = true;

  /** Right-mouse-button cockpit free-look angles in radians (relative to aircraft) */
  lookYawRad = 0;
  lookPitchRad = 0;
  freeLookActive = false;

  /** Mobile PWA / gyroscope inputs (driven by MobileFlightController) */
  mobileActive = false;
  gyroActive = false;
  gyroPitch = 0;
  gyroRoll = 0;
  touchBrake = false;
  touchTrimDir = 0;

  private readonly keys = new Set<string>();
  private readonly targetEl: HTMLElement;
  private readonly callbacks: ControlCallbacks;
  private lastLookX = 0;
  private lastLookY = 0;

  constructor(targetEl: HTMLElement, callbacks: ControlCallbacks) {
    this.targetEl = targetEl;
    this.callbacks = callbacks;
    this.bindEvents();
  }

  private canFreeLook(): boolean {
    return !this.pointerLocked || Boolean(this.callbacks.isAutopilotEngaged?.());
  }

  private stopFreeLook(): void {
    if (!this.freeLookActive) return;
    this.freeLookActive = false;
    this.targetEl.style.cursor = '';
  }

  setAircraftCapabilities(
    flapDetentsCount: number,
    retractableGear: boolean,
    hasSpeedBrakes = false,
    hasSpeedBrakeArmed = false,
    hasReverser = false,
  ): void {
    this.maxFlapNotch = Math.max(0, flapDetentsCount - 1);
    this.retractableGear = retractableGear;
    this.hasSpeedBrakes = hasSpeedBrakes;
    this.hasSpeedBrakeArmed = hasSpeedBrakeArmed;
    this.hasReverser = hasReverser;
    this.state.flapNotch = Math.min(this.state.flapNotch, this.maxFlapNotch);
    this.state.gearDown = true;
    this.state.speedBrakeMode = 'retracted';
    this.state.reverseThrust = 0;
  }

  cycleSpeedBrakes(reverse = false): void {
    if (!this.hasSpeedBrakes) return;
    if (!this.hasSpeedBrakeArmed) {
      this.state.speedBrakeMode = this.state.speedBrakeMode === 'extended' ? 'retracted' : 'extended';
      return;
    }
    const order = ['retracted', 'armed', 'extended'] as const;
    const idx = order.indexOf(this.state.speedBrakeMode);
    const nextIdx = (idx + (reverse ? -1 : 1) + order.length) % order.length;
    this.state.speedBrakeMode = order[nextIdx];
  }

  resetForFlight(airborne: boolean, initialThrottle = 0, initialTrim = 0): void {
    this.stickPitch = 0;
    this.stickRoll = 0;
    this.stopFreeLook();
    this.lookYawRad = 0;
    this.lookPitchRad = 0;
    this.state.pitch = 0;
    this.state.roll = 0;
    this.state.yaw = 0;
    this.state.trim = initialTrim;
    this.state.engineOn = true;
    this.state.throttle = initialThrottle;
    this.state.reverseThrust = 0;
    this.state.flapNotch = 0;
    this.state.gearDown = true;
    this.state.speedBrakeMode = 'retracted';
    this.state.brakeLeft = 0;
    this.state.brakeRight = 0;
    this.state.parkingBrake = !airborne;
    this.lastOnGround = !airborne;
  }

  private toggleMouseControl(): void {
    if (this.pointerLocked) {
      document.exitPointerLock?.();
    } else {
      try {
        const res = this.targetEl.requestPointerLock?.() as unknown as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch {
        // Ignore if browser rejects pointer lock outside gesture
      }
    }
  }

  private bindEvents(): void {
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.targetEl;
      if (!this.canFreeLook()) this.stopFreeLook();
      this.callbacks.onPointerLockChange(this.pointerLocked);
    });

    // Suppress default right-click menu on 3D viewport so RMB can be held for free-look
    this.targetEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    this.targetEl.addEventListener('mousedown', (e) => {
      if (e.button !== 2) return;
      if (!this.canFreeLook()) return;
      e.preventDefault();
      this.freeLookActive = true;
      this.lastLookX = e.clientX;
      this.lastLookY = e.clientY;
      if (!this.pointerLocked) this.targetEl.style.cursor = 'grabbing';
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 2) this.stopFreeLook();
    });

    // Mouse movement updates either RMB free-look or virtual joystick (pull down -> pitch UP, right -> roll RIGHT)
    window.addEventListener('mousemove', (e) => {
      if (this.freeLookActive) {
        if (!this.canFreeLook() || (e.buttons & 2) === 0) {
          this.stopFreeLook();
        } else {
          const dx = this.pointerLocked ? e.movementX : e.clientX - this.lastLookX;
          const dy = this.pointerLocked ? e.movementY : e.clientY - this.lastLookY;
          this.lastLookX = e.clientX;
          this.lastLookY = e.clientY;
          const lookSens = 0.0042;
          this.lookYawRad = Math.max(-2.7, Math.min(2.7, this.lookYawRad - dx * lookSens));
          this.lookPitchRad = Math.max(-1.15, Math.min(1.3, this.lookPitchRad - dy * lookSens));
          return;
        }
      }
      if (!this.pointerLocked) return;
      const sensX = 0.0024;
      const sensY = 0.0024;
      this.stickRoll = Math.max(-1, Math.min(1, this.stickRoll + e.movementX * sensX));
      this.stickPitch = Math.max(-1, Math.min(1, this.stickPitch + e.movementY * sensY));
    });

    // Mouse wheel adjusts elevator trim finely
    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.pointerLocked) return;
        e.preventDefault();
        this.state.trim = Math.max(-1, Math.min(1, this.state.trim + Math.sign(e.deltaY) * 0.04));
      },
      { passive: false },
    );

    window.addEventListener('keydown', (e) => {
      // Ignore keyboard shortcuts if user is typing in a select/input
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const code = e.code;
      this.keys.add(code);

      if (
        code === 'Space' ||
        code === 'Tab' ||
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight'
      ) {
        e.preventDefault();
      }

      if (e.repeat) return;

      // Tab: cycle simulation time rate (1x -> 2x -> 4x -> 1x)
      if (code === 'Tab') {
        this.callbacks.onSimRateCycle?.();
        return;
      }

      // Shift+M: toggle audio; M: toggle mouse joystick control (Pointer Lock ON/OFF)
      if (code === 'KeyM') {
        if (e.shiftKey) {
          this.callbacks.onAudioToggle?.();
        } else {
          this.toggleMouseControl();
        }
        return;
      }

      // N: toggle navigation map window (keeps M mouse steering active!)
      if (code === 'KeyN') {
        this.callbacks.onNavMapToggle();
        return;
      }

      // 0: Engine ON / OFF toggle
      if (code === 'Digit0' || code === 'Numpad0') {
        this.state.engineOn = !this.state.engineOn;
        if (!this.state.engineOn) this.state.reverseThrust = 0;
        return;
      }

      // Shift+1..3 on ground: Jet thrust reverser (levels 1..3); 1..9 without Shift: Throttle 0..100%
      const digitMatch = /^(?:Digit|Numpad)([1-9])$/.exec(code);
      if (digitMatch) {
        const n = Number(digitMatch[1]);
        if (e.shiftKey) {
          if (n <= 3 && this.hasReverser && this.lastOnGround) {
            this.state.reverseThrust = n;
            this.state.throttle = 0;
          }
          return;
        }
        this.state.reverseThrust = 0;
        this.state.throttle = (n - 1) / 8;
        return;
      }

      // Shift+F: toggle fullscreen; F: extend flaps +1 notch; R: retract flaps -1 notch
      if (code === 'KeyF') {
        if (e.shiftKey) {
          this.callbacks.onFullscreenToggle?.();
        } else {
          this.state.flapNotch = Math.min(this.maxFlapNotch, this.state.flapNotch + 1);
        }
      } else if (code === 'KeyR') {
        this.state.flapNotch = Math.max(0, this.state.flapNotch - 1);
      } else if (code === 'KeyG' && this.retractableGear) {
        this.state.gearDown = !this.state.gearDown;
      } else if (code === 'KeyB' && this.hasSpeedBrakes) {
        this.cycleSpeedBrakes(e.shiftKey);
      } else if (code === 'KeyL') {
        this.state.landingLights = !this.state.landingLights;
      } else if (code === 'Space') {
        this.state.parkingBrake = !this.state.parkingBrake;
      } else if (code === 'KeyC') {
        // Quick center virtual stick
        this.stickPitch = 0;
        this.stickRoll = 0;
      } else if (code === 'KeyZ') {
        this.callbacks.onApToggle?.();
      } else if (code === 'KeyH') {
        this.callbacks.onHudToggle?.();
      } else if (code === 'KeyX') {
        this.callbacks.onNdRangeCycle?.(e.shiftKey);
      } else if (code === 'KeyT') {
        this.callbacks.onAtcConfirm?.();
      } else if (code === 'KeyP') {
        this.callbacks.onPauseToggle();
      } else if (code === 'Backspace') {
        this.callbacks.onReset();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.stopFreeLook();
    });
  }

  /** Smoothly returns cockpit free-look to straight ahead once RMB is released or mode changes */
  updateLook(dt: number): void {
    if (this.freeLookActive && !this.canFreeLook()) {
      this.stopFreeLook();
    }
    if (!this.freeLookActive && (this.lookYawRad !== 0 || this.lookPitchRad !== 0)) {
      const k = Math.min(1, dt * 11);
      this.lookYawRad += (0 - this.lookYawRad) * k;
      this.lookPitchRad += (0 - this.lookPitchRad) * k;
      if (Math.abs(this.lookYawRad) < 0.001) this.lookYawRad = 0;
      if (Math.abs(this.lookPitchRad) < 0.001) this.lookPitchRad = 0;
    }
  }

  /** Called every render/sim tick to apply continuous keyboard, mouse, or mobile gyroscope inputs */
  update(dt: number, onGround = false): void {
    this.lastOnGround = onGround;
    if (!onGround && this.state.reverseThrust > 0) {
      this.state.reverseThrust = 0;
    }

    // Fallback arrow keys: Down = pull back (+pitch), Up = push (-pitch), Left/Right = roll
    const pitchKey = (this.keys.has('ArrowDown') ? 1 : 0) - (this.keys.has('ArrowUp') ? 1 : 0);
    const rollKey = (this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('ArrowLeft') ? 1 : 0);

    if (pitchKey !== 0) {
      this.stickPitch = Math.max(-1, Math.min(1, this.stickPitch + pitchKey * dt * 1.9));
    } else if (this.gyroActive) {
      this.stickPitch = this.gyroPitch;
    } else if (!this.pointerLocked) {
      // Gently self-center when flying with arrow keys
      this.stickPitch *= Math.max(0, 1 - dt * 4.5);
      if (Math.abs(this.stickPitch) < 0.005) this.stickPitch = 0;
    }

    if (rollKey !== 0) {
      this.stickRoll = Math.max(-1, Math.min(1, this.stickRoll + rollKey * dt * 2.1));
    } else if (this.gyroActive) {
      this.stickRoll = this.gyroRoll;
    } else if (!this.pointerLocked) {
      this.stickRoll *= Math.max(0, 1 - dt * 4.5);
      if (Math.abs(this.stickRoll) < 0.005) this.stickRoll = 0;
    }

    // Apply subtle center deadzone + smooth cubic-blended curve for precise landing flares
    const shapeAxis = (v: number): number => {
      const dead = this.gyroActive ? 0.075 : 0.03;
      const abs = Math.abs(v);
      if (abs <= dead) return 0;
      const norm = (abs - dead) / (1 - dead);
      return Math.sign(v) * (0.62 * norm + 0.38 * norm * norm);
    };

    this.state.pitch = shapeAxis(this.stickPitch);
    this.state.roll = shapeAxis(this.stickRoll);

    // Rudder & Nosewheel steering: A/D on desktop; on ground, mouse (M) or mobile tilt steers nosewheel + rudder blended by speed!
    let targetYaw = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    if (targetYaw === 0 && (this.pointerLocked || this.gyroActive) && onGround) {
      targetYaw = this.state.roll;
    }
    this.state.yaw += (targetYaw - this.state.yaw) * Math.min(1, dt * 10);

    // Elevator trim: S/W or mobile trim buttons
    const trimDir =
      this.touchTrimDir !== 0 ? this.touchTrimDir : (this.keys.has('KeyS') ? 1 : 0) - (this.keys.has('KeyW') ? 1 : 0);
    if (trimDir !== 0) {
      this.state.trim = Math.max(-1, Math.min(1, this.state.trim + trimDir * dt * 0.45));
    }

    // Brakes: Comma/Period on desktop OR mobile hold-to-brake pad
    const bl = this.touchBrake || this.keys.has('Comma') ? 1 : 0;
    const br = this.touchBrake || this.keys.has('Period') ? 1 : 0;
    this.state.brakeLeft += (bl - this.state.brakeLeft) * Math.min(1, dt * 14);
    this.state.brakeRight += (br - this.state.brakeRight) * Math.min(1, dt * 14);
  }
}
