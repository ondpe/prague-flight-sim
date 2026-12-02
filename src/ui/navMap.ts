import { DEG_TO_RAD, M_TO_FT, M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { TerrainQuery } from '../physics/terrainQuery';
import type {
  AirportData,
  AirspaceData,
  FlightDestination,
  LanduseData,
  RegionMetadata,
  RunwayData,
  RunwayEndData,
} from '../world/types';

export interface NavMapCallbacks {
  onTeleportAir: (x: number, z: number) => void;
  onSetStartThreshold: (airport: AirportData, runway: RunwayData, end: RunwayEndData) => void;
  onSetDestinationThreshold: (airport: AirportData, runway: RunwayData, end: RunwayEndData) => void;
  onTeleportFinal: (airport: AirportData, runway: RunwayData, end: RunwayEndData) => void;
}

interface ThresholdCandidate {
  airport: AirportData;
  runway: RunwayData;
  end: RunwayEndData;
  distPx: number;
}

export class NavMapPanel {
  private readonly drawer: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly ctxMenu: HTMLElement;
  private readonly footerEl: HTMLElement;

  private readonly meta: RegionMetadata;
  private readonly terrain: TerrainQuery;
  private readonly airports: AirportData[];
  private readonly landuse: LanduseData;
  private readonly airspaces: AirspaceData[];
  private readonly callbacks: NavMapCallbacks;

  open = false;
  private showAirspaces = true;
  private showRoads = true;
  private followAircraft = false;

  /** Map view center in world ENU meters (X east, Z south) & scale (pixels per meter) */
  private viewX = 0;
  private viewZ = 0;
  private pxPerM = 0.0042; // starts zoomed comfortably around Greater Prague (~95 km across)

  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOriginViewX = 0;
  private dragOriginViewZ = 0;

  private aircraftX = 0;
  private aircraftZ = 0;
  private aircraftHeadingDeg = 0;
  private readonly trail: [number, number][] = [];
  private destination: FlightDestination | null = null;
  private cursorInfo = 'Pravý klik: přesun / start / cíl (ILS)';

  private readonly mPerLat = 111320;
  private readonly mPerLon: number;

  constructor(
    meta: RegionMetadata,
    terrain: TerrainQuery,
    airports: AirportData[],
    landuse: LanduseData,
    airspaces: AirspaceData[],
    callbacks: NavMapCallbacks,
  ) {
    this.meta = meta;
    this.terrain = terrain;
    this.airports = airports;
    this.landuse = landuse;
    this.airspaces = airspaces;
    this.callbacks = callbacks;
    this.mPerLon = 111320 * Math.cos((meta.originLat * Math.PI) / 180);

    document.getElementById('nav-drawer')?.remove();
    document.getElementById('nav-context-menu')?.remove();

    this.drawer = document.createElement('aside');
    this.drawer.id = 'nav-drawer';
    this.drawer.className = 'nav-drawer';
    this.drawer.innerHTML = `
      <div class="nav-header">
        <div>
          <strong>Navigační mapa [N]</strong>
          <span class="nav-sub">200 × 200 km • ČR prostory</span>
        </div>
        <button id="nav-close-btn" class="bar-btn">Zavřít</button>
      </div>
      <div class="nav-toolbar">
        <label class="nav-check"><input type="checkbox" id="nav-chk-asp" checked /> Prostory</label>
        <label class="nav-check"><input type="checkbox" id="nav-chk-rds" checked /> Silnice</label>
        <label class="nav-check"><input type="checkbox" id="nav-chk-flw" /> Sledovat</label>
        <button id="nav-btn-center" class="bar-btn">Na letadlo</button>
        <button id="nav-btn-all" class="bar-btn">Celá oblast</button>
      </div>
      <div class="nav-canvas-wrap">
        <canvas id="nav-canvas"></canvas>
      </div>
      <div id="nav-footer" class="nav-footer"></div>
    `;
    document.body.appendChild(this.drawer);

    this.ctxMenu = document.createElement('div');
    this.ctxMenu.id = 'nav-context-menu';
    this.ctxMenu.className = 'nav-context-menu hidden';
    document.body.appendChild(this.ctxMenu);

    this.canvas = this.drawer.querySelector('#nav-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.footerEl = this.drawer.querySelector('#nav-footer') as HTMLElement;

    this.bindUi();
    this.resizeCanvas();
  }

  toggle(): boolean {
    this.setOpen(!this.open);
    return this.open;
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.drawer.classList.toggle('open', open);
    if (!open) {
      this.hideContextMenu();
    } else {
      this.resizeCanvas();
      this.draw();
    }
  }

  setDestination(dest: FlightDestination | null): void {
    this.destination = dest;
    if (this.open) this.draw();
  }

  clearTrail(): void {
    this.trail.length = 0;
  }

  updateAircraft(x: number, z: number, headingDeg: number): void {
    this.aircraftX = x;
    this.aircraftZ = z;
    this.aircraftHeadingDeg = headingDeg;

    const last = this.trail[this.trail.length - 1];
    if (!last || Math.hypot(x - last[0], z - last[1]) > 250) {
      this.trail.push([x, z]);
      if (this.trail.length > 600) this.trail.shift();
    }

    if (this.followAircraft) {
      this.viewX = x;
      this.viewZ = z;
    }

    if (this.open) {
      this.draw();
      this.updateFooter();
    }
  }

  private bindUi(): void {
    (this.drawer.querySelector('#nav-close-btn') as HTMLButtonElement).addEventListener('click', () =>
      this.setOpen(false),
    );
    (this.drawer.querySelector('#nav-chk-asp') as HTMLInputElement).addEventListener('change', (e) => {
      this.showAirspaces = (e.target as HTMLInputElement).checked;
      this.draw();
    });
    (this.drawer.querySelector('#nav-chk-rds') as HTMLInputElement).addEventListener('change', (e) => {
      this.showRoads = (e.target as HTMLInputElement).checked;
      this.draw();
    });
    (this.drawer.querySelector('#nav-chk-flw') as HTMLInputElement).addEventListener('change', (e) => {
      this.followAircraft = (e.target as HTMLInputElement).checked;
      if (this.followAircraft) {
        this.viewX = this.aircraftX;
        this.viewZ = this.aircraftZ;
        this.draw();
      }
    });
    (this.drawer.querySelector('#nav-btn-center') as HTMLButtonElement).addEventListener('click', () => {
      this.viewX = this.aircraftX;
      this.viewZ = this.aircraftZ;
      this.pxPerM = Math.max(this.pxPerM, 0.012);
      this.draw();
    });
    (this.drawer.querySelector('#nav-btn-all') as HTMLButtonElement).addEventListener('click', () => {
      this.followAircraft = false;
      (this.drawer.querySelector('#nav-chk-flw') as HTMLInputElement).checked = false;
      this.viewX = 0;
      this.viewZ = 0;
      const minDim = Math.min(this.canvas.clientWidth || 400, this.canvas.clientHeight || 400);
      this.pxPerM = (minDim * 0.92) / (this.meta.halfSizeM * 2);
      this.draw();
    });

    window.addEventListener('resize', () => {
      if (this.open) {
        this.resizeCanvas();
        this.draw();
      }
    });

    // Pan with left drag
    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      this.hideContextMenu();
      this.dragging = true;
      this.followAircraft = false;
      (this.drawer.querySelector('#nav-chk-flw') as HTMLInputElement).checked = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragOriginViewX = this.viewX;
      this.dragOriginViewZ = this.viewZ;
    });

    window.addEventListener('mousemove', (e) => {
      if (this.dragging) {
        const dx = e.clientX - this.dragStartX;
        const dy = e.clientY - this.dragStartY;
        this.viewX = this.dragOriginViewX - dx / this.pxPerM;
        this.viewZ = this.dragOriginViewZ - dy / this.pxPerM;
        this.draw();
      } else if (this.open && e.target === this.canvas) {
        const [wx, wz] = this.clientToWorld(e.clientX, e.clientY);
        const lat = this.meta.originLat + -wz / this.mPerLat;
        const lon = this.meta.originLon + wx / this.mPerLon;
        const elevFt = Math.round(this.terrain.sampleRawHeight(wx, wz) * M_TO_FT);
        this.cursorInfo = `${lat.toFixed(3)}°N ${lon.toFixed(3)}°E • Terén ${elevFt} ft`;
        this.updateFooter();
      }
    });

    window.addEventListener('mouseup', () => {
      this.dragging = false;
    });

    // Smooth cursor-centered wheel zoom
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.hideContextMenu();
        const [wxBefore, wzBefore] = this.clientToWorld(e.clientX, e.clientY);
        const factor = e.deltaY < 0 ? 1.24 : 1 / 1.24;
        this.pxPerM = Math.max(0.0014, Math.min(0.18, this.pxPerM * factor));
        const [wxAfter, wzAfter] = this.clientToWorld(e.clientX, e.clientY);
        this.viewX += wxBefore - wxAfter;
        this.viewZ += wzBefore - wzAfter;
        this.draw();
      },
      { passive: false },
    );

    // Right-click context menu on map
    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const [wx, wz] = this.clientToWorld(e.clientX, e.clientY);
      this.openContextMenu(e.clientX, e.clientY, wx, wz);
    });

    window.addEventListener('mousedown', (e) => {
      if (!this.ctxMenu.classList.contains('hidden') && !this.ctxMenu.contains(e.target as Node)) {
        this.hideContextMenu();
      }
    });
  }

  private resizeCanvas(): void {
    const wrap = this.canvas.parentElement;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private worldToScreen(wx: number, wz: number): [number, number] {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    return [w * 0.5 + (wx - this.viewX) * this.pxPerM, h * 0.5 + (wz - this.viewZ) * this.pxPerM];
  }

  private clientToWorld(clientX: number, clientY: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const wx = this.viewX + (sx - rect.width * 0.5) / this.pxPerM;
    const wz = this.viewZ + (sy - rect.height * 0.5) / this.pxPerM;
    return [wx, wz];
  }

  private findNearbyThresholds(clientX: number, clientY: number): ThresholdCandidate[] {
    const rect = this.canvas.getBoundingClientRect();
    const clickX = clientX - rect.left;
    const clickY = clientY - rect.top;

    const hits: ThresholdCandidate[] = [];
    for (const ap of this.airports) {
      const [apSx, apSy] = this.worldToScreen(ap.x, ap.z);
      const apDist = Math.hypot(apSx - clickX, apSy - clickY);

      for (const rwy of ap.runways) {
        for (const end of rwy.ends) {
          const [ex, ey] = this.worldToScreen(end.x, end.z);
          const dEnd = Math.hypot(ex - clickX, ey - clickY);
          const effDist = Math.min(dEnd, apDist + 6);
          if (effDist <= 34) {
            hits.push({ airport: ap, runway: rwy, end, distPx: dEnd });
          }
        }
      }
    }
    hits.sort((a, b) => a.distPx - b.distPx);
    return hits.slice(0, 4);
  }

  private openContextMenu(clientX: number, clientY: number, wx: number, wz: number): void {
    const clampedX = Math.max(-this.meta.halfSizeM + 1000, Math.min(this.meta.halfSizeM - 1000, wx));
    const clampedZ = Math.max(-this.meta.halfSizeM + 1000, Math.min(this.meta.halfSizeM - 1000, wz));
    const nearby = this.findNearbyThresholds(clientX, clientY);

    this.ctxMenu.innerHTML = '';

    const addHeader = (text: string) => {
      const div = document.createElement('div');
      div.className = 'ctx-header';
      div.textContent = text;
      this.ctxMenu.appendChild(div);
    };

    const addItem = (label: string, sub: string | null, onClick: () => void) => {
      const btn = document.createElement('button');
      btn.className = 'ctx-item';
      btn.innerHTML = `<span>${label}</span>${sub ? `<small>${sub}</small>` : ''}`;
      btn.addEventListener('click', () => {
        this.hideContextMenu();
        onClick();
      });
      this.ctxMenu.appendChild(btn);
    };

    addHeader('Poloha letadla');
    addItem('Přesunout letadlo sem (ve vzduchu)', 'Bezpečná výška & cestovní rychlost', () => {
      this.callbacks.onTeleportAir(clampedX, clampedZ);
    });

    if (nearby.length > 0) {
      addHeader(`Prahy drah v okolí (${nearby[0].airport.icao})`);
      for (const hit of nearby) {
        const tag = `${hit.airport.icao} RWY ${hit.end.ident}`;
        const ilsTxt = hit.end.ils
          ? `ILS ${hit.end.ils.ident} ${hit.end.ils.freqMhz.toFixed(2)} MHz`
          : 'VFR (bez ILS)';
        addItem(`🛫 Nový bod startu: ${tag}`, 'Umístí letadlo na zem na práh dráhy', () => {
          this.callbacks.onSetStartThreshold(hit.airport, hit.runway, hit.end);
        });
        addItem(`🎯 Nastavit cíl letu: ${tag}`, `Naladí: ${ilsTxt}`, () => {
          this.callbacks.onSetDestinationThreshold(hit.airport, hit.runway, hit.end);
        });
      }

      const best = nearby[0];
      addItem(
        `🛬 Finále 5 NM: ${best.airport.icao} RWY ${best.end.ident}`,
        'Přesun na 3° sestupovou rovinu + naladit cíl',
        () => {
          this.callbacks.onTeleportFinal(best.airport, best.runway, best.end);
        },
      );
    }

    this.ctxMenu.classList.remove('hidden');
    const mw = this.ctxMenu.offsetWidth || 260;
    const mh = this.ctxMenu.offsetHeight || 220;
    const left = Math.min(window.innerWidth - mw - 10, clientX + 4);
    const top = Math.min(window.innerHeight - mh - 10, clientY + 4);
    this.ctxMenu.style.left = `${Math.max(8, left)}px`;
    this.ctxMenu.style.top = `${Math.max(8, top)}px`;
  }

  private hideContextMenu(): void {
    this.ctxMenu.classList.add('hidden');
  }

  private updateFooter(): void {
    let destHtml = '<span class="nav-dest-none">Cíl: nenastaven (pravý klik na práh dráhy)</span>';
    if (this.destination) {
      const dx = this.destination.x - this.aircraftX;
      const dz = this.destination.z - this.aircraftZ;
      const distNm = Math.hypot(dx, dz) * M_TO_NM;
      const brg = ((Math.atan2(dx, -dz) * RAD_TO_DEG) + 360) % 360;
      const ilsBadge = this.destination.ilsFreqMhz
        ? `ILS ${this.destination.ilsFreqMhz.toFixed(2)} MHz`
        : 'VFR';
      destHtml = `<span class="nav-dest-ok">Cíl: <b>${this.destination.icao} RWY ${this.destination.runwayIdent}</b> • ${distNm.toFixed(1)} NM / ${String(Math.round(brg)).padStart(3, '0')}° • ${ilsBadge}</span>`;
    }
    this.footerEl.innerHTML = `
      <div>${destHtml}</div>
      <div class="nav-cursor-info">${this.cursorInfo}</div>
    `;
  }

  private draw(): void {
    const ctx = this.ctx;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w <= 0 || h <= 0) return;

    // Background (dark tactical VFR chart base)
    ctx.fillStyle = '#121b22';
    ctx.fillRect(0, 0, w, h);

    // Visible world bounds for fast culling
    const pad = 2000;
    const minWX = this.viewX - (w * 0.5) / this.pxPerM - pad;
    const maxWX = this.viewX + (w * 0.5) / this.pxPerM + pad;
    const minWZ = this.viewZ - (h * 0.5) / this.pxPerM - pad;
    const maxWZ = this.viewZ + (h * 0.5) / this.pxPerM + pad;

    // Region boundary box (200x200 km)
    const [bx0, bz0] = this.worldToScreen(-this.meta.halfSizeM, -this.meta.halfSizeM);
    const [bx1, bz1] = this.worldToScreen(this.meta.halfSizeM, this.meta.halfSizeM);
    ctx.fillStyle = '#172326';
    ctx.fillRect(bx0, bz0, bx1 - bx0, bz1 - bz0);
    ctx.strokeStyle = 'rgba(148,163,184,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx0, bz0, bx1 - bx0, bz1 - bz0);

    const drawPolys = (list: number[][], fill: string) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      for (let i = 0; i < list.length; i++) {
        const flat = list[i];
        if (flat.length < 6) continue;
        // Quick first-vertex + bbox rough cull
        let vis = false;
        for (let k = 0; k < flat.length; k += 2) {
          const x = flat[k], z = flat[k + 1];
          if (x >= minWX && x <= maxWX && z >= minWZ && z <= maxWZ) {
            vis = true;
            break;
          }
        }
        if (!vis) continue;
        const [sx0, sy0] = this.worldToScreen(flat[0], flat[1]);
        ctx.moveTo(sx0, sy0);
        for (let k = 2; k < flat.length; k += 2) {
          const [sx, sy] = this.worldToScreen(flat[k], flat[k + 1]);
          ctx.lineTo(sx, sy);
        }
        ctx.closePath();
      }
      ctx.fill();
    };

    // 1. Landuse layers
    drawPolys(this.landuse.forest, '#1b3123');
    drawPolys(this.landuse.urban, '#2d2b2b');
    drawPolys(this.landuse.water, '#1d4d73');
    drawPolys(this.landuse.aeroway, '#3c4550');

    // 2. Roads
    if (this.showRoads) {
      const roadStyles: Record<'m' | 't' | 'p' | 's', { color: string; width: number; minZoom: number }> = {
        m: { color: 'rgba(245, 158, 11, 0.58)', width: 1.6, minZoom: 0 },
        t: { color: 'rgba(234, 179, 8, 0.42)', width: 1.2, minZoom: 0.0025 },
        p: { color: 'rgba(203, 213, 225, 0.28)', width: 0.9, minZoom: 0.005 },
        s: { color: 'rgba(148, 163, 184, 0.22)', width: 0.7, minZoom: 0.015 },
      };
      for (const cls of ['s', 'p', 't', 'm'] as const) {
        const st = roadStyles[cls];
        if (this.pxPerM < st.minZoom) continue;
        ctx.strokeStyle = st.color;
        ctx.lineWidth = st.width;
        ctx.beginPath();
        for (let i = 0; i < this.landuse.roads.length; i++) {
          const r = this.landuse.roads[i];
          if (r.c !== cls) continue;
          const pts = r.p;
          if (pts.length < 4) continue;
          const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
          ctx.moveTo(sx0, sy0);
          for (let k = 2; k < pts.length; k += 2) {
            const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
            ctx.lineTo(sx, sy);
          }
        }
        ctx.stroke();
      }
    }

    // 3. Czech Airspaces
    if (this.showAirspaces) {
      for (const asp of this.airspaces) {
        const pts = asp.pts;
        if (pts.length < 6) continue;
        let stroke = 'rgba(56, 189, 248, 0.55)';
        let fill = 'rgba(56, 189, 248, 0.06)';
        let dash: number[] = [];

        if (asp.cls === 'CTR') {
          stroke = 'rgba(59, 130, 246, 0.9)';
          fill = 'rgba(59, 130, 246, 0.14)';
          dash = [6, 4];
        } else if (asp.cls === 'TMA' || asp.cls === 'C' || asp.cls === 'D') {
          stroke = 'rgba(56, 189, 248, 0.5)';
          fill = 'rgba(56, 189, 248, 0.04)';
        } else if (asp.cls === 'P') {
          stroke = 'rgba(239, 68, 68, 0.95)';
          fill = 'rgba(239, 68, 68, 0.22)';
        } else if (asp.cls === 'R') {
          stroke = 'rgba(249, 115, 22, 0.8)';
          fill = 'rgba(249, 115, 22, 0.12)';
          dash = [5, 3];
        } else if (asp.cls === 'Q') {
          stroke = 'rgba(192, 132, 252, 0.65)';
          fill = 'rgba(192, 132, 252, 0.08)';
          dash = [3, 4];
        } else {
          stroke = 'rgba(45, 212, 191, 0.45)';
          fill = 'rgba(45, 212, 191, 0.05)';
          dash = [2, 3];
        }

        ctx.save();
        ctx.beginPath();
        const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
        ctx.moveTo(sx0, sy0);
        for (let k = 2; k < pts.length; k += 2) {
          const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
          ctx.lineTo(sx, sy);
        }
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.setLineDash(dash);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = asp.cls === 'CTR' || asp.cls === 'P' ? 1.5 : 1;
        ctx.stroke();
        ctx.restore();

        // Airspace label for CTR/P/TMA when reasonably zoomed
        if (this.pxPerM >= 0.004 && (asp.cls === 'CTR' || asp.cls === 'P' || (asp.cls === 'TMA' && this.pxPerM >= 0.0055))) {
          const [lx, ly] = this.worldToScreen(asp.cx, asp.cz);
          if (lx > -40 && lx < w + 40 && ly > -20 && ly < h + 20) {
            ctx.fillStyle = stroke;
            ctx.font = '600 9px monospace';
            ctx.textAlign = 'center';
            ctx.fillText(asp.name.slice(0, 18), lx, ly);
            ctx.font = '9px monospace';
            ctx.fillText(`${asp.lower}–${asp.upper}`, lx, ly + 10);
          }
        }
      }
    }

    // 4. Airports, runways, ILS approach feathers & threshold markers
    for (const ap of this.airports) {
      const [ax, ay] = this.worldToScreen(ap.x, ap.z);
      if (ax < -80 || ax > w + 80 || ay < -80 || ay > h + 80) continue;

      const hasIls = ap.runways.some((r) => r.ends.some((e) => e.ils !== null));
      const hasPaved = ap.runways.some((r) => r.surface === 'paved');

      for (const rwy of ap.runways) {
        const [e0, e1] = rwy.ends;
        const [x0, y0] = this.worldToScreen(e0.x, e0.z);
        const [x1, y1] = this.worldToScreen(e1.x, e1.z);

        // Draw ILS approach feathers (8 NM magenta cone)
        for (const end of rwy.ends) {
          if (!end.ils) continue;
          const rad = end.headingDeg * DEG_TO_RAD;
          const backX = -Math.sin(rad);
          const backZ = Math.cos(rad);
          const rightX = Math.cos(rad);
          const rightZ = Math.sin(rad);
          const featherLen = 8 * 1852;
          const halfSpread = featherLen * Math.tan(2.5 * DEG_TO_RAD);

          const [tx, ty] = this.worldToScreen(end.x, end.z);
          const [fxL, fyL] = this.worldToScreen(
            end.x + backX * featherLen - rightX * halfSpread,
            end.z + backZ * featherLen - rightZ * halfSpread,
          );
          const [fxR, fyR] = this.worldToScreen(
            end.x + backX * featherLen + rightX * halfSpread,
            end.z + backZ * featherLen + rightZ * halfSpread,
          );

          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(fxL, fyL);
          ctx.lineTo(fxR, fyR);
          ctx.closePath();
          ctx.fillStyle = 'rgba(232, 121, 249, 0.13)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(232, 121, 249, 0.55)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        // Runway strip
        ctx.strokeStyle = rwy.surface === 'paved' ? '#f8fafc' : '#86efac';
        ctx.lineWidth = Math.max(2.2, rwy.widthM * this.pxPerM);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        // Threshold dots & ident labels when zoomed in
        if (this.pxPerM >= 0.008) {
          for (const end of rwy.ends) {
            const [ex, ey] = this.worldToScreen(end.x, end.z);
            ctx.fillStyle = end.ils ? '#f0abfc' : '#6df5a0';
            ctx.beginPath();
            ctx.arc(ex, ey, 3.2, 0, Math.PI * 2);
            ctx.fill();
            if (this.pxPerM >= 0.016) {
              ctx.fillStyle = '#ffffff';
              ctx.font = '700 9px monospace';
              ctx.textAlign = 'center';
              ctx.fillText(end.ident, ex, ey - 6);
            }
          }
        }
      }

      // Airport symbol & ICAO label
      ctx.strokeStyle = hasIls ? '#f0abfc' : hasPaved ? '#e2e8f0' : '#86efac';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(ax, ay, hasIls ? 5.5 : 3.8, 0, Math.PI * 2);
      ctx.stroke();

      if (hasIls || hasPaved || this.pxPerM >= 0.0055) {
        ctx.fillStyle = hasIls ? '#f5d0fe' : '#e2e8f0';
        ctx.font = hasIls ? '700 10px monospace' : '600 9px monospace';
        ctx.textAlign = 'left';
        ctx.fillText(ap.icao, ax + 7, ay + 3);
      }
    }

    // 5. Active destination direct-to route line
    if (this.destination) {
      const [px, py] = this.worldToScreen(this.aircraftX, this.aircraftZ);
      const [dx, dy] = this.worldToScreen(this.destination.x, this.destination.z);
      ctx.save();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = '#ff52e5';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(dx, dy);
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = '#ff52e5';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(dx, dy, 8, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 6. Flight trail
    if (this.trail.length >= 2) {
      ctx.strokeStyle = 'rgba(109, 245, 160, 0.55)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      const [t0x, t0y] = this.worldToScreen(this.trail[0][0], this.trail[0][1]);
      ctx.moveTo(t0x, t0y);
      for (let i = 1; i < this.trail.length; i++) {
        const [tx, ty] = this.worldToScreen(this.trail[i][0], this.trail[i][1]);
        ctx.lineTo(tx, ty);
      }
      ctx.stroke();
    }

    // 7. Live Aircraft Icon
    const [acX, acY] = this.worldToScreen(this.aircraftX, this.aircraftZ);
    ctx.save();
    ctx.translate(acX, acY);
    ctx.rotate(this.aircraftHeadingDeg * DEG_TO_RAD);
    ctx.fillStyle = '#5dff9e';
    ctx.strokeStyle = '#07140d';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(2.4, -2);
    ctx.lineTo(9, 1);
    ctx.lineTo(9, 3.5);
    ctx.lineTo(2.4, 2.5);
    ctx.lineTo(2, 7.5);
    ctx.lineTo(5, 9.5);
    ctx.lineTo(5, 11);
    ctx.lineTo(0, 9.5);
    ctx.lineTo(-5, 11);
    ctx.lineTo(-5, 9.5);
    ctx.lineTo(-2, 7.5);
    ctx.lineTo(-2.4, 2.5);
    ctx.lineTo(-9, 3.5);
    ctx.lineTo(-9, 1);
    ctx.lineTo(-2.4, -2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Scale bar bottom-left of canvas
    const targetBarPx = 80;
    const rawNm = (targetBarPx / this.pxPerM) * M_TO_NM;
    const niceSteps = [0.2, 0.5, 1, 2, 5, 10, 20, 50];
    const barNm = niceSteps.find((s) => s >= rawNm * 0.7) ?? 50;
    const barPx = (barNm / M_TO_NM) * this.pxPerM;
    ctx.fillStyle = 'rgba(11,16,24,0.72)';
    ctx.fillRect(10, h - 26, Math.max(58, barPx + 16), 18);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(18, h - 14);
    ctx.lineTo(18 + barPx, h - 14);
    ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '10px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${barNm} NM`, 18, h - 17);
  }
}
