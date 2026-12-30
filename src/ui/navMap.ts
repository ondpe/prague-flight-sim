import { WAYPOINT_PASS_RADIUS_M } from '../nav/flightPlan';
import { EUROPEAN_FIRS } from '../nav/europeRouting';
import { EUROPE_WORLD_HALF_X, EUROPE_WORLD_HALF_Z } from '../world/europeAirports';
import {
  EUROPE_BORDER_LINES,
  EUROPE_LANDMASS_POLYS,
  EUROPE_MAJOR_CITIES,
  EUROPE_MAJOR_RIVERS,
  EUROPE_RELIEF_POLYS,
} from '../world/europeMapGeo';
import type { EuropeanNavaid } from '../nav/navaidsLoader';
import type { LiveTrafficAircraft } from '../world/airTraffic';
import type { ExploredTileRecord } from '../world/exploredCache';
import { DEG_TO_RAD, M_TO_FT, M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import { makeFloatingPanel } from './floatingPanel';
import type { TerrainQuery } from '../physics/terrainQuery';
import type {
  AirportData,
  AirportGroundData,
  AirspaceData,
  CoverData,
  DynamicTilePayload,
  EuropeOutlineData,
  FlightDestination,
  FlightPlanSnapshot,
  InfraData,
  MapPeakLabel,
  MapPlaceLabel,
  OverviewData,
  RegionMetadata,
  RunwayData,
  RunwayEndData,
} from '../world/types';

export interface NavMapCallbacks {
  onTeleportAir: (x: number, z: number) => void;
  onSetStartThreshold: (airport: AirportData, runway: RunwayData, end: RunwayEndData) => void;
  onSetDestinationThreshold: (airport: AirportData, runway: RunwayData, end: RunwayEndData) => void;
  onTeleportFinal: (airport: AirportData, runway: RunwayData, end: RunwayEndData) => void;
  onAddWaypoint: (x: number, z: number, suggestedName?: string, kind?: 'waypoint' | 'airport') => void;
  onSkipWaypoint: () => void;
  onRemoveWaypoint: (id: string) => void;
  onClearFlightPlan: () => void;
  onGenerateAndFileIfr: () => void;
  onTuneIls?: (airport: AirportData, runway: RunwayData, end: RunwayEndData) => void;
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

const ICO_CLOSE = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
const ICO_AIRSPACE = `<svg class="ui-ico" viewBox="0 0 24 24"><polygon points="12 2 21 7 21 17 12 22 3 17 3 7"/></svg>`;
const ICO_ROAD = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M4 19 8 5M20 19 16 5M12 6v3M12 12v3M12 18v1"/></svg>`;
const ICO_FOLLOW = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="m3 11 19-9-9 19-2-8-8-2z"/></svg>`;
const ICO_TARGET = `<svg class="ui-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>`;
const ICO_FIT = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;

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

function indexLines(list: number[][], minSpanM = 0): IndexedPoly[] {
  const out: IndexedPoly[] = [];
  for (let i = 0; i < list.length; i++) {
    const pts = list[i];
    if (pts.length < 4) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < pts.length; k += 2) {
      const x = pts[k], z = pts[k + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (minSpanM > 0 && maxX - minX < minSpanM && maxZ - minZ < minSpanM) continue;
    out.push({ minX, maxX, minZ, maxZ, pts });
  }
  return out;
}

/**
 * High-performance two-layer cached Navigation Map (toggled with N).
 * - Static base layer (`baseCanvas`) caches major rivers, cities, motorways/trunks, railways,
 *   airspaces, airports, runways, and airport taxiways — redrawn ONLY when panning/zooming/toggling.
 * - Supports progressive lazy data attachment so map is usable immediately at startup.
 */
export class NavMapPanel {
  private readonly drawer: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly ctxMenu: HTMLElement;
  private readonly footerEl: HTMLElement;
  private readonly fplEl: HTMLElement;
  private readonly btnFollow: HTMLButtonElement;
  private readonly btnAddWp: HTMLButtonElement;
  private readonly btnZoomIn: HTMLButtonElement;
  private readonly btnZoomOut: HTMLButtonElement;

  private readonly meta: RegionMetadata;
  private readonly terrain: TerrainQuery;
  private readonly airports: AirportData[];
  private readonly groundData: AirportGroundData;
  private readonly callbacks: NavMapCallbacks;

  private airspaces: AirspaceData[] = [];
  private majorWater: IndexedPoly[] = [];
  private waterways: IndexedPoly[] = [];
  private majorUrban: IndexedPoly[] = [];
  private mainHighways: IndexedPoly[] = [];
  private primaryRoads: IndexedPoly[] = [];
  private secondaryRoads: IndexedPoly[] = [];
  private readonly dynamicTiles = new Map<
    string,
    {
      highways: IndexedPoly[];
      primaryRoads: IndexedPoly[];
      secondaryRoads: IndexedPoly[];
      rails: IndexedPoly[];
      smallUrban: IndexedPoly[];
      water: IndexedPoly[];
      waterways: IndexedPoly[];
      places: MapPlaceLabel[];
      peaks: MapPeakLabel[];
    }
  >();
  private readonly exploredTiles = new Map<
    string,
    {
      highways: IndexedPoly[];
      primaryRoads: IndexedPoly[];
      secondaryRoads: IndexedPoly[];
      rails: IndexedPoly[];
      smallUrban: IndexedPoly[];
      water: IndexedPoly[];
      waterways: IndexedPoly[];
      places: MapPlaceLabel[];
      peaks: MapPeakLabel[];
    }
  >();
  private mainRails: IndexedPoly[] = [];

  open = false;
  private showAirspaces = true;
  private showRoads = true;
  private followAircraft = false;
  private addWpMode = false;
  private baseDirty = true;
  private hasInitialCenter = false;

  private viewX = 0;
  private viewZ = 0;
  private pxPerM = 0.0042;
  private cssW = 400;
  private cssH = 400;
  private dpr = 1;

  private mouseDownOnCanvas = false;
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
  private flightPlan: FlightPlanSnapshot = { origin: null, waypoints: [], activeIndex: -1 };
  private navaids: EuropeanNavaid[] = [];
  private liveTraffic: readonly LiveTrafficAircraft[] = [];
  private ifrSummary: string | null = null;
  private filedPlanMeta: { depX: number; depZ: number; depHdgDeg: number; cruiseAltFt: number } | null = null;
  private hoveredHit: ThresholdCandidate | null = null;
  private cursorInfo = '';

  private readonly mPerLat = 111320;
  private readonly mPerLon: number;
  private euroLandPolys: number[][];
  private euroLakePolys: number[][] = [];
  private readonly euroReliefPolys: { tier: 1 | 2; pts: number[] }[];
  private euroRiverLines: number[][];
  private euroBorderLines: number[][];
  private readonly euroCities: { name: string; tier: 1 | 2; x: number; z: number }[];
  private readonly euroFirLabels: { icao: string; name: string; x: number; z: number }[];

  constructor(
    meta: RegionMetadata,
    terrain: TerrainQuery,
    airports: AirportData[],
    groundData: AirportGroundData,
    callbacks: NavMapCallbacks,
  ) {
    this.meta = meta;
    this.terrain = terrain;
    this.airports = airports;
    this.groundData = groundData;
    this.callbacks = callbacks;
    this.mPerLon = 111320 * Math.cos((meta.originLat * Math.PI) / 180);

    const projectRing = (coords: [number, number][]): number[] => {
      const out: number[] = [];
      for (let i = 0; i < coords.length; i++) {
        const [lat, lon] = coords[i];
        out.push((lon - meta.originLon) * this.mPerLon, -(lat - meta.originLat) * this.mPerLat);
      }
      return out;
    };
    this.euroLandPolys = EUROPE_LANDMASS_POLYS.map(projectRing);
    this.euroReliefPolys = EUROPE_RELIEF_POLYS.map((r) => ({ tier: r.tier, pts: projectRing(r.pts) }));
    this.euroRiverLines = EUROPE_MAJOR_RIVERS.map(projectRing);
    this.euroBorderLines = EUROPE_BORDER_LINES.map(projectRing);
    this.euroCities = EUROPE_MAJOR_CITIES.map((c) => ({
      name: c.name,
      tier: c.tier,
      x: (c.lon - meta.originLon) * this.mPerLon,
      z: -(c.lat - meta.originLat) * this.mPerLat,
    }));
    this.euroFirLabels = EUROPEAN_FIRS.map((f) => ({
      icao: f.icao,
      name: f.name,
      x: (f.lon - meta.originLon) * this.mPerLon,
      z: -(f.lat - meta.originLat) * this.mPerLat,
    }));

    document.getElementById('nav-drawer')?.remove();
    document.getElementById('nav-context-menu')?.remove();

    this.drawer = document.createElement('aside');
    this.drawer.id = 'nav-drawer';
    this.drawer.className = 'nav-drawer';
    this.drawer.innerHTML = `
      <div class="nav-header">
        <div class="nav-title">
          <strong>Evropa</strong>
          <span class="nav-sub" title="Klik na letiště: start/cíl/IFR • Pravý klik nebo +WP: waypoint">Evropa + detail ČR • ${airports.length} letišť</span>
        </div>
        <div class="nav-actions">
          <button id="nav-btn-wp" class="bar-btn nav-wp-btn" title="Přidávat waypointy kliknutím na mapu">+WP</button>
          <button id="nav-btn-asp" class="bar-btn icon-btn active" title="Vzdušné prostory">${ICO_AIRSPACE}</button>
          <button id="nav-btn-rds" class="bar-btn icon-btn active" title="Dálnice a hlavní silnice">${ICO_ROAD}</button>
          <button id="nav-btn-flw" class="bar-btn icon-btn" title="Sledovat polohu letadla">${ICO_FOLLOW}</button>
          <button id="nav-btn-center" class="bar-btn icon-btn" title="Vycentrovat na letadlo">${ICO_TARGET}</button>
          <button id="nav-btn-all" class="bar-btn icon-btn" title="Přepnout pohled ČR / Evropa">${ICO_FIT}</button>
          <button id="nav-close-btn" class="bar-btn icon-btn" title="Zavřít mapu [N]">${ICO_CLOSE}</button>
        </div>
      </div>
      <div class="nav-canvas-wrap">
        <canvas id="nav-canvas"></canvas>
        <div class="nav-zoom-stack">
          <button id="nav-zoom-in" class="nav-zoom-btn" type="button" title="Přiblížit">+</button>
          <button id="nav-zoom-out" class="nav-zoom-btn" type="button" title="Oddálit">−</button>
        </div>
      </div>
      <div id="nav-fpl" class="nav-fpl hidden"></div>
      <div id="nav-footer" class="nav-footer" title="Klik na letiště vybere start/cíl • Pravý klik nebo +WP přidá waypoint"></div>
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
    this.fplEl = this.drawer.querySelector('#nav-fpl') as HTMLElement;
    this.footerEl = this.drawer.querySelector('#nav-footer') as HTMLElement;
    this.btnFollow = this.drawer.querySelector('#nav-btn-flw') as HTMLButtonElement;
    this.btnAddWp = this.drawer.querySelector('#nav-btn-wp') as HTMLButtonElement;
    this.btnZoomIn = this.drawer.querySelector('#nav-zoom-in') as HTMLButtonElement;
    this.btnZoomOut = this.drawer.querySelector('#nav-zoom-out') as HTMLButtonElement;

    this.bindUi();
    const header = this.drawer.querySelector('.nav-header') as HTMLElement | undefined;
    makeFloatingPanel({
      id: 'nav-map',
      el: this.drawer,
      dragHandle: header,
      resizeMode: 'box',
      minWidth: 320,
      maxWidth: 1200,
      minHeight: 280,
      maxHeight: 880,
      onResize: () => {
        this.resizeCanvas();
        if (this.open) this.renderFrame(true);
      },
    });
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
      this.hoveredHit = null;
    } else {
      this.viewX = this.aircraftX;
      this.viewZ = this.aircraftZ;
      this.hasInitialCenter = true;
      this.resizeCanvas();
      this.baseDirty = true;
      this.renderFrame(true);
      this.updateFooter();
    }
  }

  setDestination(dest: FlightDestination | null): void {
    this.destination = dest;
    if (this.open) {
      this.renderFrame(true);
      this.updateFooter();
    }
  }

  setFlightPlan(plan: FlightPlanSnapshot): void {
    this.flightPlan = plan;
    this.renderFlightPlanBar();
    if (this.open) {
      this.resizeCanvas();
      this.renderFrame(true);
      this.updateFooter();
    }
  }

  private zoomBy(factor: number): void {
    this.hideContextMenu();
    this.pxPerM = Math.max(0.00014, Math.min(0.22, this.pxPerM * factor));
    this.baseDirty = true;
    this.renderFrame(true);
  }

  private suggestPlaceName(wx: number, wz: number): string | undefined {
    let bestName: string | undefined;
    let bestDist = 6500;
    for (const t of this.dynamicTiles.values()) {
      for (let i = 0; i < t.places.length; i++) {
        const p = t.places[i];
        const d = Math.hypot(p.x - wx, p.z - wz);
        if (d < bestDist) {
          bestDist = d;
          bestName = p.name;
        }
      }
      for (let i = 0; i < t.peaks.length; i++) {
        const pk = t.peaks[i];
        const d = Math.hypot(pk.x - wx, pk.z - wz);
        if (d < bestDist * 0.75) {
          bestDist = d;
          bestName = pk.name;
        }
      }
    }
    return bestName;
  }

  private renderFlightPlanBar(): void {
    const wps = this.flightPlan.waypoints;
    if (wps.length === 0) {
      this.fplEl.classList.add('hidden');
      this.fplEl.innerHTML = '';
      return;
    }

    this.fplEl.classList.remove('hidden');
    const originTxt = this.flightPlan.origin ? `<span class="fpl-chip origin">${this.flightPlan.origin.label}</span>` : '';
    const chipsHtml = wps
      .map((w, idx) => {
        const isActive = idx === this.flightPlan.activeIndex;
        const cls = isActive
          ? 'active'
          : w.passed
            ? 'passed'
            : w.skipped
              ? 'skipped'
              : '';
        const icon = isActive ? '▶ ' : w.passed ? '✓ ' : w.skipped ? '↷ ' : w.destination ? '🎯 ' : '◆ ';
        return `<span class="fpl-chip ${cls}" title="${w.label}">${icon}${w.label}<button class="fpl-rm" data-id="${w.id}" type="button" title="Odebrat bod">×</button></span>`;
      })
      .join('<span class="fpl-arrow">→</span>');

    const hasActive = this.flightPlan.activeIndex >= 0;
    const hasDest = Boolean(this.destination);
    const ifrMetaHtml = this.ifrSummary
      ? `<div class="fpl-ifr-meta">${this.ifrSummary}</div>`
      : '';
    this.fplEl.innerHTML = `
      <div class="fpl-main">
        <div class="fpl-legs">
          ${originTxt}${originTxt ? '<span class="fpl-arrow">→</span>' : ''}${chipsHtml}
        </div>
        ${ifrMetaHtml}
      </div>
      <div class="fpl-actions">
        ${hasDest ? `<button id="fpl-ifr-btn" class="bar-btn fpl-btn fpl-ifr-btn" type="button" title="Vygenerovat reálnou IFR trasu (waypointy, FIRy, FL) a podat ATC">📋 Podat IFR</button>` : ''}
        <button id="fpl-skip-btn" class="bar-btn fpl-btn" type="button" ${hasActive ? '' : 'disabled'} title="Přeskočit aktuální waypoint">⏭ Skip</button>
        <button id="fpl-clear-btn" class="bar-btn fpl-btn" type="button" title="Smazat letový plán">✕</button>
      </div>
    `;

    this.fplEl.querySelector('#fpl-ifr-btn')?.addEventListener('click', () => {
      this.callbacks.onGenerateAndFileIfr();
    });
    this.fplEl.querySelector('#fpl-skip-btn')?.addEventListener('click', () => {
      this.callbacks.onSkipWaypoint();
    });
    this.fplEl.querySelector('#fpl-clear-btn')?.addEventListener('click', () => {
      this.callbacks.onClearFlightPlan();
    });
    this.fplEl.querySelectorAll('.fpl-rm').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = (btn as HTMLElement).dataset.id;
        if (id) this.callbacks.onRemoveWaypoint(id);
      });
    });
  }

  setIfrSummary(summary: string | null): void {
    this.ifrSummary = summary;
    this.renderFlightPlanBar();
  }

  setFiledPlanMeta(meta: { depX: number; depZ: number; depHdgDeg: number; cruiseAltFt: number } | null): void {
    this.filedPlanMeta = meta;
    if (this.open) this.renderFrame(true);
  }

  clearTrail(): void {
    this.trail.length = 0;
  }

  setInfraData(infra: InfraData): void {
    this.majorWater = indexPolygons(infra.water, 180);
    this.waterways = indexLines(infra.waterways, 300);
    const hw: number[][] = [];
    const primary: number[][] = [];
    const secondary: number[][] = [];
    const rails: number[][] = [];
    for (const r of infra.roads) {
      if (r.c === 'm' || r.c === 't') hw.push(r.p);
      else if (r.c === 'p') primary.push(r.p);
      else if (r.c === 's') secondary.push(r.p);
      else if (r.c === 'r') rails.push(r.p);
    }
    this.mainHighways = indexLines(hw, 0);
    this.primaryRoads = indexLines(primary, 160);
    this.secondaryRoads = indexLines(secondary, 120);
    this.mainRails = indexLines(rails, 400);
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  setEuropeOutline(outline: EuropeOutlineData): void {
    const projectFlat = (flatLatLon: number[]): number[] => {
      const out = new Array<number>(flatLatLon.length);
      for (let i = 0; i < flatLatLon.length; i += 2) {
        const lat = flatLatLon[i];
        const lon = flatLatLon[i + 1];
        out[i] = (lon - this.meta.originLon) * this.mPerLon;
        out[i + 1] = -(lat - this.meta.originLat) * this.mPerLat;
      }
      return out;
    };
    if (outline.land.length > 0) this.euroLandPolys = outline.land.map(projectFlat);
    if (outline.lakes.length > 0) this.euroLakePolys = outline.lakes.map(projectFlat);
    if (outline.borders.length > 0) this.euroBorderLines = outline.borders.map(projectFlat);
    if (outline.rivers.length > 0) this.euroRiverLines = outline.rivers.map(projectFlat);
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  setOverviewData(overview: OverviewData): void {
    this.setInfraData({ water: overview.water, waterways: overview.waterways, roads: overview.roads });
    this.setCoverData({ forest: [], urban: overview.urban });
  }

  setNavaids(navaids: EuropeanNavaid[]): void {
    this.navaids = navaids;
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  setLiveTraffic(traffic: readonly LiveTrafficAircraft[]): void {
    this.liveTraffic = traffic;
  }

  addDynamicTileData(payload: DynamicTilePayload): void {
    const hw: number[][] = [];
    const primary: number[][] = [];
    const secondary: number[][] = [];
    const rails: number[][] = [];
    for (const r of payload.roads) {
      if (r.c === 'm' || r.c === 't') hw.push(r.p);
      else if (r.c === 'p') primary.push(r.p);
      else if (r.c === 's' || r.c === 'e') secondary.push(r.p);
      else if (r.c === 'r' || r.c === 'tr') rails.push(r.p);
    }
    this.dynamicTiles.set(payload.tileKey, {
      highways: indexLines(hw, 0),
      primaryRoads: indexLines(primary, 140),
      secondaryRoads: indexLines(secondary, 120),
      rails: indexLines(rails, 300),
      smallUrban: indexPolygons(payload.urbanPolys, 120),
      water: indexPolygons(payload.waterPolys, 80),
      waterways: indexLines(payload.waterways, 200),
      places: payload.places,
      peaks: payload.peaks,
    });
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  removeDynamicTileData(tileKey: string): void {
    if (!this.dynamicTiles.delete(tileKey)) return;
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  /** Store a simplified explored tile so previously flown areas remain visible even after 3D tile eviction or app reload */
  addExploredTile(record: ExploredTileRecord): void {
    this.exploredTiles.set(record.tileKey, {
      highways: indexLines(record.hw, 0),
      primaryRoads: indexLines(record.pri, 140),
      secondaryRoads: [],
      rails: indexLines(record.rail, 300),
      smallUrban: indexPolygons(record.urb, 160),
      water: indexPolygons(record.wat, 120),
      waterways: indexLines(record.wtr, 200),
      places: record.places,
      peaks: record.peaks,
    });
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  addExploredTiles(records: ExploredTileRecord[]): void {
    if (records.length === 0) return;
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      this.exploredTiles.set(r.tileKey, {
        highways: indexLines(r.hw, 0),
        primaryRoads: indexLines(r.pri, 140),
        secondaryRoads: [],
        rails: indexLines(r.rail, 300),
        smallUrban: indexPolygons(r.urb, 160),
        water: indexPolygons(r.wat, 120),
        waterways: indexLines(r.wtr, 200),
        places: r.places,
        peaks: r.peaks,
      });
    }
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  setCoverData(cover: CoverData): void {
    this.majorUrban = indexPolygons(cover.urban, 650);
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  setAirspaces(airspaces: AirspaceData[]): void {
    this.airspaces = airspaces;
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  centerOn(x: number, z: number, pxPerM?: number): void {
    this.viewX = x;
    this.viewZ = z;
    this.hasInitialCenter = true;
    if (pxPerM !== undefined) this.pxPerM = pxPerM;
    this.baseDirty = true;
    if (this.open) this.renderFrame(true);
  }

  updateAircraft(x: number, z: number, headingDeg: number): void {
    this.aircraftX = x;
    this.aircraftZ = z;
    this.aircraftHeadingDeg = headingDeg;

    if (!this.hasInitialCenter) {
      this.viewX = x;
      this.viewZ = z;
      this.hasInitialCenter = true;
      this.baseDirty = true;
    }

    const last = this.trail[this.trail.length - 1];
    if (!last || Math.hypot(x - last[0], z - last[1]) > 280) {
      this.trail.push([x, z]);
      // Only decimate if an ultra-long flight exceeds 16,000 points (~4,500 km), preserving full takeoff-to-landing trail
      if (this.trail.length > 16000) {
        const decimated: [number, number][] = [];
        for (let i = 0; i < this.trail.length; i += 2) decimated.push(this.trail[i]);
        decimated.push(this.trail[this.trail.length - 1]);
        this.trail.length = 0;
        this.trail.push(...decimated);
      }
    }

    if (!this.open) return;

    const now = performance.now();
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
    const btnClose = this.drawer.querySelector('#nav-close-btn') as HTMLButtonElement;
    const btnAsp = this.drawer.querySelector('#nav-btn-asp') as HTMLButtonElement;
    const btnRds = this.drawer.querySelector('#nav-btn-rds') as HTMLButtonElement;
    const btnCenter = this.drawer.querySelector('#nav-btn-center') as HTMLButtonElement;
    const btnAll = this.drawer.querySelector('#nav-btn-all') as HTMLButtonElement;

    btnClose.addEventListener('click', () => {
      btnClose.blur();
      this.setOpen(false);
    });
    btnAsp.addEventListener('click', () => {
      this.showAirspaces = !this.showAirspaces;
      btnAsp.classList.toggle('active', this.showAirspaces);
      btnAsp.blur();
      this.baseDirty = true;
      this.renderFrame(true);
    });
    btnRds.addEventListener('click', () => {
      this.showRoads = !this.showRoads;
      btnRds.classList.toggle('active', this.showRoads);
      btnRds.blur();
      this.baseDirty = true;
      this.renderFrame(true);
    });
    this.btnFollow.addEventListener('click', () => {
      this.followAircraft = !this.followAircraft;
      this.btnFollow.classList.toggle('active', this.followAircraft);
      this.btnFollow.blur();
      if (this.followAircraft) {
        this.viewX = this.aircraftX;
        this.viewZ = this.aircraftZ;
        this.baseDirty = true;
        this.renderFrame(true);
      }
    });
    btnCenter.addEventListener('click', () => {
      btnCenter.blur();
      this.viewX = this.aircraftX;
      this.viewZ = this.aircraftZ;
      this.pxPerM = Math.max(this.pxPerM, 0.01);
      this.baseDirty = true;
      this.renderFrame(true);
    });
    btnAll.addEventListener('click', () => {
      btnAll.blur();
      this.followAircraft = false;
      this.btnFollow.classList.remove('active');
      this.viewX = 0;
      this.viewZ = 0;
      const czFit = Math.min(
        ((this.cssW || 400) * 0.94) / (this.meta.halfSizeX * 2),
        ((this.cssH || 400) * 0.94) / (this.meta.halfSizeZ * 2),
      );
      const euFit = Math.min(
        ((this.cssW || 400) * 0.92) / (EUROPE_WORLD_HALF_X * 1.9),
        ((this.cssH || 400) * 0.92) / (EUROPE_WORLD_HALF_Z * 1.9),
      );
      // Toggle between Czechia detail fit and full Europe overview
      const alreadyCz = Math.abs(this.pxPerM - czFit) / czFit < 0.18;
      this.pxPerM = Math.max(0.00014, alreadyCz ? euFit : czFit);
      this.baseDirty = true;
      this.renderFrame(true);
    });
    this.btnAddWp.addEventListener('click', () => {
      this.addWpMode = !this.addWpMode;
      this.btnAddWp.classList.toggle('active', this.addWpMode);
      this.btnAddWp.blur();
      this.canvas.style.cursor = this.addWpMode ? 'crosshair' : 'grab';
    });
    this.btnZoomIn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.btnZoomIn.blur();
      this.zoomBy(1.48);
    });
    this.btnZoomOut.addEventListener('click', (e) => {
      e.stopPropagation();
      this.btnZoomOut.blur();
      this.zoomBy(1 / 1.48);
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
      this.mouseDownOnCanvas = true;
      this.dragging = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragOriginViewX = this.viewX;
      this.dragOriginViewZ = this.viewZ;
    });

    window.addEventListener('mousemove', (e) => {
      if (this.mouseDownOnCanvas) {
        const dx = e.clientX - this.dragStartX;
        const dy = e.clientY - this.dragStartY;
        if (!this.dragging && Math.hypot(dx, dy) > 4) {
          this.dragging = true;
          this.hoveredHit = null;
          this.followAircraft = false;
          this.btnFollow.classList.remove('active');
          this.canvas.style.cursor = 'grabbing';
        }
        if (this.dragging) {
          this.viewX = this.dragOriginViewX - dx / this.pxPerM;
          this.viewZ = this.dragOriginViewZ - dy / this.pxPerM;
          this.baseDirty = true;
          this.renderFrame(true);
        }
      } else if (this.open && e.target === this.canvas) {
        const hits = this.findNearbyThresholds(e.clientX, e.clientY, 18);
        const nextHit = hits[0] ?? null;
        const hitChanged =
          nextHit?.airport.icao !== this.hoveredHit?.airport.icao ||
          nextHit?.end.ident !== this.hoveredHit?.end.ident;
        this.hoveredHit = nextHit;
        this.canvas.style.cursor = nextHit ? 'pointer' : 'grab';

        const [wx, wz] = this.clientToWorld(e.clientX, e.clientY);
        const lat = this.meta.originLat + -wz / this.mPerLat;
        const lon = this.meta.originLon + wx / this.mPerLon;
        const elevFt = Math.round(this.terrain.sampleRawHeight(wx, wz) * M_TO_FT);
        this.cursorInfo = nextHit
          ? `${nextHit.airport.icao} RWY ${nextHit.end.ident} • ${nextHit.airport.name}`
          : `${lat.toFixed(3)}°N ${lon.toFixed(3)}°E • ${elevFt} ft`;
        this.updateFooter();
        if (hitChanged) this.renderFrame(false);
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (!this.mouseDownOnCanvas) return;
      const wasClick = !this.dragging && e.button === 0 && e.target === this.canvas;
      this.mouseDownOnCanvas = false;
      this.dragging = false;

      if (wasClick) {
        const [wx, wz] = this.clientToWorld(e.clientX, e.clientY);
        const hits = this.findNearbyThresholds(e.clientX, e.clientY, 18);
        if (this.addWpMode) {
          const clampedX = Math.max(-this.meta.halfSizeX + 1000, Math.min(this.meta.halfSizeX - 1000, wx));
          const clampedZ = Math.max(-this.meta.halfSizeZ + 1000, Math.min(this.meta.halfSizeZ - 1000, wz));
          if (hits.length > 0) {
            this.callbacks.onAddWaypoint(hits[0].airport.x, hits[0].airport.z, hits[0].airport.icao, 'airport');
          } else {
            this.callbacks.onAddWaypoint(clampedX, clampedZ, this.suggestPlaceName(clampedX, clampedZ), 'waypoint');
          }
        } else if (hits.length > 0) {
          this.openContextMenu(e.clientX, e.clientY, wx, wz, false, hits);
        }
      }
      this.canvas.style.cursor = this.addWpMode ? 'crosshair' : this.hoveredHit ? 'pointer' : 'grab';
    });

    this.canvas.addEventListener('mouseleave', () => {
      if (this.hoveredHit) {
        this.hoveredHit = null;
        if (this.open) this.renderFrame(false);
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.hideContextMenu();
        const [wxBefore, wzBefore] = this.clientToWorld(e.clientX, e.clientY);
        const factor = e.deltaY < 0 ? 1.24 : 1 / 1.24;
        this.pxPerM = Math.max(0.00014, Math.min(0.22, this.pxPerM * factor));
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
      const hits = this.findNearbyThresholds(e.clientX, e.clientY, 32);
      this.openContextMenu(e.clientX, e.clientY, wx, wz, true, hits);
    });

    // Touch gestures for mobile PWA: 1-finger pan, tap airport/threshold, long-press teleport, 2-finger pinch zoom
    let touchMode: 'none' | 'pan' | 'pinch' = 'none';
    let touchStartX = 0;
    let touchStartY = 0;
    let touchMoved = false;
    let longPressTimer: number | null = null;
    let longPressFired = false;
    let pinchStartDist = 0;
    let pinchStartPxPerM = 0;

    const clearLongPress = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    this.canvas.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 1) {
          e.preventDefault();
          this.hideContextMenu();
          const t = e.touches[0];
          touchMode = 'pan';
          touchStartX = t.clientX;
          touchStartY = t.clientY;
          touchMoved = false;
          longPressFired = false;
          this.dragOriginViewX = this.viewX;
          this.dragOriginViewZ = this.viewZ;
          clearLongPress();
          longPressTimer = window.setTimeout(() => {
            if (!touchMoved && touchMode === 'pan') {
              longPressFired = true;
              const [wx, wz] = this.clientToWorld(touchStartX, touchStartY);
              const hits = this.findNearbyThresholds(touchStartX, touchStartY, 34);
              this.openContextMenu(touchStartX, touchStartY, wx, wz, true, hits);
            }
          }, 480);
        } else if (e.touches.length === 2) {
          e.preventDefault();
          clearLongPress();
          touchMode = 'pinch';
          touchMoved = true;
          const [t0, t1] = [e.touches[0], e.touches[1]];
          pinchStartDist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
          pinchStartPxPerM = this.pxPerM;
        }
      },
      { passive: false },
    );

    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        if (touchMode === 'pan' && e.touches.length === 1) {
          e.preventDefault();
          const t = e.touches[0];
          const dx = t.clientX - touchStartX;
          const dy = t.clientY - touchStartY;
          if (!touchMoved && Math.hypot(dx, dy) > 8) {
            touchMoved = true;
            clearLongPress();
            this.followAircraft = false;
            this.btnFollow.classList.remove('active');
          }
          if (touchMoved) {
            this.viewX = this.dragOriginViewX - dx / this.pxPerM;
            this.viewZ = this.dragOriginViewZ - dy / this.pxPerM;
            this.baseDirty = true;
            this.renderFrame(true);
          }
        } else if (touchMode === 'pinch' && e.touches.length === 2) {
          e.preventDefault();
          const [t0, t1] = [e.touches[0], e.touches[1]];
          const midX = (t0.clientX + t1.clientX) * 0.5;
          const midY = (t0.clientY + t1.clientY) * 0.5;
          const curDist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
          const [wxBefore, wzBefore] = this.clientToWorld(midX, midY);
          this.pxPerM = Math.max(0.00014, Math.min(0.22, pinchStartPxPerM * (curDist / pinchStartDist)));
          const [wxAfter, wzAfter] = this.clientToWorld(midX, midY);
          this.viewX += wxBefore - wxAfter;
          this.viewZ += wzBefore - wzAfter;
          this.baseDirty = true;
          this.renderFrame(true);
        }
      },
      { passive: false },
    );

    this.canvas.addEventListener('touchend', (e) => {
      clearLongPress();
      if (touchMode === 'pan' && !touchMoved && !longPressFired && e.changedTouches.length > 0) {
        const t = e.changedTouches[0];
        const [wx, wz] = this.clientToWorld(t.clientX, t.clientY);
        const hits = this.findNearbyThresholds(t.clientX, t.clientY, 26);
        if (this.addWpMode) {
          const clampedX = Math.max(-EUROPE_WORLD_HALF_X + 1000, Math.min(EUROPE_WORLD_HALF_X - 1000, wx));
          const clampedZ = Math.max(-EUROPE_WORLD_HALF_Z + 1000, Math.min(EUROPE_WORLD_HALF_Z - 1000, wz));
          if (hits.length > 0) {
            this.callbacks.onAddWaypoint(hits[0].airport.x, hits[0].airport.z, hits[0].airport.icao, 'airport');
          } else {
            this.callbacks.onAddWaypoint(clampedX, clampedZ, this.suggestPlaceName(clampedX, clampedZ), 'waypoint');
          }
        } else if (hits.length > 0) {
          this.openContextMenu(t.clientX, t.clientY, wx, wz, false, hits);
        }
      }
      if (e.touches.length === 0) touchMode = 'none';
    });

    window.addEventListener('mousedown', (e) => {
      if (!this.ctxMenu.classList.contains('hidden') && !this.ctxMenu.contains(e.target as Node)) {
        this.hideContextMenu();
      }
    });
    window.addEventListener('touchstart', (e) => {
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

  private findNearbyThresholds(clientX: number, clientY: number, radiusPx: number): ThresholdCandidate[] {
    const rect = this.canvas.getBoundingClientRect();
    const clickX = clientX - rect.left;
    const clickY = clientY - rect.top;
    const apRadius = Math.max(12, radiusPx * 0.72);

    const hits: ThresholdCandidate[] = [];
    for (const ap of this.airports) {
      const [apSx, apSy] = this.worldToScreen(ap.x, ap.z);
      if (Math.abs(apSx - clickX) > 120 || Math.abs(apSy - clickY) > 120) continue;
      const apDist = Math.hypot(apSx - clickX, apSy - clickY);

      for (const rwy of ap.runways) {
        for (const end of rwy.ends) {
          const [ex, ey] = this.worldToScreen(end.x, end.z);
          const dEnd = Math.hypot(ex - clickX, ey - clickY);
          if (dEnd <= radiusPx || apDist <= apRadius) {
            hits.push({ airport: ap, runway: rwy, end, distPx: Math.min(dEnd, apDist + 4) });
          }
        }
      }
    }
    hits.sort((a, b) => a.distPx - b.distPx);
    return hits.slice(0, 4);
  }

  private openContextMenu(
    clientX: number,
    clientY: number,
    wx: number,
    wz: number,
    includeTeleportAir: boolean,
    nearby: ThresholdCandidate[],
  ): void {
    const clampedX = Math.max(-EUROPE_WORLD_HALF_X + 1000, Math.min(EUROPE_WORLD_HALF_X - 1000, wx));
    const clampedZ = Math.max(-EUROPE_WORLD_HALF_Z + 1000, Math.min(EUROPE_WORLD_HALF_Z - 1000, wz));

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

    if (includeTeleportAir) {
      const suggested = this.suggestPlaceName(clampedX, clampedZ);
      addItem('➕ Přidat waypoint sem', suggested ?? 'Bod letového plánu', () => {
        this.callbacks.onAddWaypoint(clampedX, clampedZ, suggested, 'waypoint');
      });
      addItem('✈ Přesunout sem (ve vzduchu)', null, () => {
        this.callbacks.onTeleportAir(clampedX, clampedZ);
      });
    }

    if (nearby.length > 0) {
      addHeader(`${nearby[0].airport.icao} • ${nearby[0].airport.name}`);
      const best = nearby[0];
      addItem(`📋 IFR letový plán: RWY ${best.end.ident}`, 'Navrhnout trasu, FIRy + podat ATC', () => {
        this.callbacks.onSetDestinationThreshold(best.airport, best.runway, best.end);
        this.callbacks.onGenerateAndFileIfr();
      });
      addItem(`➕ Waypoint přes: ${best.airport.icao}`, 'Průlet v okruhu 5 km', () => {
        this.callbacks.onAddWaypoint(best.airport.x, best.airport.z, best.airport.icao, 'airport');
      });
      for (const hit of nearby) {
        const tag = `RWY ${hit.end.ident}`;
        const ilsTxt = hit.end.ils
          ? `ILS ${hit.end.ils.ident} ${hit.end.ils.freqMhz.toFixed(2)}`
          : 'VFR';
        addItem(`🛫 Start: ${tag}`, 'Na prahu dráhy', () => {
          this.callbacks.onSetStartThreshold(hit.airport, hit.runway, hit.end);
        });
        addItem(`🎯 Cíl: ${tag}`, ilsTxt, () => {
          this.callbacks.onSetDestinationThreshold(hit.airport, hit.runway, hit.end);
        });
        if (hit.end.ils && this.callbacks.onTuneIls) {
          addItem(`📡 Naladit ILS: ${tag}`, `${hit.end.ils.ident} ${hit.end.ils.freqMhz.toFixed(2)} MHz`, () => {
            this.callbacks.onTuneIls?.(hit.airport, hit.runway, hit.end);
          });
        }
      }

      addItem(`🛬 Finále 5 NM: RWY ${best.end.ident}`, '3° sestup + cíl', () => {
        this.callbacks.onTeleportFinal(best.airport, best.runway, best.end);
      });
    }

    if (!this.ctxMenu.childElementCount) return;

    this.ctxMenu.classList.remove('hidden');
    const mw = this.ctxMenu.offsetWidth || 240;
    const mh = this.ctxMenu.offsetHeight || 180;
    const left = Math.min(window.innerWidth - mw - 10, clientX + 4);
    const top = Math.min(window.innerHeight - mh - 10, clientY + 4);
    this.ctxMenu.style.left = `${Math.max(8, left)}px`;
    this.ctxMenu.style.top = `${Math.max(8, top)}px`;
  }

  private hideContextMenu(): void {
    this.ctxMenu.classList.add('hidden');
  }

  private updateFooter(): void {
    let destHtml = '<span class="nav-dest-none">Bez letového plánu • klik na letiště nebo +WP</span>';
    const activeWp =
      this.flightPlan.activeIndex >= 0 ? this.flightPlan.waypoints[this.flightPlan.activeIndex] : null;
    if (activeWp) {
      const dx = activeWp.x - this.aircraftX;
      const dz = activeWp.z - this.aircraftZ;
      const distM = Math.hypot(dx, dz);
      const distNm = distM * M_TO_NM;
      const distKm = distM / 1000;
      const brg = ((Math.atan2(dx, -dz) * RAD_TO_DEG) + 360) % 360;
      const extra = activeWp.destination?.ilsFreqMhz
        ? ` • ILS ${activeWp.destination.ilsFreqMhz.toFixed(2)}`
        : this.flightPlan.waypoints.length > 1
          ? ` • [${this.flightPlan.activeIndex + 1}/${this.flightPlan.waypoints.length}]`
          : '';
      destHtml = `<span class="nav-dest-ok">▸ <b>${activeWp.label}</b> • ${distKm.toFixed(1)} km (${distNm.toFixed(1)} NM) / ${String(Math.round(brg) % 360).padStart(3, '0')}°${extra}</span>`;
    } else if (this.destination) {
      const dx = this.destination.x - this.aircraftX;
      const dz = this.destination.z - this.aircraftZ;
      const distNm = Math.hypot(dx, dz) * M_TO_NM;
      const brg = ((Math.atan2(dx, -dz) * RAD_TO_DEG) + 360) % 360;
      const ilsBadge = this.destination.ilsFreqMhz
        ? `ILS ${this.destination.ilsFreqMhz.toFixed(2)}`
        : 'VFR';
      destHtml = `<span class="nav-dest-ok">▸ <b>${this.destination.icao} ${this.destination.runwayIdent}</b> • ${distNm.toFixed(1)} NM / ${String(Math.round(brg)).padStart(3, '0')}° • ${ilsBadge}</span>`;
    }
    this.footerEl.innerHTML = `
      <div>${destHtml}</div>
      ${this.cursorInfo ? `<div class="nav-cursor-info">${this.cursorInfo}</div>` : ''}
    `;
  }

  /** Render static infrastructure & aviation chart onto offscreen baseCanvas ONLY when camera/layers change */
  private redrawBase(): void {
    const ctx = this.baseCtx;
    const w = this.cssW;
    const h = this.cssH;
    if (w <= 0 || h <= 0) return;

    // Ocean background
    ctx.fillStyle = '#0b141e';
    ctx.fillRect(0, 0, w, h);

    const pad = 2500;
    const minWX = this.viewX - (w * 0.5) / this.pxPerM - pad;
    const maxWX = this.viewX + (w * 0.5) / this.pxPerM + pad;
    const minWZ = this.viewZ - (h * 0.5) / this.pxPerM - pad;
    const maxWZ = this.viewZ + (h * 0.5) / this.pxPerM + pad;

    // 0a. Detailed European landmasses & islands
    ctx.fillStyle = '#16242d';
    ctx.strokeStyle = '#3c5e78';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < this.euroLandPolys.length; i++) {
      const pts = this.euroLandPolys[i];
      if (pts.length < 6) continue;
      ctx.beginPath();
      const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
      ctx.moveTo(sx0, sy0);
      for (let k = 2; k < pts.length; k += 2) {
        const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
        ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // 0a1. Major European lakes (Geneva, Constance, Balaton, Garda, Vänern, etc.)
    if (this.euroLakePolys.length > 0) {
      ctx.fillStyle = '#0c1c2c';
      for (let i = 0; i < this.euroLakePolys.length; i++) {
        const pts = this.euroLakePolys[i];
        if (pts.length < 6) continue;
        ctx.beginPath();
        const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
        ctx.moveTo(sx0, sy0);
        for (let k = 2; k < pts.length; k += 2) {
          const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
          ctx.lineTo(sx, sy);
        }
        ctx.closePath();
        ctx.fill();
      }
    }

    // 0a2. Multi-tier European mountain & highland relief shading (Alps, Pyrenees, Carpathians, Apennines, Dinaric, Scandes...)
    for (let i = 0; i < this.euroReliefPolys.length; i++) {
      const r = this.euroReliefPolys[i];
      const pts = r.pts;
      if (pts.length < 6) continue;
      ctx.fillStyle = r.tier === 2 ? 'rgba(138, 114, 82, 0.28)' : 'rgba(96, 108, 78, 0.22)';
      ctx.beginPath();
      const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
      ctx.moveTo(sx0, sy0);
      for (let k = 2; k < pts.length; k += 2) {
        const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
        ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fill();
    }

    // 0a3. Major European rivers
    if (this.pxPerM < 0.008) {
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 132, 184, 0.34)';
      ctx.lineWidth = this.pxPerM < 0.0012 ? 1.0 : 1.4;
      for (let i = 0; i < this.euroRiverLines.length; i++) {
        const pts = this.euroRiverLines[i];
        if (pts.length < 4) continue;
        ctx.beginPath();
        const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
        ctx.moveTo(sx0, sy0);
        for (let k = 2; k < pts.length; k += 2) {
          const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
          ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // 0b. Adaptive lat/lon IFR graticule grid (5° continental, 2° regional, 1° detailed)
    if (this.pxPerM < 0.0085) {
      const stepDeg = this.pxPerM < 0.00075 ? 5 : this.pxPerM < 0.0022 ? 2 : 1;
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
      ctx.lineWidth = 1;
      ctx.font = '600 9px monospace';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.38)';
      for (let lon = -15; lon <= 35; lon += stepDeg) {
        const wx = (lon - this.meta.originLon) * this.mPerLon;
        const [sx] = this.worldToScreen(wx, 0);
        if (sx < -10 || sx > w + 10) continue;
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, h);
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.fillText(`${Math.abs(lon)}°${lon >= 0 ? 'E' : 'W'}`, sx + 3, 12);
      }
      for (let lat = 35; lat <= 70; lat += stepDeg) {
        const wz = -(lat - this.meta.originLat) * this.mPerLat;
        const [, sy] = this.worldToScreen(0, wz);
        if (sy < -10 || sy > h + 10) continue;
        ctx.beginPath();
        ctx.moveTo(0, sy);
        ctx.lineTo(w, sy);
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.fillText(`${lat}°N`, 5, sy - 3);
      }
      ctx.restore();
    }

    // 0c. Schematic national borders across Europe
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    for (let i = 0; i < this.euroBorderLines.length; i++) {
      const pts = this.euroBorderLines[i];
      if (pts.length < 4) continue;
      ctx.beginPath();
      const [sx0, sy0] = this.worldToScreen(pts[0], pts[1]);
      ctx.moveTo(sx0, sy0);
      for (let k = 2; k < pts.length; k += 2) {
        const [sx, sy] = this.worldToScreen(pts[k], pts[k + 1]);
        ctx.lineTo(sx, sy);
      }
      ctx.stroke();
    }
    ctx.restore();

    // 0d. Subtle European FIR sector ICAO labels at continental/regional zoom
    if (this.pxPerM < 0.0028) {
      ctx.save();
      ctx.font = '700 10px monospace';
      ctx.fillStyle = 'rgba(125, 211, 252, 0.28)';
      ctx.textAlign = 'center';
      for (let i = 0; i < this.euroFirLabels.length; i++) {
        const fir = this.euroFirLabels[i];
        const [fx, fy] = this.worldToScreen(fir.x, fir.z);
        if (fx < -30 || fx > w + 30 || fy < -20 || fy > h + 20) continue;
        ctx.fillText(fir.icao, fx, fy);
      }
      ctx.restore();
    }

    // 0e. Major European cities (capitals & key cities for continental/regional orientation)
    if (this.pxPerM < 0.011) {
      const showTier2 = this.pxPerM >= 0.00055;
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < this.euroCities.length; i++) {
        const c = this.euroCities[i];
        if (c.tier === 2 && !showTier2) continue;
        const [cx, cy] = this.worldToScreen(c.x, c.z);
        if (cx < -40 || cx > w + 40 || cy < -20 || cy > h + 20) continue;
        ctx.fillStyle = c.tier === 1 ? 'rgba(226, 232, 240, 0.85)' : 'rgba(148, 163, 184, 0.72)';
        ctx.beginPath();
        ctx.arc(cx, cy, c.tier === 1 ? 2.4 : 1.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = c.tier === 1 ? '600 9.5px system-ui, sans-serif' : '500 8.5px system-ui, sans-serif';
        ctx.strokeStyle = 'rgba(11, 20, 30, 0.88)';
        ctx.lineWidth = 2.4;
        ctx.strokeText(c.name, cx + 4.5, cy);
        ctx.fillStyle = c.tier === 1 ? 'rgba(226, 232, 240, 0.86)' : 'rgba(176, 192, 208, 0.75)';
        ctx.fillText(c.name, cx + 4.5, cy);
      }
      ctx.restore();
    }

    // Subtle highlight of high-detail Czechia overview region when zoomed in
    if (this.pxPerM >= 0.0012) {
      const [bx0, bz0] = this.worldToScreen(-this.meta.halfSizeX, -this.meta.halfSizeZ);
      const [bx1, bz1] = this.worldToScreen(this.meta.halfSizeX, this.meta.halfSizeZ);
      ctx.strokeStyle = 'rgba(148,163,184,0.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx0, bz0, bx1 - bx0, bz1 - bz0);
    }

    // 1. Major urban silhouettes & major rivers/lakes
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

    const drawIndexedLines = (list: IndexedPoly[], stroke: string, width: number, dash: number[] = []) => {
      if (list.length === 0) return;
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      if (dash.length) ctx.setLineDash(dash);
      ctx.beginPath();
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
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
      ctx.restore();
    };

    const forEachTile = (fn: (t: (typeof this.dynamicTiles extends Map<string, infer V> ? V : never)) => void) => {
      for (const t of this.dynamicTiles.values()) fn(t);
      for (const [key, t] of this.exploredTiles) {
        if (!this.dynamicTiles.has(key)) fn(t);
      }
    };

    drawIndexed(this.majorUrban, '#25262a');
    if (this.pxPerM >= 0.0032) {
      forEachTile((t) => drawIndexed(t.smallUrban, '#25262a'));
    }
    drawIndexed(this.majorWater, '#1b496e');
    if (this.pxPerM >= 0.0032) {
      forEachTile((t) => drawIndexed(t.water, '#1b496e'));
    }
    drawIndexedLines(this.waterways, 'rgba(56, 138, 198, 0.55)', 1.2);
    if (this.pxPerM >= 0.004) {
      forEachTile((t) => drawIndexedLines(t.waterways, 'rgba(56, 138, 198, 0.52)', 1.1));
    }

    // 2. Road network (motorways, trunks, primary I. class, secondary II. class) & railways
    if (this.showRoads) {
      if (this.pxPerM >= 0.009) {
        drawIndexedLines(this.secondaryRoads, 'rgba(203, 213, 225, 0.28)', 0.85);
        for (const t of this.dynamicTiles.values()) {
          drawIndexedLines(t.secondaryRoads, 'rgba(203, 213, 225, 0.28)', 0.85);
        }
      }
      if (this.pxPerM >= 0.0035) {
        drawIndexedLines(this.primaryRoads, 'rgba(251, 191, 36, 0.34)', 1.0);
        forEachTile((t) => drawIndexedLines(t.primaryRoads, 'rgba(251, 191, 36, 0.34)', 1.0));
      }
      if (this.pxPerM >= 0.0022) {
        drawIndexedLines(this.mainRails, 'rgba(148, 163, 184, 0.42)', 1.0, [4, 3]);
        forEachTile((t) => drawIndexedLines(t.rails, 'rgba(148, 163, 184, 0.42)', 1.0, [4, 3]));
      }
      drawIndexedLines(this.mainHighways, 'rgba(245, 158, 11, 0.52)', 1.35);
      forEachTile((t) => drawIndexedLines(t.highways, 'rgba(245, 158, 11, 0.55)', 1.35));
    }

    // 2b. Streamed & explored VFR place names (cities, towns, villages) & mountain peaks with screen-space decluttering
    if (this.dynamicTiles.size > 0 || this.exploredTiles.size > 0) {
      const occupiedCells = new Set<string>();
      const claimSlot = (sx: number, sy: number, cellW: number, cellH: number): boolean => {
        const key = `${Math.floor(sx / cellW)}_${Math.floor(sy / cellH)}`;
        if (occupiedCells.has(key)) return false;
        occupiedCells.add(key);
        return true;
      };

      const placeCandidates: MapPlaceLabel[] = [];
      const peakCandidates: MapPeakLabel[] = [];
      const seenPlace = new Set<string>();
      const seenPeak = new Set<string>();

      forEachTile((t) => {
        for (let i = 0; i < t.places.length; i++) {
          const p = t.places[i];
          if (p.x < minWX || p.x > maxWX || p.z < minWZ || p.z > maxWZ) continue;
          if (p.cls === 'town' && this.pxPerM < 0.0042) continue;
          if (p.cls === 'village' && this.pxPerM < 0.0135) continue;
          const dupKey = `${p.cls}_${p.name}`;
          if (seenPlace.has(dupKey)) continue;
          seenPlace.add(dupKey);
          placeCandidates.push(p);
        }
        if (this.pxPerM >= 0.0042) {
          for (let i = 0; i < t.peaks.length; i++) {
            const pk = t.peaks[i];
            if (pk.x < minWX || pk.x > maxWX || pk.z < minWZ || pk.z > maxWZ) continue;
            if (this.pxPerM < 0.009 && pk.eleM < 800) continue;
            if (seenPeak.has(pk.name)) continue;
            seenPeak.add(pk.name);
            peakCandidates.push(pk);
          }
        }
      });

      placeCandidates.sort((a, b) => a.rank - b.rank);
      peakCandidates.sort((a, b) => b.eleM - a.eleM);

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = 'rgba(10, 15, 22, 0.85)';

      for (let i = 0; i < placeCandidates.length; i++) {
        const p = placeCandidates[i];
        const [sx, sy] = this.worldToScreen(p.x, p.z);
        if (sx < 10 || sx > w - 10 || sy < 10 || sy > h - 10) continue;
        const cw = p.cls === 'city' ? 68 : p.cls === 'town' ? 60 : 54;
        if (!claimSlot(sx, sy, cw, 20)) continue;

        ctx.font =
          p.cls === 'city'
            ? '700 10.5px system-ui, sans-serif'
            : p.cls === 'town'
              ? '600 9.5px system-ui, sans-serif'
              : '500 8.5px system-ui, sans-serif';
        ctx.fillStyle =
          p.cls === 'city'
            ? 'rgba(226, 232, 240, 0.86)'
            : p.cls === 'town'
              ? 'rgba(203, 213, 225, 0.72)'
              : 'rgba(148, 163, 184, 0.64)';
        ctx.strokeText(p.name, sx, sy);
        ctx.fillText(p.name, sx, sy);
      }

      for (let i = 0; i < peakCandidates.length; i++) {
        const pk = peakCandidates[i];
        const [sx, sy] = this.worldToScreen(pk.x, pk.z);
        if (sx < 10 || sx > w - 10 || sy < 10 || sy > h - 10) continue;
        if (!claimSlot(sx, sy, 76, 22)) continue;

        const label = `▲ ${pk.name} ${pk.eleM}m`;
        ctx.font = '600 8.5px monospace';
        ctx.fillStyle = 'rgba(217, 160, 102, 0.85)';
        ctx.strokeText(label, sx, sy);
        ctx.fillText(label, sx, sy);
      }
      ctx.restore();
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

    // 4b. Real European ICAO Navaids (VOR/DME, 5-letter IFR fixes, NDB)
    if (this.navaids.length > 0 && this.pxPerM >= 0.00032) {
      ctx.save();
      ctx.textAlign = 'left';
      for (let i = 0; i < this.navaids.length; i++) {
        const n = this.navaids[i];
        if (n.type === 'NDB' || n.type === 'DME') {
          if (this.pxPerM < 0.0018) continue;
        } else if (n.type === 'VOR' || n.type === 'VORDME') {
          if (this.pxPerM < 0.00055) continue;
        }
        const [nx, ny] = this.worldToScreen(n.x, n.z);
        if (nx < -24 || nx > w + 24 || ny < -24 || ny > h + 24) continue;

        if (n.type === 'VOR' || n.type === 'VORDME') {
          // Classic cyan VOR hexagon + center dot
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
          ctx.lineWidth = 1.05;
          ctx.beginPath();
          for (let k = 0; k < 6; k++) {
            const a = (k * Math.PI) / 3;
            const px = nx + Math.cos(a) * 4.2;
            const py = ny + Math.sin(a) * 4.2;
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.stroke();
          ctx.fillStyle = '#38bdf8';
          ctx.fillRect(nx - 0.9, ny - 0.9, 1.8, 1.8);

          if (this.pxPerM >= 0.00095) {
            ctx.font = '700 8.5px monospace';
            ctx.fillStyle = 'rgba(125, 211, 252, 0.88)';
            const freqTxt =
              this.pxPerM >= 0.0024 && n.freqKhz ? ` ${(n.freqKhz / 1000).toFixed(2)}` : '';
            ctx.fillText(`${n.ident}${freqTxt}`, nx + 6, ny + 3);
          }
        } else if (n.type === 'FIX') {
          // Small teal IFR waypoint triangle
          ctx.strokeStyle = 'rgba(45, 212, 191, 0.75)';
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.moveTo(nx, ny - 3.6);
          ctx.lineTo(nx + 3.2, ny + 2.4);
          ctx.lineTo(nx - 3.2, ny + 2.4);
          ctx.closePath();
          ctx.stroke();
          if (this.pxPerM >= 0.00045) {
            ctx.font = '700 8px monospace';
            ctx.fillStyle = 'rgba(94, 234, 212, 0.86)';
            ctx.fillText(n.ident, nx + 5, ny + 2.5);
          }
        } else {
          // Subtle NDB/DME dot
          ctx.fillStyle = 'rgba(251, 191, 36, 0.65)';
          ctx.beginPath();
          ctx.arc(nx, ny, 2.0, 0, Math.PI * 2);
          ctx.fill();
          if (this.pxPerM >= 0.0026) {
            ctx.font = '600 8px monospace';
            ctx.fillStyle = 'rgba(253, 224, 71, 0.75)';
            ctx.fillText(n.ident, nx + 4.5, ny + 2.5);
          }
        }
      }
      ctx.restore();
    }

    // 5. Airports, runways, ILS feathers & thresholds
    for (const ap of this.airports) {
      const [ax, ay] = this.worldToScreen(ap.x, ap.z);
      if (ax < -80 || ax > w + 80 || ay < -80 || ay > h + 80) continue;

      const hasIls = ap.runways.some((r) => r.ends.some((e) => e.ils !== null));
      const hasPaved = ap.runways.some((r) => r.surface === 'paved');
      if (this.pxPerM < 0.0012 && !hasIls) continue;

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

      if (hasIls || (hasPaved && this.pxPerM >= 0.0022) || this.pxPerM >= 0.0055) {
        ctx.fillStyle = hasIls ? '#f5d0fe' : '#e2e8f0';
        ctx.font = hasIls ? '700 10px monospace' : '600 9px monospace';
        ctx.textAlign = 'left';
        ctx.fillText(ap.icao, ax + 7, ay + 3);
      }
    }

    // Scale bar baked into static base layer
    const targetBarPx = 80;
    const rawNm = (targetBarPx / this.pxPerM) * M_TO_NM;
    const niceSteps = [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
    const barNm = niceSteps.find((s) => s >= rawNm * 0.7) ?? 100;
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

  /** Fast composite frame: blit cached baseCanvas + draw hover ring, trail, route line, and aircraft */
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

    // 2. Hover highlight ring on active airport / runway threshold
    if (this.hoveredHit) {
      const targetX = this.pxPerM >= 0.008 ? this.hoveredHit.end.x : this.hoveredHit.airport.x;
      const targetZ = this.pxPerM >= 0.008 ? this.hoveredHit.end.z : this.hoveredHit.airport.z;
      const [hx, hy] = this.worldToScreen(targetX, targetZ);
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hx, hy, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 3. Flight Plan route (origin -> waypoints -> destination) + 5 km pass zone around active waypoint
    const wps = this.flightPlan.waypoints;
    if (wps.length > 0) {
      const activeIdx = this.flightPlan.activeIndex;
      const pts: { x: number; z: number; passed: boolean; skipped: boolean }[] = [];
      if (this.flightPlan.origin) {
        pts.push({ x: this.flightPlan.origin.x, z: this.flightPlan.origin.z, passed: true, skipped: false });
      }
      for (let i = 0; i < wps.length; i++) {
        pts.push({ x: wps[i].x, z: wps[i].z, passed: wps[i].passed, skipped: wps[i].skipped });
      }

      // Planned route polyline segments
      ctx.save();
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        if (p1.skipped) continue;
        const [x0, y0] = this.worldToScreen(p0.x, p0.z);
        const [x1, y1] = this.worldToScreen(p1.x, p1.z);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        if (p1.passed) {
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.36)';
          ctx.lineWidth = 1.4;
        } else {
          ctx.setLineDash([]);
          ctx.strokeStyle = 'rgba(255, 82, 229, 0.55)';
          ctx.lineWidth = 2.0;
        }
        ctx.stroke();
      }
      ctx.restore();

      // Active direct-to line from aircraft to active waypoint + 5 km capture zone ring
      if (activeIdx >= 0 && activeIdx < wps.length) {
        const awp = wps[activeIdx];
        const [acSx, acSy] = this.worldToScreen(this.aircraftX, this.aircraftZ);
        const [wpSx, wpSy] = this.worldToScreen(awp.x, awp.z);

        ctx.save();
        ctx.setLineDash([7, 5]);
        ctx.strokeStyle = '#ff52e5';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(acSx, acSy);
        ctx.lineTo(wpSx, wpSy);
        ctx.stroke();
        ctx.restore();

        // Draw 5 km pass zone circle around intermediate/non-final waypoints
        const isFinalDest = activeIdx === wps.length - 1 && awp.destination !== undefined;
        if (!isFinalDest) {
          const rPx = WAYPOINT_PASS_RADIUS_M * this.pxPerM;
          if (rPx >= 4) {
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(255, 82, 229, 0.62)';
            ctx.fillStyle = 'rgba(255, 82, 229, 0.08)';
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(wpSx, wpSy, rPx, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // Draw waypoint markers (diamonds for waypoints, target rings for final airport) & labels
      ctx.save();
      ctx.font = '700 9.5px monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < wps.length; i++) {
        const wp = wps[i];
        const [wx, wy] = this.worldToScreen(wp.x, wp.z);
        const isActive = i === activeIdx;
        const color = isActive
          ? '#ff52e5'
          : wp.passed
            ? '#4ade80'
            : wp.skipped
              ? '#64748b'
              : '#f0abfc';

        if (wp.destination) {
          ctx.strokeStyle = color;
          ctx.lineWidth = isActive ? 2.4 : 1.8;
          ctx.beginPath();
          ctx.arc(wx, wy, isActive ? 8.5 : 7, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          const r = isActive ? 6.5 : 5;
          ctx.fillStyle = isActive ? '#ff52e5' : 'rgba(15, 23, 34, 0.85)';
          ctx.strokeStyle = color;
          ctx.lineWidth = isActive ? 2.2 : 1.6;
          ctx.beginPath();
          ctx.moveTo(wx, wy - r);
          ctx.lineTo(wx + r, wy);
          ctx.lineTo(wx, wy + r);
          ctx.lineTo(wx - r, wy);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }

        ctx.strokeStyle = 'rgba(7, 11, 18, 0.88)';
        ctx.lineWidth = 2.6;
        ctx.strokeText(wp.label, wx + 9, wy - 7);
        ctx.fillStyle = color;
        ctx.fillText(wp.label, wx + 9, wy - 7);
      }

      // Top of Descent (T/D) marker along the unified magenta flight plan route
      if (this.destination) {
        const dest = this.destination;
        const activeWps = this.flightPlan.waypoints.filter((w) => !w.skipped);

        const cruiseAltFt = this.filedPlanMeta?.cruiseAltFt ?? 12000;
        const appBaseFt = dest.elevationM * M_TO_FT + 3000;
        if (cruiseAltFt > appBaseFt + 1500) {
          const todDistM = Math.max(24, (cruiseAltFt - appBaseFt) / 300 + 10) * 1852;
          const pts: [number, number][] = [];
          if (this.flightPlan.origin) pts.push([this.flightPlan.origin.x, this.flightPlan.origin.z]);
          for (const w of activeWps) pts.push([w.x, w.z]);

          let remM = todDistM;
          let todPos: [number, number] | null = null;
          for (let i = pts.length - 1; i >= 1; i--) {
            const segLen = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
            if (segLen >= remM && segLen > 1) {
              const frac = remM / segLen;
              todPos = [
                pts[i][0] + (pts[i - 1][0] - pts[i][0]) * frac,
                pts[i][1] + (pts[i - 1][1] - pts[i][1]) * frac,
              ];
              break;
            }
            remM -= segLen;
          }

          if (todPos) {
            const [tx, ty] = this.worldToScreen(todPos[0], todPos[1]);
            ctx.save();
            ctx.fillStyle = '#0f172a';
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.arc(tx, ty, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.font = '800 10px monospace';
            ctx.textAlign = 'left';
            ctx.strokeStyle = 'rgba(7, 11, 18, 0.92)';
            ctx.lineWidth = 2.8;
            ctx.strokeText('T/D', tx + 8, ty + 3);
            ctx.fillStyle = '#fbbf24';
            ctx.fillText('T/D', tx + 8, ty + 3);
            ctx.restore();
          }
        }
      }
      ctx.restore();
    } else if (this.destination) {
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

    // 4. Flight trail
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

    // 4b. Live Air Traffic targets
    if (this.liveTraffic.length > 0) {
      ctx.save();
      ctx.font = '700 8.5px monospace';
      ctx.textAlign = 'left';
      for (let i = 0; i < this.liveTraffic.length; i++) {
        const tf = this.liveTraffic[i];
        const [tx, ty] = this.worldToScreen(tf.x, tf.z);
        if (tx < -30 || tx > this.cssW + 30 || ty < -30 || ty > this.cssH + 30) continue;

        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(tf.trackDeg * DEG_TO_RAD);
        ctx.fillStyle = '#38bdf8';
        ctx.strokeStyle = '#082f49';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(0, -6.5);
        ctx.lineTo(4.8, 5);
        ctx.lineTo(0, 2.5);
        ctx.lineTo(-4.8, 5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        const flStr = tf.altFt >= 6000 ? `FL${Math.round(tf.altFt / 100)}` : `${Math.round(tf.altFt / 100) * 100}`;
        ctx.strokeStyle = 'rgba(7, 11, 18, 0.88)';
        ctx.lineWidth = 2.4;
        ctx.strokeText(`${tf.callsign} ${flStr}`, tx + 7, ty + 3);
        ctx.fillStyle = '#7dd3fc';
        ctx.fillText(`${tf.callsign} ${flStr}`, tx + 7, ty + 3);
      }
      ctx.restore();
    }

    // 5. Live aircraft symbol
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
