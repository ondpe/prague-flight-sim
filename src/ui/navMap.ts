import { DEG_TO_RAD, M_TO_FT, M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { TerrainQuery } from '../physics/terrainQuery';
import type {
  AirportData,
  AirportGroundData,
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

interface IndexedPoly {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  pts: number[];
}

function indexPolygons(list: number[][], minSpanM: number): IndexedPoly[] {
  const out: IndexedPoly[] = [];
  for (let i = 0; i < list.length; i++) {
    const pts = list[i];
    if (pts.length < 6) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < pts.length; k += 2) {
      const x = pts[k], z = pts[k + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (maxX - minX < minSpanM && maxZ - minZ < minSpanM) continue;
    out.push({ minX, maxX, minZ, maxZ, pts });
  }
  return out;
}

/**
 * High-performance two-layer cached Navigation Map (toggled with N).
 * - Static base layer (`baseCanvas`) caches major rivers, cities, motorways/trunks, airspaces,
 *   airports, runways, and airport taxiways — redrawn ONLY when panning/zooming/toggling.
 * - Live overlay redraws only the aircraft icon, trail, and route line (~0.15 ms/frame).
 */
export class NavMapPanel {
  private readonly drawer: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly ctxMenu: HTMLElement;
  private readonly footerEl: HTMLElement;

  private readonly meta: RegionMetadata;
  private readonly terrain: TerrainQuery;
  private readonly airports: AirportData[];
  private readonly airspaces: AirspaceData[];
  private readonly groundData: AirportGroundData;
  private readonly callbacks: NavMapCallbacks;

  // Pre-filtered lightweight infrastructure for ultra-fast map redraws
  private readonly majorWater: IndexedPoly[];
  private readonly majorUrban: IndexedPoly[];
  private readonly mainHighways: IndexedPoly[];

  open = false;
  private showAirspaces = true;
  private showRoads = true;
  private followAircraft = false;
  private baseDirty = true;

  private viewX = 0;
  private viewZ = 0;
  private pxPerM = 0.0042;
  private cssW = 400;
  private cssH = 400;
  private dpr = 1;

  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOriginViewX = 0;
  private dragOriginViewZ = 0;

  private aircraftX = 0;
  private aircraftZ = 0;
  private aircraftHeadingDeg = 0;
  private lastDynamicDrawMs = 0;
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
    groundData: AirportGroundData,
    callbacks: NavMapCallbacks,
  ) {
    this.meta = meta;
    this.terrain = terrain;
    this.airports = airports;
    this.airspaces = airspaces;
    this.groundData = groundData;
    this.callbacks = callbacks;
    this.mPerLon = 111320 * Math.cos((meta.originLat * Math.PI) / 180);

    // Pre-index only significant map infrastructure (skips 5k forests & 11k minor roads!)
    this.majorWater = indexPolygons(landuse.water, 260);
    this.majorUrban = indexPolygons(landuse.urban, 650);
    this.mainHighways = [];
    for (const r of landuse.roads) {
      if (r.c !== 'm' && r.c !== 't') continue;
      if (r.p.length < 4) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < r.p.length; k += 2) {
        const x = r.p[k], z = r.p[k + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      this.mainHighways.push({ minX, maxX, minZ, maxZ, pts: r.p });
    }

    document.getElementById('nav-drawer')?.remove();
    document.getElementById('nav-context-menu')?.remove();

    this.drawer = document.createElement('aside');
    this.drawer.id = 'nav-drawer';
    this.drawer.className = 'nav-drawer';
    this.drawer.innerHTML = `
      <div class="nav-header">
        <div>
          <strong>Navigační mapa [N]</strong>
          <span class="nav-sub">200 × 200 km • ČR prostory & dráhy</span>
        </div>
        <button id="nav-close-btn" class="bar-btn">Zavřít</button>
      </div>
      <div class="nav-toolbar">
        <label class="nav-check"><input type="checkbox" id="nav-chk-asp" checked /> Prostory</label>
        <label class="nav-check"><input type="checkbox" id="nav-chk-rds" checked /> Dálnice</label>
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
    this.baseCanvas = document.createElement('canvas');
    this.baseCtx = this.baseCanvas.getContext('2d')!;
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
      this.baseDirty = true;
      this.renderFrame(true);
    }
  }

  setDestination(dest: FlightDestination | null): void {
    this.destination = dest;
    if (this.open) this.renderFrame(true);
  }

  clearTrail(): void {
    this.trail.length = 0;
  }

  updateAircraft(x: number, z: number, headingDeg: number): void {
    this.aircraftX = x;
    this.aircraftZ = z;
    this.aircraftHeadingDeg = headingDeg;

    const last = this.trail[this.trail.length - 1];
    if (!last || Math.hypot(x - last[0], z - last[1]) > 280) {
      this.trail.push([x, z]);
      if (this.trail.length > 450) this.trail.shift();
    }

    if (!this.open) return;

    const now = performance.now();
    // Throttle routine live map overlay to ~12 Hz (~0.15 ms per update -> zero FPS impact!)
    if (now - this.lastDynamicDrawMs < 80) return;
    this.lastDynamicDrawMs = now;

    if (this.followAircraft) {
      const movedPx = Math.hypot((x - this.viewX) * this.pxPerM, (z - this.viewZ) * this.pxPerM);
      if (movedPx > 14) {
        this.viewX = x;
        this.viewZ = z;
        this.baseDirty = true;
      }
    }

    this.renderFrame(false);
    this.updateFooter();
  }

  private bindUi(): void {
    (this.drawer.querySelector('#nav-close-btn') as HTMLButtonElement).addEventListener('click', () =>
      this.setOpen(false),
    );
    (this.drawer.querySelector('#nav-chk-asp') as HTMLInputElement).addEventListener('change', (e) => {
      this.showAirspaces = (e.target as HTMLInputElement).checked;
      this.baseDirty = true;
      this.renderFrame(true);
    });
    (this.drawer.querySelector('#nav-chk-rds') as HTMLInputElement).addEventListener('change', (e) => {
      this.showRoads = (e.target as HTMLInputElement).checked;
      this.baseDirty = true;
      this.renderFrame(true);
    });
    (this.drawer.querySelector('#nav-chk-flw') as HTMLInputElement).addEventListener('change', (e) => {
      this.followAircraft = (e.target as HTMLInputElement).checked;
      if (this.followAircraft) {
        this.viewX = this.aircraftX;
        this.viewZ = this.aircraftZ;
        this.baseDirty = true;
        this.renderFrame(true);
      }
    });
    (this.drawer.querySelector('#nav-btn-center') as HTMLButtonElement).addEventListener('click', () => {
      this.viewX = this.aircraftX;
      this.viewZ = this.aircraftZ;
      this.pxPerM = Math.max(this.pxPerM, 0.012);
      this.baseDirty = true;
      this.renderFrame(true);
    });
    (this.drawer.querySelector('#nav-btn-all') as HTMLButtonElement).addEventListener('click', () => {
      this.followAircraft = false;
      (this.drawer.querySelector('#nav-chk-flw') as HTMLInputElement).checked = false;
      this.viewX = 0;
      this.viewZ = 0;
      const minDim = Math.min(this.cssW || 400, this.cssH || 400);
      this.pxPerM = (minDim * 0.92) / (this.meta.halfSizeM * 2);
      this.baseDirty = true;
      this.renderFrame(true);
    });

    window.addEventListener('resize', () => {
      if (this.open) {
        this.resizeCanvas();
        this.baseDirty = true;
        this.renderFrame(true);
      }
    });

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
        this.baseDirty = true;
        this.renderFrame(true);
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

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.hideContextMenu();
        const [wxBefore, wzBefore] = this.clientToWorld(e.clientX, e.clientY);
        const factor = e.deltaY < 0 ? 1.24 : 1 / 1.24;
        this.pxPerM = Math.max(0.0014, Math.min(0.22, this.pxPerM * factor));
        const [wxAfter, wzAfter] = this.clientToWorld(e.clientX, e.clientY);
        this.viewX += wxBefore - wxAfter;
        this.viewZ += wzBefore - wzAfter;
        this.baseDirty = true;
        this.renderFrame(true);
      },
      { passive: false },
    );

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
    this.cssW = Math.max(1, Math.floor(rect.width));
    this.cssH = Math.max(1, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.floor(this.cssW * this.dpr);
    this.canvas.height = Math.floor(this.cssH * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.baseCanvas.width = this.canvas.width;
    this.baseCanvas.height = this.canvas.height;
    this.baseCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.baseDirty = true;
  }

  private worldToScreen(wx: number, wz: number): [number, number] {
    return [this.cssW * 0.5 + (wx - this.viewX) * this.pxPerM, this.cssH * 0.5 + (wz - this.viewZ) * this.pxPerM];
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

  /** Render static infrastructure & aviation chart onto offscreen baseCanvas ONLY when camera/layers change */
  private redrawBase(): void {
    const ctx = this.baseCtx;
    const w = this.cssW;
    const h = this.cssH;
    if (w <= 0 || h <= 0) return;

    ctx.fillStyle = '#0f171e';
    ctx.fillRect(0, 0, w, h);

    const pad = 2500;
    const minWX = this.viewX - (w * 0.5) / this.pxPerM - pad;
    const maxWX = this.viewX + (w * 0.5) / this.pxPerM + pad;
    const minWZ = this.viewZ - (h * 0.5) / this.pxPerM - pad;
    const maxWZ = this.viewZ + (h * 0.5) / this.pxPerM + pad;

    // 200x200 km region box
    const [bx0, bz0] = this.worldToScreen(-this.meta.halfSizeM, -this.meta.halfSizeM);
    const [bx1, bz1] = this.worldToScreen(this.meta.halfSizeM, this.meta.halfSizeM);
    ctx.fillStyle = '#152026';
    ctx.fillRect(bx0, bz0, bx1 - bx0, bz1 - bz0);
    ctx.strokeStyle = 'rgba(148,163,184,0.32)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx0, bz0, bx1 - bx0, bz1 - bz0);

    // 1. Major urban silhouettes & major rivers/lakes (fast bbox-culled)
    const drawIndexed = (list: IndexedPoly[], fill: string) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (p.maxX < minWX || p.minX > maxWX || p.maxZ < minWZ || p.minZ > maxWZ) continue;
        const pts = p.pts;
        const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
        ctx.moveTo(sx0, sy0);
        for (let k = 2; k < pts.length; k += 2) {
          const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
          ctx.lineTo(sx, sy);
        }
        ctx.closePath();
      }
      ctx.fill();
    };

    drawIndexed(this.majorUrban, '#25262a');
    drawIndexed(this.majorWater, '#1b496e');

    // 2. Main highways (motorways & trunks only — ultra fast)
    if (this.showRoads) {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      for (let i = 0; i < this.mainHighways.length; i++) {
        const r = this.mainHighways[i];
        if (r.maxX < minWX || r.minX > maxWX || r.maxZ < minWZ || r.minZ > maxWZ) continue;
        const pts = r.pts;
        const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
        ctx.moveTo(sx0, sy0);
        for (let k = 2; k < pts.length; k += 2) {
          const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
          ctx.lineTo(sx, sy);
        }
      }
      ctx.stroke();
    }

    // 3. Detailed airport aprons & taxiways when zoomed in near an airport
    if (this.pxPerM >= 0.015) {
      ctx.fillStyle = '#47505c';
      ctx.beginPath();
      for (const apr of this.groundData.aprons) {
        const pts = apr.pts;
        if (pts.length < 6) continue;
        if (pts[0] < minWX - 2000 || pts[0] > maxWX + 2000 || pts[1] < minWZ - 2000 || pts[1] > maxWZ + 2000) continue;
        const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
        ctx.moveTo(sx0, sy0);
        for (let k = 2; k < pts.length; k += 2) {
          const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
          ctx.lineTo(sx, sy);
        }
        ctx.closePath();
      }
      ctx.fill();

      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = Math.max(1.1, 12 * this.pxPerM);
      ctx.beginPath();
      for (const tw of this.groundData.taxiways) {
        const pts = tw.pts;
        if (pts.length < 4) continue;
        if (pts[0] < minWX - 2000 || pts[0] > maxWX + 2000 || pts[1] < minWZ - 2000 || pts[1] > maxWZ + 2000) continue;
        const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
        ctx.moveTo(sx0, sy0);
        for (let k = 2; k < pts.length; k += 2) {
          const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
          ctx.lineTo(sx, sy);
        }
      }
      ctx.stroke();
    }

    // 4. Czech Airspaces
    if (this.showAirspaces) {
      for (const asp of this.airspaces) {
        const pts = asp.pts;
        if (pts.length < 6) continue;
        let stroke = 'rgba(56, 189, 248, 0.55)';
        let fill = 'rgba(56, 189, 248, 0.05)';
        let dash: number[] = [];

        if (asp.cls === 'CTR') {
          stroke = 'rgba(59, 130, 246, 0.9)';
          fill = 'rgba(59, 130, 246, 0.14)';
          dash = [6, 4];
        } else if (asp.cls === 'TMA' || asp.cls === 'C' || asp.cls === 'D') {
          stroke = 'rgba(56, 189, 248, 0.45)';
          fill = 'rgba(56, 189, 248, 0.03)';
        } else if (asp.cls === 'P') {
          stroke = 'rgba(239, 68, 68, 0.95)';
          fill = 'rgba(239, 68, 68, 0.22)';
        } else if (asp.cls === 'R') {
          stroke = 'rgba(249, 115, 22, 0.78)';
          fill = 'rgba(249, 115, 22, 0.1)';
          dash = [5, 3];
        } else if (asp.cls === 'Q') {
          stroke = 'rgba(192, 132, 252, 0.62)';
          fill = 'rgba(192, 132, 252, 0.07)';
          dash = [3, 4];
        } else {
          stroke = 'rgba(45, 212, 191, 0.42)';
          fill = 'rgba(45, 212, 191, 0.04)';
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

        if (this.pxPerM >= 0.004 && (asp.cls === 'CTR' || asp.cls === 'P' || (asp.cls === 'TMA' && this.pxPerM >= 0.006))) {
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

    // 5. Airports, runways, ILS feathers & thresholds
    for (const ap of this.airports) {
      const [ax, ay] = this.worldToScreen(ap.x, ap.z);
      if (ax < -80 || ax > w + 80 || ay < -80 || ay > h + 80) continue;

      const hasIls = ap.runways.some((r) => r.ends.some((e) => e.ils !== null));
      const hasPaved = ap.runways.some((r) => r.surface === 'paved');

      for (const rwy of ap.runways) {
        const [e0, e1] = rwy.ends;
        const [x0, y0] = this.worldToScreen(e0.x, e0.z);
        const [x1, y1] = this.worldToScreen(e1.x, e1.z);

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

        ctx.strokeStyle = rwy.surface === 'paved' ? '#f8fafc' : '#86efac';
        ctx.lineWidth = Math.max(2.2, rwy.widthM * this.pxPerM);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();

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

    // Scale bar baked into static base layer
    const targetBarPx = 80;
    const rawNm = (targetBarPx / this.pxPerM) * M_TO_NM;
    const niceSteps = [0.2, 0.5, 1, 2, 5, 10, 20, 50];
    const barNm = niceSteps.find((s) => s >= rawNm * 0.7) ?? 50;
    const barPx = (barNm / M_TO_NM) * this.pxPerM;
    ctx.fillStyle = 'rgba(11,16,24,0.75)';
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

    this.baseDirty = false;
  }

  /** Fast composite frame: blit cached baseCanvas + draw live trail, route line, and aircraft icon */
  private renderFrame(forceBase: boolean): void {
    if (forceBase || this.baseDirty) {
      this.redrawBase();
    }

    const ctx = this.ctx;
    const w = this.cssW;
    const h = this.cssH;
    if (w <= 0 || h <= 0) return;

    // 1. Single fast blit of cached static aviation chart
    ctx.drawImage(this.baseCanvas, 0, 0, w, h);

    // 2. Active destination direct-to route line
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

    // 3. Flight trail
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

    // 4. Live aircraft symbol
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
  }
}
