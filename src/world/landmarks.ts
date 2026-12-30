import * as THREE from 'three';
import type { TerrainQuery } from '../physics/terrainQuery';

export interface CzechLandmarksHandle {
  group: THREE.Group;
  update: (nightFactor: number, timeSec: number) => void;
  resnapElevations: () => void;
}

interface TowerSpec {
  name: string;
  lat: number;
  lon: number;
  heightM: number;
  kind: 'zizkov' | 'jested' | 'praded' | 'petrin' | 'mast' | 'concrete';
  doubleMastOffsetM?: number;
}

interface PowerPlantSpec {
  name: string;
  lat: number;
  lon: number;
  towers: number;
  towerHeightM: number;
  towerRadiusM: number;
  chimneyHeightM?: number;
  headingDeg?: number;
}

interface CastleDamSpec {
  name: string;
  lat: number;
  lon: number;
  kind: 'prague_castle' | 'castle' | 'trosky' | 'rip' | 'dam' | 'bridge' | 'airport_hub';
  yawDeg?: number;
  lengthM?: number;
  heightM?: number;
}

const TOWERS: TowerSpec[] = [
  { name: 'Žižkov', lat: 50.0809, lon: 14.4511, heightM: 216, kind: 'zizkov' },
  { name: 'Petřín', lat: 50.0835, lon: 14.3951, heightM: 63, kind: 'petrin' },
  { name: 'Ještěd', lat: 50.7327, lon: 14.9845, heightM: 94, kind: 'jested' },
  { name: 'Praděd', lat: 50.0830, lon: 17.2310, heightM: 146, kind: 'praded' },
  { name: 'Cukrák', lat: 49.9364, lon: 14.3559, heightM: 194, kind: 'concrete' },
  { name: 'Kojál', lat: 49.3703, lon: 16.8161, heightM: 340, kind: 'mast' },
  { name: 'Krašov', lat: 49.9942, lon: 13.0794, heightM: 347, kind: 'mast' },
  { name: 'Liblice B', lat: 50.0628, lon: 14.8868, heightM: 355, kind: 'mast', doubleMastOffsetM: 120 },
  { name: 'Buková hora', lat: 50.6716, lon: 14.2283, heightM: 223, kind: 'concrete' },
  { name: 'Kleť', lat: 48.8650, lon: 14.2842, heightM: 175, kind: 'mast' },
  { name: 'Hošťálkovice', lat: 49.8650, lon: 18.2108, heightM: 186, kind: 'concrete' },
  { name: 'Hády Brno', lat: 49.2225, lon: 16.6744, heightM: 88, kind: 'concrete' },
  { name: 'Klínovec', lat: 50.3964, lon: 12.9678, heightM: 80, kind: 'concrete' },
  { name: 'Lysá hora', lat: 49.5461, lon: 18.4475, heightM: 78, kind: 'concrete' },
  { name: 'Javořice', lat: 49.2211, lon: 15.3394, heightM: 166, kind: 'mast' },
  { name: 'Mezivrata', lat: 49.6022, lon: 14.6711, heightM: 100, kind: 'concrete' },
  { name: 'Krásné', lat: 49.8242, lon: 15.7364, heightM: 182, kind: 'mast' },
  { name: 'Svatobor', lat: 49.2356, lon: 13.4892, heightM: 85, kind: 'concrete' },
];

