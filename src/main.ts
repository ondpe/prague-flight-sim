import * as THREE from 'three';
import cessna150Json from './aircraft/cessna150.json';
import atecFaetaJson from './aircraft/atecFaeta.json';
import eurostarJson from './aircraft/eurostar.json';
import tlSiriusJson from './aircraft/tlSirius.json';
import sharkUlJson from './aircraft/sharkUl.json';
import bonanzaA36Json from './aircraft/bonanzaA36.json';
import citationCJ4Json from './aircraft/citationCJ4.json';
import airbusA220Json from './aircraft/airbusA220.json';
import airbusA320Json from './aircraft/airbusA320.json';
import type { AircraftSpec } from './aircraft/types';
import { EngineAudio } from './audio/engineSound';
import { FlightControls } from './input/controls';
import { detectTouchDevice, MobileFlightController } from './input/mobileControls';
import { AutopilotController } from './nav/autopilot';
import { buildIlsStations, computeIlsReading } from './nav/ils';
import { DEG_TO_RAD, FT_TO_M, KT_TO_MPS, M_TO_NM, RAD_TO_DEG } from './physics/atmosphere';
import { FlightDynamicsModel } from './physics/fdm';
import { TerrainQuery } from './physics/terrainQuery';
import { AutopilotPanel } from './ui/autopilotUi';
import { FlightHud } from './ui/hud';
import { InstrumentPanel } from './ui/instruments';
import { buildTopBar, type StartPreset } from './ui/menu';
import { NavMapPanel } from './ui/navMap';
import { buildAirportsWorld } from './world/airportMesh';
import { DynamicCzechBuildingsStreamer } from './world/dynamicBuildings';
import { fetchLiveMetar, getPragueTimeHours } from './world/metar';
import { NightWorldSystem } from './world/nightLife';
import { CzechRoadStreamer } from './world/roadStreamer';
import {
  AdaptiveBuildingsManager,
  appendCoverWorldAsync,
  appendInfraWorldAsync,
  buildBaseTerrainWorld,
} from './world/terrainMesh';
import { WeatherSystem } from './world/weather';
import type {
  AirportData,
  AirportGroundData,
  AirspaceData,
  CoverData,
  FlightDestination,
  IlsStation,
  InfraData,
  RegionMetadata,
  RunwayData,
  RunwayEndData,
} from './world/types';

const AIRCRAFT_LIST: AircraftSpec[] = [
  cessna150Json as AircraftSpec,
  atecFaetaJson as AircraftSpec,
  eurostarJson as AircraftSpec,
  tlSiriusJson as AircraftSpec,
  sharkUlJson as AircraftSpec,
  bonanzaA36Json as AircraftSpec,
  citationCJ4Json as AircraftSpec,
  airbusA220Json as AircraftSpec,
  airbusA320Json as AircraftSpec,
];

/** Phase 1 (~650 KB total): only what's required for instant takeoff (terrain + airports + taxiways) */
async function loadCoreData(): Promise<{
  meta: RegionMetadata;
  elevBuffer: ArrayBuffer;
  airports: AirportData[];
  airportGround: AirportGroundData;
}> {
  const [metaRes, elevRes, airportsRes, taxiRes] = await Promise.all([
    fetch('./data/prague/metadata.json'),
    fetch('./data/prague/elevation.bin'),
    fetch('./data/prague/airports.json'),
    fetch('./data/prague/taxiways.json'),
  ]);
  const [meta, elevBuffer, airportsJson, airportGround] = await Promise.all([
    metaRes.json() as Promise<RegionMetadata>,
    elevRes.arrayBuffer(),
    airportsRes.json() as Promise<{ airports: AirportData[] }>,
    taxiRes.json() as Promise<AirportGroundData>,
  ]);
  return { meta, elevBuffer, airports: airportsJson.airports, airportGround };
}

