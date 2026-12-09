import type { AircraftSpec } from '../aircraft/types';
import type { ActiveNavLeg } from '../nav/flightPlan';
import type { IlsReading } from '../nav/ils';
import type { AircraftTelemetry, ControlInputs } from '../physics/fdm';
import { M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { FlightDestination, IlsStation } from '../world/types';

export interface GlassNavContext {
  acX: number;
  acZ: number;
  ilsReading: IlsReading | null;
  activeIls: IlsStation | null;
  activeLeg: ActiveNavLeg | null;
  destination: FlightDestination | null;
  windFromDeg: number;
  windSpeedKt: number;
  fmaText: string;
  apEngaged: boolean;
  hdgBugDeg: number;
  altBugFt: number;
  spdBugKt: number;
  atEngaged: boolean;
}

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
  private hasGlass = false;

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

  // Glass Cockpit PFD refs
  private pfdHorizonG: SVGGElement | null = null;
  private pfdRollPtrG: SVGGElement | null = null;
  private pfdFmaTxt: SVGTextElement | null = null;
  private pfdIasTxt: SVGTextElement | null = null;
  private pfdSpdBugTxt: SVGTextElement | null = null;
  private pfdAltTxt: SVGTextElement | null = null;
  private pfdAltBugTxt: SVGTextElement | null = null;
  private pfdVsTxt: SVGTextElement | null = null;
  private pfdQnhTxt: SVGTextElement | null = null;
  private pfdHdgTxt: SVGTextElement | null = null;
  private pfdLocG: SVGGElement | null = null;
  private pfdLocDiamond: SVGPolygonElement | null = null;
  private pfdGsG: SVGGElement | null = null;
  private pfdGsDiamond: SVGPolygonElement | null = null;

  // Glass Cockpit ND (Nav) refs
  private ndCompassG: SVGGElement | null = null;
  private ndHdgBugG: SVGGElement | null = null;
  private ndCoursePtrG: SVGGElement | null = null;
  private ndHdgBoxTxt: SVGTextElement | null = null;
  private ndGsTxt: SVGTextElement | null = null;
  private ndWindTxt: SVGTextElement | null = null;
  private ndWpNameTxt: SVGTextElement | null = null;
  private ndWpDistTxt: SVGTextElement | null = null;
  private ndSrcTxt: SVGTextElement | null = null;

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
    if (this.pfdQnhTxt) {
      this.pfdQnhTxt.textContent = `QNH ${this.currentQnhHpa}`;
    }
  }

  private render(): void {
    this.container.innerHTML = '';
    this.hasGlass = Boolean(this.spec.autopilot);
    this.pfdHorizonG = null;
    this.ndCompassG = null;

    const status = document.createElement('div');
    status.className = 'status-strip';
    this.statusEl = status;
    this.container.appendChild(status);

    const row = document.createElement('div');
    row.className = this.hasGlass ? 'dial-row has-glass' : 'dial-row';

    if (this.hasGlass) {
      row.appendChild(this.buildGlassPfd());
      row.appendChild(this.buildGlassNd());
    }

    row.appendChild(this.buildAsi());
    row.appendChild(this.buildTurnSlip());
    row.appendChild(this.buildAltimeter());
    row.appendChild(this.buildHeading());
    row.appendChild(this.buildVsi());
    this.container.appendChild(row);
  }

  /** Glass Cockpit PFD: Artificial Horizon, Pitch Ladder, Bank Arc, IAS/ALT/VS, FMA, and ILS LOC/GS */
  private buildGlassPfd(): SVGSVGElement {
    const svg = el('svg', { viewBox: '0 0 212 142', class: 'glass-pfd-svg' });

    // Outer bezel
    svg.appendChild(
      el('rect', { x: 1.5, y: 1.5, width: 209, height: 139, rx: 7, fill: '#080e16', stroke: '#334155', 'stroke-width': 2 }),
    );

    // Clip path for artificial horizon window (cx=106, cy=72, w=104, h=86)
    const defs = el('defs', {});
    const clip = el('clipPath', { id: 'pfd-ah-clip' });
    clip.appendChild(el('rect', { x: 54, y: 24, width: 104, height: 92, rx: 5 }));
    defs.appendChild(clip);
    svg.appendChild(defs);

    const ahClip = el('g', { 'clip-path': 'url(#pfd-ah-clip)' });
    const horizonG = el('g', { transform: 'translate(106 70) rotate(0) translate(0 0)' });
    this.pfdHorizonG = horizonG;
    // Sky & ground halves
    horizonG.appendChild(el('rect', { x: -160, y: -180, width: 320, height: 180, fill: '#1e5aa8' }));
    horizonG.appendChild(el('rect', { x: -160, y: 0, width: 320, height: 180, fill: '#6c4524' }));
    horizonG.appendChild(el('line', { x1: -160, y1: 0, x2: 160, y2: 0, stroke: '#f8fafc', 'stroke-width': 1.4 }));
    // Pitch ladder ticks (2.4 px per degree)
    for (const deg of [-20, -15, -10, -5, 5, 10, 15, 20]) {
      const y = -deg * 2.4;
      const major = deg % 10 === 0;
      const hw = major ? 18 : 9;
      horizonG.appendChild(el('line', { x1: -hw, y1: y, x2: hw, y2: y, stroke: '#f8fafc', 'stroke-width': major ? 1.1 : 0.8 }));
      if (major) {
        horizonG.appendChild(el('text', { x: -hw - 3, y: y + 2.5, fill: '#f8fafc', 'font-size': 6.5, 'text-anchor': 'end', 'font-family': 'monospace' }, String(Math.abs(deg))));
        horizonG.appendChild(el('text', { x: hw + 3, y: y + 2.5, fill: '#f8fafc', 'font-size': 6.5, 'text-anchor': 'start', 'font-family': 'monospace' }, String(Math.abs(deg))));
      }
    }
    ahClip.appendChild(horizonG);

    // Top bank angle arc & roll pointer
    for (const b of [-45, -30, -20, -10, 0, 10, 20, 30, 45]) {
      const [bx1, by1] = polar(106, 70, b === 0 ? 40 : 41, b);
      const [bx2, by2] = polar(106, 70, 45, b);
      ahClip.appendChild(el('line', { x1: bx1, y1: by1, x2: bx2, y2: by2, stroke: '#f8fafc', 'stroke-width': b === 0 || Math.abs(b) === 30 ? 1.4 : 0.9 }));
    }
    const rollPtrG = el('g', { transform: 'rotate(0 106 70)' });
    this.pfdRollPtrG = rollPtrG;
    rollPtrG.appendChild(el('polygon', { points: '106,30 103,35 109,35', fill: '#facc15' }));
    ahClip.appendChild(rollPtrG);

    // Fixed yellow aircraft reference wings
    ahClip.appendChild(el('path', { d: 'M 81 70 H 97 V 74', fill: 'none', stroke: '#facc15', 'stroke-width': 2.2 }));
    ahClip.appendChild(el('path', { d: 'M 131 70 H 115 V 74', fill: 'none', stroke: '#facc15', 'stroke-width': 2.2 }));
    ahClip.appendChild(el('rect', { x: 104.5, y: 68.5, width: 3, height: 3, fill: '#facc15' }));
    svg.appendChild(ahClip);

    // Horizon window border
    svg.appendChild(el('rect', { x: 54, y: 24, width: 104, height: 92, rx: 5, fill: 'none', stroke: '#475569', 'stroke-width': 1 }));

    // Top FMA strip
    svg.appendChild(el('rect', { x: 6, y: 5, width: 200, height: 15, rx: 3, fill: '#0d1726', stroke: '#1e293b', 'stroke-width': 0.8 }));
    this.pfdFmaTxt = el('text', { x: 106, y: 15.5, fill: '#4ade80', 'font-size': 8.2, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, 'PFD · MANUAL');
    svg.appendChild(this.pfdFmaTxt);

    // Left Airspeed panel
    svg.appendChild(el('rect', { x: 6, y: 24, width: 44, height: 92, rx: 3, fill: '#0b1220', stroke: '#334155', 'stroke-width': 1 }));
    svg.appendChild(el('text', { x: 28, y: 34, fill: '#94a3b8', 'font-size': 6.5, 'text-anchor': 'middle', 'font-family': 'monospace' }, 'IAS KT'));
    this.pfdSpdBugTxt = el('text', { x: 28, y: 45, fill: '#38bdf8', 'font-size': 7.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '');
    svg.appendChild(this.pfdSpdBugTxt);
    svg.appendChild(el('rect', { x: 9, y: 58, width: 38, height: 22, rx: 2.5, fill: '#020617', stroke: '#6df5a0', 'stroke-width': 1.2 }));
    this.pfdIasTxt = el('text', { x: 28, y: 73, fill: '#6df5a0', 'font-size': 12.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '0');
    svg.appendChild(this.pfdIasTxt);

    // Right Altitude & V/S panel
    svg.appendChild(el('rect', { x: 162, y: 24, width: 44, height: 92, rx: 3, fill: '#0b1220', stroke: '#334155', 'stroke-width': 1 }));
    svg.appendChild(el('text', { x: 184, y: 34, fill: '#94a3b8', 'font-size': 6.5, 'text-anchor': 'middle', 'font-family': 'monospace' }, 'ALT FT'));
    this.pfdAltBugTxt = el('text', { x: 184, y: 45, fill: '#38bdf8', 'font-size': 7.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '');
    svg.appendChild(this.pfdAltBugTxt);
    svg.appendChild(el('rect', { x: 164, y: 58, width: 40, height: 22, rx: 2.5, fill: '#020617', stroke: '#6df5a0', 'stroke-width': 1.2 }));
    this.pfdAltTxt = el('text', { x: 184, y: 73, fill: '#6df5a0', 'font-size': 10.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '0');
    svg.appendChild(this.pfdAltTxt);
    this.pfdVsTxt = el('text', { x: 184, y: 95, fill: '#e2e8f0', 'font-size': 7.5, 'font-weight': '600', 'text-anchor': 'middle', 'font-family': 'monospace' }, '0 fpm');
    svg.appendChild(this.pfdVsTxt);
    this.pfdQnhTxt = el('text', { x: 184, y: 111, fill: '#38bdf8', 'font-size': 6.8, 'text-anchor': 'middle', 'font-family': 'monospace' }, `QNH ${this.currentQnhHpa}`);
    svg.appendChild(this.pfdQnhTxt);

    // Bottom heading strip
    svg.appendChild(el('rect', { x: 54, y: 120, width: 104, height: 16, rx: 3, fill: '#0b1220', stroke: '#334155', 'stroke-width': 0.9 }));
    this.pfdHdgTxt = el('text', { x: 106, y: 131.5, fill: '#f8fafc', 'font-size': 9.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, 'HDG 000°');
    svg.appendChild(this.pfdHdgTxt);

    // ILS Localizer scale (bottom of horizon window)
    const locG = el('g', { display: 'none' });
    this.pfdLocG = locG;
    locG.appendChild(el('line', { x1: 72, y1: 110, x2: 140, y2: 110, stroke: 'rgba(226,232,240,0.45)', 'stroke-width': 0.9 }));
    for (const dx of [-28, -14, 14, 28]) {
      locG.appendChild(el('circle', { cx: 106 + dx, cy: 110, r: 1.7, fill: 'none', stroke: '#e2e8f0', 'stroke-width': 0.9 }));
    }
    locG.appendChild(el('line', { x1: 106, y1: 106, x2: 106, y2: 114, stroke: '#facc15', 'stroke-width': 1.1 }));
    this.pfdLocDiamond = el('polygon', { points: '106,106 110,110 106,114 102,110', fill: '#e879f9', stroke: '#ffffff', 'stroke-width': 0.6 });
    locG.appendChild(this.pfdLocDiamond);
    svg.appendChild(locG);

    // ILS Glideslope scale (right inside horizon window)
    const gsG = el('g', { display: 'none' });
    this.pfdGsG = gsG;
    gsG.appendChild(el('line', { x1: 151, y1: 42, x2: 151, y2: 98, stroke: 'rgba(226,232,240,0.45)', 'stroke-width': 0.9 }));
    for (const dy of [-24, -12, 12, 24]) {
      gsG.appendChild(el('circle', { cx: 151, cy: 70 + dy, r: 1.7, fill: 'none', stroke: '#e2e8f0', 'stroke-width': 0.9 }));
    }
    gsG.appendChild(el('line', { x1: 147, y1: 70, x2: 155, y2: 70, stroke: '#facc15', 'stroke-width': 1.1 }));
    this.pfdGsDiamond = el('polygon', { points: '151,66 155,70 151,74 147,70', fill: '#e879f9', stroke: '#ffffff', 'stroke-width': 0.6 });
    gsG.appendChild(this.pfdGsDiamond);
    svg.appendChild(gsG);

    return svg;
  }

  /** Glass Cockpit ND (Navigation Display): Rotating Compass Rose, HDG Bug, Active Waypoint/Course, Wind & GS */
  private buildGlassNd(): SVGSVGElement {
    const svg = el('svg', { viewBox: '0 0 184 142', class: 'glass-nd-svg' });

    svg.appendChild(
      el('rect', { x: 1.5, y: 1.5, width: 181, height: 139, rx: 7, fill: '#080e16', stroke: '#334155', 'stroke-width': 2 }),
    );

    // Top-left GS & Wind
    this.ndGsTxt = el('text', { x: 8, y: 15, fill: '#4ade80', 'font-size': 8.2, 'font-weight': '700', 'font-family': 'monospace' }, 'GS 0');
    svg.appendChild(this.ndGsTxt);
    this.ndWindTxt = el('text', { x: 8, y: 25, fill: '#94a3b8', 'font-size': 7.2, 'font-family': 'monospace' }, 'WND 000°/0');
    svg.appendChild(this.ndWindTxt);

    // Top-right Active Waypoint / Destination
    this.ndWpNameTxt = el('text', { x: 176, y: 15, fill: '#f0abfc', 'font-size': 8.2, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, 'NO FPL');
    svg.appendChild(this.ndWpNameTxt);
    this.ndWpDistTxt = el('text', { x: 176, y: 25, fill: '#cbd5e1', 'font-size': 7.2, 'text-anchor': 'end', 'font-family': 'monospace' }, '');
    svg.appendChild(this.ndWpDistTxt);

    // Compass rose centered at (92, 79), radius 45
    const cx = 92;
    const cy = 79;
    const r = 45;
    svg.appendChild(el('circle', { cx, cy, r, fill: '#060b12', stroke: '#334155', 'stroke-width': 1.2 }));
    svg.appendChild(el('circle', { cx, cy, r: r * 0.52, fill: 'none', stroke: 'rgba(148,163,184,0.22)', 'stroke-width': 0.8, 'stroke-dasharray': '3 3' }));

    const compassG = el('g', { transform: `rotate(0 ${cx} ${cy})` });
    this.ndCompassG = compassG;
    const cardLabels: Record<number, string> = {
      0: 'N', 30: '3', 60: '6', 90: 'E', 120: '12', 150: '15',
      180: 'S', 210: '21', 240: '24', 270: 'W', 300: '30', 330: '33',
    };
    for (let deg = 0; deg < 360; deg += 10) {
      const major = deg % 30 === 0;
      const [x1, y1] = polar(cx, cy, major ? r - 6 : r - 3.5, deg);
      const [x2, y2] = polar(cx, cy, r, deg);
      compassG.appendChild(el('line', { x1, y1, x2, y2, stroke: '#cbd5e1', 'stroke-width': major ? 1.2 : 0.7 }));
      if (cardLabels[deg]) {
        const [tx, ty] = polar(cx, cy, r - 12, deg);
        compassG.appendChild(
          el('text', {
            x: tx,
            y: ty + 2.6,
            fill: deg % 90 === 0 ? '#7dd3fc' : '#e2e8f0',
            'font-size': deg % 90 === 0 ? 7.8 : 6.8,
            'font-weight': '700',
            'text-anchor': 'middle',
            'font-family': 'monospace',
            transform: `rotate(${deg} ${tx.toFixed(1)} ${ty.toFixed(1)})`,
          }, cardLabels[deg]),
        );
      }
    }

    // Cyan AP Heading Bug on the compass ring
    const hdgBugG = el('g', { transform: `rotate(0 ${cx} ${cy})` });
    this.ndHdgBugG = hdgBugG;
    hdgBugG.appendChild(el('polygon', { points: `${cx},${cy - r + 1} ${cx - 4},${cy - r - 4} ${cx + 4},${cy - r - 4}`, fill: '#38bdf8' }));
    compassG.appendChild(hdgBugG);

    // Magenta Course / Bearing pointer inside the compass rose
    const coursePtrG = el('g', { transform: `rotate(0 ${cx} ${cy})`, display: 'none' });
    this.ndCoursePtrG = coursePtrG;
    coursePtrG.appendChild(el('line', { x1: cx, y1: cy - r + 7, x2: cx, y2: cy + r - 12, stroke: '#f0abfc', 'stroke-width': 1.6, 'stroke-dasharray': '4 3' }));
    coursePtrG.appendChild(el('polygon', { points: `${cx},${cy - r + 6} ${cx - 3.5},${cy - r + 13} ${cx + 3.5},${cy - r + 13}`, fill: '#f0abfc' }));
    compassG.appendChild(coursePtrG);

    svg.appendChild(compassG);

    // Top digital heading box
    svg.appendChild(el('rect', { x: cx - 18, y: 20, width: 36, height: 14, rx: 2.5, fill: '#020617', stroke: '#facc15', 'stroke-width': 1.1 }));
    this.ndHdgBoxTxt = el('text', { x: cx, y: 30, fill: '#facc15', 'font-size': 9, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '000°');
    svg.appendChild(this.ndHdgBoxTxt);

    // Fixed yellow center aircraft symbol
    svg.appendChild(el('path', { d: `M ${cx} ${cy - 8} L ${cx} ${cy + 8} M ${cx - 9} ${cy} L ${cx + 9} ${cy} M ${cx - 3.5} ${cy + 6} L ${cx + 3.5} ${cy + 6}`, stroke: '#facc15', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));

    // Bottom Nav / ILS source line
    this.ndSrcTxt = el('text', { x: 92, y: 136, fill: '#7dd3fc', 'font-size': 7.5, 'font-weight': '600', 'text-anchor': 'middle', 'font-family': 'monospace' }, 'ND · HDG');
    svg.appendChild(this.ndSrcTxt);

    return svg;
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

  update(t: AircraftTelemetry, inputs: ControlInputs, glassCtx?: GlassNavContext): void {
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
    const hdgStr = `${String(Math.round(t.headingDeg) % 360).padStart(3, '0')}°`;
    this.hdgText.textContent = hdgStr;

    // VSI
    const vsiClamped = Math.max(-2000, Math.min(2000, t.vsiFpm));
    const vsiDeg = (vsiClamped / 2000) * 165; // relative to pointing left (270°)
    this.vsiNeedle.setAttribute('transform', `rotate(${vsiDeg.toFixed(1)} 60 60)`);

    // Glass Cockpit PFD & ND update
    if (this.hasGlass && this.pfdHorizonG && this.ndCompassG) {
      const pitchClamped = Math.max(-35, Math.min(35, t.pitchDeg));
      const pitchPx = pitchClamped * 2.4;
      this.pfdHorizonG.setAttribute(
        'transform',
        `translate(106 70) rotate(${(-t.rollDeg).toFixed(1)}) translate(0 ${pitchPx.toFixed(1)})`,
      );
      const rollPtrDeg = Math.max(-45, Math.min(45, -t.rollDeg));
      this.pfdRollPtrG?.setAttribute('transform', `rotate(${rollPtrDeg.toFixed(1)} 106 70)`);

      if (this.pfdIasTxt) this.pfdIasTxt.textContent = `${Math.round(t.iasKt)}`;
      if (this.pfdAltTxt) this.pfdAltTxt.textContent = `${Math.round(t.altitudeFt)}`;
      if (this.pfdHdgTxt) this.pfdHdgTxt.textContent = `HDG ${hdgStr}`;
      if (this.pfdVsTxt) {
        const vsR = Math.round(t.vsiFpm / 50) * 50;
        this.pfdVsTxt.textContent = `${vsR >= 0 ? '+' : ''}${vsR} fpm`;
      }

      if (glassCtx) {
        if (this.pfdFmaTxt) {
          this.pfdFmaTxt.textContent = glassCtx.fmaText ? glassCtx.fmaText.slice(0, 32) : 'PFD · MANUAL';
          this.pfdFmaTxt.setAttribute('fill', glassCtx.apEngaged ? '#4ade80' : '#94a3b8');
        }
        if (this.pfdSpdBugTxt) {
          this.pfdSpdBugTxt.textContent = glassCtx.atEngaged ? `▸${glassCtx.spdBugKt}` : '';
        }
        if (this.pfdAltBugTxt) {
          this.pfdAltBugTxt.textContent = glassCtx.apEngaged ? `▸${glassCtx.altBugFt}` : '';
        }

        // ILS Localizer & Glideslope diamonds on PFD
        const ils = glassCtx.ilsReading;
        if (ils && ils.locValid && this.pfdLocG && this.pfdLocDiamond) {
          this.pfdLocG.setAttribute('display', 'inline');
          const locX = 106 + Math.max(-1, Math.min(1, ils.locNorm)) * 28;
          this.pfdLocDiamond.setAttribute('points', `${locX.toFixed(1)},106 ${(locX + 4).toFixed(1)},110 ${locX.toFixed(1)},114 ${(locX - 4).toFixed(1)},110`);
        } else {
          this.pfdLocG?.setAttribute('display', 'none');
        }
        if (ils && ils.gsValid && this.pfdGsG && this.pfdGsDiamond) {
          this.pfdGsG.setAttribute('display', 'inline');
          const gsY = 70 - Math.max(-1, Math.min(1, ils.gsNorm)) * 24;
          this.pfdGsDiamond.setAttribute('points', `151,${(gsY - 4).toFixed(1)} 155,${gsY.toFixed(1)} 151,${(gsY + 4).toFixed(1)} 147,${gsY.toFixed(1)}`);
        } else {
          this.pfdGsG?.setAttribute('display', 'none');
        }

        // ND Compass Rose & HDG Bug
        this.ndCompassG.setAttribute('transform', `rotate(${(-t.headingDeg).toFixed(1)} 92 79)`);
        this.ndHdgBugG?.setAttribute('transform', `rotate(${glassCtx.hdgBugDeg.toFixed(1)} 92 79)`);
        if (this.ndHdgBoxTxt) this.ndHdgBoxTxt.textContent = hdgStr;
        if (this.ndGsTxt) this.ndGsTxt.textContent = `GS ${Math.round(t.gsKt)} KT`;
        if (this.ndWindTxt) {
          this.ndWindTxt.textContent =
            glassCtx.windSpeedKt < 2
              ? 'WND CALM'
              : `WND ${String(Math.round(glassCtx.windFromDeg) % 360).padStart(3, '0')}°/${Math.round(glassCtx.windSpeedKt)}`;
        }

        // Active waypoint / destination bearing & DME on ND
        const leg = glassCtx.activeLeg;
        const dest = glassCtx.destination;
        if (leg) {
          const distNm = leg.distM * M_TO_NM;
          const brgStr = String(Math.round(leg.bearingDeg) % 360).padStart(3, '0');
          if (this.ndWpNameTxt) this.ndWpNameTxt.textContent = leg.waypoint.label;
          if (this.ndWpDistTxt) this.ndWpDistTxt.textContent = `${brgStr}° · ${distNm.toFixed(1)} NM`;
          this.ndCoursePtrG?.setAttribute('display', 'inline');
          this.ndCoursePtrG?.setAttribute('transform', `rotate(${leg.bearingDeg.toFixed(1)} 92 79)`);
        } else if (dest) {
          const brg = ((Math.atan2(dest.x - glassCtx.acX, -(dest.z - glassCtx.acZ)) * RAD_TO_DEG) + 360) % 360;
          const distNm = Math.hypot(dest.x - glassCtx.acX, dest.z - glassCtx.acZ) * M_TO_NM;
          const brgStr = String(Math.round(brg) % 360).padStart(3, '0');
          if (this.ndWpNameTxt) this.ndWpNameTxt.textContent = `${dest.icao} ${dest.runwayIdent}`;
          if (this.ndWpDistTxt) this.ndWpDistTxt.textContent = `${brgStr}° · ${distNm.toFixed(1)} NM`;
          this.ndCoursePtrG?.setAttribute('display', 'inline');
          this.ndCoursePtrG?.setAttribute('transform', `rotate(${brg.toFixed(1)} 92 79)`);
        } else {
          if (this.ndWpNameTxt) this.ndWpNameTxt.textContent = 'NO FPL';
          if (this.ndWpDistTxt) this.ndWpDistTxt.textContent = '';
          this.ndCoursePtrG?.setAttribute('display', 'none');
        }

        if (this.ndSrcTxt) {
          if (glassCtx.activeIls) {
            const dme = ils && ils.inRange ? ` · ${ils.dmeNm.toFixed(1)} NM` : '';
            this.ndSrcTxt.textContent = `ILS ${glassCtx.activeIls.icao} ${glassCtx.activeIls.runwayIdent} ${glassCtx.activeIls.freqMhz.toFixed(2)}${dme}`;
          } else {
            this.ndSrcTxt.textContent = `HDG BUG ${String(glassCtx.hdgBugDeg).padStart(3, '0')}°`;
          }
        }
      }
    }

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