const POWER_PLANTS: PowerPlantSpec[] = [
  { name: 'JE Temelín', lat: 49.1800, lon: 14.3761, towers: 4, towerHeightM: 155, towerRadiusM: 64, headingDeg: 25 },
  { name: 'JE Dukovany', lat: 49.0850, lon: 16.1489, towers: 8, towerHeightM: 125, towerRadiusM: 48, headingDeg: 95 },
  { name: 'EL Mělník', lat: 50.4150, lon: 14.4167, towers: 4, towerHeightM: 105, towerRadiusM: 38, chimneyHeightM: 270, headingDeg: 40 },
  { name: 'EL Prunéřov', lat: 50.4153, lon: 13.2556, towers: 4, towerHeightM: 110, towerRadiusM: 40, chimneyHeightM: 300, headingDeg: 60 },
  { name: 'EL Počerady', lat: 50.4278, lon: 13.6797, towers: 6, towerHeightM: 100, towerRadiusM: 38, chimneyHeightM: 200, headingDeg: 15 },
  { name: 'EL Chvaletice', lat: 50.0289, lon: 15.4533, towers: 4, towerHeightM: 105, towerRadiusM: 39, chimneyHeightM: 305, headingDeg: 85 },
  { name: 'EL Tušimice', lat: 50.3822, lon: 13.3372, towers: 4, towerHeightM: 105, towerRadiusM: 38, chimneyHeightM: 195, headingDeg: 20 },
  { name: 'EL Ledvice', lat: 50.5764, lon: 13.7825, towers: 2, towerHeightM: 115, towerRadiusM: 42, chimneyHeightM: 200, headingDeg: 110 },
  { name: 'EL Dětmarovice', lat: 49.9036, lon: 18.4694, towers: 2, towerHeightM: 105, towerRadiusM: 40, chimneyHeightM: 269, headingDeg: 0 },
  { name: 'EL Opatovice', lat: 50.1258, lon: 15.7928, towers: 3, towerHeightM: 92, towerRadiusM: 34, chimneyHeightM: 163, headingDeg: 30 },
];

const LANDMARKS: CastleDamSpec[] = [
  { name: 'Pražský hrad', lat: 50.0909, lon: 14.4005, kind: 'prague_castle', yawDeg: 74 },
  { name: 'Karlštejn', lat: 49.9395, lon: 14.1880, kind: 'castle', yawDeg: 20 },
  { name: 'Bezděz', lat: 50.5390, lon: 14.7201, kind: 'castle', yawDeg: 45 },
  { name: 'Trosky', lat: 50.5163, lon: 15.2309, kind: 'trosky', yawDeg: 82 },
  { name: 'Říp', lat: 50.3864, lon: 14.2894, kind: 'rip' },
  { name: 'Hráz Orlík', lat: 49.6078, lon: 14.1818, kind: 'dam', yawDeg: 78, lengthM: 450, heightM: 88 },
  { name: 'Hráz Slapy', lat: 49.8253, lon: 14.4342, kind: 'dam', yawDeg: 112, lengthM: 260, heightM: 64 },
  { name: 'Hráz Lipno', lat: 48.6344, lon: 14.2369, kind: 'dam', yawDeg: 42, lengthM: 296, heightM: 32 },
  { name: 'Hráz Dalešice', lat: 49.1242, lon: 16.1250, kind: 'dam', yawDeg: 58, lengthM: 300, heightM: 95 },
  { name: 'Žďákovský most', lat: 49.5044, lon: 14.1836, kind: 'bridge', yawDeg: 88, lengthM: 540, heightM: 55 },
  { name: 'LKPR Hub', lat: 50.1066, lon: 14.2672, kind: 'airport_hub', yawDeg: 62, lengthM: 260 },
  { name: 'LKTB Hub', lat: 49.1528, lon: 16.6939, kind: 'airport_hub', yawDeg: 95, lengthM: 140 },
  { name: 'LKMT Hub', lat: 49.6989, lon: 18.1180, kind: 'airport_hub', yawDeg: 42, lengthM: 140 },
  { name: 'LKPD Hub', lat: 50.0170, lon: 15.7405, kind: 'airport_hub', yawDeg: 92, lengthM: 110 },
  { name: 'LKKV Hub', lat: 50.2055, lon: 12.9122, kind: 'airport_hub', yawDeg: 114, lengthM: 100 },
  { name: 'LKCS Hub', lat: 48.9478, lon: 14.4310, kind: 'airport_hub', yawDeg: 90, lengthM: 110 },
];

function createCoolingTowerGeo(): THREE.LatheGeometry {
  // Iconic hyperbolic cooling tower profile normalized to height=1, base radius=1
  const pts: THREE.Vector2[] = [];
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const r = 0.62 + 0.38 * Math.pow((t - 0.72) / 0.72, 2);
    pts.push(new THREE.Vector2(r, t));
  }
  return new THREE.LatheGeometry(pts, 14);
}

/**
 * Pre-generated catalog of iconic long-range Czech VFR landmarks (visible from 30–60 km):
 * TV transmitters, nuclear & coal power plants with hyperbolic cooling towers,
 * historic castles, major dams, airport hubs, and blinking red night obstruction lights.
 */