function buildPresets(meta: RegionMetadata, airports: AirportData[], ilsStations: IlsStation[]): StartPreset[] {
  const presets: StartPreset[] = [];

  const findEnd = (icao: string, ident: string) => {
    const ap = airports.find((a) => a.icao === icao);
    if (!ap) return null;
    for (const r of ap.runways) {
      const end = r.ends.find((e) => e.ident === ident);
      if (end) return { ap, r, end };
    }
    return null;
  };

  // 1. LKPR RWY 24 Threshold (ready for takeoff)
  const lkpr24 = findEnd('LKPR', '24');
  if (lkpr24) {
    const rad = lkpr24.end.headingDeg * DEG_TO_RAD;
    const dx = Math.sin(rad);
    const dz = -Math.cos(rad);
    presets.push({
      id: 'lkpr_24_thr',
      label: 'LKPR 24 • Vzlet',
      x: lkpr24.end.x + dx * 45,
      y: lkpr24.r.elevationM + 1.4,
      z: lkpr24.end.z + dz * 45,
      headingDeg: lkpr24.end.headingDeg,
      speedKt: 0,
      pitchDeg: 0.5,
      airborne: false,
      defaultIlsId: 'LKPR_24',
    });
  }

  // 2. Major Czech regional & VFR airfields across the whole republic
  for (const [icao, prefEnd, label] of [
    ['LKTB', '27', 'LKTB Brno • Vzlet'],
    ['LKMT', '22', 'LKMT Ostrava • Vzlet'],
    ['LKCS', '27', 'LKCS Č. Budějovice • Vzlet'],
    ['LKPD', '27', 'LKPD Pardubice • Vzlet'],
    ['LKKV', '29', 'LKKV K. Vary • Vzlet'],
    ['LKVO', '10', 'LKVO Vodochody • Vzlet'],
    ['LKLT', '', 'LKLT Letňany • Vzlet'],
    ['LKTC', '', 'LKTC Točná • Vzlet'],
  ] as const) {
    const found = prefEnd ? findEnd(icao, prefEnd) : null;
    const ap = found?.ap ?? airports.find((a) => a.icao === icao);
    const r = found?.r ?? ap?.runways[0];
    const end = found?.end ?? r?.ends[0];
    if (ap && r && end) {
      const rad = end.headingDeg * DEG_TO_RAD;
      presets.push({
        id: `${icao}_thr`,
        label,
        x: end.x + Math.sin(rad) * 35,
        y: r.elevationM + 1.4,
        z: end.z - Math.cos(rad) * 35,
        headingDeg: end.headingDeg,
        speedKt: 0,
        pitchDeg: 0.5,
        airborne: false,
        defaultIlsId: end.ils ? `${ap.icao}_${end.ident}` : undefined,
      });
    }
  }

  // 3. ILS 5 NM Final approach presets across Czechia
  for (const st of ilsStations) {
    const distM = 4.8 * 1852;
    const altM = st.elevationM + 15 + distM * Math.tan(st.glideslopeDeg * DEG_TO_RAD);
    presets.push({
      id: `final_${st.id}`,
      label: `${st.icao} ${st.runwayIdent} • ILS 5 NM`,
      x: st.tdzX - st.dirX * distM,
      y: altM,
      z: st.tdzZ - st.dirZ * distM,
      headingDeg: st.courseDeg,
      speedKt: 68,
      pitchDeg: -2.0,
      airborne: true,
      defaultIlsId: st.id,
    });
  }

  // 4. Scenic VFR over Prague center / Vltava facing LKPR
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos((meta.originLat * Math.PI) / 180);
  const pragueX = (14.415 - meta.originLon) * mPerLon;
  const pragueZ = -(50.087 - meta.originLat) * mPerLat;
  presets.push({
    id: 'prague_vltava',
    label: 'Praha Vltava • 2800 ft',
    x: pragueX,
    y: 2800 * FT_TO_M,
    z: pragueZ,
    headingDeg: 285,
    speedKt: 88,
    pitchDeg: 0,
    airborne: true,
    defaultIlsId: 'LKPR_24',
  });

  return presets;
}

