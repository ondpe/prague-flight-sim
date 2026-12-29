/** Pure Web Audio API engine & airflow synthesizer (zero audio assets needed) */
export class EngineAudio {
  private ctx: AudioContext | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private stallGain: GainNode | null = null;
  enabled = true;
  private paused = false;

  constructor() {
    const unlock = () => {
      if (!this.enabled) return;
      if (!this.ctx) this.init();
      if (this.ctx && !this.paused && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      if (this.ctx && this.ctx.state === 'running') {
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
      }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!this.ctx) return;
    if (paused) {
      const t = this.ctx.currentTime;
      if (this.engineGain) {
        this.engineGain.gain.cancelScheduledValues(t);
        this.engineGain.gain.setTargetAtTime(0, t, 0.02);
      }
      if (this.windGain) {
        this.windGain.gain.cancelScheduledValues(t);
        this.windGain.gain.setTargetAtTime(0, t, 0.02);
      }
      if (this.stallGain) {
        this.stallGain.gain.cancelScheduledValues(t);
        this.stallGain.gain.setTargetAtTime(0, t, 0.02);
      }
    } else if (this.enabled && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  toggle(): boolean {
    if (!this.ctx) {
      this.init();
    }
    this.enabled = !this.enabled;
    if (this.ctx && this.enabled && !this.paused && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (!this.enabled) {
      if (this.engineGain) this.engineGain.gain.value = 0;
      if (this.windGain) this.windGain.gain.value = 0;
      if (this.stallGain) this.stallGain.gain.value = 0;
    }
    return this.enabled;
  }

  private init(): void {
    const ctx = new AudioContext();
    this.ctx = ctx;

    // Propeller / piston fundamental + harmonic through warm lowpass filter
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;

    const engGain = ctx.createGain();
    engGain.gain.value = 0;

    const oscMain = ctx.createOscillator();
    oscMain.type = 'sawtooth';
    oscMain.frequency.value = 55;

    const oscSub = ctx.createOscillator();
    oscSub.type = 'triangle';
    oscSub.frequency.value = 27.5;

    oscMain.connect(filter);
    oscSub.connect(filter);
    filter.connect(engGain);
    engGain.connect(ctx.destination);
    oscMain.start();
    oscSub.start();

    this.oscMain = oscMain;
    this.oscSub = oscSub;
    this.engineGain = engGain;

    // Airflow wind noise
    const bufSize = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 520;
    windFilter.Q.value = 0.7;

    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    noiseSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(ctx.destination);
    noiseSrc.start();
    this.windGain = windGain;

    // Classic Cessna stall horn
    const stallOsc = ctx.createOscillator();
    stallOsc.type = 'square';
    stallOsc.frequency.value = 1180;
    const stallGain = ctx.createGain();
    stallGain.gain.value = 0;
    stallOsc.connect(stallGain);
    stallGain.connect(ctx.destination);
    stallOsc.start();
    this.stallGain = stallGain;
  }

  update(rpm: number, engineOn: boolean, iasKt: number, stallWarning: boolean, maxRpm = 2750, isJet = false): void {
    if (!this.enabled || this.paused || !this.ctx || !this.oscMain || !this.oscSub || !this.engineGain || !this.windGain || !this.stallGain) {
      return;
    }
    const t = this.ctx.currentTime;
    if (isJet) {
      // Smooth high-bypass turbofan turbine hum + broadband jet exhaust roar via wind/noise channel
      const n1Frac = Math.max(0, Math.min(1, rpm / Math.max(1, maxRpm)));
      const fanFreq = 115 + n1Frac * 240;
      this.oscMain.frequency.setTargetAtTime(fanFreq, t, 0.08);
      this.oscSub.frequency.setTargetAtTime(fanFreq * 0.5, t, 0.08);
      const jetHumVol = engineOn ? 0.012 + n1Frac * 0.032 : 0;
      this.engineGain.gain.setTargetAtTime(jetHumVol, t, 0.08);

      const jetRoar = (engineOn ? 0.018 + Math.pow(n1Frac, 1.8) * 0.095 : 0) + Math.min(0.055, Math.max(0, (iasKt - 60) / 260) * 0.055);
      this.windGain.gain.setTargetAtTime(jetRoar, t, 0.08);
    } else {
      // Account for Rotax 912 reduction gearbox (5500 RPM engine -> ~2260 RPM prop)
      const propRpm = maxRpm > 3500 ? rpm * 0.45 : rpm;
      const freq = Math.max(18, propRpm / 26);
      this.oscMain.frequency.setTargetAtTime(freq, t, 0.05);
      this.oscSub.frequency.setTargetAtTime(freq * 0.5, t, 0.05);

      const engVol = engineOn ? 0.03 + Math.min(0.085, (rpm / maxRpm) * 0.085) : rpm > 100 ? 0.015 : 0;
      this.engineGain.gain.setTargetAtTime(engVol, t, 0.06);

      const windVol = Math.min(0.06, Math.max(0, (iasKt - 25) / 140) * 0.06);
      this.windGain.gain.setTargetAtTime(windVol, t, 0.08);
    }

    this.stallGain.gain.setTargetAtTime(stallWarning ? 0.025 : 0, t, 0.03);
  }

  /** Short synthesized impact thud on crash (no external audio assets) */
  playCrash(): void {
    if (!this.enabled || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const len = Math.floor(ctx.sampleRate * 0.45);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.exp(-i / (ctx.sampleRate * 0.11));
      ch[i] = (Math.random() * 2 - 1) * env;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(340, now);
    lpf.frequency.exponentialRampToValueAtTime(55, now + 0.4);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.45, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.44);

    src.connect(lpf);
    lpf.connect(g);
    g.connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.45);
  }

  private uiCtx: AudioContext | null = null;

  /** Subtle two-tone cockpit SELCAL/VHF notification chime on new ATC messages */
  playAtcChime(): void {
    try {
      const ctx = this.ctx ?? (this.uiCtx ??= new AudioContext());
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
        if (ctx.state === 'suspended') return;
      }
      const now = ctx.currentTime;
      const playTone = (freq: number, startOff: number, dur: number, peak: number) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + startOff);
        g.gain.setValueAtTime(0.0001, now + startOff);
        g.gain.linearRampToValueAtTime(peak, now + startOff + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, now + startOff + dur);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now + startOff);
        osc.stop(now + startOff + dur + 0.01);
      };
      // Crisp aviation two-tone chime (A5 -> D6)
      playTone(880, 0, 0.095, 0.075);
      playTone(1174.66, 0.085, 0.13, 0.065);
    } catch {
      // Ignore autoplay blocks before first user gesture
    }
  }
}
