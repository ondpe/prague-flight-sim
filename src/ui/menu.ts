import type { AircraftSpec } from '../aircraft/types';
import type { IlsStation } from '../world/types';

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
}

export function buildTopBar(
  container: HTMLElement,
  aircraftList: AircraftSpec[],
  presets: StartPreset[],
  ilsStations: IlsStation[],
  callbacks: TopBarCallbacks,
): {
  setIlsValue: (id: string | null) => void;
  setPauseBanner: (paused: boolean) => void;
  setNavMapActive: (open: boolean) => void;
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
        <div><b>A / D</b></div><div>Směrovka (yaw) a řízení příďového kola na zemi</div>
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
    if (e.code === 'Escape' && !helpModal.classList.contains('hidden')) {
      closeHelp();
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
  };
}
