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
import { CockpitCallouts } from './audio/callouts';
import { EngineAudio } from './audio/engineSound';
import { FlightControls } from './input/controls';
import { detectTouchDevice, MobileFlightController } from './input/mobileControls';
import { AtcSystem } from './nav/atc';
import { fmtAltOrFl, generateIfrFlightPlan, getRealApproachWaypoints } from './nav/europeRouting';
import { AutopilotController } from './nav/autopilot';
import { FlightPlanManager } from './nav/flightPlan';
import { buildIlsStations, computeIlsReading } from './nav/ils';
import { DEG_TO_RAD, FT_TO_M, KT_TO_MPS, M_TO_NM, RAD_TO_DEG } from './physics/atmosphere';
import { FlightDynamicsModel } from './physics/fdm';
import { TerrainQuery } from './physics/terrainQuery';
import { AtcPanel } from './ui/atcUi';
import { AutopilotPanel } from './ui/autopilotUi';
import { FlightHud } from './ui/hud';
import { InstrumentPanel } from './ui/instruments';
import { buildTopBar, type StartPreset } from './ui/menu';
import { resetAllFloatingPanels } from './ui/floatingPanel';
import { NavMapPanel } from './ui/navMap';
import { buildAirportsWorld } from './world/airportMesh';
import { DynamicCzechBuildingsStreamer } from './world/dynamicBuildings';
import { buildCzechLandmarks } from './world/landmarks';
import { fetchLiveMetar, getPragueSeason, getPragueTimeHours } from './world/metar';
import { LandingLightsSystem } from './world/landingLights';
import { NightWorldSystem } from './world/nightLife';
import { CzechRoadStreamer } from './world/roadStreamer';
import { DistantTerrainStreamer } from './world/distantTerrainStreamer';
import { BaseTerrainWorld } from './world/terrainMesh';
import { applyTerrainSeason, createTerrainSeasonUniforms } from './world/terrainShader';
import { buildEuropeanAirportGround, buildEuropeanAirports } from './world/europeAirports';
import { CelestialSky } from './world/celestialSky';
import { AirTrafficSystem } from './world/airTraffic';
import { ExploredMapStore, simplifyTilePayload } from './world/exploredCache';
import { loadEuropeanNavaids } from './nav/navaidsLoader';
import { WeatherSystem } from './world/weather';
import type {
  AirportData,
  AirportGroundData,
  AirspaceData,
  EuropeOutlineData,
  FlightDestination,
  IlsStation,
  OverviewData,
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
  euroGroundReal: AirportGroundData | null;
}> {
  const [metaRes, elevRes, airportsRes, taxiRes, euroTaxiRes] = await Promise.all([
    fetch('./data/prague/metadata.json'),
    fetch('./data/prague/elevation.bin'),
    fetch('./data/prague/airports.json'),
    fetch('./data/prague/taxiways.json'),
    fetch('./data/prague/europe_taxiways.json').catch(() => null),
  ]);
  const [meta, elevBuffer, airportsJson, airportGround, euroGroundReal] = await Promise.all([
    metaRes.json() as Promise<RegionMetadata>,
    elevRes.arrayBuffer(),
    airportsRes.json() as Promise<{ airports: AirportData[] }>,
    taxiRes.json() as Promise<AirportGroundData>,
    euroTaxiRes && euroTaxiRes.ok ? (euroTaxiRes.json() as Promise<AirportGroundData>) : Promise.resolve(null),
  ]);
  return { meta, elevBuffer, airports: airportsJson.airports, airportGround, euroGroundReal };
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
    ['LKSZ', '33L', 'LKSZ Sazená • Vzlet'],
    ['LKLT', '', 'LKLT Letňany • Vzlet'],
    ['LKTC', '', 'LKTC Točná • Vzlet'],
    // Curated European major hubs (all 35 European airports are also searchable below)
    ['LOWW', '29', 'LOWW Vídeň • Vzlet'],
    ['LOWI', '26', 'LOWI Innsbruck (Alpy) • Vzlet'],
    ['EDDM', '26R', 'EDDM Mnichov • Vzlet'],
    ['EDDF', '25C', 'EDDF Frankfurt • Vzlet'],
    ['LSZH', '16', 'LSZH Curych • Vzlet'],
    ['EGLL', '27R', 'EGLL Londýn Heathrow • Vzlet'],
    ['LFPG', '26R', 'LFPG Paříž CDG • Vzlet'],
    ['LIRF', '16R', 'LIRF Řím Fiumicino • Vzlet'],
    ['LEBL', '24R', 'LEBL Barcelona • Vzlet'],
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

  // 3. ILS 5 NM Final approach presets (Czechia + iconic European approaches)
  const featuredEuroIls = new Set(['LOWI_26', 'LOWW_29', 'EDDM_26R', 'LSZH_14', 'EGLL_27R', 'LFMN_04L']);
  for (const st of ilsStations) {
    if (!st.icao.startsWith('LK') && !featuredEuroIls.has(st.id)) continue;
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

  // Register PWA Service Worker for offline play & standalone installation
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  const isTouch = detectTouchDevice();

  // PHASE 1: Instant terrain + Czech airports + European hubs + real OSM taxiways, aprons & terminals
  const { meta, elevBuffer, airports: coreAirports, airportGround: coreGround, euroGroundReal } = await loadCoreData();
  const seenIcaos = new Set(coreAirports.map((a) => a.icao));
  const euroAirports = buildEuropeanAirports(meta).filter((a) => !seenIcaos.has(a.icao));
  const airports: AirportData[] = [...coreAirports, ...euroAirports];

  const realEuroIcaos = new Set<string>();
  if (euroGroundReal) {
    for (const tw of euroGroundReal.taxiways) realEuroIcaos.add(tw.icao);
    for (const ap of euroGroundReal.aprons) realEuroIcaos.add(ap.icao);
  }
  const missingEuroAirports = euroAirports.filter((a) => !realEuroIcaos.has(a.icao));
  const euroGroundFallback = buildEuropeanAirportGround(missingEuroAirports);
  const airportGround: AirportGroundData = {
    aprons: [...coreGround.aprons, ...(euroGroundReal?.aprons ?? []), ...euroGroundFallback.aprons],
    taxiways: [...coreGround.taxiways, ...(euroGroundReal?.taxiways ?? []), ...euroGroundFallback.taxiways],
    buildings: [...(coreGround.buildings ?? []), ...(euroGroundReal?.buildings ?? [])],
  };
  const terrain = new TerrainQuery(meta, elevBuffer, airports, airportGround);
  const ilsStations = buildIlsStations(airports);
  const presets = buildPresets(meta, airports, ilsStations);

  const renderer = new THREE.WebGLRenderer({ antialias: !isTouch, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isTouch ? 1.5 : 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(isTouch ? 1024 : 2048, isTouch ? 1024 : 2048);
  sunLight.shadow.camera.near = 200;
  sunLight.shadow.camera.far = 14000;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 1.6;
  scene.add(sunLight);
  scene.add(sunLight.target);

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

  const celestialSky = new CelestialSky(renderer.getPixelRatio());
  scene.add(celestialSky.group);

  const weather = new WeatherSystem(scene, fog, sunLight, hemiLight, skyGeo, baseSkyRadius);
  if (isTouch) weather.setMaxVisibilityKm(40);

  const seasonUniforms = createTerrainSeasonUniforms('summer', meta);

  const baseTerrain = new BaseTerrainWorld(terrain, seasonUniforms);
  scene.add(baseTerrain.group);

  const landmarks = buildCzechLandmarks(terrain);
  landmarks.group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  scene.add(landmarks.group);

  const airportsWorld = buildAirportsWorld(airports, airportGround);
  scene.add(airportsWorld.group);

  const dynamicBuildings = new DynamicCzechBuildingsStreamer(terrain, isTouch);
  scene.add(dynamicBuildings.group);

  const nightWorld = new NightWorldSystem(terrain, renderer.getPixelRatio(), isTouch);
  scene.add(nightWorld.group);

  const landingLights = new LandingLightsSystem();
  scene.add(landingLights.group);

  const distantTerrain = new DistantTerrainStreamer(terrain, seasonUniforms, isTouch);
  scene.add(distantTerrain.group);

  let navMap!: NavMapPanel;
  const exploredStore = new ExploredMapStore();
  const roadStreamer = new CzechRoadStreamer(terrain, seasonUniforms, isTouch, {
    onTemplateReady: (template) => {
      dynamicBuildings.setTileTemplate(template);
    },
    onTileLoaded: (payload) => {
      baseTerrain.setDetailTileLoaded(payload.tx, payload.ty, true);
      distantTerrain.setDetailTileLoaded(payload.tx, payload.ty, true);
      landmarks.resnapElevations();
      dynamicBuildings.refreshTilesForDem(payload.tx, payload.ty);
      nightWorld.registerDynamicTile(payload);
      navMap?.addDynamicTileData(payload);
      const exploredRec = simplifyTilePayload(payload);
      exploredStore.saveTile(exploredRec);
      navMap?.addExploredTile(exploredRec);
    },
    onTileEvicted: (tileKey, tx, ty) => {
      baseTerrain.setDetailTileLoaded(tx, ty, false);
      distantTerrain.setDetailTileLoaded(tx, ty, false);
      landmarks.resnapElevations();
      nightWorld.unregisterDynamicTile(tileKey);
      navMap?.removeDynamicTileData(tileKey);
    },
  });
  scene.add(roadStreamer.group);

  const airTraffic = new AirTrafficSystem(meta);
  scene.add(airTraffic.group);

  let currentCameraFar = weather.getRecommendedFarM();
  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 1.2, currentCameraFar);
  let fdmRef: FlightDynamicsModel | null = null;
  const syncCameraFar = () => {
    const baseFar = weather.getRecommendedFarM();
    const altM = fdmRef ? fdmRef.position.y : 0;
    // Extend horizon draw distance up to 190 km at high Flight Levels so distant z=9 mountains & coasts stay visible
    const altBonusM = Math.max(0, (altM - 2500) * 10);
    const targetFar = Math.min(195000, Math.max(baseFar, baseFar + altBonusM));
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
  let filedCruiseAltFt: number | null = null;
  let paused = false;

  const fdm = new FlightDynamicsModel(currentSpec);
  fdmRef = fdm;
  const autopilot = new AutopilotController(currentSpec);
  const flightPlan = new FlightPlanManager();
  const atc = new AtcSystem(airports, meta);
  atc.setAircraft(currentSpec.id, currentSpec.speedsKt.cruise);
  const audio = new EngineAudio();
  const callouts = new CockpitCallouts();
  const instruments = new InstrumentPanel(instrumentsEl, currentSpec, () => {
    if (flightPlan.skipActive()) {
      syncFlightPlanUi();
    }
  });
  const hud = new FlightHud(hudSvg);
  hud.setVisible(false);

  let topBarHandle!: ReturnType<typeof buildTopBar>;
  let mobileCtrl!: MobileFlightController;
  let apPanel!: AutopilotPanel;
  let atcPanel!: AtcPanel;

  const syncApUi = () => {
    topBarHandle?.setApStatus(autopilot.state.available, autopilot.state.engaged);
    apPanel?.sync();
  };

  const syncFlightPlanUi = () => {
    navMap?.setFlightPlan(flightPlan.getSnapshot());
    syncApUi();
  };

  const resetAtcForCurrentPosition = (x: number, z: number, airborne: boolean, headingDeg: number) => {
    const w = weather.sampleWind(x, fdm.position.y, z, airborne ? 600 : 10);
    autopilot.resetPreselections();
    apPanel?.clearPending();
    callouts.reset(airborne ? 1500 : 0);
    filedCruiseAltFt = null;
    navMap?.setIfrSummary(null);
    navMap?.setFiledPlanMeta(null);
    atc.resetForFlight(x, z, airborne, headingDeg, w.fromDeg, w.speedKt, weather.state.qnhHpa, activeDestination);
    atcPanel?.sync();
  };

  const togglePause = () => {
    paused = !paused;
    audio.setPaused(paused);
    if (paused && document.pointerLockElement) {
      document.exitPointerLock?.();
    }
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
    flightPlan.setDestination(activeDestination);
    syncFlightPlanUi();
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
    flightPlan.setOrigin(`${airport.icao} ${end.ident}`, startX, startZ);
    flightPlan.resetProgress();
    topBarHandle?.setStartLabel(`${airport.icao} ${end.ident} • Vzlet`);
    syncFlightPlanUi();
    navMap?.clearTrail();
    resetAtcForCurrentPosition(startX, startZ, false, end.headingDeg);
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

    const originLabel = preset.label.split('•')[0].split('—')[0].trim();
    flightPlan.setOrigin(originLabel, preset.x, preset.z);
    flightPlan.resetProgress();
    topBarHandle?.setStartLabel(preset.label);
    syncFlightPlanUi();
    resetAtcForCurrentPosition(preset.x, preset.z, preset.airborne, preset.headingDeg);
  };

  const toggleNavMap = () => {
    const isOpen = navMap.toggle();
    topBarHandle.setNavMapActive(isOpen);
  };

  const handleAtcConfirm = () => {
    const res = atc.confirmPending();
    if (!res) return;
    if (res.advanceWaypoint && flightPlan.markActivePassed()) {
      navMap.setFlightPlan(flightPlan.getSnapshot());
    }
    if (
      autopilot.state.available &&
      (res.apHeadingDeg !== undefined || res.apAltitudeFt !== undefined || res.apSpeedKt !== undefined)
    ) {
      apPanel?.stageFromAtc(res.apHeadingDeg, res.apAltitudeFt, res.apSpeedKt);
    }
    atcPanel?.sync();
  };

  const SIM_RATES = [1, 2, 4, 8, 16] as const;
  let simRate: (typeof SIM_RATES)[number] = 1;

  const setSimRate = (rate: (typeof SIM_RATES)[number]) => {
    simRate = rate;
    topBarHandle?.setSimRate(simRate);
  };

  const cycleSimRate = () => {
    const nextIdx = (SIM_RATES.indexOf(simRate) + 1) % SIM_RATES.length;
    setSimRate(SIM_RATES[nextIdx]);
  };

  const controls = new FlightControls(renderer.domElement, {
    onPauseToggle: togglePause,
    onReset: () => applyPreset(currentPreset),
    onNavMapToggle: toggleNavMap,
    onApToggle: () => {
      if (!autopilot.state.available) return;
      const wasOff = !autopilot.state.engaged && !autopilot.state.atEngaged;
      const tel = fdm.getTelemetry(terrain, controls.state);
      const next = autopilot.stepToggle(tel, controls.state.throttle);
      if (wasOff || next === 'engaged') {
        apPanel?.setOpen(true);
      }
      syncApUi();
    },
    onHudToggle: () => {
      hud.setVisible(!hud.visible);
      topBarHandle?.setHudActive(hud.visible);
    },
    onAtcConfirm: handleAtcConfirm,
    onSimRateCycle: cycleSimRate,
    onNdRangeCycle: (zoomOut) => {
      instruments.cycleNdRange(zoomOut);
    },
    onAudioToggle: () => {
      const on = audio.toggle();
      topBarHandle?.setAudioActive(on);
    },
    onFullscreenToggle: () => {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.();
      } else {
        void document.documentElement.requestFullscreen?.();
      }
    },
    onPointerLockChange: () => {},
    isAutopilotEngaged: () => autopilot.state.engaged,
  });
  controls.setAircraftCapabilities(
    currentSpec.flapDetentsDeg.length,
    currentSpec.retractableGear,
    Boolean(currentSpec.speedBrakes),
    Boolean(currentSpec.speedBrakes?.hasArmedMode),
    currentSpec.engine.type === 'jet',
  );

  navMap = new NavMapPanel(meta, terrain, airports, airportGround, {
    onTeleportAir: (x, z) => {
      const groundH = terrain.sampleRawHeight(x, z);
      const targetY = Math.max(fdm.position.y, groundH + 650);
      let hdg = fdm.getTelemetry(terrain, controls.state).headingDeg;
      const nextWp = flightPlan.getActiveWaypoint();
      if (nextWp) {
        hdg = ((Math.atan2(nextWp.x - x, -(nextWp.z - z)) * RAD_TO_DEG) + 360) % 360;
      } else if (activeDestination) {
        hdg = ((Math.atan2(activeDestination.x - x, -(activeDestination.z - z)) * RAD_TO_DEG) + 360) % 360;
      }
      const cruiseKt = currentSpec.speedsKt.cruise * 0.92;
      fdm.reset(x, targetY, z, hdg, cruiseKt * KT_TO_MPS, 0, false);
      controls.resetForFlight(true, 0.72, 0);
      autopilot.disengage();
      if (flightPlan.waypoints.length === 0) {
        flightPlan.setOrigin('Pozice (vzduch)', x, z);
      }
      syncFlightPlanUi();
      navMap.clearTrail();
      resetAtcForCurrentPosition(x, z, true, hdg);
    },
    onSetStartThreshold: (airport, runway, end) => {
      placeOnRunwayThreshold(airport, runway, end);
    },
    onSetDestinationThreshold: (airport, runway, end) => {
      setDestinationFromThreshold(airport, runway, end);
    },
    onTuneIls: (airport, _runway, end) => {
      if (!end.ils) return;
      const station = ilsStations.find((s) => s.icao === airport.icao && s.runwayIdent === end.ident);
      if (station) {
        activeIls = station;
        apPanel?.sync();
      }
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
      flightPlan.setOrigin(`${airport.icao} Finále`, fx, fz);
      syncFlightPlanUi();
      navMap.clearTrail();
      resetAtcForCurrentPosition(fx, fz, true, end.headingDeg);
    },
    onAddWaypoint: (x, z, suggestedName, kind) => {
      flightPlan.addWaypoint(x, z, suggestedName, kind ?? 'waypoint');
      syncFlightPlanUi();
    },
    onSkipWaypoint: () => {
      if (flightPlan.skipActive()) {
        syncFlightPlanUi();
      }
    },
    onRemoveWaypoint: (id) => {
      if (flightPlan.removeWaypoint(id)) {
        const nextDest = flightPlan.getDestination();
        if (nextDest !== activeDestination) {
          activeDestination = nextDest;
          navMap.setDestination(activeDestination);
        }
        syncFlightPlanUi();
      }
    },
    onClearFlightPlan: () => {
      flightPlan.clear();
      activeDestination = null;
      filedCruiseAltFt = null;
      navMap.setDestination(null);
      navMap.setIfrSummary(null);
      navMap.setFiledPlanMeta(null);
      syncFlightPlanUi();
    },
    onGenerateAndFileIfr: () => {
      if (!activeDestination) return;
      const acX = fdm.position.x;
      const acZ = fdm.position.z;
      const originLabel = flightPlan.origin?.label ?? 'DEP';
      const tel = fdm.getTelemetry(terrain, controls.state);
      const plan = generateIfrFlightPlan(
        acX,
        acZ,
        originLabel,
        activeDestination,
        meta,
        currentSpec.serviceCeilingFt,
      );

      // Build unified magenta IFR route: Origin -> SID -> Enroute fixes -> [STAR] -> IAF -> Destination
      flightPlan.clear();
      flightPlan.setOrigin(originLabel, acX, acZ);

      const dest = activeDestination;
      const totalDistM = Math.hypot(dest.x - acX, dest.z - acZ);

      // 1. Departure point (SID) 4.5 NM straight ahead along departure heading
      let sidX = acX;
      let sidZ = acZ;
      if (totalDistM > 18 * 1852) {
        const depRad = tel.headingDeg * DEG_TO_RAD;
        const sidLenM = 4.5 * 1852;
        sidX = Math.round(acX + Math.sin(depRad) * sidLenM);
        sidZ = Math.round(acZ - Math.cos(depRad) * sidLenM);
        flightPlan.addWaypoint(sidX, sidZ, 'SID', 'waypoint');
      }

      // 2. Check for real-world terrain-safe approach corridor (e.g. Innsbruck Inn Valley RTT -> AB -> OEJ)
      const realApp = getRealApproachWaypoints(dest.icao, dest.runwayIdent, meta);
      const rwyRad = dest.headingDeg * DEG_TO_RAD;
      const rwyDirX = Math.sin(rwyRad);
      const rwyDirZ = -Math.cos(rwyRad);
      const iafDistM = 10 * 1852;
      const iafX = realApp && realApp.length > 0 ? realApp[0].x : Math.round(dest.x - rwyDirX * iafDistM);
      const iafZ = realApp && realApp.length > 0 ? realApp[0].z : Math.round(dest.z - rwyDirZ * iafDistM);

      // 3. Enroute real European fixes (keep clean spacing from SID & approach entry)
      let prevX = sidX;
      let prevZ = sidZ;
      for (const wp of plan.waypoints) {
        if (Math.hypot(wp.x - sidX, wp.z - sidZ) < 12000) continue;
        if (Math.hypot(wp.x - iafX, wp.z - iafZ) < 16000) continue;
        flightPlan.addWaypoint(wp.x, wp.z, wp.ident, 'waypoint');
        prevX = wp.x;
        prevZ = wp.z;
      }

      // 4. Arrival transition: use real terrain-safe corridor if available, otherwise generic STAR + IAF
      if (realApp && realApp.length > 0) {
        for (const fix of realApp) {
          flightPlan.addWaypoint(fix.x, fix.z, fix.ident, 'waypoint');
        }
      } else if (totalDistM > 14 * 1852) {
        const inDx = iafX - prevX;
        const inDz = iafZ - prevZ;
        const inLen = Math.hypot(inDx, inDz);
        if (inLen > 4000) {
          const dot = (inDx / inLen) * rwyDirX + (inDz / inLen) * rwyDirZ;
          if (dot < Math.cos(75 * DEG_TO_RAD)) {
            const rightX = -rwyDirZ;
            const rightZ = rwyDirX;
            const sideSign = (prevX - iafX) * rightX + (prevZ - iafZ) * rightZ >= 0 ? 1 : -1;
            const starBackM = 13.5 * 1852;
            const starAbeamM = 5.5 * 1852;
            const starX = Math.round(dest.x - rwyDirX * starBackM + rightX * sideSign * starAbeamM);
            const starZ = Math.round(dest.z - rwyDirZ * starBackM + rightZ * sideSign * starAbeamM);
            flightPlan.addWaypoint(starX, starZ, 'STAR', 'waypoint');
          }
        }
        flightPlan.addWaypoint(iafX, iafZ, 'IAF', 'waypoint');
      }

      // 5. Final Destination threshold
      flightPlan.setDestination(activeDestination);

      filedCruiseAltFt = plan.cruiseAltFt;
      const firTrail = plan.firs.map((f) => f.icao).join(' → ');
      navMap.setIfrSummary(`IFR podán · ${fmtAltOrFl(plan.cruiseAltFt)} · SQ ${plan.squawk} · ${firTrail}`);
      navMap.setFiledPlanMeta({
        depX: acX,
        depZ: acZ,
        depHdgDeg: tel.headingDeg,
        cruiseAltFt: plan.cruiseAltFt,
      });
      syncFlightPlanUi();

      const leg = flightPlan.getActiveLeg(acX, acZ);
      atc.fileFlightPlan(plan, acX, acZ, tel, weather.state.qnhHpa, leg);
      atcPanel?.sync();
    },
  });

  void exploredStore.loadAll().then((recs) => {
    if (recs.length > 0) navMap.addExploredTiles(recs);
  });
  void loadEuropeanNavaids(meta).then((navaids) => {
    if (navaids.length > 0) navMap.setNavaids(navaids);
  });
  void fetch('./data/prague/europe_outline.json')
    .then((r) => (r.ok ? (r.json() as Promise<EuropeOutlineData>) : null))
    .then((outline) => {
      if (outline) navMap.setEuropeOutline(outline);
    })
    .catch(() => {});

  topBarHandle = buildTopBar(topBarEl, AIRCRAFT_LIST, presets, airports, ilsStations, weather.state, {
    onAircraftChange: (id) => {
      const next = AIRCRAFT_LIST.find((a) => a.id === id);
      if (!next) return;
      currentSpec = next;
      fdm.setAircraft(next);
      autopilot.setAircraft(next);
      atc.setAircraft(next.id, next.speedsKt.cruise);
      landingLights.setAircraftScale(next.engine.type === 'jet');
      controls.setAircraftCapabilities(
        next.flapDetentsDeg.length,
        next.retractableGear,
        Boolean(next.speedBrakes),
        Boolean(next.speedBrakes?.hasArmedMode),
        next.engine.type === 'jet',
      );
      instruments.setAircraft(next);
      applyPreset(currentPreset);
      apPanel.setOpen(next.id === 'airbusA320' || next.id === 'airbusA220');
    },
    onPresetChange: (presetId) => {
      const p = presets.find((x) => x.id === presetId);
      if (p) applyPreset(p);
    },
    onSelectRunwayThreshold: (airport, runway, end) => {
      placeOnRunwayThreshold(airport, runway, end);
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
      if (patch.windSpeedKt !== undefined) weather.setWindSpeedKt(patch.windSpeedKt);
      if (patch.windFromDeg !== undefined) weather.setWindFromDeg(patch.windFromDeg);
      if (patch.timeHours !== undefined) weather.setTimeHours(patch.timeHours);
      if (patch.timeScale !== undefined) weather.state.timeScale = patch.timeScale;
      syncCameraFar();
      instruments.setQnh(weather.state.qnhHpa);
      topBarHandle.updateWeatherLabel(weather.state, dynamicBuildings.getStats());
    },
    onSeasonChange: (season) => {
      const pal = applyTerrainSeason(seasonUniforms, season);
      hemiLight.groundColor.set(pal.hemiGround);
    },
    onLoadLiveMetar: async () => {
      const metar = await fetchLiveMetar('LKPR');
      const pragueNow = getPragueTimeHours();
      const season = getPragueSeason();
      const pal = applyTerrainSeason(seasonUniforms, season);
      hemiLight.groundColor.set(pal.hemiGround);
      weather.applyLiveMetar(metar, pragueNow);
      syncCameraFar();
      instruments.setQnh(metar.qnhHpa);
      topBarHandle.updateWeatherLabel(weather.state, dynamicBuildings.getStats());
      return metar;
    },
    onBuildingModeChange: (mode) => {
      dynamicBuildings.setMode(mode);
      topBarHandle.updateWeatherLabel(weather.state, dynamicBuildings.getStats());
    },
    onMobileToggle: () => mobileCtrl.toggle(),
    onApPanelToggle: () => apPanel.toggleOpen(),
    onSimRateCycle: cycleSimRate,
    onPauseToggle: togglePause,
    onResetUiLayout: () => resetAllFloatingPanels(),
  });

  apPanel = new AutopilotPanel(autopilot, {
    getTelemetry: () => fdm.getTelemetry(terrain, controls.state),
    getThrottle: () => controls.state.throttle,
    getActiveIls: () => activeIls,
    getActiveNavLeg: () => flightPlan.getActiveLeg(fdm.position.x, fdm.position.z),
    onSkipWaypoint: () => {
      if (flightPlan.skipActive()) {
        syncFlightPlanUi();
      }
    },
    onStateChanged: syncApUi,
  });

  atcPanel = new AtcPanel(atc, {
    onConfirm: handleAtcConfirm,
    onRequestVectors: () => {
      const tel = fdm.getTelemetry(terrain, controls.state);
      const leg = flightPlan.getActiveLeg(fdm.position.x, fdm.position.z);
      atc.requestVectors(fdm.position.x, fdm.position.z, tel, activeDestination, leg);
      atcPanel.sync();
    },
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
  if (currentSpec.id === 'airbusA320' || currentSpec.id === 'airbusA220') {
    apPanel.setOpen(true);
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
        <button id="btn-crash-map" class="bar-btn">Navigační mapa</button>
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

  // PHASE 2: Lightweight nationwide overview for 2D VFR chart & Czech airspaces
  // (3D cities, roads, railways & night lights are 100% live-streamed via z=12/z=14 + airports + landmarks)
  void (async () => {
    try {
      const [overviewRes, airspacesRes] = await Promise.all([
        fetch('./data/prague/overview.json'),
        fetch('./data/prague/airspaces.json'),
      ]);
      const [overview, airspacesJson] = await Promise.all([
        overviewRes.json() as Promise<OverviewData>,
        airspacesRes.json() as Promise<{ airspaces: AirspaceData[] }>,
      ]);
      navMap.setOverviewData(overview);
      navMap.setAirspaces(airspacesJson.airspaces);
    } catch (err) {
      console.warn('Overview streaming warning:', err);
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
  const lookEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const lookQuat = new THREE.Quaternion();

  function frame(now: number): void {
    requestAnimationFrame(frame);
    const rawDt = Math.max(0.001, (now - lastTime) / 1000);
    const frameDt = Math.min(0.05, rawDt);
    lastTime = now;

    controls.updateLook(frameDt);

    const groundAtAc = terrain.sampleRawHeight(fdm.position.x, fdm.position.z);
    const aglM = Math.max(0, fdm.position.y - groundAtAc);
    const wind = weather.sampleWind(fdm.position.x, fdm.position.y, fdm.position.z, aglM);

    const simDt = paused ? 0 : frameDt * simRate;

    if (!paused) {
      controls.update(frameDt, fdm.onGround);
      accumulator += simDt;
      const stepDt = simRate >= 8 ? 1 / 60 : FIXED_DT;
      const maxSubSteps = simRate >= 8 ? 48 : 28;
      let subSteps = 0;
      while (accumulator >= stepDt && subSteps < maxSubSteps) {
        if (flightPlan.updatePosition(fdm.position.x, fdm.position.z)) {
          syncFlightPlanUi();
        }
        if (autopilot.state.engaged || autopilot.state.atEngaged) {
          const stepTel = fdm.getTelemetry(terrain, controls.state, wind);
          const activeNavLeg = flightPlan.getActiveLeg(fdm.position.x, fdm.position.z);
          autopilot.update(stepDt, fdm, stepTel, controls.state, activeIls, activeNavLeg);
          if (autopilot.state.engaged) {
            if (autopilot.state.lateralMode !== 'OFF') {
              controls.stickRoll = controls.state.roll;
            }
            controls.stickPitch = controls.state.pitch;
          }
        }
        fdm.step(stepDt, controls.state, terrain, wind);
        accumulator -= stepDt;
        subSteps++;
      }
      if (subSteps >= maxSubSteps) accumulator = 0;
    }

    // Trigger crash modal, audio thud & brief camera shake once on impact
    if (fdm.crashed && !crashShown && fdm.crashReport) {
      crashShown = true;
      crashShakeSec = 0.4;
      if (simRate !== 1) setSimRate(1);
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
    if (controls.lookYawRad !== 0 || controls.lookPitchRad !== 0) {
      lookEuler.set(controls.lookPitchRad, controls.lookYawRad, 0, 'YXZ');
      lookQuat.setFromEuler(lookEuler);
      camera.quaternion.multiply(lookQuat);
    }
    const lookOffRad = Math.hypot(controls.lookYawRad, controls.lookPitchRad);
    hud.setLookFade(1 - Math.max(0, Math.min(1, (lookOffRad - 0.1) / 0.28)));
    skyDome.position.copy(eyePos);

    weather.update(simDt, eyePos, fdm.velocity);
    celestialSky.update(
      eyePos,
      currentCameraFar * 0.9,
      weather.getSolarPosition(),
      weather.preset.cloudDarkness,
      weather.getSimTimeSec(),
    );
    const nightFactor = weather.getNightFactor();
    hud.setNightMode(nightFactor >= 0.35);
    airportsWorld.updatePapi(fdm.position);
    airportsWorld.setNightFactor(weather.getNightFactor());
    airportsWorld.updateWindsocks(fdm.position, wind.fromDeg, wind.speedKt, now * 0.001);
    landmarks.update(nightFactor, now * 0.001);
    dynamicBuildings.setNightFactor(nightFactor, now * 0.001);
    const effVisM = weather.getEffectiveVisibilityM();
    dynamicBuildings.update(rawDt, eyePos, aglM, effVisM, fdm.velocity.x, fdm.velocity.z);
    nightWorld.update(simDt, eyePos, nightFactor, weather.getFogDensity());
    landingLights.update(
      controls.state.landingLights,
      eyePos,
      fdm.orientation,
      aglM,
      nightFactor,
      weather.getFogDensity(),
      terrain,
    );
    roadStreamer.update(fdm.position.x, fdm.position.z, fdm.velocity.x, fdm.velocity.z);
    distantTerrain.update(fdm.position.x, fdm.position.z, fdm.velocity.x, fdm.velocity.z);

    const telemetry = fdm.getTelemetry(terrain, controls.state, wind);
    airTraffic.update(simDt, frameDt, fdm.position.x, fdm.position.y, fdm.position.z, camera);
    navMap.setLiveTraffic(airTraffic.getAircraftSnapshot());
    callouts.update(simDt, currentSpec, telemetry, controls.state, audio.enabled, paused, fdm.crashed);
    if (!paused) {
      const activeNavLeg = flightPlan.getActiveLeg(fdm.position.x, fdm.position.z);
      atc.update(
        simDt,
        fdm.position.x,
        fdm.position.z,
        telemetry,
        wind.fromDeg,
        wind.speedKt,
        weather.state.qnhHpa,
        activeDestination,
        activeNavLeg,
      );
    }
    if (atc.consumeNewAtcMessage()) {
      audio.playAtcChime();
      if (simRate > 1) {
        setSimRate(1);
      }
    }
    atcPanel.sync();
    const ilsReading = activeIls
      ? computeIlsReading(activeIls, fdm.position.x, fdm.position.y, fdm.position.z)
      : null;

    let destSummary: string | null = flightPlan.getHudSummary(fdm.position.x, fdm.position.z);
    if (!destSummary && activeDestination) {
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
      topBarHandle.updateWeatherLabel(weather.state, dynamicBuildings.getStats());
    }

    syncApUi();
    const activeLegForGlass = flightPlan.getActiveLeg(fdm.position.x, fdm.position.z);
    instruments.update(telemetry, controls.state, {
      acX: fdm.position.x,
      acZ: fdm.position.z,
      ilsReading,
      activeIls,
      activeLeg: activeLegForGlass,
      destination: activeDestination,
      flightPlan: flightPlan.getSnapshot(),
      cruiseAltFt: filedCruiseAltFt,
      windFromDeg: wind.fromDeg,
      windSpeedKt: wind.speedKt,
      fmaText: autopilot.state.fmaText,
      apEngaged: autopilot.state.engaged,
      apLateralMode: autopilot.state.lateralMode,
      hdgBugDeg: autopilot.state.hdgBugDeg,
      altBugFt: autopilot.state.altBugFt,
      spdBugKt: autopilot.state.spdBugKt,
      atEngaged: autopilot.state.atEngaged,
    });
    mobileCtrl.syncUi(
      telemetry.flapDeg,
      telemetry.gearPos,
      telemetry.speedBrakePos,
      telemetry.speedBrakeGroundActive,
    );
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
