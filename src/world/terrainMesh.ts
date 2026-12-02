import * as THREE from 'three';
import earcut from 'earcut';
import type { LanduseData } from './types';
import type { TerrainQuery } from '../physics/terrainQuery';

function makeFlatColoredTerrain(terrain: TerrainQuery): THREE.Mesh {
  const { halfSizeM, gridSize, stepM } = terrain.meta;
  const vertCount = gridSize * gridSize;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);

  const cValley = new THREE.Color('#6f9452');
  const cField = new THREE.Color('#869f5c');
  const cUpland = new THREE.Color('#6a814b');
  const cMountain = new THREE.Color('#5c6f4a');
  const cSlope = new THREE.Color('#7a7865');
  const tmpColor = new THREE.Color();

  for (let iz = 0; iz < gridSize; iz++) {
    const z = -halfSizeM + iz * stepM;
    for (let ix = 0; ix < gridSize; ix++) {
      const x = -halfSizeM + ix * stepM;
      const idx = iz * gridSize + ix;
      const h = terrain.heights[idx];

      positions[idx * 3] = x;
      positions[idx * 3 + 1] = h;
      positions[idx * 3 + 2] = z;

      const hL = terrain.heights[iz * gridSize + Math.max(0, ix - 1)];
      const hR = terrain.heights[iz * gridSize + Math.min(gridSize - 1, ix + 1)];
      const hU = terrain.heights[Math.max(0, iz - 1) * gridSize + ix];
      const hD = terrain.heights[Math.min(gridSize - 1, iz + 1) * gridSize + ix];
      const slope = Math.hypot((hR - hL) / (2 * stepM), (hD - hU) / (2 * stepM));

      const elevT = Math.max(0, Math.min(1, (h - 160) / 900));
      if (elevT < 0.25) {
        tmpColor.copy(cValley).lerp(cField, elevT / 0.25);
      } else if (elevT < 0.65) {
        tmpColor.copy(cField).lerp(cUpland, (elevT - 0.25) / 0.4);
      } else {
        tmpColor.copy(cUpland).lerp(cMountain, (elevT - 0.65) / 0.35);
      }
      if (slope > 0.09) {
        tmpColor.lerp(cSlope, Math.min(0.65, (slope - 0.09) * 2.8));
      }
      const hash = Math.sin(ix * 12.9898 + iz * 78.233) * 43758.5453;
      const jitter = (hash - Math.floor(hash) - 0.5) * 0.032;

      colors[idx * 3] = Math.max(0, Math.min(1, tmpColor.r + jitter));
      colors[idx * 3 + 1] = Math.max(0, Math.min(1, tmpColor.g + jitter));
      colors[idx * 3 + 2] = Math.max(0, Math.min(1, tmpColor.b + jitter * 0.8));
    }
  }

  const indices = new Uint32Array((gridSize - 1) * (gridSize - 1) * 6);
  let ptr = 0;
  for (let iz = 0; iz < gridSize - 1; iz++) {
    for (let ix = 0; ix < gridSize - 1; ix++) {
      const a = iz * gridSize + ix;
      const b = a + 1;
      const c = (iz + 1) * gridSize + ix;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeVertexNormals();

  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });

  return new THREE.Mesh(geom, mat);
}

/** Triangulate flat [x0,z0,x1,z1,...] polygons via earcut and drape onto terrain height */
function buildPolygonLayer(
  polygons: number[][],
  terrain: TerrainQuery,
  colorHex: string,
  yOffsetM: number,
  polygonOffsetFactor: number,
  shininess = 0,
): THREE.Mesh | null {
  const positions: number[] = [];

  for (const flat of polygons) {
    if (flat.length < 6) continue;
    const tris = earcut(flat);
    for (let i = 0; i < tris.length; i += 3) {
      const i0 = tris[i] * 2;
      const i1 = tris[i + 1] * 2;
      const i2 = tris[i + 2] * 2;

      const x0 = flat[i0], z0 = flat[i0 + 1];
      const x1 = flat[i1], z1 = flat[i1 + 1];
      const x2 = flat[i2], z2 = flat[i2 + 1];

      const y0 = terrain.sampleRawHeight(x0, z0) + yOffsetM;
      const y1 = terrain.sampleRawHeight(x1, z1) + yOffsetM;
      const y2 = terrain.sampleRawHeight(x2, z2) + yOffsetM;

      const crossY = (x1 - x0) * (z2 - z0) - (z1 - z0) * (x2 - x0);
      if (crossY < 0) {
        positions.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
      } else {
        positions.push(x0, y0, z0, x2, y2, z2, x1, y1, z1);
      }
    }
  }

  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();

  const mat =
    shininess > 0
      ? new THREE.MeshPhongMaterial({
          color: colorHex,
          flatShading: true,
          shininess,
          specular: new THREE.Color('#6a98b8'),
          polygonOffset: true,
          polygonOffsetFactor,
          polygonOffsetUnits: polygonOffsetFactor,
        })
      : new THREE.MeshLambertMaterial({
          color: colorHex,
          flatShading: true,
          polygonOffset: true,
          polygonOffsetFactor,
          polygonOffsetUnits: polygonOffsetFactor,
        });

  return new THREE.Mesh(geom, mat);
}