export function buildCzechLandmarks(terrain: TerrainQuery): CzechLandmarksHandle {
  const group = new THREE.Group();
  const originLat = terrain.meta.originLat;
  const originLon = terrain.meta.originLon;
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos((originLat * Math.PI) / 180);
  const toXZ = (lat: number, lon: number): [number, number] => [
    (lon - originLon) * mPerLon,
    -(lat - originLat) * mPerLat,
  ];

  const matWhite = new THREE.MeshLambertMaterial({ color: '#e2e6ec', flatShading: true });
  const matConcrete = new THREE.MeshLambertMaterial({ color: '#c8cdd4', flatShading: true });
  const matRed = new THREE.MeshLambertMaterial({ color: '#d44835', flatShading: true });
  const matStone = new THREE.MeshLambertMaterial({ color: '#c4b49a', flatShading: true });
  const matRoof = new THREE.MeshLambertMaterial({ color: '#9c4a38', flatShading: true });
  const matSteel = new THREE.MeshLambertMaterial({ color: '#6b7785', flatShading: true });
  const matGlass = new THREE.MeshLambertMaterial({ color: '#6b95b8', flatShading: true });

  const coolingGeo = createCoolingTowerGeo();
  const beaconCoords: number[] = [];

  const hubGlowGeo = new THREE.PlaneGeometry(1, 1);
  hubGlowGeo.rotateX(-Math.PI / 2);
  const hubGlowTex = (() => {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d')!;
    const img = g.createImageData(size, size);
    const half = size * 0.5;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const r = Math.hypot((x + 0.5 - half) / half, (y + 0.5 - half) / half);
        const idx = (y * size + x) * 4;
        if (r >= 1) {
          img.data[idx + 3] = 0;
          continue;
        }
        const a = Math.exp(-r * r * 4.4) * Math.pow(1 - r, 1.4);
        img.data[idx] = 255;
        img.data[idx + 1] = 242;
        img.data[idx + 2] = 208;
        img.data[idx + 3] = Math.round(a * 255);
      }
    }
    g.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.needsUpdate = true;
    return t;
  })();
  const hubGlowMat = new THREE.MeshBasicMaterial({
    map: hubGlowTex,
    color: '#fff4d6',
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -7,
  });
  const hubGlowMeshes: THREE.Mesh[] = [];

  interface LandmarkAnchor {
    node: THREE.Group;
    x: number;
    z: number;
    yBias: number;
    beacons: { idx: number; localY: number }[];
  }
  const anchors: LandmarkAnchor[] = [];

  const makeAnchor = (x: number, z: number, yBias: number, yaw = 0): LandmarkAnchor => {
    const node = new THREE.Group();
    node.position.set(x, terrain.sampleRawHeight(x, z) + yBias, z);
    node.rotation.y = yaw;
    group.add(node);
    const a: LandmarkAnchor = { node, x, z, yBias, beacons: [] };
    anchors.push(a);
    return a;
  };

  const addBeacon = (anchor: LandmarkAnchor, wx: number, localY: number, wz: number) => {
    const idx = beaconCoords.length / 3;
    beaconCoords.push(wx, anchor.node.position.y + localY, wz);
    anchor.beacons.push({ idx, localY });
  };

  const addRedWhiteMast = (
    anchor: LandmarkAnchor,
    lx: number,
    lz: number,
    wx: number,
    wz: number,
    heightM: number,
    baseR: number,
    topR: number,
  ) => {
    const segs = 5;
    const segH = heightM / segs;
    for (let s = 0; s < segs; s++) {
      const t0 = s / segs;
      const t1 = (s + 1) / segs;
      const r0 = baseR + (topR - baseR) * t0;
      const r1 = baseR + (topR - baseR) * t1;
      const m = new THREE.Mesh(
        new THREE.CylinderGeometry(r1, r0, segH, 6),
        s % 2 === 0 ? matRed : matWhite,
      );
      m.position.set(lx, (s + 0.5) * segH, lz);
      anchor.node.add(m);
    }
    addBeacon(anchor, wx, heightM + 3, wz);
    if (heightM > 180) {
      addBeacon(anchor, wx, heightM * 0.62, wz);
    }
  };

  // 1. TV Transmitters & Lookout Towers
  for (const t of TOWERS) {
    const [x, z] = toXZ(t.lat, t.lon);
    const anchor = makeAnchor(x, z, -4);
    if (t.kind === 'zizkov') {
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(5, 8, t.heightM, 6), matWhite);
      shaft.position.set(0, t.heightM * 0.5, 0);
      const pod1 = new THREE.Mesh(new THREE.BoxGeometry(28, 12, 28), matRed);
      pod1.position.set(0, 72, 0);
      const pod2 = new THREE.Mesh(new THREE.BoxGeometry(24, 11, 24), matRed);
      pod2.position.set(0, 104, 0);
      anchor.node.add(shaft, pod1, pod2);
      addBeacon(anchor, x, t.heightM + 3, z);
    } else if (t.kind === 'jested') {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(18, t.heightM, 12), matWhite);
      cone.position.set(0, t.heightM * 0.5, 0);
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(13, 15, 10, 12), matGlass);
      ring.position.set(0, 26, 0);
      anchor.node.add(cone, ring);
      addBeacon(anchor, x, t.heightM + 2, z);
    } else if (t.kind === 'praded') {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(6, 12, 55, 8), matConcrete);
      base.position.set(0, 27.5, 0);
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(16, 14, 10, 10), matGlass);
      disc.position.set(0, 58, 0);
      const spire = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 4.5, t.heightM - 55, 6), matRed);
      spire.position.set(0, 55 + (t.heightM - 55) * 0.5, 0);
      anchor.node.add(base, disc, spire);
      addBeacon(anchor, x, t.heightM + 3, z);
    } else if (t.kind === 'petrin') {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(9, t.heightM, 4), matSteel);
      cone.position.set(0, t.heightM * 0.5, 0);
      anchor.node.add(cone);
      addBeacon(anchor, x, t.heightM + 2, z);
    } else if (t.kind === 'concrete') {
      const bodyH = t.heightM * 0.62;
      const body = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 8, bodyH, 8), matConcrete);
      body.position.set(0, bodyH * 0.5, 0);
      const cab = new THREE.Mesh(new THREE.CylinderGeometry(10, 9, 9, 8), matWhite);
      cab.position.set(0, bodyH * 0.72, 0);
      const antH = t.heightM - bodyH;
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 3.2, antH, 6), matRed);
      ant.position.set(0, bodyH + antH * 0.5, 0);
      anchor.node.add(body, cab, ant);
      addBeacon(anchor, x, t.heightM + 3, z);
    } else {
      addRedWhiteMast(anchor, 0, 0, x, z, t.heightM, 5.5, 1.8);
      if (t.doubleMastOffsetM) {
        addRedWhiteMast(anchor, t.doubleMastOffsetM, 0, x + t.doubleMastOffsetM, z, t.heightM, 5.5, 1.8);
      }
    }
  }

  // 2. Nuclear & Coal Power Plants (hyperbolic cooling towers + high chimneys)
  for (const pp of POWER_PLANTS) {
    const [cx, cz] = toXZ(pp.lat, pp.lon);
    const anchor = makeAnchor(cx, cz, -6);
    const rad = ((pp.headingDeg ?? 0) * Math.PI) / 180;
    const ux = Math.sin(rad);
    const uz = -Math.cos(rad);
    const rx = -uz;
    const rz = ux;

    const cols = pp.towers >= 6 ? 4 : pp.towers >= 4 ? 2 : pp.towers;
    const rows = Math.ceil(pp.towers / cols);
    const spacing = pp.towerRadiusM * 2.55;

    let placed = 0;
    for (let r = 0; r < rows && placed < pp.towers; r++) {
      for (let c = 0; c < cols && placed < pp.towers; c++) {
        const ox = (c - (cols - 1) * 0.5) * spacing;
        const oz = (r - (rows - 1) * 0.5) * spacing;
        const lx = ux * ox + rx * oz;
        const lz = uz * ox + rz * oz;
        const tower = new THREE.Mesh(coolingGeo, matWhite);
        tower.position.set(lx, 0, lz);
        tower.scale.set(pp.towerRadiusM, pp.towerHeightM, pp.towerRadiusM);
        anchor.node.add(tower);
        addBeacon(anchor, cx + lx, pp.towerHeightM + 3, cz + lz);
        placed++;
      }
    }

    const hallLx = rx * (spacing * 0.85 + 70);
    const hallLz = rz * (spacing * 0.85 + 70);
    const hall = new THREE.Mesh(new THREE.BoxGeometry(110, 42, 65), matConcrete);
    hall.position.set(hallLx, 21, hallLz);
    hall.rotation.y = -rad;
    anchor.node.add(hall);

    if (pp.chimneyHeightM) {
      const chLx = hallLx + ux * 75;
      const chLz = hallLz + uz * 75;
      addRedWhiteMast(anchor, chLx, chLz, cx + chLx, cz + chLz, pp.chimneyHeightM, 12, 4.8);
    }
  }

  // 3. Castles, Dams, Bridges & Major Airport Hubs
  for (const lm of LANDMARKS) {
    const [x, z] = toXZ(lm.lat, lm.lon);
    const yaw = -((lm.yawDeg ?? 0) * Math.PI) / 180;
    const anchor = makeAnchor(x, z, lm.kind === 'airport_hub' ? 0 : -4, yaw);

    if (lm.kind === 'prague_castle') {
      const palace = new THREE.Mesh(new THREE.BoxGeometry(340, 24, 95), matStone);
      palace.position.set(0, 12, 0);
      const nave = new THREE.Mesh(new THREE.BoxGeometry(115, 42, 44), matConcrete);
      nave.position.set(18, 28, 0);
      const mainSpire = new THREE.Mesh(new THREE.ConeGeometry(10, 96, 4), matSteel);
      mainSpire.position.set(35, 58, 12);
      const twin1 = new THREE.Mesh(new THREE.ConeGeometry(7, 82, 4), matSteel);
      twin1.position.set(-28, 52, -13);
      const twin2 = new THREE.Mesh(new THREE.ConeGeometry(7, 82, 4), matSteel);
      twin2.position.set(-28, 52, 13);
      anchor.node.add(palace, nave, mainSpire, twin1, twin2);
    } else if (lm.kind === 'castle') {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(75, 22, 50), matStone);
      wall.position.set(0, 11, 0);
      const keep = new THREE.Mesh(new THREE.BoxGeometry(22, 44, 22), matStone);
      keep.position.set(-14, 22, 0);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(17, 16, 4), matRoof);
      roof.position.set(-14, 52, 0);
      roof.rotation.y = Math.PI * 0.25;
      anchor.node.add(wall, keep, roof);
    } else if (lm.kind === 'trosky') {
      const baba = new THREE.Mesh(new THREE.CylinderGeometry(8, 18, 48, 7), matStone);
      baba.position.set(-48, 24, 0);
      const panna = new THREE.Mesh(new THREE.CylinderGeometry(7, 16, 58, 7), matStone);
      panna.position.set(48, 29, 0);
      anchor.node.add(baba, panna);
    } else if (lm.kind === 'rip') {
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 14, 10), matWhite);
      drum.position.set(0, 7, 0);
      const cap = new THREE.Mesh(new THREE.ConeGeometry(12, 10, 10), matRoof);
      cap.position.set(0, 19, 0);
      anchor.node.add(drum, cap);
    } else if (lm.kind === 'dam') {
      const len = lm.lengthM ?? 300;
      const h = lm.heightM ?? 60;
      const wall = new THREE.Mesh(new THREE.BoxGeometry(len, h, 24), matConcrete);
      wall.position.set(0, h * 0.35, 0);
      anchor.node.add(wall);
    } else if (lm.kind === 'bridge') {
      const len = lm.lengthM ?? 500;
      const h = lm.heightM ?? 50;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(len, 6, 16), matSteel);
      deck.position.set(0, h, 0);
      const p1 = new THREE.Mesh(new THREE.BoxGeometry(10, h, 14), matConcrete);
      p1.position.set(-len * 0.28, h * 0.5, 0);
      const p2 = new THREE.Mesh(new THREE.BoxGeometry(10, h, 14), matConcrete);
      p2.position.set(len * 0.28, h * 0.5, 0);
      anchor.node.add(deck, p1, p2);
    } else if (lm.kind === 'airport_hub') {
      const twr = new THREE.Mesh(new THREE.CylinderGeometry(5, 6.5, 46, 8), matWhite);
      twr.position.set(0, 23, 0);
      const cab = new THREE.Mesh(new THREE.CylinderGeometry(9.5, 7.5, 7, 8), matRed);
      cab.position.set(0, 46, 0);
      const termLen = lm.lengthM ?? 140;
      const term = new THREE.Mesh(new THREE.BoxGeometry(termLen, 16, 46), matGlass);
      term.position.set(termLen * 0.55 + 22, 8, 12);
      anchor.node.add(twr, cab, term);
      addBeacon(anchor, x, 52, z);

      // Soft warm ground floodlight pools around terminal & tower base at night
      const g1 = new THREE.Mesh(hubGlowGeo, hubGlowMat);
      g1.position.set(0, 0.75, 0);
      g1.scale.set(95, 1, 95);
      const g2 = new THREE.Mesh(hubGlowGeo, hubGlowMat);
      g2.position.set(termLen * 0.55 + 22, 0.75, 12);
      g2.scale.set(termLen * 1.9 + 55, 1, 130);
      anchor.node.add(g1, g2);
      hubGlowMeshes.push(g1, g2);
    }
  }

  // 4. Red aviation obstruction beacons on all tall masts, towers & chimneys (distance-attenuated, 1 draw call!)
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const beaconGeo = new THREE.BufferGeometry();
  const beaconPosAttr = new THREE.Float32BufferAttribute(beaconCoords, 3);
  beaconGeo.setAttribute('position', beaconPosAttr);
  const beaconMat = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      uniform float uPixelRatio;
      uniform float uNightFactor;
      uniform float uMaxRange;
      varying float vDistFade;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        float dist = max(1.0, -mvPos.z);
        gl_Position = projectionMatrix * mvPos;
        float dNorm = clamp(dist / uMaxRange, 0.0, 1.0);
        float basePx = (2400.0 * uPixelRatio) / dist;
        float maxPx = (11.0 + uNightFactor * 5.0) * uPixelRatio;
        float minPx = (2.4 + uNightFactor * 1.2) * uPixelRatio;
        gl_PointSize = clamp(basePx, minPx, maxPx) * (1.0 - 0.35 * dNorm);
        vDistFade = pow(1.0 - dNorm, 1.85);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying float vDistFade;
      void main() {
        vec2 p = gl_PointCoord - vec2(0.5);
        float r2 = dot(p, p);
        if (r2 > 0.25) discard;
        float r = sqrt(r2) * 2.0;
        float core = exp(-r * r * 22.0);
        float scatter = exp(-r * r * 3.8) * 0.28 * pow(max(0.0, 1.0 - r), 1.8);
        float a = (core * 0.94 + scatter) * uOpacity * vDistFade;
        if (a <= 0.004) discard;
        vec3 col = mix(vec3(1.0, 0.16, 0.10), vec3(1.0, 0.85, 0.78), core * 0.42);
        gl_FragColor = vec4(col * a, a);
      }
    `,
    uniforms: {
      uPixelRatio: { value: dpr },
      uNightFactor: { value: 0.0 },
      uMaxRange: { value: 24000.0 },
      uOpacity: { value: 0.45 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const beacons = new THREE.Points(beaconGeo, beaconMat);
  beacons.frustumCulled = false;
  beacons.visible = true;
  group.add(beacons);

  return {
    group,
    update(nightFactor: number, timeSec: number) {
      const pulse = 0.74 + 0.26 * Math.sin(timeSec * 3.6);
      const nf = Math.max(0, Math.min(1, nightFactor));
      beaconMat.uniforms.uNightFactor.value = nf;
      beaconMat.uniforms.uOpacity.value = (0.36 + nf * 0.64) * pulse;

      const showGlow = nf > 0.06;
      const gAlpha = Math.min(1, (nf - 0.06) / 0.35);
      hubGlowMat.opacity = 0.26 * gAlpha;
      for (let i = 0; i < hubGlowMeshes.length; i++) {
        hubGlowMeshes[i].visible = showGlow;
      }
    },
    resnapElevations() {
      let changed = false;
      for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i];
        const newY = terrain.sampleRawHeight(a.x, a.z) + a.yBias;
        if (Math.abs(newY - a.node.position.y) > 0.2) {
          a.node.position.y = newY;
          for (let k = 0; k < a.beacons.length; k++) {
            const b = a.beacons[k];
            beaconPosAttr.setY(b.idx, newY + b.localY);
          }
          changed = true;
        }
      }
      if (changed) beaconPosAttr.needsUpdate = true;
    },
  };
}
