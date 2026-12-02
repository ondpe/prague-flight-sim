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
  const cField = new THREE.Color('#849d5a');
  const cUpland = new THREE.Color('#6d834d');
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

      // Estimate local slope for natural shading tint
      const hL = terrain.heights[iz * gridSize + Math.max(0, ix - 1)];
      const hR = terrain.heights[iz * gridSize + Math.min(gridSize - 1, ix + 1)];
      const hU = terrain.heights[Math.max(0, iz - 1) * gridSize + ix];
      const hD = terrain.heights[Math.min(gridSize - 1, iz + 1) * gridSize + ix];
      const slope = Math.hypot((hR - hL) / (2 * stepM), (hD - hU) / (2 * stepM));

      const elevT = Math.max(0, Math.min(1, (h - 170) / 380));
      if (elevT < 0.35) {
        tmpColor.copy(cValley).lerp(cField, elevT / 0.35);
      } else {
        tmpColor.copy(cField).lerp(cUpland, (elevT - 0.35) / 0.65);
      }
      if (slope > 0.08) {
        tmpColor.lerp(cSlope, Math.min(0.65, (slope - 0.08) * 3.0));
      }
      // Subtle deterministic micro-variation so large flat plains feel alive without textures
      const hash = Math.sin(ix * 12.9898 + iz * 78.233) * 43758.5453;
      const jitter = ((hash - Math.floor(hash)) - 0.5) * 0.035;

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

  const mesh = new THREE.Mesh(geom, mat);
  mesh.receiveShadow = false;
  return mesh;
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

      // Ensure upward-facing winding in Three.js (+Y up)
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

/** Build flat ribbon polygons for motorways and trunk roads */
function buildRoadsLayer(
  roads: LanduseData['roads'],
  terrain: TerrainQuery,
): THREE.Mesh | null {
  const positions: number[] = [];

  for (const road of roads) {
    const pts = road.p;
    if (pts.length < 4) continue;
    const halfW = road.c === 'm' ? 16 : 11;
    const yOff = 1.6;

    for (let i = 0; i < pts.length - 2; i += 2) {
      const x0 = pts[i], z0 = pts[i + 1];
      const x1 = pts[i + 2], z1 = pts[i + 3];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 2) continue;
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

      positions.push(
        ax, ay, az, cx, cy, cz, bx, by, bz,
        bx, by, bz, cx, cy, cz, dxp, dy, dzp,
      );
    }
  }

  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();

  const mat = new THREE.MeshLambertMaterial({
    color: '#63686f',
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  return new THREE.Mesh(geom, mat);
}

/** Add a few iconic low-poly Prague VFR landmarks (Žižkov Tower, Petřín, LKPR Tower) */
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

  // Žižkov TV Tower (216 m tall, unmistakable VFR landmark east of Prague center)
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

  // LKPR Control Tower + Terminal silhouettes
  {
    const [x, z] = toXZ(50.1066, 14.2672);
    const y = terrain.sampleRawHeight(x, z);
    const twr = new THREE.Mesh(new THREE.CylinderGeometry(5, 6, 48, 8), towerMat);
    twr.position.set(x, y + 24, z);
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(9, 7, 7, 8), accentMat);
    cab.position.set(x, y + 48, z);
    const term = new THREE.Mesh(new THREE.BoxGeometry(280, 16, 65), towerMat);
    term.position.set(x + 120, y + 8, z - 85);
    term.rotation.y = 0.45;
    group.add(twr, cab, term);
  }

  return group;
}

export function buildPragueWorld(terrain: TerrainQuery, landuse: LanduseData): THREE.Group {
  const world = new THREE.Group();

  world.add(makeFlatColoredTerrain(terrain));

  const forestMesh = buildPolygonLayer(landuse.forest, terrain, '#3b6137', 0.9, -1);
  if (forestMesh) world.add(forestMesh);

  const urbanMesh = buildPolygonLayer(landuse.urban, terrain, '#b39580', 1.15, -2);
  if (urbanMesh) world.add(urbanMesh);

  const waterMesh = buildPolygonLayer(landuse.water, terrain, '#3574a8', 1.4, -3, 35);
  if (waterMesh) world.add(waterMesh);

  const aerowayMesh = buildPolygonLayer(landuse.aeroway, terrain, '#8f949a', 0.35, -3);
  if (aerowayMesh) world.add(aerowayMesh);

  const roadsMesh = buildRoadsLayer(landuse.roads, terrain);
  if (roadsMesh) world.add(roadsMesh);

  world.add(buildPragueLandmarks(terrain));

  return world;
}
