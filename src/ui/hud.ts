import type { IlsReading } from '../nav/ils';
import type { AircraftTelemetry } from '../physics/fdm';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

export class FlightHud {
  private readonly svg: SVGSVGElement;
  visible = true;

  private pitchGroup!: SVGGElement;
  private bankPointer!: SVGPolygonElement;
  private fpvGroup!: SVGGElement;
  private stickDot!: SVGCircleElement;
  private stickBox!: SVGGElement;
  private iasBoxText!: SVGTextElement;
  private altBoxText!: SVGTextElement;
  private aglBoxText!: SVGTextElement;
  private hdgBoxText!: SVGTextElement;

  // ILS overlay elements
  private ilsGroup!: SVGGElement;
  private ilsLabel!: SVGTextElement;
  private ilsSub!: SVGTextElement;
  private destLabel!: SVGTextElement;
  private windArrow!: SVGGElement;
  private windText!: SVGTextElement;
  private locDiamond!: SVGPolygonElement;
  private gsDiamond!: SVGPolygonElement;
  private gsScaleGroup!: SVGGElement;

  /** Pixels per degree in HUD viewBox (1200x700) matching ~62 deg vertical camera FOV */
  private readonly pxPerDeg = 700 / 62;

  constructor(svg: SVGSVGElement) {
    this.svg = svg;
    this.build();
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.svg.style.opacity = v ? '1' : '0';
  }