async function bootstrap(): Promise<void> {
  const viewport = document.getElementById('viewport')!;
  const hudSvg = document.getElementById('hud') as unknown as SVGSVGElement;
  const topBarEl = document.getElementById('top-bar')!;
  const instrumentsEl = document.getElementById('instruments')!;
  const pointerHintEl = document.getElementById('pointer-hint')!;

  // Register PWA Service Worker for offline play & standalone installation
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  const isTouch = detectTouchDevice();

  // Small unobtrusive streaming status pill (fades out once lazy layers finish)
  const loadPill = document.createElement('div');
  loadPill.className = 'load-pill';
  loadPill.textContent = 'Načítám terén…';
  document.body.appendChild(loadPill);

  // PHASE 1: Instant terrain + 126 airports + taxiways
  const { meta, elevBuffer, airports, airportGround } = await loadCoreData();
  const terrain = new TerrainQuery(meta, elevBuffer, airports, airportGround);
  const ilsStations = buildIlsStations(airports);
  const presets = buildPresets(meta, airports, ilsStations);

  const renderer = new THREE.WebGLRenderer({ antialias: !isTouch, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isTouch ? 1.5 : 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  viewport.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const skyColor = new THREE.Color('#8ec5f0');
  const horizonColor = new THREE.Color('#cfe4f5');
  scene.background = horizonColor;
  const fog = new THREE.FogExp2(horizonColor.getHex(), 0.000024);
  scene.fog = fog;

  const hemiLight = new THREE.HemisphereLight(skyColor, '#5a6b48', 0.85);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight('#fff6e3', 1.35);
  sunLight.position.set(28000, 36000, 22000);
  scene.add(sunLight);

  // Unit-scaled sky dome adjusted dynamically to stay inside camera.far
  const baseSkyRadius = 100000;
  const skyGeo = new THREE.SphereGeometry(baseSkyRadius, 24, 14);
  const skyPos = skyGeo.attributes.position;
  const skyColors = new Float32Array(skyPos.count * 3);
  skyGeo.setAttribute('color', new THREE.BufferAttribute(skyColors, 3));
  const skyDome = new THREE.Mesh(
    skyGeo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false }),
  );
  scene.add(skyDome);

  const weather = new WeatherSystem(scene, fog, sunLight, hemiLight, skyGeo, baseSkyRadius);
  if (isTouch) weather.setMaxVisibilityKm(40);

  const worldGroup = buildBaseTerrainWorld(terrain);
  scene.add(worldGroup);

  const airportsWorld = buildAirportsWorld(airports, airportGround);
  scene.add(airportsWorld.group);

  const buildingsManager = new AdaptiveBuildingsManager();
  scene.add(buildingsManager.group);

  const dynamicBuildings = new DynamicCzechBuildingsStreamer(terrain, isTouch);
  scene.add(dynamicBuildings.group);

  const nightWorld = new NightWorldSystem(terrain, renderer.getPixelRatio(), isTouch);
  scene.add(nightWorld.group);

  let navMap!: NavMapPanel;
  const roadStreamer = new CzechRoadStreamer(terrain, isTouch, {
    onTemplateReady: (template) => {
      dynamicBuildings.setTileTemplate(template);
    },
    onTileLoaded: (payload) => {
      nightWorld.registerDynamicTile(payload.tileKey, payload.secondaryRoads, payload.smallUrbanPolys);
      navMap?.addDynamicTileData(payload);
    },
    onTileEvicted: (tileKey) => {
      nightWorld.unregisterDynamicTile(tileKey);
      navMap?.removeDynamicTileData(tileKey);
    },
  });
  scene.add(roadStreamer.group);

  let currentCameraFar = weather.getRecommendedFarM();
  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 1.2, currentCameraFar);
  const syncCameraFar = () => {
    const targetFar = weather.getRecommendedFarM();
    if (Math.abs(targetFar - currentCameraFar) > 800) {
      currentCameraFar = targetFar;
      camera.far = currentCameraFar;
      camera.updateProjectionMatrix();
    }
    const desiredSkyR = currentCameraFar * 0.9;
    skyDome.scale.setScalar(desiredSkyR / baseSkyRadius);
  };
  syncCameraFar();

  let currentSpec = AIRCRAFT_LIST[0];
  let currentPreset = presets[0];
  let activeIls: IlsStation | null = ilsStations.find((s) => s.id === 'LKPR_24') ?? null;
  let activeDestination: FlightDestination | null = null;
  let paused = false;

  const fdm = new FlightDynamicsModel(currentSpec);
  const autopilot = new AutopilotController(currentSpec);
  const audio = new EngineAudio();
  const instruments = new InstrumentPanel(instrumentsEl, currentSpec);
  const hud = new FlightHud(hudSvg);

  let topBarHandle!: ReturnType<typeof buildTopBar>;
  let mobileCtrl!: MobileFlightController;
  let apPanel!: AutopilotPanel;

  const syncApUi = () => {
    topBarHandle?.setApStatus(autopilot.state.available, autopilot.state.engaged);
    apPanel?.sync();
  };

  const togglePause = () => {
    paused = !paused;
    topBarHandle?.setPauseBanner(paused);
    mobileCtrl?.setPaused(paused);
  };

  const setDestinationFromThreshold = (airport: AirportData, runway: RunwayData, end: RunwayEndData) => {
    const ilsId = end.ils ? `${airport.icao}_${end.ident}` : null;
    const station = ilsId ? ilsStations.find((s) => s.id === ilsId) ?? null : null;

    activeDestination = {
      icao: airport.icao,
      airportName: airport.name,
      runwayIdent: end.ident,
      x: end.x,
      z: end.z,
      elevationM: runway.elevationM,
      headingDeg: end.headingDeg,
      ilsId: station ? station.id : null,
      ilsFreqMhz: station ? station.freqMhz : null,
    };

    activeIls = station;
    topBarHandle?.setIlsValue(station?.id ?? null);
    navMap?.setDestination(activeDestination);
    apPanel?.sync();
  };

  const groundSpawnOffset = () => Math.abs(currentSpec.gear[1]?.pos[1] ?? 1.22) + 0.14;

  const placeOnRunwayThreshold = (airport: AirportData, _runway: RunwayData, end: RunwayEndData) => {
    const rad = end.headingDeg * DEG_TO_RAD;
    const startX = end.x + Math.sin(rad) * 35;
    const startZ = end.z - Math.cos(rad) * 35;
    const startY = terrain.sample(startX, startZ).heightM + groundSpawnOffset();

    currentPreset = {
      id: `custom_${airport.icao}_${end.ident}`,
      label: `${airport.icao} RWY ${end.ident} — Práh`,
      x: startX,
      y: startY,
      z: startZ,
      headingDeg: end.headingDeg,
      speedKt: 0,
      pitchDeg: 0.5,
      airborne: false,
    };
    fdm.reset(startX, startY, startZ, end.headingDeg, 0, 0.5, true);
    controls.resetForFlight(false, 0, 0);
    autopilot.disengage();
    syncApUi();
    navMap?.clearTrail();
  };

  const applyPreset = (preset: StartPreset) => {
    currentPreset = preset;
    const speedKt = preset.airborne
      ? Math.max(currentSpec.speedsKt.approach * 1.1, Math.min(currentSpec.speedsKt.cruise, preset.speedKt))
      : 0;
    const startY = preset.airborne ? preset.y : terrain.sample(preset.x, preset.z).heightM + groundSpawnOffset();
    fdm.reset(
      preset.x,
      startY,
      preset.z,
      preset.headingDeg,
      speedKt * KT_TO_MPS,
      preset.pitchDeg,
      !preset.airborne,
    );
    const initialThrottle = preset.airborne ? 0.55 : 0;
    const initialTrim = preset.airborne ? 0.05 : 0;
    controls.resetForFlight(preset.airborne, initialThrottle, initialTrim);
    autopilot.disengage();
    navMap?.clearTrail();

    if (preset.defaultIlsId) {
      activeIls = ilsStations.find((s) => s.id === preset.defaultIlsId) ?? activeIls;
      topBarHandle?.setIlsValue(activeIls?.id ?? null);
    }
    syncApUi();
  };

  const toggleNavMap = () => {
    const isOpen = navMap.toggle();
    topBarHandle.setNavMapActive(isOpen);
  };

  const controls = new FlightControls(renderer.domElement, {
    onPauseToggle: togglePause,
    onReset: () => applyPreset(currentPreset),
    onNavMapToggle: toggleNavMap,
    onApToggle: () => {
      if (!autopilot.state.available) return;
      autopilot.toggle(fdm.getTelemetry(terrain, controls.state));
      syncApUi();
    },
    onPointerLockChange: (locked) => {
      pointerHintEl.classList.toggle('locked', locked);
    },
  });
  controls.setAircraftCapabilities(currentSpec.flapDetentsDeg.length, currentSpec.retractableGear);

  navMap = new NavMapPanel(meta, terrain, airports, airportGround, {
    onTeleportAir: (x, z) => {
      const groundH = terrain.sampleRawHeight(x, z);
      const targetY = Math.max(fdm.position.y, groundH + 650);
      let hdg = fdm.getTelemetry(terrain, controls.state).headingDeg;
      if (activeDestination) {
        hdg = ((Math.atan2(activeDestination.x - x, -(activeDestination.z - z)) * RAD_TO_DEG) + 360) % 360;
      }
      const cruiseKt = currentSpec.speedsKt.cruise * 0.92;
      fdm.reset(x, targetY, z, hdg, cruiseKt * KT_TO_MPS, 0, false);
      controls.resetForFlight(true, 0.72, 0);
      autopilot.disengage();
      syncApUi();
      navMap.clearTrail();
    },
    onSetStartThreshold: (airport, runway, end) => {
      placeOnRunwayThreshold(airport, runway, end);
    },
    onSetDestinationThreshold: (airport, runway, end) => {
      setDestinationFromThreshold(airport, runway, end);
    },
    onTeleportFinal: (airport, runway, end) => {
      setDestinationFromThreshold(airport, runway, end);
      const rad = end.headingDeg * DEG_TO_RAD;
      const dirX = Math.sin(rad);
      const dirZ = -Math.cos(rad);
      const distM = 4.8 * 1852;
      const tdzOff = Math.min(300, runway.lengthM * 0.15);
      const tdzX = end.x + dirX * tdzOff;
      const tdzZ = end.z + dirZ * tdzOff;
      const gsDeg = end.ils?.glideslopeDeg ?? 3.0;
      const altM = runway.elevationM + 15 + distM * Math.tan(gsDeg * DEG_TO_RAD);
      const fx = tdzX - dirX * distM;
      const fz = tdzZ - dirZ * distM;
      const appKt = Math.max(currentSpec.speedsKt.approach * 1.12, 65);
      fdm.reset(fx, altM, fz, end.headingDeg, appKt * KT_TO_MPS, -2.0, false);
      controls.resetForFlight(true, 0.45, 0.08);
      autopilot.disengage();
      syncApUi();
      navMap.clearTrail();
    },
  });

  topBarHandle = buildTopBar(topBarEl, AIRCRAFT_LIST, presets, ilsStations, weather.state, {
    onAircraftChange: (id) => {
      const next = AIRCRAFT_LIST.find((a) => a.id === id);
      if (!next) return;
      currentSpec = next;
      fdm.setAircraft(next);
      autopilot.setAircraft(next);
      controls.setAircraftCapabilities(next.flapDetentsDeg.length, next.retractableGear);
      instruments.setAircraft(next);
      applyPreset(currentPreset);
    },
    onPresetChange: (presetId) => {
      const p = presets.find((x) => x.id === presetId);
      if (p) applyPreset(p);
    },
    onIlsChange: (ilsId) => {
      activeIls = ilsId ? ilsStations.find((s) => s.id === ilsId) ?? null : null;
      apPanel?.sync();
    },
    onHudToggle: (visible) => hud.setVisible(visible),
    onAutoYawToggle: (enabled) => {
      controls.state.autoYaw = enabled;
    },
    onNavMapToggle: toggleNavMap,
    onAudioToggle: () => audio.toggle(),
    onReset: () => applyPreset(currentPreset),
    onWeatherChange: (patch) => {
      if (patch.level !== undefined) weather.setLevel(patch.level);
      if (patch.maxVisibilityKm !== undefined) weather.setMaxVisibilityKm(patch.maxVisibilityKm);
      if (patch.windFromDeg !== undefined) weather.setWindFromDeg(patch.windFromDeg);
      if (patch.timeHours !== undefined) weather.setTimeHours(patch.timeHours);
      if (patch.timeScale !== undefined) weather.state.timeScale = patch.timeScale;
      syncCameraFar();
      instruments.setQnh(weather.state.qnhHpa);
      topBarHandle.updateWeatherLabel(weather.state, buildingsManager.getStats());
    },
    onLoadLiveMetar: async () => {
      const metar = await fetchLiveMetar('LKPR');
      const pragueNow = getPragueTimeHours();
      weather.applyLiveMetar(metar, pragueNow);
      syncCameraFar();
      instruments.setQnh(metar.qnhHpa);
      topBarHandle.updateWeatherLabel(weather.state, buildingsManager.getStats());
      return metar;
    },
    onBuildingModeChange: (mode) => {
      buildingsManager.setMode(mode);
      dynamicBuildings.setMode(mode);
      topBarHandle.updateWeatherLabel(weather.state, buildingsManager.getStats());
    },
    onMobileToggle: () => mobileCtrl.toggle(),
    onApPanelToggle: () => apPanel.toggleOpen(),
    onPauseToggle: togglePause,
  });

  apPanel = new AutopilotPanel(autopilot, {
    getTelemetry: () => fdm.getTelemetry(terrain, controls.state),
    getActiveIls: () => activeIls,
    onStateChanged: syncApUi,
  });

  mobileCtrl = new MobileFlightController(controls, {
    onEnableAudio: () => {
      if (!audio.enabled) {
        const on = audio.toggle();
        topBarHandle.setAudioActive(on);
      }
    },
    onModeChange: (on) => {
      topBarHandle.setMobileActive(on);
    },
    onPauseToggle: togglePause,
  });
  if (isTouch) {
    mobileCtrl.setEnabled(true, true);
  }
  syncApUi();

  // Crash report modal mounted directly on document.body
  document.getElementById('crash-modal')?.remove();
  const crashModal = document.createElement('div');
  crashModal.id = 'crash-modal';
  crashModal.className = 'help-modal hidden';
  crashModal.innerHTML = `
    <div class="help-card crash-card">
      <div class="crash-badge">HAVÁRIE</div>
      <div id="crash-title" class="crash-title"></div>
      <div id="crash-detail" class="crash-detail"></div>
      <div id="crash-stats" class="crash-stats"></div>
      <div class="crash-actions">
        <button id="btn-crash-reset" class="bar-btn mob-go-btn">↻ Znovu na start</button>
        <button id="btn-crash-map" class="bar-btn">Mapa ČR</button>
      </div>
    </div>
  `;
  document.body.appendChild(crashModal);
  const crashTitleEl = crashModal.querySelector('#crash-title') as HTMLElement;
  const crashDetailEl = crashModal.querySelector('#crash-detail') as HTMLElement;
  const crashStatsEl = crashModal.querySelector('#crash-stats') as HTMLElement;

  let crashShown = false;
  let crashShakeSec = 0;

  const hideCrashModal = () => {
    crashShown = false;
    crashShakeSec = 0;
    crashModal.classList.add('hidden');
  };

  (crashModal.querySelector('#btn-crash-reset') as HTMLButtonElement).addEventListener('click', () => {
    hideCrashModal();
    applyPreset(currentPreset);
  });
  (crashModal.querySelector('#btn-crash-map') as HTMLButtonElement).addEventListener('click', () => {
    hideCrashModal();
    applyPreset(currentPreset);
    if (!navMap.open) toggleNavMap();
  });
  window.addEventListener('keydown', (e) => {
    if (crashShown && (e.code === 'Enter' || e.code === 'Space' || e.code === 'Backspace')) {
      e.preventDefault();
      hideCrashModal();
      applyPreset(currentPreset);
    }
  });

  applyPreset(currentPreset);

  // PHASES 2–4: Progressive non-blocking background streaming (priority: VFR infra -> landcover -> adaptive 3D buildings)
  void (async () => {
    try {
      // Phase 2: High-priority VFR orientation (water, rivers, highways, roads, railways + airspaces)
      loadPill.textContent = 'Načítám silnice, železnice & vodu…';
      const [infraRes, airspacesRes] = await Promise.all([
        fetch('./data/prague/infra.json'),
        fetch('./data/prague/airspaces.json'),
      ]);
      const [infra, airspacesJson] = await Promise.all([
        infraRes.json() as Promise<InfraData>,
        airspacesRes.json() as Promise<{ airspaces: AirspaceData[] }>,
      ]);
      navMap.setInfraData(infra);
      navMap.setAirspaces(airspacesJson.airspaces);
      nightWorld.setInfraData(infra);
      await appendInfraWorldAsync(worldGroup, terrain, infra, fdm.position.x, fdm.position.z);

      // Phase 3: Forests & urban silhouettes + nationwide settlement street lighting
      loadPill.textContent = 'Načítám lesy, obce & noční osvětlení…';
      const coverRes = await fetch('./data/prague/cover.json');
      const cover = (await coverRes.json()) as CoverData;
      navMap.setCoverData(cover);
      nightWorld.setCoverData(cover);
      await appendCoverWorldAsync(worldGroup, terrain, cover, fdm.position.x, fdm.position.z);

      // Phase 4: Lazy FPS-adaptive 3D buildings
      loadPill.textContent = 'Připravuji 3D budovy…';
      const bldgRes = await fetch('./data/prague/buildings.bin');
      const bldgBuf = await bldgRes.arrayBuffer();
      buildingsManager.loadBuffer(bldgBuf);
    } catch (err) {
      console.warn('Background world streaming warning:', err);
    } finally {
      loadPill.classList.add('done');
      setTimeout(() => loadPill.remove(), 400);
    }
  })();

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  const FIXED_DT = 1 / 120;
  let accumulator = 0;
  let lastTime = performance.now();
  let uiClockAccum = 0;
  const eyePos = new THREE.Vector3();

  function frame(now: number): void {
    requestAnimationFrame(frame);
    const rawDt = Math.max(0.001, (now - lastTime) / 1000);
    const frameDt = Math.min(0.05, rawDt);
    lastTime = now;

    const groundAtAc = terrain.sampleRawHeight(fdm.position.x, fdm.position.z);
    const aglM = Math.max(0, fdm.position.y - groundAtAc);
    const wind = weather.sampleWind(fdm.position.x, fdm.position.y, fdm.position.z, aglM);

    if (!paused) {
      controls.update(frameDt, fdm.onGround);
      accumulator += frameDt;
      while (accumulator >= FIXED_DT) {
        if (autopilot.state.engaged) {
          const stepTel = fdm.getTelemetry(terrain, controls.state, wind);
          autopilot.update(FIXED_DT, fdm, stepTel, controls.state, activeIls);
          controls.stickRoll = controls.state.roll;
          controls.stickPitch = controls.state.pitch;
        }
        fdm.step(FIXED_DT, controls.state, terrain, wind);
        accumulator -= FIXED_DT;
      }
    }

    // Trigger crash modal, audio thud & brief camera shake once on impact
    if (fdm.crashed && !crashShown && fdm.crashReport) {
      crashShown = true;
      crashShakeSec = 0.4;
      if (controls.pointerLocked) document.exitPointerLock?.();
      audio.playCrash();
      const r = fdm.crashReport;
      crashTitleEl.textContent = r.title;
      crashDetailEl.textContent = r.detail;
      crashStatsEl.innerHTML = `
        <span><b>${r.iasKt}</b> kt</span>
        <span><b>${r.vsiFpm}</b> fpm</span>
        <span><b>${r.gLoad.toFixed(1)}</b> G</span>
        <span><b>${r.rollDeg}°</b> roll</span>
      `;
      crashModal.classList.remove('hidden');
    } else if (!fdm.crashed && crashShown) {
      hideCrashModal();
    }

    fdm.getEyeWorldPosition(eyePos);
    if (crashShakeSec > 0) {
      crashShakeSec = Math.max(0, crashShakeSec - frameDt);
      const amp = (crashShakeSec / 0.4) * 0.65;
      eyePos.x += (Math.random() - 0.5) * amp;
      eyePos.y += (Math.random() - 0.5) * amp;
      eyePos.z += (Math.random() - 0.5) * amp;
    }
    camera.position.copy(eyePos);
    camera.quaternion.copy(fdm.orientation);
    skyDome.position.copy(eyePos);

    weather.update(paused ? 0 : frameDt, eyePos, fdm.velocity);
    airportsWorld.updatePapi(fdm.position);
    airportsWorld.updateWindsocks(fdm.position, wind.fromDeg, wind.speedKt, now * 0.001);
    const effVisM = weather.getEffectiveVisibilityM();
    buildingsManager.update(rawDt, eyePos, effVisM);
    dynamicBuildings.update(rawDt, eyePos, aglM, buildingsManager.getAdaptiveDensity(), effVisM);
    nightWorld.update(paused ? 0 : frameDt, eyePos, weather.getNightFactor(), weather.getFogDensity());
    roadStreamer.update(fdm.position.x, fdm.position.z);

    const telemetry = fdm.getTelemetry(terrain, controls.state, wind);
    const ilsReading = activeIls
      ? computeIlsReading(activeIls, fdm.position.x, fdm.position.y, fdm.position.z)
      : null;

    let destSummary: string | null = null;
    if (activeDestination) {
      const dx = activeDestination.x - fdm.position.x;
      const dz = activeDestination.z - fdm.position.z;
      const distNm = Math.hypot(dx, dz) * M_TO_NM;
      const brg = ((Math.atan2(dx, -dz) * RAD_TO_DEG) + 360) % 360;
      destSummary = `▸ ${activeDestination.icao} ${activeDestination.runwayIdent} • ${distNm.toFixed(1)} NM • ${String(Math.round(brg)).padStart(3, '0')}°`;
    }

    uiClockAccum += frameDt;
    if (uiClockAccum >= 0.5) {
      uiClockAccum = 0;
      syncCameraFar();
      topBarHandle.updateWeatherLabel(weather.state, buildingsManager.getStats());
    }

    syncApUi();
    instruments.update(telemetry, controls.state);
    mobileCtrl.syncUi(telemetry.flapDeg, telemetry.gearPos);
    hud.update(
      telemetry,
      controls.stickRoll,
      controls.stickPitch,
      controls.pointerLocked || controls.gyroActive,
      ilsReading,
      destSummary,
      wind.fromDeg,
      wind.speedKt,
      autopilot.state.fmaText,
    );
    navMap.updateAircraft(fdm.position.x, fdm.position.z, telemetry.headingDeg);
    audio.update(
      telemetry.rpm,
      controls.state.engineOn && !fdm.crashed,
      telemetry.iasKt,
      telemetry.stallWarning,
      currentSpec.engine.maxRpm,
      currentSpec.engine.type === 'jet',
    );

    renderer.render(scene, camera);
  }

  requestAnimationFrame(frame);
}

bootstrap().catch((err) => {
  console.error('Failed to start simulator:', err);
  document.body.innerHTML = `<pre style="color:#f87171;padding:20px;">Chyba načítání simulátoru:\n${String(err)}</pre>`;
});
