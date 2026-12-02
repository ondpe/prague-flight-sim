import type { AircraftSpec } from '../aircraft/types';
import type { IlsStation } from '../world/types';
import type { ParsedMetar } from '../world/metar';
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
  onIlsChange: (ilsId: string | null) => void;
  onHudToggle: (visible: boolean) => void;
  onAutoYawToggle: (enabled: boolean) => void;
  onNavMapToggle: () => void;
  onAudioToggle: () => boolean;
  onReset: () => void;
  onWeatherChange: (patch: Partial<WeatherState>) => void;
  onLoadLiveMetar: () => Promise<ParsedMetar>;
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
  ilsStations: IlsStation[],
  initialWeather: WeatherState,
  callbacks: TopBarCallbacks,
): {
  setIlsValue: (id: string | null) => void;
  setPauseBanner: (paused: boolean) => void;
  setNavMapActive: (open: boolean) => void;
  updateWeatherLabel: (state: WeatherState) => void;
} {
  container.innerHTML = `
    <div class="bar-group">
      <span class="brand">PRAHA 3D SIM</span>
      <label class="bar-field">
        <span>Letadlo</span>
        <select id="sel-aircraft"></select>
      </label>
      <label class="bar-field">
        <span>Start</span>
        <select id="sel-preset"></select>
      </label>
      <label class="bar-field">
        <span>ILS</span>
        <select id="sel-ils"></select>
      </label>
    </div>
    <div class="bar-group">
      <button id="btn-nav" class="bar-btn">Mapa [N]</button>
      <button id="btn-weather" class="bar-btn">Počasí ${initialWeather.level} • ${formatTime(initialWeather.timeHours)}</button>
      <button id="btn-hud" class="bar-btn active">HUD</button>
      <button id="btn-autoyaw" class="bar-btn active">Auto-Yaw</button>
      <button id="btn-audio" class="bar-btn">Zvuk</button>
      <button id="btn-reset" class="bar-btn">Reset</button>
      <button id="btn-help" class="bar-btn">? Ovládání</button>
    </div>
  `;

  // Mount overlays directly on document.body so #top-bar's backdrop-filter doesn't trap position:fixed
  document.getElementById('pause-banner')?.remove();
  document.getElementById('help-modal')?.remove();
  document.getElementById('weather-modal')?.remove();

  const pauseBanner = document.createElement('div');
  pauseBanner.id = 'pause-banner';
  pauseBanner.className = 'pause-banner hidden';
  pauseBanner.textContent = 'PAUZA [P]';
  document.body.appendChild(pauseBanner);

  const helpModal = document.createElement('div');
  helpModal.id = 'help-modal';
  helpModal.className = 'help-modal hidden';
  helpModal.innerHTML = `
    <div class="help-card">
      <div class="help-header">
        <strong>Ovládání simulátoru</strong>
        <button id="btn-help-close" class="bar-btn">Zavřít</button>
      </div>
      <div class="help-grid">
        <div><b>N</b></div><div>Otevřít / zavřít navigační mapu zleva (pravý klik: přesun, start, cíl + ILS)</div>
        <div><b>M</b></div><div>Zapnutí / vypnutí myši jako kniplu (Pointer Lock; případně Esc uvolní)</div>
        <div><b>Šipky ↑ ↓ ← →</b></div><div>Fallback: ↓ přitáhnout, ↑ potlačit, ←/→ náklon (roll)</div>
        <div><b>C</b></div><div>Vycentrování virtuálního kniplu</div>
        <div><b>0</b></div><div>Vypnutí / zapnutí motoru</div>
        <div><b>1 – 9</b></div><div>Tah motoru (1 = volnoběh, 9 = plný plyn)</div>
        <div><b>A / D</b></div><div>Směrovka (yaw) a jemné řízení příďového kola na zemi</div>
        <div><b>W / S / kolečko</b></div><div>Trim výškovky (W dolů, S nahoru)</div>
        <div><b>F / R</b></div><div>Klapky: F vysunout +1, R stáhnout −1</div>
        <div><b>G</b></div><div>Podvozek (u letadel se zatahovacím podvozkem)</div>
        <div><b>, / .</b></div><div>Levá / pravá brzda (nebo symetrická brzda)</div>
        <div><b>Mezerník</b></div><div>Parkovací brzda (zapnout / vypnout)</div>
        <div><b>P / Backspace</b></div><div>Pauza / Reset na zvolenou startovní pozici</div>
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
        <strong>Počasí a čas dne</strong>
        <button id="btn-weather-close" class="bar-btn">Zavřít</button>
      </div>

      <div class="wx-section wx-live-box">
        <div class="wx-row">
          <button id="btn-live-metar" class="bar-btn wx-live-btn">🌍 Reálné počasí a čas (METAR LKPR)</button>
          <span id="wx-live-status" class="wx-sub">Ruční režim</span>
        </div>
        <div id="wx-metar-raw" class="wx-metar-raw hidden"></div>
      </div>

      <div class="wx-section">
        <div class="wx-row">
          <label for="wx-level"><b>Počasí (0 – 9)</b></label>
          <span id="wx-level-label" class="wx-val">${initPreset.name}</span>
        </div>
        <input id="wx-level" type="range" min="0" max="9" step="1" value="${initialWeather.level}" />
        <div id="wx-summary" class="wx-sub"></div>
        <div class="wx-chips">
          <button class="bar-btn" data-wx="0">0 CAVOK</button>
          <button class="bar-btn" data-wx="3">3 Oblačno</button>
          <button class="bar-btn" data-wx="6">6 Přeháňky</button>
          <button class="bar-btn" data-wx="9">9 Pekelná bouře</button>
        </div>
      </div>

      <div class="wx-section">
        <div class="wx-row">
          <label for="wx-wind-dir"><b>Směr větru (odkud fouká)</b></label>
          <span id="wx-wind-dir-label" class="wx-val">${String(Math.round(initialWeather.windFromDeg)).padStart(3, '0')}°</span>
        </div>
        <input id="wx-wind-dir" type="range" min="0" max="355" step="5" value="${Math.round(initialWeather.windFromDeg)}" />
        <div class="wx-chips">
          <button class="bar-btn" data-wdir="245">Protivítr 24 (245°)</button>
          <button class="bar-btn" data-wdir="335">Boční 24 (335°)</button>
          <button class="bar-btn" data-wdir="155">Boční zleva (155°)</button>
          <button class="bar-btn" data-wdir="65">Zadní 24 (065°)</button>
        </div>
      </div>

      <div class="wx-section">
        <div class="wx-row">
          <label for="wx-time"><b>Čas dne</b></label>
          <span id="wx-time-label" class="wx-val">${formatTime(initialWeather.timeHours)}</span>
        </div>
        <input id="wx-time" type="range" min="0" max="23.9" step="0.1" value="${initialWeather.timeHours.toFixed(1)}" />
        <div class="wx-chips">
          <button class="bar-btn" data-time="6.25">Úsvit 06:15</button>
          <button class="bar-btn" data-time="13.5">Poledne 13:30</button>
          <button class="bar-btn" data-time="19.3">Západ 19:18</button>
          <button class="bar-btn" data-time="22.5">Noc 22:30</button>
        </div>
        <div class="wx-row" style="margin-top:8px;">
          <span>Rychlost běhu času</span>
          <div class="wx-chips">
            <button class="bar-btn" data-tscale="0">Stop</button>
            <button class="bar-btn active" data-tscale="1">1×</button>
            <button class="bar-btn" data-tscale="60">60×</button>
            <button class="bar-btn" data-tscale="300">300×</button>
          </div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(weatherModal);

  const selAircraft = container.querySelector('#sel-aircraft') as HTMLSelectElement;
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

  const selPreset = container.querySelector('#sel-preset') as HTMLSelectElement;
  for (const p of presets) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.label;
    selPreset.appendChild(opt);
  }
  selPreset.addEventListener('change', () => {
    selPreset.blur();
    callbacks.onPresetChange(selPreset.value);
  });

  const selIls = container.querySelector('#sel-ils') as HTMLSelectElement;
  const offOpt = document.createElement('option');
  offOpt.value = '';
  offOpt.textContent = 'Vypnuto';
  selIls.appendChild(offOpt);
  for (const s of ilsStations) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.label;
    selIls.appendChild(opt);
  }
  selIls.addEventListener('change', () => {
    selIls.blur();
    callbacks.onIlsChange(selIls.value || null);
  });

  const btnNav = container.querySelector('#btn-nav') as HTMLButtonElement;
  btnNav.addEventListener('click', () => {
    btnNav.blur();
    callbacks.onNavMapToggle();
  });

  const btnWeather = container.querySelector('#btn-weather') as HTMLButtonElement;
  const btnWeatherClose = weatherModal.querySelector('#btn-weather-close') as HTMLButtonElement;
  const btnLiveMetar = weatherModal.querySelector('#btn-live-metar') as HTMLButtonElement;
  const wxLiveStatus = weatherModal.querySelector('#wx-live-status') as HTMLElement;
  const wxMetarRaw = weatherModal.querySelector('#wx-metar-raw') as HTMLElement;
  const wxLevelInput = weatherModal.querySelector('#wx-level') as HTMLInputElement;
  const wxLevelLabel = weatherModal.querySelector('#wx-level-label') as HTMLElement;
  const wxSummary = weatherModal.querySelector('#wx-summary') as HTMLElement;
  const wxWindDirInput = weatherModal.querySelector('#wx-wind-dir') as HTMLInputElement;
  const wxWindDirLabel = weatherModal.querySelector('#wx-wind-dir-label') as HTMLElement;
  const wxTimeInput = weatherModal.querySelector('#wx-time') as HTMLInputElement;
  const wxTimeLabel = weatherModal.querySelector('#wx-time-label') as HTMLElement;

  const refreshWxSummary = (level: number, metar: ParsedMetar | null = null) => {
    if (metar) {
      wxLevelLabel.textContent = `METAR ${metar.icao} (~stupeň ${metar.estimatedLevel})`;
      const visKm = (metar.visibilityM / 1000).toFixed(metar.visibilityM < 10000 ? 1 : 0);
      const gustTxt = metar.windGustKt > 0 ? `G${metar.windSpeedKt + metar.windGustKt}` : '';
      const dirTxt = metar.windVariable ? 'VRB' : `${String(metar.windFromDeg).padStart(3, '0')}°`;
      const tempTxt = metar.tempC !== null ? ` • ${metar.tempC}°C` : '';
      wxSummary.textContent = `Vítr ${dirTxt}/${metar.windSpeedKt}${gustTxt} kt • Dohled ${visKm} km • ${metar.cloudCoverText} • QNH ${metar.qnhHpa} hPa${tempTxt}`;
      wxLiveStatus.textContent = `Živá data (${metar.source})`;
      wxMetarRaw.textContent = metar.raw;
      wxMetarRaw.classList.remove('hidden');
      btnLiveMetar.classList.add('active');
      return;
    }
    const p = WEATHER_PRESETS[level] ?? WEATHER_PRESETS[0];
    wxLevelLabel.textContent = p.name;
    const visKm = (p.visibilityM / 1000).toFixed(p.visibilityM < 5000 ? 1 : 0);
    const gustTxt = p.gustKt > 0 ? ` (poryvy ${p.baseWindKt + p.gustKt} kt)` : '';
    wxSummary.textContent = `Vítr ${p.baseWindKt} kt${gustTxt} • Dohlednost ${visKm} km • Základna mraků ${Math.round(p.cloudBaseM * 3.28084)} ft`;
    wxLiveStatus.textContent = 'Ruční režim';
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

  btnLiveMetar.addEventListener('click', async () => {
    btnLiveMetar.disabled = true;
    wxLiveStatus.textContent = 'Načítám METAR LKPR…';
    try {
      const metar = await callbacks.onLoadLiveMetar();
      wxLevelInput.value = String(metar.estimatedLevel);
      wxWindDirInput.value = String(Math.round(metar.windFromDeg / 5) * 5);
      wxWindDirLabel.textContent = `${String(metar.windFromDeg).padStart(3, '0')}°`;
      tscaleBtns.forEach((x) => x.classList.toggle('active', x.dataset.tscale === '1'));
      refreshWxSummary(metar.estimatedLevel, metar);
    } catch (err) {
      wxLiveStatus.textContent = `Chyba načtení METAR (${String(err).slice(0, 32)})`;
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

  const btnHud = container.querySelector('#btn-hud') as HTMLButtonElement;
  let hudOn = true;
  btnHud.addEventListener('click', () => {
    hudOn = !hudOn;
    btnHud.classList.toggle('active', hudOn);
    btnHud.blur();
    callbacks.onHudToggle(hudOn);
  });

  const btnAutoYaw = container.querySelector('#btn-autoyaw') as HTMLButtonElement;
  let autoYawOn = true;
  btnAutoYaw.addEventListener('click', () => {
    autoYawOn = !autoYawOn;
    btnAutoYaw.classList.toggle('active', autoYawOn);
    btnAutoYaw.blur();
    callbacks.onAutoYawToggle(autoYawOn);
  });

  const btnAudio = container.querySelector('#btn-audio') as HTMLButtonElement;
  btnAudio.addEventListener('click', () => {
    const on = callbacks.onAudioToggle();
    btnAudio.classList.toggle('active', on);
    btnAudio.blur();
  });

  const btnReset = container.querySelector('#btn-reset') as HTMLButtonElement;
  btnReset.addEventListener('click', () => {
    btnReset.blur();
    callbacks.onReset();
  });

  const btnHelp = container.querySelector('#btn-help') as HTMLButtonElement;
  const btnHelpClose = helpModal.querySelector('#btn-help-close') as HTMLButtonElement;
  const closeHelp = () => helpModal.classList.add('hidden');
  btnHelp.addEventListener('click', () => {
    helpModal.classList.toggle('hidden');
    btnHelp.blur();
  });
  btnHelpClose.addEventListener('click', closeHelp);
  helpModal.addEventListener('click', (e) => {
    if (e.target === helpModal) closeHelp();
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') {
      if (!helpModal.classList.contains('hidden')) closeHelp();
      if (!weatherModal.classList.contains('hidden')) closeWeather();
    }
  });

  return {
    setIlsValue(id: string | null) {
      selIls.value = id ?? '';
    },
    setPauseBanner(paused: boolean) {
      pauseBanner.classList.toggle('hidden', !paused);
    },
    setNavMapActive(open: boolean) {
      btnNav.classList.toggle('active', open);
    },
    updateWeatherLabel(state: WeatherState) {
      const prefix = state.liveMetar ? `METAR ${state.liveMetar.icao}` : `Počasí ${state.level}`;
      btnWeather.textContent = `${prefix} • ${formatTime(state.timeHours)}`;
      btnWeather.classList.toggle('active', Boolean(state.liveMetar));
      if (!weatherModal.classList.contains('hidden') && document.activeElement !== wxTimeInput) {
        wxTimeInput.value = state.timeHours.toFixed(1);
        wxTimeLabel.textContent = formatTime(state.timeHours);
      }
    },
  };
}