/** Build crisp multi-tier flat ribbon polygons for motorways, trunks, primary & secondary roads */
function buildRoadsLayer(roads: LanduseData['roads'], terrain: TerrainQuery): THREE.Group {
  const group = new THREE.Group();
  const tiers: {
    key: 'm' | 't' | 'p' | 's';
    halfW: number;
    yOff: number;
    color: string;
    offset: number;
  }[] = [
    { key: 's', halfW: 5.5, yOff: 0.65, color: '#7c818a', offset: -4 },
    { key: 'p', halfW: 8.0, yOff: 0.72, color: '#6b7078', offset: -4 },
    { key: 't', halfW: 11.5, yOff: 0.78, color: '#585e68', offset: -5 },
    { key: 'm', halfW: 15.0, yOff: 0.85, color: '#474d56', offset: -5 },
  ];

  const buckets: Record<'m' | 't' | 'p' | 's', number[]> = { m: [], t: [], p: [], s: [] };

  for (const road of roads) {
    const pts = road.p;
    if (pts.length < 4) continue;
    const tier = tiers.find((t) => t.key === road.c);
    if (!tier) continue;
    const out = buckets[road.c];
    const halfW = tier.halfW;
    const yOff = tier.yOff;

    for (let i = 0; i < pts.length - 2; i += 2) {
      const x0 = pts[i], z0 = pts[i + 1];
      const x1 = pts[i + 2], z1 = pts[i + 3];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 1.5) continue;
      const nx = (-dz / len) * halfW;
      const nz = (dx / len) * halfW;

      const ax = x0 - nx, az = z0 - nz;
      const bx = x0 + nx, bz = z0 + nz;
      const cx = x1 - nx, cz = z1 - nz;
      const dxp = x1 + nx, dzp = z1 + nz;

      const ay = terrain.sampleRawHeight(ax, az) + yOff;
      const by = terrain.sampleRawHeight(bx, bz) + yOff;
      const cy = terrain.sampleRawHeight(cx, cz) + yOff;
      const dy = terrain.sampleRawHeight(dxp, dzp) + yOff;

      out.push(
        ax, ay, az, cx, cy, cz, bx, by, bz,
        bx, by, bz, cx, cy, cz, dxp, dy, dzp,
      );
    }
  }

  for (const tier of tiers) {
    const positions = buckets[tier.key];
    if (positions.length === 0) continue;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({
      color: tier.color,
      flatShading: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: tier.offset,
      polygonOffsetUnits: tier.offset,
    });
    group.add(new THREE.Mesh(geom, mat));
  }

  return group;
}

/**
 * Render up to 20,000 real OSM 3D buildings in ONE InstancedMesh draw call.
 * Binary format: 7 Int16 per building [cx(m), cz(m), baseY(dm), w(dm), d(dm), h(dm), yaw(mrad)].
 */