  private build(): void {
    this.svg.innerHTML = '';
    const cx = 600;
    const cy = 350;

    // Clipping window for pitch ladder so it stays crisp in the center
    const defs = el('defs', {});
    const clip = el('clipPath', { id: 'hud-pitch-clip' });
    clip.appendChild(el('rect', { x: 370, y: 120, width: 460, height: 420 }));
    defs.appendChild(clip);
    this.svg.appendChild(defs);

    // Pitch ladder + artificial horizon
    const pitchClipWrap = el('g', { 'clip-path': 'url(#hud-pitch-clip)' });
    this.pitchGroup = el('g', {});
    // Horizon line
    this.pitchGroup.appendChild(el('line', { x1: cx - 220, y1: cy, x2: cx - 35, y2: cy, stroke: '#5dff9e', 'stroke-width': 2 }));
    this.pitchGroup.appendChild(el('line', { x1: cx + 35, y1: cy, x2: cx + 220, y2: cy, stroke: '#5dff9e', 'stroke-width': 2 }));

    for (let deg = -30; deg <= 30; deg += 5) {
      if (deg === 0) continue;
      const y = cy - deg * this.pxPerDeg;
      const w = deg % 10 === 0 ? 75 : 45;
      const dash = deg < 0 ? '6,5' : 'none';
      const tickDir = deg > 0 ? 7 : -7;
      for (const side of [-1, 1]) {
        const xInner = cx + side * 28;
        const xOuter = cx + side * (28 + w);
        this.pitchGroup.appendChild(
          el('line', {
            x1: xInner,
            y1: y,
            x2: xOuter,
            y2: y,
            stroke: '#5dff9e',
            'stroke-width': 1.5,
            'stroke-dasharray': dash,
          }),
        );
        this.pitchGroup.appendChild(
          el('line', { x1: xOuter, y1: y, x2: xOuter, y2: y + tickDir, stroke: '#5dff9e', 'stroke-width': 1.5 }),
        );
      }
      if (deg % 10 === 0) {
        this.pitchGroup.appendChild(
          el('text', { x: cx - 118, y: y + 4, fill: '#5dff9e', 'font-size': 12, 'text-anchor': 'end', 'font-family': 'monospace' }, String(deg)),
        );
        this.pitchGroup.appendChild(
          el('text', { x: cx + 118, y: y + 4, fill: '#5dff9e', 'font-size': 12, 'text-anchor': 'start', 'font-family': 'monospace' }, String(deg)),
        );
      }
    }
    pitchClipWrap.appendChild(this.pitchGroup);
    this.svg.appendChild(pitchClipWrap);

    // Fixed boresight (nose watermark)
    this.svg.appendChild(
      el('path', {
        d: `M ${cx - 24} ${cy} L ${cx - 8} ${cy} L ${cx} ${cy + 7} L ${cx + 8} ${cy} L ${cx + 24} ${cy}`,
        fill: 'none',
        stroke: '#5dff9e',
        'stroke-width': 2,
      }),
    );

    // Flight Path Vector (FPV) symbol
    this.fpvGroup = el('g', { transform: `translate(${cx} ${cy})` });
    this.fpvGroup.appendChild(el('circle', { cx: 0, cy: 0, r: 8, fill: 'none', stroke: '#7cffb2', 'stroke-width': 2 }));
    this.fpvGroup.appendChild(el('line', { x1: -22, y1: 0, x2: -8, y2: 0, stroke: '#7cffb2', 'stroke-width': 2 }));
    this.fpvGroup.appendChild(el('line', { x1: 8, y1: 0, x2: 22, y2: 0, stroke: '#7cffb2', 'stroke-width': 2 }));
    this.fpvGroup.appendChild(el('line', { x1: 0, y1: -8, x2: 0, y2: -17, stroke: '#7cffb2', 'stroke-width': 2 }));
    this.svg.appendChild(this.fpvGroup);

    // Bank angle arc at top
    const bankR = 175;
    for (const ang of [-45, -30, -20, -10, 0, 10, 20, 30, 45]) {
      const rad = ((ang - 90) * Math.PI) / 180;
      const len = ang % 30 === 0 ? 10 : 6;
      const x1 = cx + bankR * Math.cos(rad);
      const y1 = cy + bankR * Math.sin(rad);
      const x2 = cx + (bankR + len) * Math.cos(rad);
      const y2 = cy + (bankR + len) * Math.sin(rad);
      this.svg.appendChild(el('line', { x1, y1, x2, y2, stroke: '#5dff9e', 'stroke-width': ang === 0 ? 2.2 : 1.3 }));
    }
    this.bankPointer = el('polygon', {
      points: `${cx},${cy - bankR + 2} ${cx - 6},${cy - bankR + 12} ${cx + 6},${cy - bankR + 12}`,
      fill: '#5dff9e',
    });
    this.svg.appendChild(this.bankPointer);

    // Digital HUD side boxes (IAS, ALT/AGL, HDG)
    this.svg.appendChild(el('rect', { x: 255, y: cy - 18, width: 78, height: 36, rx: 3, fill: 'rgba(6,14,10,0.45)', stroke: '#5dff9e', 'stroke-width': 1.4 }));
    this.iasBoxText = el('text', { x: 325, y: cy + 6, fill: '#5dff9e', 'font-size': 18, 'text-anchor': 'end', 'font-family': 'monospace', 'font-weight': '700' }, '0');
    this.svg.appendChild(this.iasBoxText);
    this.svg.appendChild(el('text', { x: 262, y: cy - 23, fill: '#5dff9e', 'font-size': 11, 'font-family': 'monospace' }, 'IAS KT'));

    this.svg.appendChild(el('rect', { x: 867, y: cy - 18, width: 92, height: 36, rx: 3, fill: 'rgba(6,14,10,0.45)', stroke: '#5dff9e', 'stroke-width': 1.4 }));
    this.altBoxText = el('text', { x: 952, y: cy + 6, fill: '#5dff9e', 'font-size': 18, 'text-anchor': 'end', 'font-family': 'monospace', 'font-weight': '700' }, '0');
    this.svg.appendChild(this.altBoxText);
    this.svg.appendChild(el('text', { x: 870, y: cy - 23, fill: '#5dff9e', 'font-size': 11, 'font-family': 'monospace' }, 'ALT FT'));
    this.aglBoxText = el('text', { x: 952, y: cy + 36, fill: '#8fffbc', 'font-size': 12, 'text-anchor': 'end', 'font-family': 'monospace' }, 'AGL 0');
    this.svg.appendChild(this.aglBoxText);

    this.svg.appendChild(el('rect', { x: cx - 38, y: 82, width: 76, height: 28, rx: 3, fill: 'rgba(6,14,10,0.45)', stroke: '#5dff9e', 'stroke-width': 1.4 }));
    this.hdgBoxText = el('text', { x: cx, y: 102, fill: '#5dff9e', 'font-size': 17, 'text-anchor': 'middle', 'font-family': 'monospace', 'font-weight': '700' }, '000°');
    this.svg.appendChild(this.hdgBoxText);

    // Virtual Joystick indicator (bottom-left of HUD center)
    this.stickBox = el('g', { transform: 'translate(295 495)' });
    this.stickBox.appendChild(el('rect', { x: -34, y: -34, width: 68, height: 68, rx: 6, fill: 'rgba(6,14,10,0.35)', stroke: 'rgba(93,255,158,0.45)', 'stroke-width': 1 }));
    this.stickBox.appendChild(el('line', { x1: -34, y1: 0, x2: 34, y2: 0, stroke: 'rgba(93,255,158,0.28)', 'stroke-width': 1 }));
    this.stickBox.appendChild(el('line', { x1: 0, y1: -34, x2: 0, y2: 34, stroke: 'rgba(93,255,158,0.28)', 'stroke-width': 1 }));
    this.stickDot = el('circle', { cx: 0, cy: 0, r: 4.5, fill: '#5dff9e' });
    this.stickBox.appendChild(this.stickDot);
    this.stickBox.appendChild(el('text', { x: 0, y: 46, fill: 'rgba(93,255,158,0.75)', 'font-size': 10, 'text-anchor': 'middle', 'font-family': 'monospace' }, 'KNIPL'));
    this.svg.appendChild(this.stickBox);

    // ILS Localizer + Glideslope HUD guidance
    this.ilsGroup = el('g', { visibility: 'hidden' });

    // Localizer horizontal bar below pitch ladder
    const locY = 562;
    this.ilsGroup.appendChild(el('line', { x1: cx - 120, y1: locY, x2: cx + 120, y2: locY, stroke: 'rgba(93,255,158,0.55)', 'stroke-width': 1.5 }));
    this.ilsGroup.appendChild(el('line', { x1: cx, y1: locY - 10, x2: cx, y2: locY + 10, stroke: '#5dff9e', 'stroke-width': 2 }));
    for (const d of [-100, -50, 50, 100]) {
      this.ilsGroup.appendChild(el('circle', { cx: cx + d, cy: locY, r: 3.2, fill: 'none', stroke: '#5dff9e', 'stroke-width': 1.5 }));
    }
    this.locDiamond = el('polygon', { points: '0,-9 9,0 0,9 -9,0', fill: '#ff52e5', stroke: '#ffffff', 'stroke-width': 1.2, transform: `translate(${cx} ${locY})` });
    this.ilsGroup.appendChild(this.locDiamond);

    // Glideslope vertical bar to the right of pitch ladder
    const gsX = 835;
    this.gsScaleGroup = el('g', {});
    this.gsScaleGroup.appendChild(el('line', { x1: gsX, y1: cy - 115, x2: gsX, y2: cy + 115, stroke: 'rgba(93,255,158,0.55)', 'stroke-width': 1.5 }));
    this.gsScaleGroup.appendChild(el('line', { x1: gsX - 10, y1: cy, x2: gsX + 10, y2: cy, stroke: '#5dff9e', 'stroke-width': 2 }));
    for (const d of [-96, -48, 48, 96]) {
      this.gsScaleGroup.appendChild(el('circle', { cx: gsX, cy: cy + d, r: 3.2, fill: 'none', stroke: '#5dff9e', 'stroke-width': 1.5 }));
    }
    this.gsDiamond = el('polygon', { points: '0,-9 9,0 0,9 -9,0', fill: '#ff52e5', stroke: '#ffffff', 'stroke-width': 1.2, transform: `translate(${gsX} ${cy})` });
    this.gsScaleGroup.appendChild(this.gsDiamond);
    this.ilsGroup.appendChild(this.gsScaleGroup);

    // ILS Station text box
    this.ilsLabel = el('text', { x: 870, y: 120, fill: '#ff7ae9', 'font-size': 14, 'font-family': 'monospace', 'font-weight': '700' }, '');
    this.ilsSub = el('text', { x: 870, y: 138, fill: '#5dff9e', 'font-size': 12, 'font-family': 'monospace' }, '');
    this.ilsGroup.append(this.ilsLabel, this.ilsSub);

    this.svg.appendChild(this.ilsGroup);

    // Optional destination bearing/distance readout
    this.destLabel = el('text', { x: 870, y: 158, fill: '#e879f9', 'font-size': 12, 'font-family': 'monospace', 'font-weight': '600' }, '');
    this.svg.appendChild(this.destLabel);

    // Wind direction & speed HUD indicator (left side, above IAS box)
    const windBox = el('g', { transform: 'translate(294 272)' });
    windBox.appendChild(el('rect', { x: -42, y: -22, width: 108, height: 40, rx: 4, fill: 'rgba(6,14,10,0.45)', stroke: 'rgba(93,255,158,0.55)', 'stroke-width': 1.2 }));
    this.windArrow = el('g', { transform: 'translate(-22 -2) rotate(180)' });
    this.windArrow.appendChild(el('line', { x1: 0, y1: 10, x2: 0, y2: -10, stroke: '#5dff9e', 'stroke-width': 2 }));
    this.windArrow.appendChild(el('polygon', { points: '0,-12 -4.5,-4 4.5,-4', fill: '#5dff9e' }));
    windBox.appendChild(this.windArrow);
    this.windText = el('text', { x: -4, y: 2, fill: '#5dff9e', 'font-size': 11, 'font-family': 'monospace', 'font-weight': '700' }, 'CALM');
    windBox.appendChild(this.windText);
    windBox.appendChild(el('text', { x: -4, y: -10, fill: '#8fffbc', 'font-size': 9, 'font-family': 'monospace' }, 'VÍTR'));
    this.svg.appendChild(windBox);
  }

