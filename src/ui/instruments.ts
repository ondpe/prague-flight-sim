import type { AircraftSpec } from '../aircraft/types';
import type { AircraftTelemetry, ControlInputs } from '../physics/fdm';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function polar(cx: number, cy: number, r: number, degFromTop: number): [number, number] {
  const rad = ((degFromTop - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const [x1, y1] = polar(cx, cy, r, startDeg);
  const [x2, y2] = polar(cx, cy, r, endDeg);
  const large = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

export class InstrumentPanel {
  private readonly container: HTMLElement;
  private spec: AircraftSpec;

  private asiNeedle!: SVGLineElement;
  private asiText!: SVGTextElement;
  private tcPlane!: SVGGElement;
  private slipBall!: SVGCircleElement;
  private altShort!: SVGLineElement;
  private altLong!: SVGLineElement;
  private altText!: SVGTextElement;
  private altQnhText!: SVGTextElement;
  private hdgCard!: SVGGElement;
  private hdgText!: SVGTextElement;
  private vsiNeedle!: SVGLineElement;
  private statusEl!: HTMLElement;
  private currentQnhHpa = 1013;
  private lastStatusHtml = '';

  constructor(container: HTMLElement, spec: AircraftSpec) {
    this.container = container;
    this.spec = spec;
    this.render();
  }

  setAircraft(spec: AircraftSpec): void {
    this.spec = spec;
    this.render();
  }

  setQnh(hpa: number): void {
    this.currentQnhHpa = Math.round(hpa);
    if (this.altQnhText) {
      this.altQnhText.textContent = String(this.currentQnhHpa);
    }
  }

  private render(): void {
    this.container.innerHTML = '';

    const status = document.createElement('div');
    status.className = 'status-strip';
    this.statusEl = status;
    this.container.appendChild(status);

    const row = document.createElement('div');
    row.className = 'dial-row';
    row.appendChild(this.buildAsi());
    row.appendChild(this.buildTurnSlip());
    row.appendChild(this.buildAltimeter());
    row.appendChild(this.buildHeading());
    row.appendChild(this.buildVsi());
    this.container.appendChild(row);
  }

  private createDialShell(title: string): { svg: SVGSVGElement; g: SVGGElement } {
    const svg = el('svg', { viewBox: '0 0 120 120', class: 'dial-svg' });
    svg.appendChild(el('circle', { cx: 60, cy: 60, r: 57, fill: '#11161d', stroke: '#3a4654', 'stroke-width': 3 }));
    svg.appendChild(el('circle', { cx: 60, cy: 60, r: 53, fill: '#0b0f14', stroke: '#232c37', 'stroke-width': 1 }));
    svg.appendChild(
      el('text', { x: 60, y: 24, fill: '#8ba0b5', 'font-size': 7, 'text-anchor': 'middle', 'font-weight': '600' }, title),
    );
    const g = el('g', {});
    svg.appendChild(g);
    return { svg, g };
  }

  private buildAsi(): SVGSVGElement {
    const { svg, g } = this.createDialShell('AIRSPEED KT');
    const s = this.spec.speedsKt;
    const toDeg = (kt: number): number => (Math.max(0, Math.min(s.maxDial, kt)) / s.maxDial) * 320 + 20;

    // Color speed arcs (white flap, green normal, yellow caution, red Vne)
    g.appendChild(el('path', { d: arcPath(60, 60, 44, toDeg(s.vs0), toDeg(s.vfe)), fill: 'none', stroke: '#dce6f2', 'stroke-width': 4 }));
    g.appendChild(el('path', { d: arcPath(60, 60, 48, toDeg(s.vs1), toDeg(s.vno)), fill: 'none', stroke: '#2ec26b', 'stroke-width': 4 }));
    g.appendChild(el('path', { d: arcPath(60, 60, 48, toDeg(s.vno), toDeg(s.vne)), fill: 'none', stroke: '#f0b83a', 'stroke-width': 4 }));
    const [rx1, ry1] = polar(60, 60, 40, toDeg(s.vne));
    const [rx2, ry2] = polar(60, 60, 51, toDeg(s.vne));
    g.appendChild(el('line', { x1: rx1, y1: ry1, x2: rx2, y2: ry2, stroke: '#ff3b3b', 'stroke-width': 3 }));

    const majorStep = s.maxDial >= 320 ? 40 : 20;
    const minorStep = s.maxDial >= 320 ? 20 : 10;
    for (let kt = minorStep; kt <= s.maxDial; kt += minorStep) {
      const deg = toDeg(kt);
      const major = kt % majorStep === 0;
      const [x1, y1] = polar(60, 60, major ? 40 : 44, deg);
      const [x2, y2] = polar(60, 60, 50, deg);
      g.appendChild(el('line', { x1, y1, x2, y2, stroke: '#e2ebf5', 'stroke-width': major ? 1.5 : 0.8 }));
      if (major) {
        const [tx, ty] = polar(60, 60, 32, deg);
        g.appendChild(
          el('text', { x: tx, y: ty + 3, fill: '#d8e3ee', 'font-size': 8.2, 'text-anchor': 'middle' }, String(kt)),
        );
      }
    }

    this.asiText = el('text', { x: 60, y: 86, fill: '#6df5a0', 'font-size': 11, 'text-anchor': 'middle', 'font-family': 'monospace' }, '0');
    g.appendChild(this.asiText);
    this.asiNeedle = el('line', { x1: 60, y1: 66, x2: 60, y2: 18, stroke: '#ffffff', 'stroke-width': 2.3, 'stroke-linecap': 'round' });
    g.appendChild(this.asiNeedle);
    g.appendChild(el('circle', { cx: 60, cy: 60, r: 4.5, fill: '#475569', stroke: '#cbd5e1', 'stroke-width': 1 }));
    return svg;
  }

  private buildTurnSlip(): SVGSVGElement {
    const { svg, g } = this.createDialShell('TURN & SLIP');

    // Standard-rate turn ticks (L / R)
    for (const ang of [-20, 0, 20]) {
      const [lx1, ly1] = polar(60, 52, 34, 270 + ang);
      const [lx2, ly2] = polar(60, 52, 42, 270 + ang);
      const [rx1, ry1] = polar(60, 52, 34, 90 - ang);
      const [rx2, ry2] = polar(60, 52, 42, 90 - ang);
      g.appendChild(el('line', { x1: lx1, y1: ly1, x2: lx2, y2: ly2, stroke: '#cbd5e1', 'stroke-width': 1.8 }));
      g.appendChild(el('line', { x1: rx1, y1: ry1, x2: rx2, y2: ry2, stroke: '#cbd5e1', 'stroke-width': 1.8 }));
    }
    g.appendChild(el('text', { x: 20, y: 74, fill: '#94a3b8', 'font-size': 8, 'font-weight': '700' }, 'L'));
    g.appendChild(el('text', { x: 95, y: 74, fill: '#94a3b8', 'font-size': 8, 'font-weight': '700' }, 'R'));

    // Rotating miniature airplane (rate of turn)
    this.tcPlane = el('g', { transform: 'rotate(0 60 52)' });
    this.tcPlane.appendChild(el('line', { x1: 28, y1: 52, x2: 92, y2: 52, stroke: '#f8fafc', 'stroke-width': 2.6, 'stroke-linecap': 'round' }));
    this.tcPlane.appendChild(el('line', { x1: 60, y1: 42, x2: 60, y2: 56, stroke: '#f8fafc', 'stroke-width': 2.6, 'stroke-linecap': 'round' }));
    this.tcPlane.appendChild(el('line', { x1: 52, y1: 44, x2: 68, y2: 44, stroke: '#f8fafc', 'stroke-width': 2, 'stroke-linecap': 'round' }));
    this.tcPlane.appendChild(el('circle', { cx: 60, cy: 52, r: 4, fill: '#f8fafc' }));
    g.appendChild(this.tcPlane);

    // Curved glass inclinometer tube (Příčný sklonoměr / kulička)
    g.appendChild(
      el('path', {
        d: 'M 28 84 Q 60 95 92 84 L 92 94 Q 60 105 28 94 Z',
        fill: '#d9e5d6',
        stroke: '#475569',
        'stroke-width': 1.5,
      }),
    );
    this.slipBall = el('circle', { cx: 60, cy: 92, r: 5.2, fill: '#0f172a', stroke: '#334155', 'stroke-width': 0.8 });
    g.appendChild(this.slipBall);
    // Center cage wires
    g.appendChild(el('line', { x1: 53.5, y1: 86, x2: 53.5, y2: 98, stroke: '#0f172a', 'stroke-width': 1.5 }));
    g.appendChild(el('line', { x1: 66.5, y1: 86, x2: 66.5, y2: 98, stroke: '#0f172a', 'stroke-width': 1.5 }));

    return svg;
  }

  private buildAltimeter(): SVGSVGElement {
    const { svg, g } = this.createDialShell('ALT FT');
    for (let i = 0; i < 50; i++) {
      const deg = (i / 50) * 360;
      const major = i % 5 === 0;
      const [x1, y1] = polar(60, 60, major ? 40 : 45, deg);
      const [x2, y2] = polar(60, 60, 50, deg);
      g.appendChild(el('line', { x1, y1, x2, y2, stroke: '#e2ebf5', 'stroke-width': major ? 1.6 : 0.8 }));
      if (major) {
        const [tx, ty] = polar(60, 60, 32, deg);
        g.appendChild(el('text', { x: tx, y: ty + 3, fill: '#e2ebf5', 'font-size': 9.5, 'text-anchor': 'middle' }, String(i / 5)));
      }
    }
    // Kollsman QNH box
    g.appendChild(el('rect', { x: 75, y: 54, width: 25, height: 12, rx: 2, fill: '#1e293b', stroke: '#475569', 'stroke-width': 0.8 }));
    this.altQnhText = el(
      'text',
      { x: 87.5, y: 63, fill: '#cbd5e1', 'font-size': 7, 'text-anchor': 'middle', 'font-family': 'monospace' },
      String(this.currentQnhHpa),
    );
    g.appendChild(this.altQnhText);

    this.altText = el('text', { x: 60, y: 84, fill: '#6df5a0', 'font-size': 10, 'text-anchor': 'middle', 'font-family': 'monospace' }, '0');
    g.appendChild(this.altText);

    this.altShort = el('line', { x1: 60, y1: 65, x2: 60, y2: 33, stroke: '#cbd5e1', 'stroke-width': 4, 'stroke-linecap': 'round' });
    this.altLong = el('line', { x1: 60, y1: 68, x2: 60, y2: 16, stroke: '#ffffff', 'stroke-width': 2.1, 'stroke-linecap': 'round' });
    g.appendChild(this.altShort);
    g.appendChild(this.altLong);
    g.appendChild(el('circle', { cx: 60, cy: 60, r: 4.5, fill: '#475569', stroke: '#cbd5e1', 'stroke-width': 1 }));
    return svg;
  }

  private buildHeading(): SVGSVGElement {
    const { svg, g } = this.createDialShell('HDG');
    this.hdgCard = el('g', { transform: 'rotate(0 60 60)' });
    const labels: Record<number, string> = {
      0: 'N', 30: '3', 60: '6', 90: 'E', 120: '12', 150: '15',
      180: 'S', 210: '21', 240: '24', 270: 'W', 300: '30', 330: '33',
    };
    for (let deg = 0; deg < 360; deg += 10) {
      const major = deg % 30 === 0;
      const [x1, y1] = polar(60, 60, major ? 41 : 45, deg);
      const [x2, y2] = polar(60, 60, 50, deg);
      this.hdgCard.appendChild(el('line', { x1, y1, x2, y2, stroke: '#e2ebf5', 'stroke-width': major ? 1.5 : 0.8 }));
      if (labels[deg]) {
        const [tx, ty] = polar(60, 60, 32, deg);
        const isCard = ['N', 'E', 'S', 'W'].includes(labels[deg]);
        this.hdgCard.appendChild(
          el(
            'text',
            {
              x: tx,
              y: ty + 3,
              fill: isCard ? '#f59e0b' : '#d8e3ee',
              'font-size': isCard ? 9.5 : 8,
              'font-weight': isCard ? '700' : '400',
              'text-anchor': 'middle',
            },
            labels[deg],
          ),
        );
      }
    }
    g.appendChild(this.hdgCard);
    // Top lubber triangle & center aircraft reference
    g.appendChild(el('polygon', { points: '60,11 56,4 64,4', fill: '#f59e0b' }));
    g.appendChild(el('path', { d: 'M60 47 L60 73 M49 58 L71 58 M55 69 L65 69', stroke: '#f59e0b', 'stroke-width': 1.8 }));
    this.hdgText = el('text', { x: 60, y: 92, fill: '#6df5a0', 'font-size': 9.5, 'text-anchor': 'middle', 'font-family': 'monospace' }, '000°');
    g.appendChild(this.hdgText);
    return svg;
  }

  private buildVsi(): SVGSVGElement {
    const { svg, g } = this.createDialShell('VSI FPM');
    // 0 at left (270°), +2000 at right-top (90°), -2000 at right-bottom (90°)
    const ticks = [-20, -15, -10, -5, 0, 5, 10, 15, 20]; // x100 fpm
    for (const v of ticks) {
      const deg = 270 + (v / 20) * 165;
      const major = v % 5 === 0;
      const [x1, y1] = polar(60, 60, major ? 41 : 45, deg);
      const [x2, y2] = polar(60, 60, 50, deg);
      g.appendChild(el('line', { x1, y1, x2, y2, stroke: '#e2ebf5', 'stroke-width': major ? 1.5 : 0.9 }));
      if (Math.abs(v) !== 15) {
        const [tx, ty] = polar(60, 60, 32, deg);
        g.appendChild(
          el('text', { x: tx, y: ty + 3, fill: '#d8e3ee', 'font-size': 8.5, 'text-anchor': 'middle' }, String(Math.abs(v) / 10)),
        );
      }
    }
    this.vsiNeedle = el('line', { x1: 60, y1: 60, x2: 18, y2: 60, stroke: '#ffffff', 'stroke-width': 2.2, 'stroke-linecap': 'round' });
    g.appendChild(this.vsiNeedle);
    g.appendChild(el('circle', { cx: 60, cy: 60, r: 4, fill: '#475569', stroke: '#cbd5e1', 'stroke-width': 1 }));
    return svg;
  }

  update(t: AircraftTelemetry, inputs: ControlInputs): void {
    // ASI
    const asiDeg = (Math.max(0, Math.min(this.spec.speedsKt.maxDial, t.iasKt)) / this.spec.speedsKt.maxDial) * 320 + 20;
    this.asiNeedle.setAttribute('transform', `rotate(${asiDeg.toFixed(1)} 60 60)`);
    this.asiText.textContent = `${Math.round(t.iasKt)}`;

    // Turn & Slip (3 deg/s = 20 deg bank symbol; slip ball slides along curved arc)
    const tcAngle = Math.max(-32, Math.min(32, (t.turnRateDegS / 3.0) * 20));
    this.tcPlane.setAttribute('transform', `rotate(${tcAngle.toFixed(1)} 60 52)`);
    const bx = 60 + t.slipBall * 25;
    const by = 92 - (t.slipBall * t.slipBall) * 4.5;
    this.slipBall.setAttribute('cx', bx.toFixed(1));
    this.slipBall.setAttribute('cy', by.toFixed(1));

    // Altimeter
    const alt100Deg = ((t.altitudeFt % 1000) / 1000) * 360;
    const alt1000Deg = ((t.altitudeFt % 10000) / 10000) * 360;
    this.altLong.setAttribute('transform', `rotate(${alt100Deg.toFixed(1)} 60 60)`);
    this.altShort.setAttribute('transform', `rotate(${alt1000Deg.toFixed(1)} 60 60)`);
    this.altText.textContent = `${Math.round(t.altitudeFt)}`;

    // Heading
    this.hdgCard.setAttribute('transform', `rotate(${(-t.headingDeg).toFixed(1)} 60 60)`);
    this.hdgText.textContent = `${String(Math.round(t.headingDeg) % 360).padStart(3, '0')}°`;

    // VSI
    const vsiClamped = Math.max(-2000, Math.min(2000, t.vsiFpm));
    const vsiDeg = (vsiClamped / 2000) * 165; // relative to pointing left (270°)
    this.vsiNeedle.setAttribute('transform', `rotate(${vsiDeg.toFixed(1)} 60 60)`);

    // Compact icon/symbol systems readout strip (diffed so native hover tooltips stay stable)
    const thrPct = Math.round(inputs.throttle * 100);
    const rpmRounded = Math.round(t.rpm / 10) * 10;
    const flapDeg = Math.round(t.flapDeg);
    const trimPct = Math.round(inputs.trim * 100);
    const gearState = t.gearPos > 0.9 ? 'DN' : t.gearPos < 0.1 ? 'UP' : '…';
    const gearCls = t.gearPos > 0.9 ? 'ok' : t.gearPos < 0.1 ? 'muted' : 'warn';
    const gearBadge = this.spec.retractableGear
      ? `<span class="badge ${gearCls}" title="Podvozek [G]">◎ ${gearState}</span>`
      : '';
    let sbBadge = '';
    if (this.spec.speedBrakes) {
      const sbPct = Math.round(t.speedBrakePos * 100);
      if (t.speedBrakeGroundActive && sbPct > 20) {
        sbBadge = `<span class="badge warn" title="Ground spoilery vysunuty [B]">⇕ GND</span>`;
      } else if (t.speedBrakeMode === 'extended' || sbPct > 8) {
        sbBadge = `<span class="badge warn" title="Speed brakes vysunuty [B]">⇕ ${sbPct}%</span>`;
      } else if (t.speedBrakeMode === 'armed') {
        sbBadge = `<span class="badge info" title="Speed brakes ARMED — vysunou se po dosednutí [B]">⇕ ARM</span>`;
      } else {
        sbBadge = `<span class="badge muted" title="Speed brakes zataženy [B]">⇕ RET</span>`;
      }
    }
    const brakeActive = inputs.brakeLeft > 0.1 || inputs.brakeRight > 0.1;
    const brakeSides = `${inputs.brakeLeft > 0.1 ? 'L' : ''}${inputs.brakeRight > 0.1 ? 'P' : ''}`;

    const isJet = this.spec.engine.type === 'jet';
    const powerLabel = isJet ? `N1 ${Math.round(t.rpm)}%` : `${rpmRounded} RPM`;
    const powerTitle = isJet ? 'Otáčky dmychadla N1' : 'Otáčky motoru';

    const nextHtml = `
      <span class="badge ${inputs.engineOn ? 'ok' : 'danger'}" title="Motor [0]">⚡ ${inputs.engineOn ? 'ON' : 'OFF'}</span>
      <span class="badge" title="Tah motoru [1–9]">▲ ${thrPct}%</span>
      <span class="badge" title="${powerTitle}">${powerLabel}</span>
      <span class="badge ${flapDeg > 1 ? 'info' : ''}" title="Klapky [F/R]">◿ ${flapDeg}°</span>
      <span class="badge" title="Trim výškovky [W/S / kolečko]">↕ ${trimPct >= 0 ? '+' : ''}${trimPct}%</span>
      ${gearBadge}
      ${sbBadge}
      ${inputs.parkingBrake ? '<span class="badge warn" title="Parkovací brzda [Mezerník]">🅿</span>' : ''}
      ${brakeActive ? `<span class="badge warn" title="Brzdy [, / .]">B ${brakeSides}</span>` : ''}
      ${t.stallWarning ? '<span class="badge danger blink" title="Varování před pádem">⚠ STALL</span>' : ''}
    `;
    if (nextHtml !== this.lastStatusHtml) {
      this.lastStatusHtml = nextHtml;
      this.statusEl.innerHTML = nextHtml;
    }
  }
}