function buildOsmBuildings(buildingsBuffer: ArrayBuffer): THREE.InstancedMesh | null {
  const arr = new Int16Array(buildingsBuffer);
  const count = Math.floor(arr.length / 7);
  if (count === 0) return null;

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshLambertMaterial({ flatShading: true });
  const mesh = new THREE.InstancedMesh(boxGeo, mat, count);

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  // Architectural color palette (Prague terracotta/ochre, concrete paneláky, industrial halls, tall glass towers)
  const cCenter1 = new THREE.Color('#c99474');
  const cCenter2 = new THREE.Color('#d4b48a');
  const cPanel = new THREE.Color('#b8bcc2');
  const cSuburb = new THREE.Color('#c2a992');
  const cIndustrial = new THREE.Color('#9aa3ae');
  const cTower = new THREE.Color('#86a4bd');

  for (let i = 0; i < count; i++) {
    const o = i * 7;
    const cx = arr[o];
    const cz = arr[o + 1];
    const baseY = arr[o + 2] * 0.1;
    const w = arr[o + 3] * 0.1;
    const d = arr[o + 4] * 0.1;
    const h = arr[o + 5] * 0.1;
    const yaw = arr[o + 6] * 0.001;

    // Sink base 4 m into sloped ground so hillside buildings never float
    const sink = 4;
    const totalH = h + sink;
    dummy.position.set(cx, baseY - sink + totalH * 0.5, cz);
    dummy.rotation.set(0, -yaw, 0);
    dummy.scale.set(w, totalH, d);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);

    const distCenter = Math.hypot(cx - 11500, cz - 1800);
    const hHash = Math.abs(cx * 31 + cz * 17) % 100;
    if (h > 42) {
      color.copy(cTower);
    } else if (w * d > 1800 && h < 18) {
      color.copy(cIndustrial);
    } else if (distCenter < 4800) {
      color.copy(hHash < 55 ? cCenter1 : cCenter2);
    } else if (h >= 18) {
      color.copy(cPanel);
    } else {
      color.copy(hHash < 50 ? cSuburb : cPanel);
    }
    const shade = 0.92 + (hHash / 100) * 0.16;
    color.multiplyScalar(shade);
    mesh.setColorAt(i, color);
  }

  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = false;
  return mesh;
}

/** Add iconic low-poly Prague VFR landmarks (Žižkov Tower, Petřín, LKPR Tower) */
function buildPragueLandmarks(terrain: TerrainQuery): THREE.Group {
  const group = new THREE.Group();
  const originLat = terrain.meta.originLat;
  const originLon = terrain.meta.originLon;
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos((originLat * Math.PI) / 180);
  const toXZ = (lat: number, lon: number): [number, number] => [
    (lon - originLon) * mPerLon,
    -(lat - originLat) * mPerLat,
  ];

  const towerMat = new THREE.MeshLambertMaterial({ color: '#d8dde3', flatShading: true });
  const accentMat = new THREE.MeshLambertMaterial({ color: '#c94c38', flatShading: true });

  // Žižkov TV Tower (216 m tall)
  {
    const [x, z] = toXZ(50.0809, 14.4511);
    const y = terrain.sampleRawHeight(x, z);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(4, 7, 216, 6), towerMat);
    shaft.position.set(x, y + 108, z);
    const pod = new THREE.Mesh(new THREE.BoxGeometry(26, 12, 26), accentMat);
    pod.position.set(x, y + 95, z);
    group.add(shaft, pod);
  }

  // Petřín Lookout Tower (63 m on Petřín Hill)
  {
    const [x, z] = toXZ(50.0835, 14.3951);
    const y = terrain.sampleRawHeight(x, z);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(8, 63, 4), towerMat);
    cone.position.set(x, y + 31.5, z);
    group.add(cone);
  }

  // LKPR Control Tower
  {
    const [x, z] = toXZ(50.1066, 14.2672);
    const y = terrain.sampleRawHeight(x, z);
    const twr = new THREE.Mesh(new THREE.CylinderGeometry(5, 6, 48, 8), towerMat);
    twr.position.set(x, y + 24, z);
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(9, 7, 7, 8), accentMat);
    cab.position.set(x, y + 48, z);
    group.add(twr, cab);
  }

  return group;
}

export function buildPragueWorld(
  terrain: TerrainQuery,
  landuse: LanduseData,
  buildingsBuffer: ArrayBuffer,
): THREE.Group {
  const world = new THREE.Group();

  world.add(makeFlatColoredTerrain(terrain));

  const forestMesh = buildPolygonLayer(landuse.forest, terrain, '#3b6137', 0.25, -1);
  if (forestMesh) world.add(forestMesh);

  const urbanMesh = buildPolygonLayer(landuse.urban, terrain, '#b39580', 0.35, -2);
  if (urbanMesh) world.add(urbanMesh);

  const waterMesh = buildPolygonLayer(landuse.water, terrain, '#3574a8', 0.45, -3, 35);
  if (waterMesh) world.add(waterMesh);

  const aerowayMesh = buildPolygonLayer(landuse.aeroway, terrain, '#8f949a', 0.55, -4);
  if (aerowayMesh) world.add(aerowayMesh);

  world.add(buildRoadsLayer(landuse.roads, terrain));

  const buildingsMesh = buildOsmBuildings(buildingsBuffer);
  if (buildingsMesh) world.add(buildingsMesh);

  world.add(buildPragueLandmarks(terrain));

  return world;
}
