import type { AircraftSpec } from '../aircraft/types';
import type { AirportData, BuildingMode, IlsStation, RunwayData, RunwayEndData } from '../world/types';
import type { ParsedMetar } from '../world/metar';
import type { PerformanceStats } from '../world/terrainMesh';
import type { SeasonId } from '../world/terrainShader';
import { WEATHER_PRESETS, type WeatherState } from '../world/weather';

export interface StartPreset {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  headingDeg: number;
  speedKt: number;
  pitchDeg: number;
  airborne: boolean;
  defaultIlsId?: string;
}

export interface TopBarCallbacks {
  onAircraftChange: (id: string) => void;
  onPresetChange: (presetId: string) => void;
  onSelectRunwayThreshold: (airport: AirportData, runway: RunwayData, end: RunwayEndData) => void;
  onIlsChange: (ilsId: string | null) => void;
  onHudToggle: (visible: boolean) => void;
  onAutoYawToggle: (enabled: boolean) => void;
  onNavMapToggle: () => void;
  onAudioToggle: () => boolean;
  onReset: () => void;
  onWeatherChange: (patch: Partial<WeatherState>) => void;
  onSeasonChange: (season: SeasonId) => void;
  onLoadLiveMetar: () => Promise<ParsedMetar>;
  onBuildingModeChange: (mode: BuildingMode) => void;
  onMobileToggle: () => boolean;
  onApPanelToggle: () => void;
  onSimRateCycle: () => void;
  onPauseToggle: () => void;
  onResetUiLayout?: () => void;
}

const ICO_PLANE = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/></svg>`;
const ICO_PIN = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`;
const ICO_MAP = `<svg class="ui-ico" viewBox="0 0 24 24"><polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/></svg>`;
const ICO_WX = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>`;
const ICO_HUD = `<svg class="ui-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>`;
const ICO_YAW = `<svg class="ui-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>`;
const ICO_MOBILE = `<svg class="ui-ico" viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="12" rx="2"/><line x1="18" y1="12" x2="18.01" y2="12"/></svg>`;
const ICO_VOL_ON = `<svg class="ui-ico" viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const ICO_VOL_OFF = `<svg class="ui-ico" viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`;
const ICO_RESET = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
const ICO_HELP = `<svg class="ui-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
const ICO_CLOSE = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
const ICO_LIVE = `<svg class="ui-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;
const ICO_FS_ENTER = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>`;
const ICO_FS_EXIT = `<svg class="ui-ico" viewBox="0 0 24 24"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>`;