  update(
    t: AircraftTelemetry,
    stickRoll: number,
    stickPitch: number,
    pointerLocked: boolean,
    ils: IlsReading | null,
    destSummary: string | null = null,
    windFromDeg = 0,
    windSpeedKt = 0,
  ): void {
    if (!this.visible) return;
    const cx = 600;
    const cy = 350;

    // Pitch ladder & artificial horizon (rotate by -roll around center, translate vertically by pitch)
    const pitchPx = t.pitchDeg * this.pxPerDeg;
    this.pitchGroup.setAttribute(
      'transform',
      `rotate(${(-t.rollDeg).toFixed(2)} ${cx} ${cy}) translate(0 ${pitchPx.toFixed(1)})`,
    );
    const bankClamped = Math.max(-55, Math.min(55, t.rollDeg));
    this.bankPointer.setAttribute('transform', `rotate(${(-bankClamped).toFixed(1)} ${cx} ${cy})`);

    // Flight Path Vector relative to nose
    const fpvX = cx + Math.max(-220, Math.min(220, (t.fpvYawRad * 180 / Math.PI) * this.pxPerDeg));
    const fpvY = cy - Math.max(-180, Math.min(180, (t.fpvPitchRad * 180 / Math.PI) * this.pxPerDeg));
    this.fpvGroup.setAttribute('transform', `translate(${fpvX.toFixed(1)} ${fpvY.toFixed(1)})`);

    // Virtual joystick position (stickPitch > 0 = pulled back -> dot lower, matching pulling stick down!)
    this.stickDot.setAttribute('cx', (stickRoll * 30).toFixed(1));
    this.stickDot.setAttribute('cy', (stickPitch * 30).toFixed(1));
    this.stickDot.setAttribute('fill', pointerLocked ? '#5dff9e' : '#f59e0b');

    // Digital readouts
    this.iasBoxText.textContent = `${Math.round(t.iasKt)}`;
    this.altBoxText.textContent = `${Math.round(t.altitudeFt)}`;
    this.aglBoxText.textContent = `AGL ${Math.round(t.aglFt)}`;
    this.hdgBoxText.textContent = `${String(Math.round(t.headingDeg) % 360).padStart(3, '0')}°`;
    this.destLabel.textContent = destSummary ?? '';

    // Wind arrow points in direction wind blows RELATIVE to aircraft heading
    // e.g. headwind (windFrom == heading) -> arrow points straight DOWN (180°)
    if (windSpeedKt < 1.5) {
      this.windText.textContent = 'CALM';
      this.windArrow.setAttribute('opacity', '0.3');
    } else {
      const relDownwindDeg = ((windFromDeg + 180 - t.headingDeg) % 360 + 360) % 360;
      this.windArrow.setAttribute('opacity', '1');
      this.windArrow.setAttribute('transform', `translate(-22 -2) rotate(${relDownwindDeg.toFixed(1)})`);
      this.windText.textContent = `${String(Math.round(windFromDeg) % 360).padStart(3, '0')}°/${Math.round(windSpeedKt)}kt`;
    }

    // ILS HUD guidance
    if (!ils) {
      this.ilsGroup.setAttribute('visibility', 'hidden');
    } else {
      this.ilsGroup.setAttribute('visibility', 'visible');
      const st = ils.station;
      this.ilsLabel.textContent = `ILS ${st.icao} ${st.runwayIdent} (${st.ident} ${st.freqMhz.toFixed(2)})`;
      if (ils.locValid) {
        this.ilsSub.textContent = `CRS ${String(Math.round(st.courseDeg)).padStart(3, '0')}° • DME ${ils.dmeNm.toFixed(1)} NM`;
        this.locDiamond.setAttribute('visibility', 'visible');
        this.locDiamond.setAttribute('transform', `translate(${(cx + ils.locNorm * 100).toFixed(1)} 562)`);
      } else {
        this.ilsSub.textContent = `MIMO DOSAH • DME ${ils.dmeNm.toFixed(1)} NM`;
        this.locDiamond.setAttribute('visibility', 'hidden');
      }

      if (ils.gsValid) {
        this.gsScaleGroup.setAttribute('opacity', '1');
        this.gsDiamond.setAttribute('visibility', 'visible');
        // Positive gsNorm = glideslope ABOVE aircraft -> diamond moves UP (-Y in SVG)
        this.gsDiamond.setAttribute('transform', `translate(835 ${(cy - ils.gsNorm * 96).toFixed(1)})`);
      } else {
        this.gsScaleGroup.setAttribute('opacity', '0.35');
        this.gsDiamond.setAttribute('visibility', 'hidden');
      }
    }
  }
}
