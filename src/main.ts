import * as THREE from 'three';
import cessna150Json from './aircraft/cessna150.json';
import bonanzaA36Json from './aircraft/bonanzaA36.json';
import type { AircraftSpec } from './aircraft/types';
import { EngineAudio } from './audio/engineSound';
import { FlightControls } from './input/controls';
import { buildIlsStations, computeIlsReading } from './nav/ils';
import { DEG_TO_RAD, FT_TO_M, KT_TO_MPS } from './physics/atmosphere';
import { FlightDynamicsModel } from './physics/fdm';
import { TerrainQuery } from './physics/terrainQuery';
import { FlightHud } from './ui/hud';
import { InstrumentPanel } from './ui/instruments';
import { buildTopBar, type StartPreset } from './ui/menu';
import { buildAirportsWorld } from './world/airportMesh';
import { buildPragueWorld } from './world/terrainMesh';
import type { AirportData, IlsStation, LanduseData, RegionMetadata } from './world/types';

const AIRCRAFT_LIST: AircraftSpec[] = [
  cessna150Json as AircraftSpec,
  bonanzaA36Json as AircraftSpec,
];

async function loadPragueData(): Promise<{
  meta: RegionMetadata;
  elevBuffer: ArrayBuffer;
  airports: AirportData[];
  landuse: LanduseData;
}> {
  const [metaRes, elevRes, airportsRes, landuseRes] = await Promise.all([
    fetch('./data/prague/metadata.json'),
    fetch('./data/prague/elevation.bin'),
    fetch('./data/prague/airports.json'),
    fetch('./data/prague/landuse.json'),
  ]);
  const [meta, elevBuffer, airportsJson, landuse] = await Promise.all([
    metaRes.json() as Promise<RegionMetadata>,
    elevRes.arrayBuffer(),
    airportsRes.json() as Promise<{ airports: AirportData[] }>,
    landuseRes.json() as Promise<LanduseData>,
  ]);
  return { meta, elevBuffer, airports: airportsJson.airports, landuse };
}