function normalizeSearch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function formatTime(hours: number): string {
  const totalMin = Math.floor((((hours % 24) + 24) % 24) * 60);
  const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const mm = String(totalMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function buildTopBar(
  container: HTMLElement,
  aircraftList: AircraftSpec[],
  presets: StartPreset[],
  airports: AirportData[],
  _ilsStations: IlsStation[],
  initialWeather: WeatherState,
  callbacks: TopBarCallbacks,
): {
  setStartLabel: (label: string) => void;
  setIlsValue: (id: string | null) => void;
  setPauseBanner: (paused: boolean) => void;
  setNavMapActive: (open: boolean) => void;
  setHudActive: (on: boolean) => void;
  setMobileActive: (on: boolean) => void;
  setAudioActive: (on: boolean) => void;
  setApStatus: (available: boolean, engaged: boolean) => void;
  setSimRate: (rate: number) => void;
  updateWeatherLabel: (state: WeatherState, perf?: PerformanceStats) => void;
} {
  const firstLabel = presets[0]?.label ?? 'Start';
  container.innerHTML = `
    <button id="simrate-indicator" type="button" class="simrate-indicator hidden" title="Zrychlení času — klik nebo [Tab] přepíná rychlost">⏩ 2×</button>
    <button id="btn-hamburger" type="button" class="bar-btn icon-btn hamburger-btn" title="Menu — Simple Flight Sim 3D">☰</button>
  `;

  // Mount overlays directly on document.body so position:fixed is never trapped
  document.getElementById('hamburger-menu')?.remove();
  document.getElementById('pause-banner')?.remove();
  document.getElementById('help-modal')?.remove();
  document.getElementById('weather-modal')?.remove();
  document.getElementById('start-modal')?.remove();

  const hamburgerMenu = document.createElement('div');
  hamburgerMenu.id = 'hamburger-menu';
  hamburgerMenu.className = 'hamburger-menu hidden';
  hamburgerMenu.innerHTML = `
    <div class="hm-header">
      <span class="brand" title="Simple Flight Sim 3D">Simple Flight Sim 3D</span>
    </div>
    <div class="hm-icon-grid">
      <button id="btn-nav" type="button" class="bar-btn icon-btn" title="Navigační mapa [N]">${ICO_MAP}</button>
      <button id="btn-ap" type="button" class="bar-btn ap-top-btn" title="Autopilot (HDG / ALT / NAV / ILS) [Z]">AP</button>
      <button id="btn-simrate" type="button" class="bar-btn ap-top-btn simrate-btn" title="Rychlost simulace (1× / 2× / 4× / 8× / 16×) [Tab]">1×</button>
      <button id="btn-hud" type="button" class="bar-btn icon-btn" title="HUD displej [H]">${ICO_HUD}</button>
      <button id="btn-autoyaw" type="button" class="bar-btn icon-btn active" title="Auto-koordinace směrovky">${ICO_YAW}</button>
      <button id="btn-audio" type="button" class="bar-btn icon-btn active" title="Zvuk motoru [Shift+M]">${ICO_VOL_ON}</button>
      <button id="btn-mobile" type="button" class="bar-btn icon-btn" title="Mobilní / gyroskopický kokpit">${ICO_MOBILE}</button>
      <button id="btn-fullscreen" type="button" class="bar-btn icon-btn" title="Celá obrazovka [Shift+F]">${ICO_FS_ENTER}</button>
      <button id="btn-reset" type="button" class="bar-btn icon-btn" title="Reset pozice [Backspace]">${ICO_RESET}</button>
      <button id="btn-help" type="button" class="bar-btn icon-btn" title="Ovládání">${ICO_HELP}</button>
    </div>
    <div class="hm-row">
      <label class="hm-label" for="sel-aircraft">${ICO_PLANE} <span>Letadlo</span></label>
      <select id="sel-aircraft" class="hm-select"></select>
    </div>
    <div class="hm-row">
      <span class="hm-label">${ICO_PIN} <span>Místo startu</span></span>
      <button id="btn-start" type="button" class="bar-btn start-btn hm-full-btn" title="Místo startu — předvolby a vyhledávání všech prahů drah">
        <span id="btn-start-txt">${firstLabel}</span>
        <span class="start-caret">▾</span>
      </button>
    </div>
    <div class="hm-row">
      <span class="hm-label">${ICO_WX} <span>Počasí, čas & výkon</span></span>
      <button id="btn-weather" type="button" class="bar-btn wx-btn hm-full-btn" title="Počasí, dohled, výkon a čas dne">
        ${ICO_WX}<span id="btn-weather-txt">${initialWeather.level} · ${formatTime(initialWeather.timeHours)}</span>
      </button>
    </div>
    <div class="hm-divider"></div>
    <button id="btn-reset-ui" type="button" class="bar-btn hm-full-btn hm-reset-ui-btn" title="Vrátit všechny panely a okna na výchozí pozici a velikost">
      <span>↺ Reset rozhraní</span>
      <small>výchozí rozložení</small>
    </button>
  `;
  document.body.appendChild(hamburgerMenu);

  const closeHamburger = () => {
    hamburgerMenu.classList.add('hidden');
    btnHamburger.classList.remove('active');
  };

  const simRateIndicator = container.querySelector('#simrate-indicator') as HTMLButtonElement;
  simRateIndicator.addEventListener('click', () => {
    simRateIndicator.blur();
    callbacks.onSimRateCycle();
  });

  const btnHamburger = container.querySelector('#btn-hamburger') as HTMLButtonElement;
  btnHamburger.addEventListener('click', (e) => {
    e.stopPropagation();
    btnHamburger.blur();
    const isOpen = !hamburgerMenu.classList.contains('hidden');
    hamburgerMenu.classList.toggle('hidden', isOpen);
    btnHamburger.classList.toggle('active', !isOpen);
  });
  document.addEventListener('click', (e) => {
    if (
      !hamburgerMenu.classList.contains('hidden') &&
      !hamburgerMenu.contains(e.target as Node) &&
      e.target !== btnHamburger
    ) {
      closeHamburger();
    }
  });

  const pauseBanner = document.createElement('button');
  pauseBanner.id = 'pause-banner';
  pauseBanner.type = 'button';
  pauseBanner.className = 'pause-banner hidden';
  pauseBanner.textContent = '▶ PAUZA';
  pauseBanner.title = 'Pokračovat [P]';
  pauseBanner.addEventListener('click', () => callbacks.onPauseToggle());
  document.body.appendChild(pauseBanner);

  const helpModal = document.createElement('div');
  helpModal.id = 'help-modal';
  helpModal.className = 'help-modal hidden';
  helpModal.innerHTML = `
    <div class="help-card">
      <div class="help-header">
        <strong>Ovládání</strong>
        <button id="btn-help-close" class="bar-btn icon-btn" title="Zavřít [Esc]">${ICO_CLOSE}</button>
      </div>
      <div class="help-grid">
        <div><b>N</b></div><div>Navigační mapa Evropy (klik na letiště: start/cíl/IFR • pravý klik: přesun)</div>
        <div><b>H</b></div><div>HUD displej zap / vyp</div>
        <div><b>M</b></div><div>Myš jako knipl (Pointer Lock; Esc uvolní)</div>
        <div><b>Pravé tlačítko</b></div><div>Rozhlížení (mimo řízení myší nebo se zapnutým AP)</div>
        <div><b>↑ ↓ ← →</b></div><div>Knipl klávesnicí (↓ přitáhnout, ↑ potlačit)</div>
        <div><b>C</b></div><div>Vycentrování kniplu</div>
        <div><b>0</b></div><div>Motor zap / vyp</div>
        <div><b>1 – 9</b></div><div>Tah (1 volnoběh, 9 plný)</div>
        <div><b>A / D</b></div><div>Směrovka a příďové kolo</div>
        <div><b>W / S / kolečko</b></div><div>Trim výškovky</div>
        <div><b>F / R</b></div><div>Klapky +1 / −1</div>
        <div><b>G</b></div><div>Podvozek</div>
        <div><b>B</b></div><div>Speed brakes / spoilery (RET → ARM → EXT)</div>
        <div><b>L</b></div><div>Přistávací světla (Landing Lights)</div>
        <div><b>Z</b></div><div>Autopilot postupně: zapnout (+panel) → odpojit řízení (nechat A/T) → vypnout A/T</div>
        <div><b>T</b></div><div>Rádio / ATC — potvrdit pokyn nebo přeladit frekvenci</div>
        <div><b>Tab</b></div><div>Rychlost simulace (1× / 2× / 4× / 8× / 16×)</div>
        <div><b>, / .</b></div><div>Levá / pravá brzda</div>
        <div><b>Mezerník</b></div><div>Parkovací brzda</div>
        <div><b>P / Backspace</b></div><div>Pauza / Reset</div>
      </div>
    </div>
  `;
  document.body.appendChild(helpModal);

  const weatherModal = document.createElement('div');
  weatherModal.id = 'weather-modal';
  weatherModal.className = 'help-modal hidden';
  const initPreset = WEATHER_PRESETS[initialWeather.level] ?? WEATHER_PRESETS[0];
  weatherModal.innerHTML = `
    <div class="help-card weather-card">
      <div class="help-header">
        <strong>Počasí, čas & výkon</strong>
        <button id="btn-weather-close" class="bar-btn icon-btn" title="Zavřít [Esc]">${ICO_CLOSE}</button>
      </div>

      <div class="wx-section wx-live-box">
        <div class="wx-row">
          <button id="btn-live-metar" class="bar-btn wx-live-btn" title="Načíst aktuální METAR LKPR a pražský čas">${ICO_LIVE}<span>METAR LKPR</span></button>
          <span id="wx-live-status" class="wx-sub">Ruční</span>
        </div>
        <div id="wx-metar-raw" class="wx-metar-raw hidden"></div>
      </div>

      <div class="wx-section">
        <div class="wx-row">
          <span><b>Roční období</b></span>
          <div class="wx-chips">
            <button class="bar-btn" data-season="spring">Jaro</button>
            <button class="bar-btn active" data-season="summer">Léto</button>
            <button class="bar-btn" data-season="autumn">Podzim</button>
            <button class="bar-btn" data-season="winter">Zima</button>
          </div>
        </div>
      </div>

      <div class="wx-section">
        <div class="wx-row">
          <label for="wx-level"><b>Oblačnost & srážky (0–9)</b></label>
          <span id="wx-level-label" class="wx-val">${initPreset.name}</span>
        </div>
        <input id="wx-level" type="range" min="0" max="9" step="1" value="${initialWeather.level}" />
        <div id="wx-summary" class="wx-sub"></div>
        <div class="wx-chips">
          <button class="bar-btn" data-wx="0">0 CAVOK</button>
          <button class="bar-btn" data-wx="3">3 Oblačno</button>
          <button class="bar-btn" data-wx="6">6 Přeháňky</button>
          <button class="bar-btn" data-wx="9">9 Bouře</button>
        </div>
      </div>

      <div class="wx-section">
        <div class="wx-row">
          <label for="wx-vis"><b>Max. viditelnost (CAVOK)</b></label>
          <span id="wx-vis-label" class="wx-val">${initialWeather.maxVisibilityKm} km</span>
        </div>
        <input id="wx-vis" type="range" min="15" max="140" step="5" value="${initialWeather.maxVisibilityKm}" />
        <div class="wx-chips">
          <button class="bar-btn" data-vis="25" title="Vyšší FPS, kratší dohled">25 km</button>
          <button class="bar-btn" data-vis="55" title="Vyvážený dohled">55 km</button>
          <button class="bar-btn" data-vis="90" title="Široký VFR výhled">90 km</button>
          <button class="bar-btn" data-vis="140" title="Křišťálová viditelnost na hory">140 km</button>
        </div>
        <div class="wx-row" style="margin-top:4px;">
          <span title="Adaptivně řídí 3D budovy podle aktuálního FPS"><b>3D budovy</b></span>
          <div class="wx-chips">
            <button class="bar-btn active" data-bldg="auto" title="Automaticky dle FPS">Auto</button>
            <button class="bar-btn" data-bldg="off" title="Vypnout 3D budovy (max FPS)">Vyp</button>
            <button class="bar-btn" data-bldg="high" title="Vždy 100 % budov v okolí">Vše</button>
          </div>
        </div>
        <div id="wx-perf-status" class="wx-sub"></div>
      </div>

      <div class="wx-section">
        <div class="wx-row">
          <label for="wx-wind-spd"><b>Rychlost větru</b></label>
          <span id="wx-wind-spd-label" class="wx-val">${Math.round(initialWeather.windSpeedKt)} kt</span>
        </div>
        <input id="wx-wind-spd" type="range" min="0" max="45" step="1" value="${Math.round(initialWeather.windSpeedKt)}" />
        <div class="wx-chips">
          <button class="bar-btn" data-wspd="0">0 kt</button>
          <button class="bar-btn" data-wspd="8">8 kt</button>
          <button class="bar-btn" data-wspd="18">18 kt</button>
          <button class="bar-btn" data-wspd="32">32 kt</button>
        </div>

        <div class="wx-row" style="margin-top:6px;">
          <label for="wx-wind-dir"><b>Směr větru</b></label>
          <span id="wx-wind-dir-label" class="wx-val">${String(Math.round(initialWeather.windFromDeg)).padStart(3, '0')}°</span>
        </div>
        <input id="wx-wind-dir" type="range" min="0" max="355" step="5" value="${Math.round(initialWeather.windFromDeg)}" />
        <div class="wx-chips">
          <button class="bar-btn" data-wdir="245" title="Protivítr pro RWY 24">245°</button>
          <button class="bar-btn" data-wdir="335" title="Boční zprava pro RWY 24">335°</button>
          <button class="bar-btn" data-wdir="155" title="Boční zleva pro RWY 24">155°</button>
          <button class="bar-btn" data-wdir="65" title="Zadní pro RWY 24">065°</button>
        </div>
      </div>

      <div class="wx-section">
        <div class="wx-row">
          <label for="wx-time"><b>Čas</b></label>
          <span id="wx-time-label" class="wx-val">${formatTime(initialWeather.timeHours)}</span>
        </div>
        <input id="wx-time" type="range" min="0" max="23.9" step="0.1" value="${initialWeather.timeHours.toFixed(1)}" />
        <div class="wx-chips">
          <button class="bar-btn" data-time="6.25" title="Úsvit">06:15</button>
          <button class="bar-btn" data-time="13.5" title="Poledne">13:30</button>
          <button class="bar-btn" data-time="19.3" title="Západ slunce">19:18</button>
          <button class="bar-btn" data-time="22.5" title="Noc">22:30</button>
          <span style="flex:1"></span>
          <button class="bar-btn" data-tscale="0" title="Zastavit čas">0×</button>
          <button class="bar-btn active" data-tscale="1" title="Reálný čas">1×</button>
          <button class="bar-btn" data-tscale="60" title="60× zrychlení">60×</button>
          <button class="bar-btn" data-tscale="300" title="300× zrychlení">300×</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(weatherModal);

  const selAircraft = hamburgerMenu.querySelector('#sel-aircraft') as HTMLSelectElement;
  for (const a of aircraftList) {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = a.name;
    selAircraft.appendChild(opt);
  }
  selAircraft.addEventListener('change', () => {
    selAircraft.blur();
    callbacks.onAircraftChange(selAircraft.value);
  });

  const btnStart = hamburgerMenu.querySelector('#btn-start') as HTMLButtonElement;
  const btnStartTxt = hamburgerMenu.querySelector('#btn-start-txt') as HTMLElement;

  const startModal = document.createElement('div');
  startModal.id = 'start-modal';
  startModal.className = 'help-modal hidden';
  startModal.innerHTML = `
    <div class="help-card start-card">
      <div class="help-header">
        <strong>Místo startu</strong>
        <button id="btn-start-close" class="bar-btn icon-btn" title="Zavřít [Esc]">${ICO_CLOSE}</button>
      </div>
      <input
        id="start-search"
        class="start-search"
        type="search"
        placeholder="Hledat ICAO, letiště nebo dráhu (např. LKSZ, Sazená, LKPR 24, 33L)…"
        autocomplete="off"
        spellcheck="false"
      />
      <div id="start-list" class="start-list"></div>
    </div>
  `;
  document.body.appendChild(startModal);

  const startSearchInput = startModal.querySelector('#start-search') as HTMLInputElement;
  const startListEl = startModal.querySelector('#start-list') as HTMLElement;
  const btnStartClose = startModal.querySelector('#btn-start-close') as HTMLButtonElement;

  interface IndexedThreshold {
    airport: AirportData;
    runway: RunwayData;
    end: RunwayEndData;
    label: string;
    sub: string;
    searchText: string;
    hasIls: boolean;
  }

  const indexedPresets = presets.map((p) => ({
    preset: p,
    searchText: normalizeSearch(`${p.label} ${p.id}`),
  }));

  const indexedThresholds: IndexedThreshold[] = [];
  for (const ap of airports) {
    for (const r of ap.runways) {
      const surfCz = r.surface === 'grass' ? 'tráva' : 'asfalt';
      for (const end of r.ends) {
        const ilsTxt = end.ils ? `ILS ${end.ils.freqMhz.toFixed(2)}` : '';
        const label = `${ap.icao} ${end.ident}`;
        const sub = `${ap.name} · ${Math.round(r.lengthM)} m ${surfCz}${ilsTxt ? ` · ${ilsTxt}` : ''}`;
        indexedThresholds.push({
          airport: ap,
          runway: r,
          end,
          label,
          sub,
          hasIls: Boolean(end.ils),
          searchText: normalizeSearch(`${ap.icao} ${end.ident} rwy ${r.id} ${ap.name} ${surfCz} ${ilsTxt}`),
        });
      }
    }
  }
  indexedThresholds.sort((a, b) => a.label.localeCompare(b.label, 'cs'));

  const closeStartModal = () => {
    startModal.classList.add('hidden');
  };

  let firstMatchAction: (() => void) | null = null;

  const renderStartList = (rawQuery: string) => {
    const q = normalizeSearch(rawQuery);
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const matches = (haystack: string) => tokens.every((t) => haystack.includes(t));

    const matchedPresets = tokens.length === 0 ? indexedPresets : indexedPresets.filter((x) => matches(x.searchText));
    const matchedThresholds =
      tokens.length === 0 ? indexedThresholds : indexedThresholds.filter((x) => matches(x.searchText));

    startListEl.innerHTML = '';
    firstMatchAction = null;

    if (matchedPresets.length > 0) {
      const hdr = document.createElement('div');
      hdr.className = 'start-group-title';
      hdr.textContent = `Předvolby (${matchedPresets.length})`;
      startListEl.appendChild(hdr);

      for (const item of matchedPresets) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'start-item';
        const tag = item.preset.airborne ? 'vzduch' : 'vzlet';
        btn.innerHTML = `<span class="start-item-main">${item.preset.label}</span><span class="start-badge">${tag}</span>`;
        const run = () => {
          btnStartTxt.textContent = item.preset.label;
          closeStartModal();
          callbacks.onPresetChange(item.preset.id);
        };
        if (!firstMatchAction) firstMatchAction = run;
        btn.addEventListener('click', run);
        startListEl.appendChild(btn);
      }
    }

    if (matchedThresholds.length > 0) {
      const hdr = document.createElement('div');
      hdr.className = 'start-group-title';
      hdr.textContent = `Všechny prahy drah (${matchedThresholds.length})`;
      startListEl.appendChild(hdr);

      const frag = document.createDocumentFragment();
      for (const t of matchedThresholds) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'start-item';
        const ilsBadge = t.hasIls ? '<span class="start-badge ils">ILS</span>' : '';
        btn.innerHTML = `
          <span class="start-item-col">
            <span class="start-item-main">${t.label}</span>
            <span class="start-item-sub">${t.sub}</span>
          </span>
          ${ilsBadge}
        `;
        const run = () => {
          btnStartTxt.textContent = `${t.airport.icao} ${t.end.ident} • Vzlet`;
          closeStartModal();
          callbacks.onSelectRunwayThreshold(t.airport, t.runway, t.end);
        };
        if (!firstMatchAction) firstMatchAction = run;
        btn.addEventListener('click', run);
        frag.appendChild(btn);
      }
      startListEl.appendChild(frag);
    }

    if (matchedPresets.length === 0 && matchedThresholds.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'start-empty';
      empty.textContent = 'Žádný práh dráhy neodpovídá hledání.';
      startListEl.appendChild(empty);
    }
  };

  btnStart.addEventListener('click', () => {
    btnStart.blur();
    startSearchInput.value = '';
    renderStartList('');
    startModal.classList.remove('hidden');
    requestAnimationFrame(() => startSearchInput.focus());
  });
  btnStartClose.addEventListener('click', closeStartModal);
  startModal.addEventListener('click', (e) => {
    if (e.target === startModal) closeStartModal();
  });
  startSearchInput.addEventListener('input', () => {
    renderStartList(startSearchInput.value);
  });
  startSearchInput.addEventListener('keydown', (e) => {
    if (e.code === 'Enter' && firstMatchAction) {
      e.preventDefault();
      firstMatchAction();
    } else if (e.code === 'Escape') {
      e.preventDefault();
      closeStartModal();
    }
  });

  const btnNav = hamburgerMenu.querySelector('#btn-nav') as HTMLButtonElement;
  btnNav.addEventListener('click', () => {
    btnNav.blur();
    closeHamburger();
    callbacks.onNavMapToggle();
  });

  const btnWeather = hamburgerMenu.querySelector('#btn-weather') as HTMLButtonElement;
  const btnWeatherTxt = hamburgerMenu.querySelector('#btn-weather-txt') as HTMLElement;
  const btnWeatherClose = weatherModal.querySelector('#btn-weather-close') as HTMLButtonElement;
  const btnLiveMetar = weatherModal.querySelector('#btn-live-metar') as HTMLButtonElement;
  const wxLiveStatus = weatherModal.querySelector('#wx-live-status') as HTMLElement;
  const wxMetarRaw = weatherModal.querySelector('#wx-metar-raw') as HTMLElement;
  const wxLevelInput = weatherModal.querySelector('#wx-level') as HTMLInputElement;
  const wxLevelLabel = weatherModal.querySelector('#wx-level-label') as HTMLElement;
  const wxSummary = weatherModal.querySelector('#wx-summary') as HTMLElement;
  const wxWindSpdInput = weatherModal.querySelector('#wx-wind-spd') as HTMLInputElement;
  const wxWindSpdLabel = weatherModal.querySelector('#wx-wind-spd-label') as HTMLElement;
  const wxWindDirInput = weatherModal.querySelector('#wx-wind-dir') as HTMLInputElement;
  const wxWindDirLabel = weatherModal.querySelector('#wx-wind-dir-label') as HTMLElement;
  const wxTimeInput = weatherModal.querySelector('#wx-time') as HTMLInputElement;
  const wxTimeLabel = weatherModal.querySelector('#wx-time-label') as HTMLElement;
  const wxVisInput = weatherModal.querySelector('#wx-vis') as HTMLInputElement;
  const wxVisLabel = weatherModal.querySelector('#wx-vis-label') as HTMLElement;
  const wxPerfStatus = weatherModal.querySelector('#wx-perf-status') as HTMLElement;

  const refreshWxSummary = (level: number, metar: ParsedMetar | null = null) => {
    if (metar) {
      wxLevelLabel.textContent = `METAR ${metar.icao}`;
      const visKm = (metar.visibilityM / 1000).toFixed(metar.visibilityM < 10000 ? 1 : 0);
      const gustTxt = metar.windGustKt > 0 ? `G${metar.windSpeedKt + metar.windGustKt}` : '';
      const dirTxt = metar.windVariable ? 'VRB' : `${String(metar.windFromDeg).padStart(3, '0')}°`;
      const tempTxt = metar.tempC !== null ? ` · ${metar.tempC}°C` : '';
      wxSummary.textContent = `${dirTxt}/${metar.windSpeedKt}${gustTxt} kt · ${visKm} km · ${metar.cloudCoverText} · QNH ${metar.qnhHpa}${tempTxt}`;
      wxLiveStatus.textContent = `LIVE (${metar.source})`;
      wxMetarRaw.textContent = metar.raw;
      wxMetarRaw.classList.remove('hidden');
      btnLiveMetar.classList.add('active');
      return;
    }
    const p = WEATHER_PRESETS[level] ?? WEATHER_PRESETS[0];
    wxLevelLabel.textContent = p.name;
    const visM = level === 0 ? Number(wxVisInput.value) * 1000 : Math.min(p.visibilityM, Number(wxVisInput.value) * 1000);
    const visKm = (visM / 1000).toFixed(visM < 5000 ? 1 : 0);
    const cloudPct = Math.round(p.cloudDensity * 100);
    wxSummary.textContent = `Dohled ${visKm} km · oblačnost ${cloudPct}% · základna ${Math.round(p.cloudBaseM * 3.28084)} ft`;
    wxLiveStatus.textContent = 'Ruční';
    wxMetarRaw.classList.add('hidden');
    btnLiveMetar.classList.remove('active');
  };
  refreshWxSummary(initialWeather.level, initialWeather.liveMetar);

  const closeWeather = () => weatherModal.classList.add('hidden');
  btnWeather.addEventListener('click', () => {
    weatherModal.classList.toggle('hidden');
    btnWeather.blur();
  });
  btnWeatherClose.addEventListener('click', closeWeather);
  weatherModal.addEventListener('click', (e) => {
    if (e.target === weatherModal) closeWeather();
  });

  const tscaleBtns = weatherModal.querySelectorAll<HTMLButtonElement>('[data-tscale]');
  const bldgBtns = weatherModal.querySelectorAll<HTMLButtonElement>('[data-bldg]');
  const seasonBtns = weatherModal.querySelectorAll<HTMLButtonElement>('[data-season]');

  btnLiveMetar.addEventListener('click', async () => {
    btnLiveMetar.disabled = true;
    wxLiveStatus.textContent = 'Načítám…';
    try {
      const metar = await callbacks.onLoadLiveMetar();
      wxLevelInput.value = String(metar.estimatedLevel);
      wxWindSpdInput.value = String(Math.min(45, Math.round(metar.windSpeedKt)));
      wxWindSpdLabel.textContent = `${Math.round(metar.windSpeedKt)} kt`;
      wxWindDirInput.value = String(Math.round(metar.windFromDeg / 5) * 5);
      wxWindDirLabel.textContent = `${String(metar.windFromDeg).padStart(3, '0')}°`;
      tscaleBtns.forEach((x) => x.classList.toggle('active', x.dataset.tscale === '1'));
      const curMonth = new Date().getMonth() + 1;
      const autoSeason = curMonth === 12 || curMonth <= 2 ? 'winter' : curMonth <= 5 ? 'spring' : curMonth <= 8 ? 'summer' : 'autumn';
      seasonBtns.forEach((x) => x.classList.toggle('active', x.dataset.season === autoSeason));
      refreshWxSummary(metar.estimatedLevel, metar);
    } catch (err) {
      wxLiveStatus.textContent = `Chyba (${String(err).slice(0, 24)})`;
    } finally {
      btnLiveMetar.disabled = false;
      btnLiveMetar.blur();
    }
  });

  wxLevelInput.addEventListener('input', () => {
    const lvl = Number(wxLevelInput.value);
    refreshWxSummary(lvl, null);
    callbacks.onWeatherChange({ level: lvl });
  });
  weatherModal.querySelectorAll<HTMLButtonElement>('[data-wx]').forEach((b) => {
    b.addEventListener('click', () => {
      const lvl = Number(b.dataset.wx);
      wxLevelInput.value = String(lvl);
      refreshWxSummary(lvl, null);
      callbacks.onWeatherChange({ level: lvl });
    });
  });

  const applyVisKm = (km: number) => {
    wxVisInput.value = String(km);
    wxVisLabel.textContent = `${km} km`;
    callbacks.onWeatherChange({ maxVisibilityKm: km });
    refreshWxSummary(Number(wxLevelInput.value), null);
  };
  wxVisInput.addEventListener('input', () => applyVisKm(Number(wxVisInput.value)));
  weatherModal.querySelectorAll<HTMLButtonElement>('[data-vis]').forEach((b) => {
    b.addEventListener('click', () => applyVisKm(Number(b.dataset.vis)));
  });

  bldgBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const mode = b.dataset.bldg as BuildingMode;
      bldgBtns.forEach((x) => x.classList.toggle('active', x === b));
      callbacks.onBuildingModeChange(mode);
    });
  });

  seasonBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const season = (b.dataset.season as SeasonId) || 'summer';
      seasonBtns.forEach((x) => x.classList.toggle('active', x === b));
      callbacks.onSeasonChange(season);
    });
  });

  const applyWindSpd = (kt: number) => {
    wxWindSpdInput.value = String(kt);
    wxWindSpdLabel.textContent = `${kt} kt`;
    callbacks.onWeatherChange({ windSpeedKt: kt });
  };
  wxWindSpdInput.addEventListener('input', () => applyWindSpd(Number(wxWindSpdInput.value)));
  weatherModal.querySelectorAll<HTMLButtonElement>('[data-wspd]').forEach((b) => {
    b.addEventListener('click', () => applyWindSpd(Number(b.dataset.wspd)));
  });

  wxWindDirInput.addEventListener('input', () => {
    const deg = Number(wxWindDirInput.value);
    wxWindDirLabel.textContent = `${String(deg).padStart(3, '0')}°`;
    callbacks.onWeatherChange({ windFromDeg: deg });
  });
  weatherModal.querySelectorAll<HTMLButtonElement>('[data-wdir]').forEach((b) => {
    b.addEventListener('click', () => {
      const deg = Number(b.dataset.wdir);
      wxWindDirInput.value = String(deg);
      wxWindDirLabel.textContent = `${String(deg).padStart(3, '0')}°`;
      callbacks.onWeatherChange({ windFromDeg: deg });
    });
  });

  wxTimeInput.addEventListener('input', () => {
    const hr = Number(wxTimeInput.value);
    wxTimeLabel.textContent = formatTime(hr);
    callbacks.onWeatherChange({ timeHours: hr });
  });
  weatherModal.querySelectorAll<HTMLButtonElement>('[data-time]').forEach((b) => {
    b.addEventListener('click', () => {
      const hr = Number(b.dataset.time);
      wxTimeInput.value = hr.toFixed(1);
      wxTimeLabel.textContent = formatTime(hr);
      callbacks.onWeatherChange({ timeHours: hr });
    });
  });

  tscaleBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const ts = Number(b.dataset.tscale);
      tscaleBtns.forEach((x) => x.classList.toggle('active', x === b));
      callbacks.onWeatherChange({ timeScale: ts });
    });
  });

  const btnAp = hamburgerMenu.querySelector('#btn-ap') as HTMLButtonElement;
  btnAp.addEventListener('click', () => {
    btnAp.blur();
    closeHamburger();
    callbacks.onApPanelToggle();
  });

  const btnSimRate = hamburgerMenu.querySelector('#btn-simrate') as HTMLButtonElement;
  btnSimRate.addEventListener('click', () => {
    btnSimRate.blur();
    callbacks.onSimRateCycle();
  });

  const btnMobile = hamburgerMenu.querySelector('#btn-mobile') as HTMLButtonElement;
  btnMobile.addEventListener('click', () => {
    const on = callbacks.onMobileToggle();
    btnMobile.classList.toggle('active', on);
    btnMobile.blur();
  });

  const btnHud = hamburgerMenu.querySelector('#btn-hud') as HTMLButtonElement;
  let hudOn = false;
  btnHud.addEventListener('click', () => {
    hudOn = !hudOn;
    btnHud.classList.toggle('active', hudOn);
    btnHud.blur();
    callbacks.onHudToggle(hudOn);
  });

  const btnAutoYaw = hamburgerMenu.querySelector('#btn-autoyaw') as HTMLButtonElement;
  let autoYawOn = true;
  btnAutoYaw.addEventListener('click', () => {
    autoYawOn = !autoYawOn;
    btnAutoYaw.classList.toggle('active', autoYawOn);
    btnAutoYaw.blur();
    callbacks.onAutoYawToggle(autoYawOn);
  });

  const btnAudio = hamburgerMenu.querySelector('#btn-audio') as HTMLButtonElement;
  btnAudio.addEventListener('click', () => {
    const on = callbacks.onAudioToggle();
    btnAudio.classList.toggle('active', on);
    btnAudio.innerHTML = on ? ICO_VOL_ON : ICO_VOL_OFF;
    btnAudio.blur();
  });

  const btnReset = hamburgerMenu.querySelector('#btn-reset') as HTMLButtonElement;
  btnReset.addEventListener('click', () => {
    btnReset.blur();
    closeHamburger();
    callbacks.onReset();
  });

  const btnFullscreen = hamburgerMenu.querySelector('#btn-fullscreen') as HTMLButtonElement;
  const syncFullscreenBtn = () => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    const isFs = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
    btnFullscreen.classList.toggle('active', isFs);
    btnFullscreen.innerHTML = isFs ? ICO_FS_EXIT : ICO_FS_ENTER;
    btnFullscreen.title = isFs ? 'Ukončit celou obrazovku [Esc / Shift+F]' : 'Celá obrazovka [Shift+F]';
  };
  btnFullscreen.addEventListener('click', () => {
    btnFullscreen.blur();
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const root = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    const isFs = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
    if (isFs) {
      Promise.resolve(doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.()).catch(() => {});
    } else {
      Promise.resolve(root.requestFullscreen?.() ?? root.webkitRequestFullscreen?.()).catch(() => {});
    }
  });
  document.addEventListener('fullscreenchange', syncFullscreenBtn);
  document.addEventListener('webkitfullscreenchange', syncFullscreenBtn);
  syncFullscreenBtn();

  const btnResetUi = hamburgerMenu.querySelector('#btn-reset-ui') as HTMLButtonElement | null;
  btnResetUi?.addEventListener('click', () => {
    btnResetUi.blur();
    closeHamburger();
    callbacks.onResetUiLayout?.();
  });

  const btnHelp = hamburgerMenu.querySelector('#btn-help') as HTMLButtonElement;
  const btnHelpClose = helpModal.querySelector('#btn-help-close') as HTMLButtonElement;
  const closeHelp = () => helpModal.classList.add('hidden');
  btnHelp.addEventListener('click', () => {
    closeHamburger();
    helpModal.classList.toggle('hidden');
    btnHelp.blur();
  });
  btnHelpClose.addEventListener('click', closeHelp);
  helpModal.addEventListener('click', (e) => {
    if (e.target === helpModal) closeHelp();
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') {
      if (!hamburgerMenu.classList.contains('hidden')) closeHamburger();
      if (!helpModal.classList.contains('hidden')) closeHelp();
      if (!weatherModal.classList.contains('hidden')) closeWeather();
      if (!startModal.classList.contains('hidden')) closeStartModal();
    }
  });

  return {
    setStartLabel(label: string) {
      btnStartTxt.textContent = label;
    },
    setIlsValue(_id: string | null) {
      // ILS is tuned via the Navigation Map (runway click or IFR flight plan)
    },
    setPauseBanner(paused: boolean) {
      pauseBanner.classList.toggle('hidden', !paused);
    },
    setNavMapActive(open: boolean) {
      btnNav.classList.toggle('active', open);
    },
    setHudActive(on: boolean) {
      hudOn = on;
      btnHud.classList.toggle('active', on);
    },
    setMobileActive(on: boolean) {
      btnMobile.classList.toggle('active', on);
      if (on) {
        autoYawOn = true;
        btnAutoYaw.classList.add('active');
      }
    },
    setAudioActive(on: boolean) {
      btnAudio.classList.toggle('active', on);
      btnAudio.innerHTML = on ? ICO_VOL_ON : ICO_VOL_OFF;
    },
    setApStatus(available: boolean, engaged: boolean) {
      btnAp.classList.toggle('hidden', !available);
      btnAp.classList.toggle('active', available && engaged);
      btnAp.title = available
        ? engaged
          ? 'Autopilot AKTIVNÍ — klik otevře panel [Z]'
          : 'Autopilot (HDG / ALT / ILS) [Z]'
        : 'Toto letadlo nemá autopilota';
    },
    setSimRate(rate: number) {
      btnSimRate.textContent = `${rate}×`;
      btnSimRate.classList.toggle('active', rate > 1);
      btnSimRate.title = `Rychlost simulace ${rate}× (klik nebo [Tab] přepíná 1× / 2× / 4× / 8× / 16×)`;
      simRateIndicator.textContent = `⏩ ${rate}×`;
      simRateIndicator.classList.toggle('hidden', rate <= 1);
      simRateIndicator.title = `Čas zrychlen ${rate}× — klik nebo [Tab] přepíná rychlost`;
    },
    updateWeatherLabel(state: WeatherState, perf?: PerformanceStats) {
      const prefix = state.liveMetar ? 'LIVE' : String(state.level);
      btnWeatherTxt.textContent = `${prefix} · ${formatTime(state.timeHours)}`;
      btnWeather.classList.toggle('active', Boolean(state.liveMetar));
      btnWeather.title = state.liveMetar
        ? `Počasí LIVE (${state.liveMetar.icao}) · ${formatTime(state.timeHours)}`
        : `Počasí ${state.level}/9 · dohled ${state.maxVisibilityKm} km · ${formatTime(state.timeHours)}`;
      if (!weatherModal.classList.contains('hidden')) {
        if (document.activeElement !== wxTimeInput) {
          wxTimeInput.value = state.timeHours.toFixed(1);
          wxTimeLabel.textContent = formatTime(state.timeHours);
        }
        if (perf) {
          wxPerfStatus.textContent = `${perf.fps} FPS · ${perf.activeBuildings.toLocaleString('cs-CZ')} / ${perf.totalBuildings.toLocaleString('cs-CZ')} budov (dosah ${perf.buildingRadiusKm} km)`;
        }
      }
    },
  };
}
