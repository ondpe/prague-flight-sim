import type { AircraftSpec } from '../aircraft/types';
import type { ActiveNavLeg } from '../nav/flightPlan';
import type { IlsReading } from '../nav/ils';
import type { AircraftTelemetry, ControlInputs } from '../physics/fdm';
import { DEG_TO_RAD, KT_TO_MPS, M_TO_FT, M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { FlightDestination, FlightPlanSnapshot, IlsStation } from '../world/types';
import { makeFloatingPanel } from './floatingPanel';

export interface GlassNavContext {
  acX: number;
  acZ: number;
  ilsReading: IlsReading | null;
  activeIls: IlsStation | null;
  activeLeg: ActiveNavLeg | null;
  destination: FlightDestination | null;
  flightPlan: FlightPlanSnapshot | null;
  cruiseAltFt?: number | null;
  windFromDeg: number;
  windSpeedKt: number;
  fmaText: string;
  apEngaged: boolean;
  apLateralMode?: 'OFF' | 'HDG' | 'NAV' | 'ILS';
  hdgBugDeg: number;
  altBugFt: number;
  spdBugKt: number;
  atEngaged: boolean;
}

const ND_RANGES_NM = [10, 20, 40, 80, 160, 320] as const;
const ND_CX = 100;
const ND_CY = 166;
const ND_ARC_R = 118;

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
  private cockpitMode: 'airbus' | 'garmin' | 'analog' = 'analog';
  private hasGlass = false;
  private ndRangeIdx = 2; // Default 40 NM
  private readonly onSkipWaypoint?: () => void;

  private asiNeedle: SVGLineElement | null = null;
  private asiText: SVGTextElement | null = null;
  private tcPlane: SVGGElement | null = null;
  private slipBall: SVGCircleElement | null = null;
  private altShort: SVGLineElement | null = null;
  private altLong: SVGLineElement | null = null;
  private altText: SVGTextElement | null = null;
  private altQnhText: SVGTextElement | null = null;
  private hdgCard: SVGGElement | null = null;
  private hdgText: SVGTextElement | null = null;
  private vsiNeedle: SVGLineElement | null = null;
  private statusEl!: HTMLElement;
  private currentQnhHpa = 1013;
  private lastStatusHtml = '';
  private smoothTurnRateDegS = 0;

  // Glass Cockpit PFD refs
  private pfdHorizonG: SVGGElement | null = null;
  private pfdRollPtrG: SVGGElement | null = null;
  private pfdSpdTapeG: SVGGElement | null = null;
  private pfdSpdOverlayG: SVGGElement | null = null;
  private lastSpdOverlayKey = '';
  private currentVmaxKt = 350;
  private pfdAltTapeG: SVGGElement | null = null;
  private pfdHdgTapeG: SVGGElement | null = null;
  private pfdFmaSpdTxt: SVGTextElement | null = null;
  private pfdFmaVertTxt: SVGTextElement | null = null;
  private pfdFmaLatTxt: SVGTextElement | null = null;
  private pfdFmaApTxt: SVGTextElement | null = null;
  private pfdIasTxt: SVGTextElement | null = null;
  private pfdSpdBugTxt: SVGTextElement | null = null;
  private pfdAltTxt: SVGTextElement | null = null;
  private pfdAltBugTxt: SVGTextElement | null = null;
  private pfdVsBar: SVGLineElement | null = null;
  private pfdVsTxt: SVGTextElement | null = null;
  private pfdQnhTxt: SVGTextElement | null = null;
  private pfdIlsTxt1: SVGTextElement | null = null;
  private pfdIlsTxt2: SVGTextElement | null = null;
  private pfdLocG: SVGGElement | null = null;
  private pfdLocDiamond: SVGPolygonElement | null = null;
  private pfdGsG: SVGGElement | null = null;
  private pfdGsDiamond: SVGPolygonElement | null = null;

  // Glass Cockpit ND (ARC Nav Map) refs
  private ndCompassG: SVGGElement | null = null;
  private ndHdgBugG: SVGGElement | null = null;
  private ndRouteG: SVGGElement | null = null;
  private ndHdgBoxTxt: SVGTextElement | null = null;
  private ndGsTxt: SVGTextElement | null = null;
  private ndWindTxt: SVGTextElement | null = null;
  private ndWindArrowG: SVGGElement | null = null;
  private ndWpNameTxt: SVGTextElement | null = null;
  private ndWpDistTxt: SVGTextElement | null = null;
  private ndRingInnerTxt: SVGTextElement | null = null;
  private ndRingMidTxt: SVGTextElement | null = null;
  private ndRangeBadgeTxt: SVGTextElement | null = null;
  private ndVorTxt: SVGTextElement | null = null;
  private ndSkipBtn: HTMLButtonElement | null = null;
  private lastRouteRedrawMs = 0;

  private readonly contentEl: HTMLElement;

  constructor(container: HTMLElement, spec: AircraftSpec, onSkipWaypoint?: () => void) {
    this.container = container;
    this.spec = spec;
    this.onSkipWaypoint = onSkipWaypoint;
    this.container.innerHTML = '';
    this.contentEl = document.createElement('div');
    this.contentEl.className = 'instrument-panel-inner';
    this.container.appendChild(this.contentEl);
    this.render();
    makeFloatingPanel({
      id: 'instrument-panel',
      el: this.container,
      resizeMode: 'scale',
      minScale: 0.65,
      maxScale: 1.75,
    });
  }

  get ndRangeNm(): number {
    return ND_RANGES_NM[this.ndRangeIdx];
  }

  /** Cycle ND map zoom range: X zooms in (smaller NM), Shift+X zooms out (larger NM) */
  cycleNdRange(zoomOut = false): number {
    const n = ND_RANGES_NM.length;
    this.ndRangeIdx = zoomOut ? (this.ndRangeIdx + 1) % n : (this.ndRangeIdx - 1 + n) % n;
    this.updateNdRangeLabels();
    this.lastRouteRedrawMs = 0;
    return this.ndRangeNm;
  }

  private updateNdRangeLabels(): void {
    const r = this.ndRangeNm;
    const rInner = Math.round(r * 0.35);
    const rMid = Math.round(r * 0.7);
    if (this.ndRingInnerTxt) this.ndRingInnerTxt.textContent = String(rInner);
    if (this.ndRingMidTxt) this.ndRingMidTxt.textContent = String(rMid);
    if (this.ndRangeBadgeTxt) this.ndRangeBadgeTxt.textContent = `${r} NM [X]`;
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

  private detectCockpitMode(spec: AircraftSpec): 'airbus' | 'garmin' | 'analog' {
    if (spec.id === 'airbusA320' || spec.id === 'airbusA220') return 'airbus';
    if (spec.autopilot || spec.id === 'sharkUl') return 'garmin';
    return 'analog';
  }

  private render(): void {
    this.contentEl.innerHTML = '';
    this.cockpitMode = this.detectCockpitMode(this.spec);
    this.hasGlass = this.cockpitMode !== 'analog';

    this.asiNeedle = null;
    this.asiText = null;
    this.tcPlane = null;
    this.slipBall = null;
    this.altShort = null;
    this.altLong = null;
    this.altText = null;
    this.altQnhText = null;
    this.hdgCard = null;
    this.hdgText = null;
    this.vsiNeedle = null;

    this.pfdHorizonG = null;
    this.pfdSpdOverlayG = null;
    this.lastSpdOverlayKey = '';
    this.ndCompassG = null;
    this.ndRouteG = null;
    this.ndSkipBtn = null;
    this.lastRouteRedrawMs = 0;

    const statusRow = document.createElement('div');
    statusRow.className = 'status-row';
    const status = document.createElement('div');
    status.className = 'status-strip';
    this.statusEl = status;
    statusRow.appendChild(status);

    if (this.onSkipWaypoint) {
      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'badge nd-skip-btn hidden';
      skipBtn.title = 'Přeskočit aktivní waypoint';
      skipBtn.textContent = 'SKIP WP ⏭';
      skipBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        skipBtn.blur();
        this.onSkipWaypoint?.();
      });
      statusRow.appendChild(skipBtn);
      this.ndSkipBtn = skipBtn;
    }
    this.contentEl.appendChild(statusRow);

    const row = document.createElement('div');
    row.className = this.hasGlass ? `dial-row has-glass glass-${this.cockpitMode}` : 'dial-row analog-only';

    if (this.hasGlass) {
      row.appendChild(this.buildGlassPfd());
      const ndWrap = document.createElement('div');
      ndWrap.className = 'glass-nd-wrap';
      ndWrap.appendChild(this.buildGlassNd());
      row.appendChild(ndWrap);
    } else {
      row.appendChild(this.buildAsi());
      row.appendChild(this.buildTurnSlip());
      row.appendChild(this.buildAltimeter());
      row.appendChild(this.buildHeading());
      row.appendChild(this.buildVsi());
    }
    this.contentEl.appendChild(row);
  }

  /** Clean frameless airliner Glass Cockpit PFD (200x200): FMA, Attitude Sphere, Scrolling IAS/ALT/HDG Tapes & ILS */
  private buildGlassPfd(): SVGSVGElement {
    const svg = el('svg', { viewBox: '0 0 200 200', class: 'glass-pfd-svg' });

    const isGarmin = this.cockpitMode === 'garmin';
    // Full-bleed dark screen (Airbus A320 EIS2 vs Garmin G1000)
    svg.appendChild(
      el('rect', {
        x: 0.75,
        y: 0.75,
        width: 198.5,
        height: 198.5,
        rx: 6,
        fill: isGarmin ? '#06101f' : '#030712',
        stroke: isGarmin ? '#1e3a5f' : '#243244',
        'stroke-width': 1.2,
      }),
    );

    const defs = el('defs', {});
    const ahClipPath = el('clipPath', { id: 'pfd-ah-clip' });
    ahClipPath.appendChild(
      isGarmin
        ? el('rect', { x: 4, y: 29, width: 192, height: 139, rx: 4 })
        : el('rect', { x: 48, y: 36, width: 96, height: 112, rx: 28 }),
    );
    defs.appendChild(ahClipPath);

    const spdClipPath = el('clipPath', { id: 'pfd-spd-clip' });
    spdClipPath.appendChild(el('rect', { x: 10, y: 40, width: 32, height: 110 }));
    defs.appendChild(spdClipPath);

    // Authentic Airbus red/black barber-pole pattern for Vmo/Vfe overspeed band
    const barberPat = el('pattern', {
      id: 'pfd-barber-pole',
      width: 4,
      height: 6,
      patternUnits: 'userSpaceOnUse',
    });
    barberPat.appendChild(el('rect', { x: 0, y: 0, width: 4, height: 3, fill: '#ef4444' }));
    barberPat.appendChild(el('rect', { x: 0, y: 3, width: 4, height: 3, fill: '#090d16' }));
    defs.appendChild(barberPat);

    const altClipPath = el('clipPath', { id: 'pfd-alt-clip' });
    altClipPath.appendChild(el('rect', { x: 150, y: 40, width: 32, height: 110 }));
    defs.appendChild(altClipPath);

    const hdgClipPath = el('clipPath', { id: 'pfd-hdg-clip' });
    hdgClipPath.appendChild(el('rect', { x: 48, y: 170, width: 96, height: 19 }));
    defs.appendChild(hdgClipPath);
    svg.appendChild(defs);

    // 1. Top 4-column FMA / Garmin AP status bar (y=9..28)
    if (isGarmin) {
      svg.appendChild(el('rect', { x: 4, y: 5, width: 192, height: 22, rx: 3, fill: '#020814', stroke: '#1e3a5f', 'stroke-width': 0.8 }));
    }
    svg.appendChild(el('line', { x1: 52, y1: 10, x2: 52, y2: 26, stroke: '#334155', 'stroke-width': 0.9 }));
    svg.appendChild(el('line', { x1: 99, y1: 10, x2: 99, y2: 26, stroke: '#334155', 'stroke-width': 0.9 }));
    svg.appendChild(el('line', { x1: 146, y1: 10, x2: 146, y2: 26, stroke: '#334155', 'stroke-width': 0.9 }));
    this.pfdFmaSpdTxt = el('text', { x: 30, y: 20, fill: isGarmin ? '#38bdf8' : '#4ade80', 'font-size': 7.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, 'MAN');
    this.pfdFmaVertTxt = el('text', { x: 75.5, y: 20, fill: '#4ade80', 'font-size': 7.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, 'ALT');
    this.pfdFmaLatTxt = el('text', { x: 122.5, y: 20, fill: isGarmin ? '#e879f9' : '#4ade80', 'font-size': 7.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, 'HDG');
    this.pfdFmaApTxt = el('text', { x: 170, y: 20, fill: '#e2e8f0', 'font-size': 7.2, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, isGarmin ? 'G1000' : 'FD');
    svg.appendChild(this.pfdFmaSpdTxt);
    svg.appendChild(this.pfdFmaVertTxt);
    svg.appendChild(this.pfdFmaLatTxt);
    svg.appendChild(this.pfdFmaApTxt);

    // 2. Center Artificial Horizon (cx=96, cy=92)
    const ahCx = 96;
    const ahCy = 92;
    const ahClip = el('g', { 'clip-path': 'url(#pfd-ah-clip)' });
    const horizonG = el('g', { transform: `translate(${ahCx} ${ahCy}) rotate(0) translate(0 0)` });
    this.pfdHorizonG = horizonG;
    horizonG.appendChild(el('rect', { x: -220, y: -220, width: 440, height: 220, fill: isGarmin ? '#1976d2' : '#1674b8' }));
    horizonG.appendChild(el('rect', { x: -220, y: 0, width: 440, height: 220, fill: isGarmin ? '#7a4b1e' : '#8a5523' }));
    horizonG.appendChild(el('line', { x1: -220, y1: 0, x2: 220, y2: 0, stroke: '#ffffff', 'stroke-width': 1.5 }));
    for (const deg of [-20, -15, -10, -5, 5, 10, 15, 20]) {
      const y = -deg * 2.5;
      const major = deg % 10 === 0;
      const hw = major ? 17 : 8;
      horizonG.appendChild(el('line', { x1: -hw, y1: y, x2: hw, y2: y, stroke: '#f8fafc', 'stroke-width': major ? 1.1 : 0.8 }));
      if (major) {
        horizonG.appendChild(el('text', { x: -hw - 3, y: y + 2.5, fill: '#f8fafc', 'font-size': 6.5, 'text-anchor': 'end', 'font-family': 'monospace' }, String(Math.abs(deg))));
        horizonG.appendChild(el('text', { x: hw + 3, y: y + 2.5, fill: '#f8fafc', 'font-size': 6.5, 'text-anchor': 'start', 'font-family': 'monospace' }, String(Math.abs(deg))));
      }
    }
    ahClip.appendChild(horizonG);

    // Top bank angle arc & yellow roll triangle
    for (const b of [-45, -30, -20, -10, 0, 10, 20, 30, 45]) {
      const [bx1, by1] = polar(ahCx, ahCy, b === 0 ? 45 : 46, b);
      const [bx2, by2] = polar(ahCx, ahCy, 50, b);
      ahClip.appendChild(el('line', { x1: bx1, y1: by1, x2: bx2, y2: by2, stroke: '#f8fafc', 'stroke-width': b === 0 || Math.abs(b) === 30 ? 1.4 : 0.9 }));
    }
    const rollPtrG = el('g', { transform: `rotate(0 ${ahCx} ${ahCy})` });
    this.pfdRollPtrG = rollPtrG;
    rollPtrG.appendChild(el('polygon', { points: `${ahCx},${ahCy - 45} ${ahCx - 3.5},${ahCy - 39} ${ahCx + 3.5},${ahCy - 39}`, fill: '#facc15' }));
    ahClip.appendChild(rollPtrG);

    // Fixed yellow aircraft reference symbol: Garmin G1000 chevron vs Airbus A320 square bars
    if (isGarmin) {
      ahClip.appendChild(
        el('polygon', {
          points: `${ahCx},${ahCy} ${ahCx - 20},${ahCy + 8} ${ahCx - 14},${ahCy + 8} ${ahCx},${ahCy + 2.5} ${ahCx + 14},${ahCy + 8} ${ahCx + 20},${ahCy + 8}`,
          fill: '#facc15',
          stroke: '#0f172a',
          'stroke-width': 0.7,
        }),
      );
      ahClip.appendChild(el('rect', { x: ahCx - 28, y: ahCy - 1.2, width: 7, height: 2.4, fill: '#facc15' }));
      ahClip.appendChild(el('rect', { x: ahCx + 21, y: ahCy - 1.2, width: 7, height: 2.4, fill: '#facc15' }));
    } else {
      ahClip.appendChild(el('path', { d: `M ${ahCx - 25} ${ahCy} H ${ahCx - 9} V ${ahCy + 4.5}`, fill: 'none', stroke: '#facc15', 'stroke-width': 2.3 }));
      ahClip.appendChild(el('path', { d: `M ${ahCx + 25} ${ahCy} H ${ahCx + 9} V ${ahCy + 4.5}`, fill: 'none', stroke: '#facc15', 'stroke-width': 2.3 }));
      ahClip.appendChild(el('rect', { x: ahCx - 2, y: ahCy - 2, width: 4, height: 4, fill: 'none', stroke: '#facc15', 'stroke-width': 1.4 }));
    }
    svg.appendChild(ahClip);
    if (!isGarmin) {
      svg.appendChild(el('rect', { x: 48, y: 36, width: 96, height: 112, rx: 28, fill: 'none', stroke: '#475569', 'stroke-width': 0.9 }));
    }

    // 3. Left Scrolling Airspeed Tape (x=10..42, y=40..150, 0.9 px per knot)
    svg.appendChild(el('rect', { x: 10, y: 40, width: 32, height: 110, fill: '#17202e', stroke: '#475569', 'stroke-width': 0.9 }));
    this.pfdSpdBugTxt = el('text', { x: 26, y: 36, fill: '#38bdf8', 'font-size': 7.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '');
    svg.appendChild(this.pfdSpdBugTxt);
    const spdClip = el('g', { 'clip-path': 'url(#pfd-spd-clip)' });
    const spdTapeG = el('g', {});
    this.pfdSpdTapeG = spdTapeG;
    for (let kt = 0; kt <= 440; kt += 10) {
      const y = -kt * 0.9;
      const major = kt % 20 === 0;
      spdTapeG.appendChild(el('line', { x1: major ? 35 : 38, y1: y, x2: 42, y2: y, stroke: '#cbd5e1', 'stroke-width': major ? 1.1 : 0.7 }));
      if (major) {
        spdTapeG.appendChild(el('text', { x: 33, y: y + 2.8, fill: '#e2e8f0', 'font-size': 7.5, 'text-anchor': 'end', 'font-family': 'monospace' }, String(kt)));
      }
    }
    this.pfdSpdOverlayG = el('g', {});
    spdTapeG.appendChild(this.pfdSpdOverlayG);
    spdClip.appendChild(spdTapeG);
    svg.appendChild(spdClip);
    // Fixed IAS digital box
    svg.appendChild(el('rect', { x: 9, y: 84, width: 33, height: 17, rx: 1.5, fill: '#020617', stroke: '#facc15', 'stroke-width': 1.2 }));
    svg.appendChild(el('polygon', { points: '42,92.5 46,89.5 46,95.5', fill: '#facc15' }));
    this.pfdIasTxt = el('text', { x: 25.5, y: 96, fill: '#4ade80', 'font-size': 10, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '0');
    svg.appendChild(this.pfdIasTxt);

    // 4. Right Scrolling Altitude Tape (x=150..182, y=40..150, 0.04 px per ft = 20 px per 500 ft)
    svg.appendChild(el('rect', { x: 150, y: 40, width: 32, height: 110, fill: '#17202e', stroke: '#475569', 'stroke-width': 0.9 }));
    this.pfdAltBugTxt = el('text', { x: 166, y: 36, fill: '#38bdf8', 'font-size': 7.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '');
    svg.appendChild(this.pfdAltBugTxt);
    const altClip = el('g', { 'clip-path': 'url(#pfd-alt-clip)' });
    const altTapeG = el('g', {});
    this.pfdAltTapeG = altTapeG;
    for (let ft = 0; ft <= 45000; ft += 250) {
      const y = -ft * 0.04;
      const major = ft % 500 === 0;
      altTapeG.appendChild(el('line', { x1: 150, y1: y, x2: major ? 156 : 153, y2: y, stroke: '#cbd5e1', 'stroke-width': major ? 1.1 : 0.7 }));
      if (major) {
        const lbl = ft >= 10000 ? `${Math.round(ft / 100)}` : String(ft).padStart(3, '0');
        altTapeG.appendChild(el('text', { x: 158, y: y + 2.6, fill: '#e2e8f0', 'font-size': 6.8, 'text-anchor': 'start', 'font-family': 'monospace' }, lbl));
      }
    }
    altClip.appendChild(altTapeG);
    svg.appendChild(altClip);
    // Fixed ALT digital box
    svg.appendChild(el('rect', { x: 149, y: 84, width: 34, height: 17, rx: 1.5, fill: '#020617', stroke: '#facc15', 'stroke-width': 1.2 }));
    this.pfdAltTxt = el('text', { x: 166, y: 95.8, fill: '#4ade80', 'font-size': 8.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '0');
    svg.appendChild(this.pfdAltTxt);

    // 5. Far-right VSI strip (x=185..192, y=46..144)
    svg.appendChild(el('rect', { x: 185, y: 46, width: 7, height: 98, fill: '#111827', stroke: '#334155', 'stroke-width': 0.7 }));
    svg.appendChild(el('line', { x1: 185, y1: 95, x2: 192, y2: 95, stroke: '#facc15', 'stroke-width': 1 }));
    this.pfdVsBar = el('line', { x1: 188.5, y1: 95, x2: 188.5, y2: 95, stroke: '#4ade80', 'stroke-width': 3.2, 'stroke-linecap': 'round' });
    svg.appendChild(this.pfdVsBar);
    this.pfdVsTxt = el('text', { x: 170, y: 161, fill: '#4ade80', 'font-size': 7, 'font-weight': '600', 'text-anchor': 'middle', 'font-family': 'monospace' }, '0 fpm');
    svg.appendChild(this.pfdVsTxt);

    // 6. Bottom Scrolling Heading Tape (x=48..144, y=170..189, 1.5 px per deg)
    svg.appendChild(el('rect', { x: 48, y: 170, width: 96, height: 19, fill: '#17202e', stroke: '#475569', 'stroke-width': 0.9 }));
    const hdgClip = el('g', { 'clip-path': 'url(#pfd-hdg-clip)' });
    const hdgTapeG = el('g', {});
    this.pfdHdgTapeG = hdgTapeG;
    for (let deg = -60; deg <= 420; deg += 5) {
      const x = deg * 1.5;
      const major = deg % 10 === 0;
      hdgTapeG.appendChild(el('line', { x1: x, y1: 170, x2: x, y2: major ? 175.5 : 173.5, stroke: '#e2e8f0', 'stroke-width': major ? 1.1 : 0.7 }));
      if (major) {
        const norm = (((deg % 360) + 360) % 360) / 10;
        hdgTapeG.appendChild(el('text', { x, y: 185, fill: '#e2e8f0', 'font-size': 7.5, 'font-weight': '600', 'text-anchor': 'middle', 'font-family': 'monospace' }, String(norm).padStart(2, '0')));
      }
    }
    hdgClip.appendChild(hdgTapeG);
    svg.appendChild(hdgClip);
    svg.appendChild(el('polygon', { points: '96,170 93,165 99,165', fill: '#facc15' }));
    svg.appendChild(el('line', { x1: 96, y1: 170, x2: 96, y2: 189, stroke: '#facc15', 'stroke-width': 1.2 }));

    // 7. Bottom-left ILS info & Bottom-right QNH
    this.pfdIlsTxt1 = el('text', { x: 10, y: 168, fill: '#e879f9', 'font-size': 6.8, 'font-weight': '700', 'font-family': 'monospace' }, '');
    this.pfdIlsTxt2 = el('text', { x: 10, y: 177, fill: '#e879f9', 'font-size': 6.5, 'font-family': 'monospace' }, '');
    svg.appendChild(this.pfdIlsTxt1);
    svg.appendChild(this.pfdIlsTxt2);
    this.pfdQnhTxt = el('text', { x: 190, y: 185, fill: '#38bdf8', 'font-size': 7.2, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, `QNH ${this.currentQnhHpa}`);
    svg.appendChild(this.pfdQnhTxt);

    // 8. ILS Localizer scale (below attitude sphere, y=156)
    const locG = el('g', { display: 'none' });
    this.pfdLocG = locG;
    locG.appendChild(el('line', { x1: 62, y1: 156, x2: 130, y2: 156, stroke: 'rgba(226,232,240,0.45)', 'stroke-width': 0.9 }));
    for (const dx of [-28, -14, 14, 28]) {
      locG.appendChild(el('circle', { cx: 96 + dx, cy: 156, r: 1.8, fill: 'none', stroke: '#e2e8f0', 'stroke-width': 0.9 }));
    }
    locG.appendChild(el('line', { x1: 96, y1: 152, x2: 96, y2: 160, stroke: '#facc15', 'stroke-width': 1.1 }));
    this.pfdLocDiamond = el('polygon', { points: '96,152 100,156 96,160 92,156', fill: '#e879f9', stroke: '#ffffff', 'stroke-width': 0.6 });
    locG.appendChild(this.pfdLocDiamond);
    svg.appendChild(locG);

    // 9. ILS Glideslope scale (right of attitude sphere, x=145)
    const gsG = el('g', { display: 'none' });
    this.pfdGsG = gsG;
    gsG.appendChild(el('line', { x1: 146, y1: 62, x2: 146, y2: 122, stroke: 'rgba(226,232,240,0.45)', 'stroke-width': 0.9 }));
    for (const dy of [-26, -13, 13, 26]) {
      gsG.appendChild(el('circle', { cx: 146, cy: 92 + dy, r: 1.8, fill: 'none', stroke: '#e2e8f0', 'stroke-width': 0.9 }));
    }
    gsG.appendChild(el('line', { x1: 142, y1: 92, x2: 150, y2: 92, stroke: '#facc15', 'stroke-width': 1.1 }));
    this.pfdGsDiamond = el('polygon', { points: '146,88 150,92 146,96 142,92', fill: '#e879f9', stroke: '#ffffff', 'stroke-width': 0.6 });
    gsG.appendChild(this.pfdGsDiamond);
    svg.appendChild(gsG);

    return svg;
  }

  /** Clean frameless airliner Glass Cockpit ND (200x200) in ARC mode with live magenta flight plan & X-key zoom */
  private buildGlassNd(): SVGSVGElement {
    const svg = el('svg', { viewBox: '0 0 200 200', class: 'glass-nd-svg' });
    svg.setAttribute('title', 'Navigační displej ND — klikni nebo stiskni [X] pro změnu přiblížení');
    svg.addEventListener('click', () => this.cycleNdRange());

    // Full-bleed dark screen (no bulky bezel)
    svg.appendChild(
      el('rect', { x: 0.75, y: 0.75, width: 198.5, height: 198.5, rx: 6, fill: '#030712', stroke: '#243244', 'stroke-width': 1.2 }),
    );

    const defs = el('defs', {});
    const ndClip = el('clipPath', { id: 'nd-arc-clip' });
    ndClip.appendChild(el('rect', { x: 8, y: 31, width: 184, height: 154, rx: 3 }));
    defs.appendChild(ndClip);
    svg.appendChild(defs);

    // Top-left GS / TAS & Wind with rotating wind arrow
    this.ndGsTxt = el('text', { x: 11, y: 17, fill: '#4ade80', 'font-size': 7.5, 'font-weight': '700', 'font-family': 'monospace' }, 'GS 0  TAS 0');
    svg.appendChild(this.ndGsTxt);
    this.ndWindTxt = el('text', { x: 11, y: 26, fill: '#4ade80', 'font-size': 7.2, 'font-family': 'monospace' }, '000°/0');
    svg.appendChild(this.ndWindTxt);
    const windArrG = el('g', { transform: 'translate(16 33) rotate(0)' });
    this.ndWindArrowG = windArrG;
    windArrG.appendChild(el('line', { x1: 0, y1: -5, x2: 0, y2: 5, stroke: '#4ade80', 'stroke-width': 1.2 }));
    windArrG.appendChild(el('polygon', { points: '0,6 -2.5,2 2.5,2', fill: '#4ade80' }));
    svg.appendChild(windArrG);

    // Top-right Active Waypoint & DME (Airbus: white TO-WPT; Garmin: magenta active WPT)
    const wpHeaderColor = this.cockpitMode === 'airbus' ? '#ffffff' : '#f0abfc';
    this.ndWpNameTxt = el('text', { x: 189, y: 17, fill: wpHeaderColor, 'font-size': 7.8, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, 'NO FPL');
    svg.appendChild(this.ndWpNameTxt);
    this.ndWpDistTxt = el('text', { x: 189, y: 26, fill: '#4ade80', 'font-size': 7.2, 'text-anchor': 'end', 'font-family': 'monospace' }, '');
    svg.appendChild(this.ndWpDistTxt);

    // Clipped ARC Map area
    const mapArea = el('g', { 'clip-path': 'url(#nd-arc-clip)' });

    // Concentric dashed range rings around aircraft (ND_CX, ND_CY)
    const rInner = ND_ARC_R * 0.35;
    const rMid = ND_ARC_R * 0.70;
    mapArea.appendChild(el('circle', { cx: ND_CX, cy: ND_CY, r: rInner, fill: 'none', stroke: 'rgba(203,213,225,0.42)', 'stroke-width': 0.9, 'stroke-dasharray': '4 3' }));
    mapArea.appendChild(el('circle', { cx: ND_CX, cy: ND_CY, r: rMid, fill: 'none', stroke: 'rgba(203,213,225,0.48)', 'stroke-width': 0.9, 'stroke-dasharray': '4 3' }));
    mapArea.appendChild(el('circle', { cx: ND_CX, cy: ND_CY, r: ND_ARC_R, fill: 'none', stroke: '#e2e8f0', 'stroke-width': 1.2 }));

    // Range ring labels
    const [ix, iy] = polar(ND_CX, ND_CY, rInner, 315);
    const [mx, my] = polar(ND_CX, ND_CY, rMid, 315);
    this.ndRingInnerTxt = el('text', { x: ix - 2, y: iy + 3, fill: '#38bdf8', 'font-size': 6.8, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, '14');
    this.ndRingMidTxt = el('text', { x: mx - 2, y: my + 3, fill: '#38bdf8', 'font-size': 6.8, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, '28');
    mapArea.appendChild(this.ndRingInnerTxt);
    mapArea.appendChild(this.ndRingMidTxt);

    // Rotating compass arc ticks + labels + cyan HDG bug
    const compassG = el('g', { transform: `rotate(0 ${ND_CX} ${ND_CY})` });
    this.ndCompassG = compassG;
    for (let deg = 0; deg < 360; deg += 5) {
      const major = deg % 10 === 0;
      const [x1, y1] = polar(ND_CX, ND_CY, ND_ARC_R, deg);
      const [x2, y2] = polar(ND_CX, ND_CY, major ? ND_ARC_R + 5 : ND_ARC_R + 2.8, deg);
      compassG.appendChild(el('line', { x1, y1, x2, y2, stroke: '#f8fafc', 'stroke-width': major ? 1.1 : 0.7 }));
      if (major) {
        const [tx, ty] = polar(ND_CX, ND_CY, ND_ARC_R + 11.5, deg);
        const lbl = deg === 0 ? '0' : String(deg / 10);
        compassG.appendChild(
          el('text', {
            x: tx,
            y: ty + 2.5,
            fill: '#f8fafc',
            'font-size': deg % 30 === 0 ? 7.8 : 6.6,
            'font-weight': deg % 30 === 0 ? '700' : '500',
            'text-anchor': 'middle',
            'font-family': 'monospace',
            transform: `rotate(${deg} ${tx.toFixed(1)} ${ty.toFixed(1)})`,
          }, lbl),
        );
      }
    }
    const hdgBugG = el('g', { transform: `rotate(0 ${ND_CX} ${ND_CY})` });
    this.ndHdgBugG = hdgBugG;
    hdgBugG.appendChild(el('polygon', { points: `${ND_CX},${ND_CY - ND_ARC_R} ${ND_CX - 4},${ND_CY - ND_ARC_R - 6} ${ND_CX + 4},${ND_CY - ND_ARC_R - 6}`, fill: '#38bdf8' }));
    compassG.appendChild(hdgBugG);
    mapArea.appendChild(compassG);

    // Dynamic Magenta Flight Plan Route Layer (populated in update())
    this.ndRouteG = el('g', {});
    mapArea.appendChild(this.ndRouteG);

    // Fixed yellow center lubber line & aircraft symbol at (ND_CX, ND_CY)
    mapArea.appendChild(el('line', { x1: ND_CX, y1: ND_CY - ND_ARC_R - 2, x2: ND_CX, y2: ND_CY - ND_ARC_R + 7, stroke: '#facc15', 'stroke-width': 1.8 }));
    mapArea.appendChild(el('path', { d: `M ${ND_CX} ${ND_CY - 8} L ${ND_CX} ${ND_CY + 8} M ${ND_CX - 9} ${ND_CY - 1} L ${ND_CX + 9} ${ND_CY - 1} M ${ND_CX - 4} ${ND_CY + 6} L ${ND_CX + 4} ${ND_CY + 6}`, stroke: '#facc15', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));

    svg.appendChild(mapArea);

    // Top digital heading readout box
    svg.appendChild(el('rect', { x: ND_CX - 18, y: 11, width: 36, height: 13, rx: 2, fill: '#020617', stroke: '#facc15', 'stroke-width': 1 }));
    this.ndHdgBoxTxt = el('text', { x: ND_CX, y: 20.5, fill: '#facc15', 'font-size': 8.5, 'font-weight': '700', 'text-anchor': 'middle', 'font-family': 'monospace' }, '000°');
    svg.appendChild(this.ndHdgBoxTxt);

    // Bottom-left ILS/VOR1 & Bottom-right Range badge
    this.ndVorTxt = el('text', { x: 11, y: 190, fill: '#4ade80', 'font-size': 7, 'font-weight': '600', 'font-family': 'monospace' }, 'ARC MAP');
    svg.appendChild(this.ndVorTxt);
    this.ndRangeBadgeTxt = el('text', { x: 189, y: 190, fill: '#38bdf8', 'font-size': 7.4, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, '40 NM [X]');
    svg.appendChild(this.ndRangeBadgeTxt);

    this.updateNdRangeLabels();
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
    // Analog 6-pack dials (only present in 'analog' cockpit mode)
    if (this.asiNeedle && this.asiText) {
      const asiDeg = (Math.max(0, Math.min(this.spec.speedsKt.maxDial, t.iasKt)) / this.spec.speedsKt.maxDial) * 320 + 20;
      this.asiNeedle.setAttribute('transform', `rotate(${asiDeg.toFixed(1)} 60 60)`);
      this.asiText.textContent = `${Math.round(t.iasKt)}`;
    }

    if (this.tcPlane && this.slipBall) {
      const tcAngle = Math.max(-32, Math.min(32, (t.turnRateDegS / 3.0) * 20));
      this.tcPlane.setAttribute('transform', `rotate(${tcAngle.toFixed(1)} 60 52)`);
      const bx = 60 + t.slipBall * 25;
      const by = 92 - (t.slipBall * t.slipBall) * 4.5;
      this.slipBall.setAttribute('cx', bx.toFixed(1));
      this.slipBall.setAttribute('cy', by.toFixed(1));
    }

    if (this.altLong && this.altShort && this.altText) {
      const alt100Deg = ((t.altitudeFt % 1000) / 1000) * 360;
      const alt1000Deg = ((t.altitudeFt % 10000) / 10000) * 360;
      this.altLong.setAttribute('transform', `rotate(${alt100Deg.toFixed(1)} 60 60)`);
      this.altShort.setAttribute('transform', `rotate(${alt1000Deg.toFixed(1)} 60 60)`);
      this.altText.textContent = `${Math.round(t.altitudeFt)}`;
    }

    const hdgStr = `${String(Math.round(t.headingDeg) % 360).padStart(3, '0')}°`;
    if (this.hdgCard && this.hdgText) {
      this.hdgCard.setAttribute('transform', `rotate(${(-t.headingDeg).toFixed(1)} 60 60)`);
      this.hdgText.textContent = hdgStr;
    }

    if (this.vsiNeedle) {
      const vsiClamped = Math.max(-2000, Math.min(2000, t.vsiFpm));
      const vsiDeg = (vsiClamped / 2000) * 165;
      this.vsiNeedle.setAttribute('transform', `rotate(${vsiDeg.toFixed(1)} 60 60)`);
    }

    if (this.ndSkipBtn) {
      const leg = glassCtx?.activeLeg ?? null;
      const canSkip = leg !== null && (leg.index < leg.total - 1 || !leg.isFinalDestination);
      this.ndSkipBtn.classList.toggle('hidden', !canSkip);
    }

    // Glass Cockpit PFD & ND update
    if (this.hasGlass && this.pfdHorizonG && this.ndCompassG) {
      const ahCx = 96;
      const ahCy = 92;
      const pitchClamped = Math.max(-35, Math.min(35, t.pitchDeg));
      const pitchPx = pitchClamped * 2.5;
      this.pfdHorizonG.setAttribute(
        'transform',
        `translate(${ahCx} ${ahCy}) rotate(${(-t.rollDeg).toFixed(1)}) translate(0 ${pitchPx.toFixed(1)})`,
      );
      const rollPtrDeg = Math.max(-45, Math.min(45, -t.rollDeg));
      this.pfdRollPtrG?.setAttribute('transform', `rotate(${rollPtrDeg.toFixed(1)} ${ahCx} ${ahCy})`);

      // Scrolling PFD Speed, Altitude, and Heading tapes
      const detents = this.spec.flapDetentsDeg;
      let flapDetentIdx = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < detents.length; i++) {
        const d = Math.abs(detents[i] - t.flapDeg);
        if (d < bestDiff) {
          bestDiff = d;
          flapDetentIdx = i;
        }
      }
      this.updatePfdSpeedLimits(flapDetentIdx, t.gearPos > 0.1);
      const iasClamped = Math.max(0, Math.min(440, t.iasKt));
      this.pfdSpdTapeG?.setAttribute('transform', `translate(0 ${(92.5 + iasClamped * 0.9).toFixed(1)})`);
      const altClamped = Math.max(0, Math.min(45000, t.altitudeFt));
      this.pfdAltTapeG?.setAttribute('transform', `translate(0 ${(92.5 + altClamped * 0.04).toFixed(1)})`);
      const normHdg = ((t.headingDeg % 360) + 360) % 360;
      this.pfdHdgTapeG?.setAttribute('transform', `translate(${(96 - normHdg * 1.5).toFixed(1)} 0)`);

      if (this.pfdIasTxt) {
        this.pfdIasTxt.textContent = `${Math.round(t.iasKt)}`;
        this.pfdIasTxt.setAttribute('fill', t.iasKt > this.currentVmaxKt + 2 ? '#ff4444' : '#4ade80');
      }
      if (this.pfdAltTxt) this.pfdAltTxt.textContent = `${Math.round(t.altitudeFt)}`;

      // Far-right VSI bar
      const vsClamped = Math.max(-3000, Math.min(3000, t.vsiFpm));
      const vsEndY = 95 - (vsClamped / 3000) * 44;
      this.pfdVsBar?.setAttribute('y2', vsEndY.toFixed(1));
      if (this.pfdVsTxt) {
        const vsR = Math.round(t.vsiFpm / 50) * 50;
        this.pfdVsTxt.textContent = `${vsR >= 0 ? '+' : ''}${vsR}`;
      }

      if (glassCtx) {
        // 4-column FMA annunciator
        const fma = glassCtx.fmaText || '';
        if (this.pfdFmaSpdTxt) {
          this.pfdFmaSpdTxt.textContent = glassCtx.atEngaged ? 'SPEED' : 'MAN';
          this.pfdFmaSpdTxt.setAttribute('fill', glassCtx.atEngaged ? '#4ade80' : '#94a3b8');
        }
        if (this.pfdFmaVertTxt) {
          const vert = fma.includes('GS') ? 'G/S' : fma.includes('VS') ? 'V/S' : fma.includes('ALT') ? 'ALT' : '---';
          this.pfdFmaVertTxt.textContent = glassCtx.apEngaged ? vert : '---';
          this.pfdFmaVertTxt.setAttribute('fill', glassCtx.apEngaged ? '#4ade80' : '#64748b');
        }
        if (this.pfdFmaLatTxt) {
          const lat = fma.includes('APP') || fma.includes('LOC') ? 'LOC' : fma.includes('NAV') ? 'NAV' : fma.includes('HDG') ? 'HDG' : '---';
          this.pfdFmaLatTxt.textContent = glassCtx.apEngaged ? lat : '---';
          this.pfdFmaLatTxt.setAttribute('fill', glassCtx.apEngaged ? '#4ade80' : '#64748b');
        }
        if (this.pfdFmaApTxt) {
          this.pfdFmaApTxt.textContent = glassCtx.apEngaged ? (glassCtx.atEngaged ? 'AP1 A/T' : 'AP1') : 'FD';
          this.pfdFmaApTxt.setAttribute('fill', glassCtx.apEngaged ? '#ffffff' : '#64748b');
        }

        if (this.pfdSpdBugTxt) {
          this.pfdSpdBugTxt.textContent = glassCtx.atEngaged ? `${glassCtx.spdBugKt}` : '';
        }
        if (this.pfdAltBugTxt) {
          this.pfdAltBugTxt.textContent = glassCtx.apEngaged ? `${glassCtx.altBugFt}` : '';
        }

        // ILS Localizer & Glideslope diamonds on PFD + bottom-left ILS ident
        const ils = glassCtx.ilsReading;
        if (ils && ils.locValid && this.pfdLocG && this.pfdLocDiamond) {
          this.pfdLocG.setAttribute('display', 'inline');
          const locX = 96 + Math.max(-1, Math.min(1, ils.locNorm)) * 28;
          this.pfdLocDiamond.setAttribute('points', `${locX.toFixed(1)},152 ${(locX + 4).toFixed(1)},156 ${locX.toFixed(1)},160 ${(locX - 4).toFixed(1)},156`);
        } else {
          this.pfdLocG?.setAttribute('display', 'none');
        }
        if (ils && ils.gsValid && this.pfdGsG && this.pfdGsDiamond) {
          this.pfdGsG.setAttribute('display', 'inline');
          const gsY = 92 - Math.max(-1, Math.min(1, ils.gsNorm)) * 26;
          this.pfdGsDiamond.setAttribute('points', `146,${(gsY - 4).toFixed(1)} 150,${gsY.toFixed(1)} 146,${(gsY + 4).toFixed(1)} 142,${gsY.toFixed(1)}`);
        } else {
          this.pfdGsG?.setAttribute('display', 'none');
        }

        if (glassCtx.activeIls) {
          if (this.pfdIlsTxt1) this.pfdIlsTxt1.textContent = `${glassCtx.activeIls.ident} ${glassCtx.activeIls.freqMhz.toFixed(2)}`;
          if (this.pfdIlsTxt2) this.pfdIlsTxt2.textContent = ils && ils.inRange ? `${ils.dmeNm.toFixed(1)} NM` : glassCtx.activeIls.icao;
        } else {
          if (this.pfdIlsTxt1) this.pfdIlsTxt1.textContent = '';
          if (this.pfdIlsTxt2) this.pfdIlsTxt2.textContent = '';
        }

        // ND ARC Compass, HDG Bug, GS/TAS & Wind Arrow
        this.ndCompassG.setAttribute('transform', `rotate(${(-t.headingDeg).toFixed(1)} ${ND_CX} ${ND_CY})`);
        if (this.ndHdgBugG) {
          this.ndHdgBugG.setAttribute('transform', `rotate(${glassCtx.hdgBugDeg.toFixed(1)} ${ND_CX} ${ND_CY})`);
          const hideInManagedNav =
            this.cockpitMode === 'airbus' && glassCtx.apEngaged && glassCtx.apLateralMode === 'NAV';
          this.ndHdgBugG.setAttribute('display', hideInManagedNav ? 'none' : 'inline');
        }
        if (this.ndHdgBoxTxt) this.ndHdgBoxTxt.textContent = hdgStr;
        if (this.ndGsTxt) this.ndGsTxt.textContent = `GS ${Math.round(t.gsKt)}  TAS ${Math.round(t.tasKt)}`;
        if (this.ndWindTxt) {
          this.ndWindTxt.textContent =
            glassCtx.windSpeedKt < 2
              ? 'CALM'
              : `${String(Math.round(glassCtx.windFromDeg) % 360).padStart(3, '0')}°/${Math.round(glassCtx.windSpeedKt)}`;
        }
        if (this.ndWindArrowG) {
          const relWindDeg = glassCtx.windFromDeg - t.headingDeg;
          this.ndWindArrowG.setAttribute('transform', `translate(16 33) rotate(${relWindDeg.toFixed(1)})`);
          this.ndWindArrowG.setAttribute('display', glassCtx.windSpeedKt < 2 ? 'none' : 'inline');
        }

        // Active waypoint / destination header on ND
        const leg = glassCtx.activeLeg;
        const dest = glassCtx.destination;
        if (leg) {
          const distNm = leg.distM * M_TO_NM;
          const brgStr = String(Math.round(leg.bearingDeg) % 360).padStart(3, '0');
          if (this.ndWpNameTxt) this.ndWpNameTxt.textContent = `${leg.waypoint.label} ${brgStr}°`;
          if (this.ndWpDistTxt) this.ndWpDistTxt.textContent = `${distNm.toFixed(1)} NM`;
        } else if (dest) {
          const brg = ((Math.atan2(dest.x - glassCtx.acX, -(dest.z - glassCtx.acZ)) * RAD_TO_DEG) + 360) % 360;
          const distNm = Math.hypot(dest.x - glassCtx.acX, dest.z - glassCtx.acZ) * M_TO_NM;
          const brgStr = String(Math.round(brg) % 360).padStart(3, '0');
          if (this.ndWpNameTxt) this.ndWpNameTxt.textContent = `${dest.icao} ${dest.runwayIdent} ${brgStr}°`;
          if (this.ndWpDistTxt) this.ndWpDistTxt.textContent = `${distNm.toFixed(1)} NM`;
        } else {
          if (this.ndWpNameTxt) this.ndWpNameTxt.textContent = 'NO FPL';
          if (this.ndWpDistTxt) this.ndWpDistTxt.textContent = '';
        }

        if (this.ndVorTxt) {
          if (glassCtx.activeIls) {
            const dme = ils && ils.inRange ? ` ${ils.dmeNm.toFixed(1)}NM` : '';
            this.ndVorTxt.textContent = `ILS ${glassCtx.activeIls.ident}${dme}`;
          } else {
            this.ndVorTxt.textContent = `HDG ${String(glassCtx.hdgBugDeg).padStart(3, '0')}°`;
          }
        }

        // Render heading-up magenta flight plan route + predictive trend vector on ND (~15 Hz)
        const nowMs = performance.now();
        if (this.ndRouteG && nowMs - this.lastRouteRedrawMs > 65) {
          this.lastRouteRedrawMs = nowMs;
          this.renderNdRoute(glassCtx, t.headingDeg, t.gsKt, t.turnRateDegS);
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
    const revBadge =
      isJet && inputs.reverseThrust > 0
        ? `<span class="badge warn" title="Reverz tahu [Shift+1..3]">◀ REV ${inputs.reverseThrust}</span>`
        : '';

    const nextHtml = `
      <span class="badge ${inputs.engineOn ? 'ok' : 'danger'}" title="Motor [0]">⚡ ${inputs.engineOn ? 'ON' : 'OFF'}</span>
      <span class="badge" title="Tah motoru [1–9]">▲ ${thrPct}%</span>
      ${revBadge}
      <span class="badge" title="${powerTitle}">${powerLabel}</span>
      <span class="badge ${flapDeg > 1 ? 'info' : ''}" title="Klapky [F/R]">◿ ${flapDeg}°</span>
      <span class="badge" title="Trim výškovky [W/S / kolečko]">↕ ${trimPct >= 0 ? '+' : ''}${trimPct}%</span>
      ${gearBadge}
      ${sbBadge}
      ${inputs.landingLights ? '<span class="badge ok" title="Přistávací světla [L]">☀ LDG</span>' : ''}
      ${inputs.parkingBrake ? '<span class="badge warn" title="Parkovací brzda [Mezerník]">🅿</span>' : ''}
      ${brakeActive ? `<span class="badge warn" title="Brzdy [, / .]">B ${brakeSides}</span>` : ''}
      ${t.stallWarning ? '<span class="badge danger blink" title="Varování před pádem">⚠ STALL</span>' : ''}
    `;
    if (nextHtml !== this.lastStatusHtml) {
      this.lastStatusHtml = nextHtml;
      this.statusEl.innerHTML = nextHtml;
    }
  }

  /**
   * Render configuration-dependent speed tape markings on the Glass Cockpit PFD:
   * - Vmax (Vmo/Vne clean, Vfe per flap detent, Vle with gear down) as a red/black barber pole (Airbus) or red band (Garmin)
   * - Vfe Next amber `=` double-bar (Airbus) / white flap operating arc + VFE tick (Garmin)
   * - Flap/Slat maneuvering bugs (`F`, `S`, Green Dot `○` on Airbus)
   * - Bottom stall / Vls minimum speed protection strip
   */
  private updatePfdSpeedLimits(flapDetent: number, gearDown: boolean): void {
    const g = this.pfdSpdOverlayG;
    if (!g) return;
    const key = `${this.spec.id}_${this.cockpitMode}_${flapDetent}_${gearDown ? 1 : 0}`;
    if (key === this.lastSpdOverlayKey) return;
    this.lastSpdOverlayKey = key;
    g.innerHTML = '';

    const s = this.spec.speedsKt;
    const detents = this.spec.flapDetentsDeg;
    const maxDetent = Math.max(0, detents.length - 1);
    const clampedDetent = Math.max(0, Math.min(maxDetent, flapDetent));
    const isAirbus = this.cockpitMode === 'airbus';

    // Maximum permitted speed (Vfe) for a given flap detent index (1..maxDetent)
    const vfeForDetent = (idx: number): number => {
      if (idx <= 0 || maxDetent === 0) return s.vne;
      if (maxDetent === 1) return s.vfe;
      const frac = (idx - 1) / (maxDetent - 1); // 0 at Conf 1 -> 1 at Full
      return Math.round(s.vfe * (1 - 0.23 * frac));
    };

    let vMaxKt = vfeForDetent(clampedDetent);
    if (this.spec.retractableGear && gearDown) {
      const vleKt = Math.round(Math.min(s.vno, Math.max(s.vfe * 1.15, s.approach * 1.65)));
      vMaxKt = Math.min(vMaxKt, vleKt);
    }
    this.currentVmaxKt = vMaxKt;

    const flapFrac = maxDetent > 0 ? clampedDetent / maxDetent : 0;
    const vsCurr = s.vs1 + (s.vs0 - s.vs1) * flapFrac;
    const vlsKt = vsCurr * 1.2;
    const yOf = (kt: number) => -kt * 0.9;

    // 1. Garmin G1000 color-coded operating bands (green normal, yellow caution, white flap range)
    if (!isAirbus) {
      const yVno = yOf(s.vno);
      const yVs1 = yOf(s.vs1);
      g.appendChild(
        el('rect', {
          x: 39.6,
          y: yVno.toFixed(1),
          width: 2.2,
          height: Math.max(0, yVs1 - yVno).toFixed(1),
          fill: '#22c55e',
        }),
      );
      if (s.vne > s.vno) {
        const yVne = yOf(s.vne);
        g.appendChild(
          el('rect', {
            x: 39.6,
            y: yVne.toFixed(1),
            width: 2.2,
            height: Math.max(0, yVno - yVne).toFixed(1),
            fill: '#eab308',
          }),
        );
      }
      // White flap operating arc (Vs0 .. Vfe)
      const yVfe = yOf(s.vfe);
      const yVs0 = yOf(s.vs0);
      g.appendChild(
        el('rect', {
          x: 40.5,
          y: yVfe.toFixed(1),
          width: 1.5,
          height: Math.max(0, yVs0 - yVfe).toFixed(1),
          fill: '#f8fafc',
        }),
      );
    }

    // 2. Top Vmax overspeed strip (red/black barber pole on Airbus, solid red on Garmin)
    const yTop = yOf(460);
    const yVmax = yOf(vMaxKt);
    g.appendChild(
      el('rect', {
        x: 38.8,
        y: yTop.toFixed(1),
        width: 3.1,
        height: Math.max(0, yVmax - yTop).toFixed(1),
        fill: isAirbus ? 'url(#pfd-barber-pole)' : '#ef4444',
      }),
    );

    // 3. Bottom stall / Vls minimum speed protection strip
    const yVls = yOf(vlsKt);
    const yVs = yOf(vsCurr);
    const yZero = yOf(0);
    g.appendChild(
      el('rect', {
        x: 39.2,
        y: yVls.toFixed(1),
        width: 2.6,
        height: Math.max(0, yVs - yVls).toFixed(1),
        fill: '#f59e0b',
      }),
    );
    g.appendChild(
      el('rect', {
        x: 38.8,
        y: yVs.toFixed(1),
        width: 3.1,
        height: Math.max(0, yZero - yVs).toFixed(1),
        fill: '#ef4444',
      }),
    );

    // 4. Next flap limit (Vfe Next) marker:
    // - Airbus: iconic amber `=` double horizontal bar on the right edge of the speed tape
    // - Garmin: crisp white/cyan `F` tick at next Vfe
    if (clampedDetent < maxDetent) {
      const vfeNextKt = vfeForDetent(clampedDetent + 1);
      const yNext = yOf(vfeNextKt);
      if (isAirbus) {
        g.appendChild(el('line', { x1: 36.2, y1: (yNext - 1.1).toFixed(1), x2: 41.8, y2: (yNext - 1.1).toFixed(1), stroke: '#f59e0b', 'stroke-width': 1.15 }));
        g.appendChild(el('line', { x1: 36.2, y1: (yNext + 1.1).toFixed(1), x2: 41.8, y2: (yNext + 1.1).toFixed(1), stroke: '#f59e0b', 'stroke-width': 1.15 }));
      } else {
        g.appendChild(el('line', { x1: 35.5, y1: yNext.toFixed(1), x2: 42.0, y2: yNext.toFixed(1), stroke: '#38bdf8', 'stroke-width': 1.2 }));
        g.appendChild(
          el('text', { x: 34.4, y: (yNext + 2.2).toFixed(1), fill: '#38bdf8', 'font-size': 5.6, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, 'F'),
        );
      }
    }

    // 5. Airbus flap/slat retraction & clean maneuvering bugs (`F`, `S`, Green Dot `○`)
    if (isAirbus) {
      if (clampedDetent >= 2) {
        const fKt = Math.round(s.vs0 * 1.24 + 14);
        const yF = yOf(fKt);
        g.appendChild(el('line', { x1: 37.5, y1: yF.toFixed(1), x2: 42.0, y2: yF.toFixed(1), stroke: '#22c55e', 'stroke-width': 1.1 }));
        g.appendChild(el('text', { x: 36.5, y: (yF + 2.2).toFixed(1), fill: '#4ade80', 'font-size': 5.8, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, 'F'));
      }
      if (clampedDetent >= 1) {
        const sKt = Math.round(s.vs1 * 1.26 + 12);
        const yS = yOf(sKt);
        g.appendChild(el('line', { x1: 37.5, y1: yS.toFixed(1), x2: 42.0, y2: yS.toFixed(1), stroke: '#22c55e', 'stroke-width': 1.1 }));
        g.appendChild(el('text', { x: 36.5, y: (yS + 2.2).toFixed(1), fill: '#4ade80', 'font-size': 5.8, 'font-weight': '700', 'text-anchor': 'end', 'font-family': 'monospace' }, 'S'));
      } else {
        // Green Dot (clean best L/D maneuvering speed)
        const gdKt = Math.round(s.vs1 * 1.42);
        const yGd = yOf(gdKt);
        g.appendChild(el('circle', { cx: 39.2, cy: yGd.toFixed(1), r: 2.1, fill: 'none', stroke: '#4ade80', 'stroke-width': 1.2 }));
      }
    }
  }

  /** Render heading-up predictive flight-path trend curve + authentic Airbus/Garmin route, HDG line & T/D on the ARC ND */
  private renderNdRoute(ctx: GlassNavContext, headingDeg: number, gsKt: number, turnRateDegS: number): void {
    const g = this.ndRouteG;
    if (!g) return;
    g.innerHTML = '';

    const isAirbus = this.cockpitMode === 'airbus';
    const isManagedNav = ctx.apEngaged && (ctx.apLateralMode === 'NAV' || ctx.apLateralMode === 'ILS');

    // Smoothly low-pass filter raw turn rate so turbulence never whips the 5/10/15m curve
    this.smoothTurnRateDegS += (turnRateDegS - this.smoothTurnRateDegS) * 0.14;

    const pxPerM = ND_ARC_R / (this.ndRangeNm * 1852);

    // 0a. Airbus A320 Selected Heading (HDG) cyan dashed line from aircraft to compass arc
    if (isAirbus && ctx.apEngaged && ctx.apLateralMode === 'HDG') {
      const relHdgRad = (ctx.hdgBugDeg - headingDeg) * DEG_TO_RAD;
      const hx = ND_CX + Math.sin(relHdgRad) * ND_ARC_R;
      const hy = ND_CY - Math.cos(relHdgRad) * ND_ARC_R;
      g.appendChild(
        el('line', {
          x1: ND_CX,
          y1: ND_CY,
          x2: hx.toFixed(1),
          y2: hy.toFixed(1),
          stroke: '#38bdf8',
          'stroke-width': 1.25,
          'stroke-dasharray': '5 3.5',
          opacity: 0.9,
        }),
      );
    }

    // 0b. Stabilized predictive flight-path trend vector (5 / 10 / 15 min intervals)
    // Shown only when autopilot is engaged (hidden during manual flight so it never whips around).
    const gsMps = gsKt * KT_TO_MPS;
    if (ctx.apEngaged && gsMps > 8) {
      const stepSec = 300; // 5, 10, 15 min
      const totalSec = stepSec * 3;
      const maxTheta = Math.PI * 1.05;
      const trendColor = isAirbus ? '#38bdf8' : '#4ade80';
      const trendLblColor = isAirbus ? '#7dd3fc' : '#86efac';

      let apTargetHdgDeg: number | null = null;
      if (ctx.apEngaged) {
        if (ctx.apLateralMode === 'HDG') {
          apTargetHdgDeg = ctx.hdgBugDeg;
        } else if (ctx.apLateralMode === 'NAV' && ctx.activeLeg) {
          apTargetHdgDeg = ctx.activeLeg.bearingDeg;
        } else if (ctx.apLateralMode === 'ILS' && ctx.activeIls) {
          apTargetHdgDeg = ctx.activeIls.courseDeg;
        }
      }

      let omega = 0;
      let turnDurationSec = 0;

      if (apTargetHdgDeg !== null) {
        let deltaDeg = ((apTargetHdgDeg - headingDeg) % 360 + 540) % 360 - 180;
        if (deltaDeg < -180) deltaDeg += 360;
        if (Math.abs(deltaDeg) >= 0.8) {
          const maxBankDeg = this.spec.autopilot?.maxBankDeg ?? 25;
          const bankDeg = Math.min(maxBankDeg, Math.max(4, Math.abs(deltaDeg) * 0.82));
          const omegaMag = Math.max(0.012, (9.81 * Math.tan(bankDeg * DEG_TO_RAD)) / Math.max(40, gsMps));
          omega = Math.sign(deltaDeg) * omegaMag;
          turnDurationSec = Math.min(totalSec, Math.abs(deltaDeg * DEG_TO_RAD) / omegaMag);
        }
      } else {
        // Manual flight: deadzone + filtered turn rate, capped to 60s of turn then straight projection
        const rateDegS = Math.abs(this.smoothTurnRateDegS) < 0.14 ? 0 : this.smoothTurnRateDegS;
        omega = rateDegS * DEG_TO_RAD;
        if (Math.abs(omega) > 1e-4) {
          turnDurationSec = Math.min(60, maxTheta / Math.abs(omega));
        }
      }

      const samplePos = (tau: number): [number, number, number] => {
        if (Math.abs(omega) < 1e-4 || turnDurationSec <= 0.05) {
          return [ND_CX, ND_CY - gsMps * tau * pxPerM, 0];
        }
        const tArc = Math.min(tau, turnDurationSec);
        const theta = omega * tArc;
        const rM = gsMps / omega;
        let fwd = rM * Math.sin(theta);
        let right = rM * (1 - Math.cos(theta));
        if (tau > turnDurationSec) {
          const remM = gsMps * (tau - turnDurationSec);
          fwd += remM * Math.cos(theta);
          right += remM * Math.sin(theta);
        }
        return [ND_CX + right * pxPerM, ND_CY - fwd * pxPerM, theta];
      };

      const segs = 36;
      let dPath = `M ${ND_CX.toFixed(1)} ${ND_CY.toFixed(1)}`;
      for (let i = 1; i <= segs; i++) {
        const [px, py] = samplePos((totalSec * i) / segs);
        dPath += ` L ${px.toFixed(1)} ${py.toFixed(1)}`;
      }
      g.appendChild(
        el('path', {
          d: dPath,
          fill: 'none',
          stroke: trendColor,
          'stroke-width': 1.25,
          'stroke-dasharray': '2.5 2.5',
          opacity: 0.85,
        }),
      );

      // 5m / 10m / 15m time ticks & compact labels along the trend vector
      for (let m = 1; m <= 3; m++) {
        const tau = stepSec * m;
        const [tx, ty, theta] = samplePos(tau);
        if (tx < 10 || tx > 190 || ty < 32 || ty > 184) continue;
        const nx = Math.cos(theta);
        const ny = Math.sin(theta);
        g.appendChild(
          el('line', {
            x1: (tx - nx * 3.2).toFixed(1),
            y1: (ty - ny * 3.2).toFixed(1),
            x2: (tx + nx * 3.2).toFixed(1),
            y2: (ty + ny * 3.2).toFixed(1),
            stroke: trendColor,
            'stroke-width': 1.2,
          }),
        );
        const lbl = `${tau / 60}m`;
        const side = omega >= 0 ? 1 : -1;
        g.appendChild(
          el('text', {
            x: (tx + side * 5.2).toFixed(1),
            y: (ty + 2.2).toFixed(1),
            fill: trendLblColor,
            'font-size': 5.8,
            'font-weight': '600',
            'text-anchor': side > 0 ? 'start' : 'end',
            'font-family': 'monospace',
          }, lbl),
        );
      }
    }

    const fpl = ctx.flightPlan;
    if (!fpl || fpl.waypoints.length === 0) return;

    const hdgRad = headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(hdgRad);
    const cosH = Math.cos(hdgRad);

    const toNd = (wx: number, wz: number): [number, number] => {
      const dx = wx - ctx.acX;
      const dz = wz - ctx.acZ;
      const fwd = dx * sinH - dz * cosH;
      const right = dx * cosH + dz * sinH;
      return [ND_CX + right * pxPerM, ND_CY - fwd * pxPerM];
    };

    const wps = fpl.waypoints;
    const activeIdx = fpl.activeIndex;
    const nodes: { x: number; z: number; passed: boolean; skipped: boolean }[] = [];
    if (fpl.origin) {
      nodes.push({ x: fpl.origin.x, z: fpl.origin.z, passed: true, skipped: false });
    }
    for (let i = 0; i < wps.length; i++) {
      nodes.push({ x: wps[i].x, z: wps[i].z, passed: wps[i].passed, skipped: wps[i].skipped });
    }

    const originOffset = fpl.origin ? 1 : 0;

    // 1. Standard aviation route leg styling:
    // - Airbus A320/A220: green active flight plan (solid in managed NAV/ILS, dashed in HDG/manual)
    // - Garmin G1000: bright magenta active leg, crisp white subsequent planned legs
    for (let i = 0; i < nodes.length - 1; i++) {
      const p0 = nodes[i];
      const p1 = nodes[i + 1];
      if (p1.skipped) continue;
      const wpIdx1 = i + 1 - originOffset;
      const isActiveLeg = wpIdx1 === activeIdx;
      const [x0, y0] = toNd(p0.x, p0.z);
      const [x1, y1] = toNd(p1.x, p1.z);

      let stroke: string;
      let width: number;
      let dash: string;
      if (p1.passed) {
        stroke = 'rgba(148, 163, 184, 0.28)';
        width = 0.95;
        dash = '3 3';
      } else if (isAirbus) {
        stroke = '#22c55e';
        width = isActiveLeg ? 2.0 : 1.65;
        dash = isManagedNav ? 'none' : '5 3';
      } else {
        stroke = isActiveLeg ? '#ff4de6' : '#f1f5f9';
        width = isActiveLeg ? 2.1 : 1.5;
        dash = 'none';
      }

      g.appendChild(
        el('line', {
          x1: x0.toFixed(1),
          y1: y0.toFixed(1),
          x2: x1.toFixed(1),
          y2: y1.toFixed(1),
          stroke,
          'stroke-width': width,
          'stroke-dasharray': dash,
        }),
      );
    }

    // 2. Garmin direct-to guidance line from aircraft to active waypoint (omitted on Airbus where flight plan itself is authoritative)
    if (!isAirbus && activeIdx >= 0 && activeIdx < wps.length) {
      const awp = wps[activeIdx];
      const [ax, ay] = toNd(awp.x, awp.z);
      g.appendChild(
        el('line', {
          x1: ND_CX,
          y1: ND_CY,
          x2: ax.toFixed(1),
          y2: ay.toFixed(1),
          stroke: '#ff4de6',
          'stroke-width': 1.25,
          'stroke-dasharray': '4 3',
        }),
      );
    }

    // 3. Top of Descent (T/D) marker along the route if in range
    // Airbus A320: white downward hockey-stick pseudo-waypoint arrow + T/D
    // Garmin G1000: amber TOD circle
    if (ctx.destination && ctx.cruiseAltFt) {
      const dest = ctx.destination;
      const appBaseFt = dest.elevationM * M_TO_FT + 3000;
      if (ctx.cruiseAltFt > appBaseFt + 1500) {
        const todDistM = Math.max(24, (ctx.cruiseAltFt - appBaseFt) / 300 + 10) * 1852;
        const activeWps = wps.filter((w) => !w.skipped);
        const pts: [number, number][] = [];
        if (fpl.origin) pts.push([fpl.origin.x, fpl.origin.z]);
        for (const w of activeWps) pts.push([w.x, w.z]);

        let remM = todDistM;
        for (let i = pts.length - 1; i >= 1; i--) {
          const segLen = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
          if (segLen >= remM && segLen > 1) {
            const frac = remM / segLen;
            const txW = pts[i][0] + (pts[i - 1][0] - pts[i][0]) * frac;
            const tzW = pts[i][1] + (pts[i - 1][1] - pts[i][1]) * frac;
            const [tx, ty] = toNd(txW, tzW);
            if (tx >= 8 && tx <= 192 && ty >= 32 && ty <= 184) {
              if (isAirbus) {
                // Airbus white downward hockey-stick arrow
                g.appendChild(
                  el('path', {
                    d: `M ${(tx - 5).toFixed(1)} ${(ty - 2).toFixed(1)} L ${tx.toFixed(1)} ${(ty - 2).toFixed(1)} L ${(tx + 4).toFixed(1)} ${(ty + 3).toFixed(1)} M ${(tx + 1.2).toFixed(1)} ${(ty + 3).toFixed(1)} L ${(tx + 4).toFixed(1)} ${(ty + 3).toFixed(1)} L ${(tx + 4).toFixed(1)} ${(ty + 0.2).toFixed(1)}`,
                    fill: 'none',
                    stroke: '#ffffff',
                    'stroke-width': 1.35,
                    'stroke-linecap': 'round',
                    'stroke-linejoin': 'round',
                  }),
                );
                g.appendChild(el('text', { x: (tx + 6).toFixed(1), y: (ty + 2.5).toFixed(1), fill: '#ffffff', 'font-size': 6.4, 'font-weight': '700', 'font-family': 'monospace' }, 'T/D'));
              } else {
                g.appendChild(el('circle', { cx: tx.toFixed(1), cy: ty.toFixed(1), r: 3.2, fill: '#030712', stroke: '#fbbf24', 'stroke-width': 1.4 }));
                g.appendChild(el('text', { x: (tx + 5).toFixed(1), y: (ty + 2.5).toFixed(1), fill: '#fbbf24', 'font-size': 6.4, 'font-weight': '700', 'font-family': 'monospace' }, 'TOD'));
              }
            }
            break;
          }
          remM -= segLen;
        }
      }
    }

    // 4. Waypoint diamonds / destination rings & labels
    // Airbus A320: WHITE active TO waypoint, GREEN subsequent planned waypoints
    // Garmin G1000: MAGENTA active waypoint, WHITE subsequent waypoints
    for (let i = 0; i < wps.length; i++) {
      const wp = wps[i];
      if (wp.skipped) continue;
      const [sx, sy] = toNd(wp.x, wp.z);
      if (sx < 6 || sx > 194 || sy < 30 || sy > 186) continue;
      const isActive = i === activeIdx;

      let strokeColor: string;
      let fillColor: string;
      let labelColor: string;
      if (wp.passed) {
        strokeColor = '#64748b';
        fillColor = '#030712';
        labelColor = '#64748b';
      } else if (isAirbus) {
        strokeColor = isActive ? '#ffffff' : '#22c55e';
        fillColor = '#030712';
        labelColor = isActive ? '#ffffff' : '#4ade80';
      } else {
        strokeColor = isActive ? '#ff52e5' : '#f1f5f9';
        fillColor = isActive ? '#ff52e5' : '#030712';
        labelColor = isActive ? '#ffffff' : '#e2e8f0';
      }

      if (wp.destination) {
        g.appendChild(el('circle', { cx: sx.toFixed(1), cy: sy.toFixed(1), r: isActive ? 4.2 : 3.4, fill: 'none', stroke: strokeColor, 'stroke-width': 1.5 }));
      } else {
        const r = isActive ? 3.8 : 3.0;
        g.appendChild(
          el('polygon', {
            points: `${sx.toFixed(1)},${(sy - r).toFixed(1)} ${(sx + r).toFixed(1)},${sy.toFixed(1)} ${sx.toFixed(1)},${(sy + r).toFixed(1)} ${(sx - r).toFixed(1)},${sy.toFixed(1)}`,
            fill: fillColor,
            stroke: strokeColor,
            'stroke-width': 1.35,
          }),
        );
      }

      const shortLbl = wp.label.length > 9 ? wp.label.slice(0, 9) : wp.label;
      g.appendChild(
        el('text', {
          x: (sx + 5.5).toFixed(1),
          y: (sy + 2.4).toFixed(1),
          fill: labelColor,
          'font-size': 6.6,
          'font-weight': isActive ? '700' : '600',
          'font-family': 'monospace',
        }, shortLbl),
      );
    }
  }
}