function buildPresets(airports: AirportData[], ilsStations: IlsStation[]): StartPreset[] {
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
      label: 'LKPR RWY 24 — Práh dráhy (vzlet)',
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

  // 2. ILS 5 NM Final approach presets for all LKPR ILS runways
  for (const st of ilsStations) {
    if (st.icao !== 'LKPR') continue;
    const distM = 4.8 * 1852; // ~4.8 NM before touchdown on exact 3° glideslope
    const altM = st.elevationM + 15 + distM * Math.tan(st.glideslopeDeg * DEG_TO_RAD);
    presets.push({
      id: `final_${st.id}`,
      label: `${st.icao} RWY ${st.runwayIdent} — Finále ILS 5 NM`,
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

  // 3. Letňany & Točná VFR airfields
  for (const [icao, label] of [
    ['LKLT', 'LKLT Letňany — Práh dráhy'],
    ['LKTC', 'LKTC Točná — Práh dráhy'],
    ['LKVO', 'LKVO Vodochody — Práh dráhy'],
  ] as const) {
    const ap = airports.find((a) => a.icao === icao);
    if (ap && ap.runways[0]) {
      const r = ap.runways[0];
      const end = r.ends[0];
      const rad = end.headingDeg * DEG_TO_RAD;
      presets.push({
        id: `${icao}_thr`,
        label,
        x: end.x + Math.sin(rad) * 30,
        y: r.elevationM + 1.4,
        z: end.z - Math.cos(rad) * 30,
        headingDeg: end.headingDeg,
        speedKt: 0,
        pitchDeg: 0.5,
        airborne: false,
      });
    }
  }

  // 4. Scenic VFR over Prague center / Vltava facing LKPR
  presets.push({
    id: 'prague_vltava',
    label: 'Nad Prahou (Vltava 2800 ft)',
    x: 10800,
    y: 2800 * FT_TO_M,
    z: 2200,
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

  const { meta, elevBuffer, airports, landuse } = await loadPragueData();
  const terrain = new TerrainQuery(meta, elevBuffer, airports);
  const ilsStations = buildIlsStations(airports);
  const presets = buildPresets(airports, ilsStations);

  // Three.js renderer & atmospheric scene (zero textures!)
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  viewport.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const skyColor = new THREE.Color('#8ec5f0');
  const horizonColor = new THREE.Color('#cfe4f5');
  scene.background = horizonColor;
  scene.fog = new THREE.FogExp2(horizonColor.getHex(), 0.000048);

  // Clean sunlit lighting for crisp flat-shaded polygon depth
  const hemiLight = new THREE.HemisphereLight(skyColor, '#5a6b48', 0.85);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight('#fff6e3', 1.35);
  sunLight.position.set(14000, 19000, 12000);
  scene.add(sunLight);

  // Simple gradient sky dome
  const skyGeo = new THREE.SphereGeometry(48000, 24, 14);
  const skyPos = skyGeo.attributes.position;
  const skyColors = new Float32Array(skyPos.count * 3);
  const zenith = new THREE.Color('#2d72b8');
  const tmpCol = new THREE.Color();
  for (let i = 0; i < skyPos.count; i++) {
    const t = Math.max(0, Math.min(1, skyPos.getY(i) / 48000));
    tmpCol.copy(horizonColor).lerp(zenith, Math.pow(t, 0.55));
    skyColors[i * 3] = tmpCol.r;
    skyColors[i * 3 + 1] = tmpCol.g;
    skyColors[i * 3 + 2] = tmpCol.b;
  }
  skyGeo.setAttribute('color', new THREE.BufferAttribute(skyColors, 3));
  const skyDome = new THREE.Mesh(
    skyGeo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false }),
  );
  scene.add(skyDome);

  // Build Prague 3D polygon world + all 11 airports & PAPI lights
  scene.add(buildPragueWorld(terrain, landuse));
  const airportsWorld = buildAirportsWorld(airports);
  scene.add(airportsWorld.group);

  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 56000);

  let currentSpec = AIRCRAFT_LIST[0];
  let currentPreset = presets[0];
  let activeIls: IlsStation | null = ilsStations.find((s) => s.id === 'LKPR_24') ?? null;
  let paused = false;

  const fdm = new FlightDynamicsModel(currentSpec);
  const audio = new EngineAudio();
  const instruments = new InstrumentPanel(instrumentsEl, currentSpec);
  const hud = new FlightHud(hudSvg);

  let topBarHandle!: { setIlsValue: (id: string | null) => void; setPauseBanner: (p: boolean) => void };

  const applyPreset = (preset: StartPreset) => {
    currentPreset = preset;
    const speedKt = preset.airborne
      ? Math.max(currentSpec.speedsKt.approach * 1.1, Math.min(currentSpec.speedsKt.cruise, preset.speedKt))
      : 0;
    const startY = preset.airborne ? preset.y : terrain.sample(preset.x, preset.z).heightM + 1.38;
    fdm.reset(
      preset.x,
      startY,
      preset.z,
      preset.headingDeg,
      speedKt * KT_TO_MPS,
      preset.pitchDeg,
      !preset.airborne,
    );
    const initialThrottle = preset.airborne ? 0.5 : 0;
    const initialTrim = preset.airborne ? 0.08 : 0;
    controls.resetForFlight(preset.airborne, initialThrottle, initialTrim);

    if (preset.defaultIlsId) {
      activeIls = ilsStations.find((s) => s.id === preset.defaultIlsId) ?? activeIls;
      topBarHandle?.setIlsValue(activeIls?.id ?? null);
    }
  };

  const controls = new FlightControls(renderer.domElement, {
    onPauseToggle: () => {
      paused = !paused;
      topBarHandle.setPauseBanner(paused);
    },
    onReset: () => applyPreset(currentPreset),
    onPointerLockChange: (locked) => {
      pointerHintEl.classList.toggle('locked', locked);
    },
  });
  controls.setAircraftCapabilities(currentSpec.flapDetentsDeg.length, currentSpec.retractableGear);

  topBarHandle = buildTopBar(topBarEl, AIRCRAFT_LIST, presets, ilsStations, {
    onAircraftChange: (id) => {
      const next = AIRCRAFT_LIST.find((a) => a.id === id);
      if (!next) return;
      currentSpec = next;
      fdm.setAircraft(next);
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
    },
    onHudToggle: (visible) => hud.setVisible(visible),
    onAutoYawToggle: (enabled) => {
      controls.state.autoYaw = enabled;
    },
    onAudioToggle: () => audio.toggle(),
    onReset: () => applyPreset(currentPreset),
  });

  applyPreset(currentPreset);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Fixed-timestep physics loop (120 Hz) + smooth render
  const FIXED_DT = 1 / 120;
  let accumulator = 0;
  let lastTime = performance.now();
  const eyePos = new THREE.Vector3();

  function frame(now: number): void {
    requestAnimationFrame(frame);
    const frameDt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (!paused) {
      controls.update(frameDt);
      accumulator += frameDt;
      while (accumulator >= FIXED_DT) {
        fdm.step(FIXED_DT, controls.state, terrain);
        accumulator -= FIXED_DT;
      }
    }

    // Update 1st-person camera from pilot eye position & orientation
    fdm.getEyeWorldPosition(eyePos);
    camera.position.copy(eyePos);
    camera.quaternion.copy(fdm.orientation);
    skyDome.position.copy(eyePos);

    // Update dynamic PAPI lights, telemetry, instruments, ILS HUD, and audio
    airportsWorld.updatePapi(fdm.position);
    const telemetry = fdm.getTelemetry(terrain, controls.state);
    const ilsReading = activeIls
      ? computeIlsReading(activeIls, fdm.position.x, fdm.position.y, fdm.position.z)
      : null;

    instruments.update(telemetry, controls.state);
    hud.update(telemetry, controls.stickRoll, controls.stickPitch, controls.pointerLocked, ilsReading);
    audio.update(telemetry.rpm, controls.state.engineOn, telemetry.iasKt, telemetry.stallWarning);

    renderer.render(scene, camera);
  }

  requestAnimationFrame(frame);
}

bootstrap().catch((err) => {
  console.error('Failed to start simulator:', err);
  document.body.innerHTML = `<pre style="color:#f87171;padding:20px;">Chyba načítání simulátoru:\n${String(err)}</pre>`;
});
