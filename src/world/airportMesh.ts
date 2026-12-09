import * as THREE from 'three';
import earcut from 'earcut';
import { DEG_TO_RAD, RAD_TO_DEG } from '../physics/atmosphere';
import { appendSmoothRibbon } from './ribbon';
import type { AirportData, AirportGroundData } from './types';

interface PapiUnit {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  group: THREE.Group;
  lights: THREE.Mesh[];
  materials: THREE.MeshBasicMaterial[];
  wasVisible: boolean;
}

const PAPI_THRESHOLDS_DEG = [3.5, 3.17, 2.83, 2.5];
const COLOR_WHITE = new THREE.Color('#fff9e6');
const COLOR_RED = new THREE.Color('#ff2424');
const COLOR_OFF = new THREE.Color('#2a2a2a');

interface WindsockUnit {
  x: number;
  z: number;
  yawPivot: THREE.Group;
  droopPivot: THREE.Group;
  phase: number;
}

export interface AirportWorldHandle {
  group: THREE.Group;
  updatePapi(aircraftPos: THREE.Vector3): void;
  updateWindsocks(aircraftPos: THREE.Vector3, windFromDeg: number, windSpeedKt: number, timeSec: number): void;
}

/**
 * Append a flat upward-facing rectangle in runway-local space directly into a merged world-space position buffer.
 * Eliminates thousands of individual PlaneGeometry + Mesh draw calls across 126 Czech airports!
 */
function appendRunwayRect(
  out: number[],
  cx: number,
  y: number,
  cz: number,
  cosY: number,
  sinY: number,
  lx: number,
  lz: number,
  w: number,
  l: number,
): void {
  const hw = w * 0.5;
  const hl = l * 0.5;
  // Local corners before Y-rotation by (-headingRad)
  const x0 = lx - hw, z0 = lz - hl;
  const x1 = lx + hw, z1 = lz - hl;
  const x2 = lx + hw, z2 = lz + hl;
  const x3 = lx - hw, z3 = lz + hl;

  // Three.js rotation around Y by theta: x' = x*cos + z*sin, z' = -x*sin + z*cos
  const wx0 = cx + x0 * cosY + z0 * sinY;
  const wz0 = cz - x0 * sinY + z0 * cosY;
  const wx1 = cx + x1 * cosY + z1 * sinY;
  const wz1 = cz - x1 * sinY + z1 * cosY;
  const wx2 = cx + x2 * cosY + z2 * sinY;
  const wz2 = cz - x2 * sinY + z2 * cosY;
  const wx3 = cx + x3 * cosY + z3 * sinY;
  const wz3 = cz - x3 * sinY + z3 * cosY;

  // Upward-facing (+Y normal) two triangles
  out.push(
    wx0, y, wz0, wx3, y, wz3, wx1, y, wz1,
    wx1, y, wz1, wx3, y, wz3, wx2, y, wz2,
  );
}

function makeMergedMesh(
  positions: number[],
  mat: THREE.Material,
  renderOrder: number,
): THREE.Mesh | null {
  if (positions.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  m.renderOrder = renderOrder;
  return m;
}

function makeInstancedSpheres(
  coords: number[],
  geom: THREE.BufferGeometry,
  mat: THREE.Material,
): THREE.InstancedMesh | null {
  const count = Math.floor(coords.length / 3);
  if (count === 0) return null;
  const mesh = new THREE.InstancedMesh(geom, mat, count);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    dummy.position.set(coords[i * 3], coords[i * 3 + 1], coords[i * 3 + 2]);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/**
 * High-performance merged airport geometry builder (~18 total draw calls for all 126 Czech airports!).
 * Previously created ~9,000 individual PlaneGeometry/Sphere meshes.
 */
export function buildAirportsWorld(
  airports: AirportData[],
  groundData?: AirportGroundData,
): AirportWorldHandle {
  const group = new THREE.Group();
  const papiUnits: PapiUnit[] = [];
  const windsocks: WindsockUnit[] = [];

  // 0. High-precision z=14 airport aprons, smooth curved taxiways & yellow centerlines (3 draw calls total)
  if (groundData) {
    const apronPos: number[] = [];
    for (const apr of groundData.aprons) {
      if (apr.pts.length < 6) continue;
      const tris = earcut(apr.pts);
      const y = apr.elev + 1.03;
      for (let i = 0; i < tris.length; i += 3) {
        const i0 = tris[i] * 2;
        const i1 = tris[i + 1] * 2;
        const i2 = tris[i + 2] * 2;
        const x0 = apr.pts[i0], z0 = apr.pts[i0 + 1];
        const x1 = apr.pts[i1], z1 = apr.pts[i1 + 1];
        const x2 = apr.pts[i2], z2 = apr.pts[i2 + 1];
        const crossY = (x1 - x0) * (z2 - z0) - (z1 - z0) * (x2 - x0);
        if (crossY < 0) {
          apronPos.push(x0, y, z0, x1, y, z1, x2, y, z2);
        } else {
          apronPos.push(x0, y, z0, x2, y, z2, x1, y, z1);
        }
      }
    }
    const apronMesh = makeMergedMesh(
      apronPos,
      new THREE.MeshLambertMaterial({
        color: '#808791',
        flatShading: true,
        polygonOffset: true,
        polygonOffsetFactor: -6,
        polygonOffsetUnits: -6,
      }),
      3,
    );
    if (apronMesh) group.add(apronMesh);

    const taxiPos: number[] = [];
    const taxiLinePos: number[] = [];
    for (const tw of groundData.taxiways) {
      if (tw.pts.length < 4) continue;
      const ySurf = tw.elev + 1.07;
      const yLine = tw.elev + 1.11;
      appendSmoothRibbon(tw.pts, tw.w * 0.5, () => ySurf, taxiPos, 2, 2.5);
      appendSmoothRibbon(tw.pts, 0.35, () => yLine, taxiLinePos, 2, 2.5);
    }
    const taxiMesh = makeMergedMesh(
      taxiPos,
      new THREE.MeshLambertMaterial({
        color: '#575e68',
        flatShading: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -7,
        polygonOffsetUnits: -7,
      }),
      4,
    );
    if (taxiMesh) group.add(taxiMesh);

    const taxiLineMesh = makeMergedMesh(
      taxiLinePos,
      new THREE.MeshBasicMaterial({
        color: '#eab308',
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -7.5,
        polygonOffsetUnits: -7.5,
      }),
      4,
    );
    if (taxiLineMesh) group.add(taxiLineMesh);
  }

  // 1. Merged geometry buckets for all 126 airports' runways, TDZ wear zones, markings & lights
  const bPaved: number[] = [];
  const bPavedTdzOut: number[] = [];
  const bPavedTdzCore: number[] = [];
  const bGrass: number[] = [];
  const bGrassEdge: number[] = [];
  const bGrassMow: number[] = [];
  const bGrassTdzOut: number[] = [];
  const bGrassTdzCore: number[] = [];
  const bMarking: number[] = [];

  const greenLights: number[] = [];
  const redLights: number[] = [];
  const edgeLights: number[] = [];
  const poleCoords: number[] = [];

  const papiSphereGeom = new THREE.SphereGeometry(1.8, 7, 7);
  const sockRedMat = new THREE.MeshLambertMaterial({ color: '#ef4444', flatShading: true, side: THREE.DoubleSide });
  const sockWhiteMat = new THREE.MeshLambertMaterial({ color: '#f8fafc', flatShading: true, side: THREE.DoubleSide });
  const sockSegGeoms = [
    new THREE.CylinderGeometry(0.75, 0.85, 1.0, 7, 1, true),
    new THREE.CylinderGeometry(0.64, 0.75, 1.0, 7, 1, true),
    new THREE.CylinderGeometry(0.53, 0.64, 1.0, 7, 1, true),
    new THREE.CylinderGeometry(0.42, 0.53, 1.0, 7, 1, true),
    new THREE.CylinderGeometry(0.30, 0.42, 1.0, 7, 1, true),
  ];
  for (const sg of sockSegGeoms) sg.rotateX(Math.PI / 2);

  const createWindsock = (wx: number, wy: number, wz: number, phase: number) => {
    poleCoords.push(wx, wy + 4.75, wz);
    const yawPivot = new THREE.Group();
    yawPivot.position.set(wx, wy + 9.3, wz);
    yawPivot.visible = false; // Distance-culled in updateWindsocks (< 10 km)
    const droopPivot = new THREE.Group();
    for (let s = 0; s < 5; s++) {
      const seg = new THREE.Mesh(sockSegGeoms[s], s % 2 === 0 ? sockRedMat : sockWhiteMat);
      seg.position.z = -(0.55 + s * 1.0);
      droopPivot.add(seg);
    }
    yawPivot.add(droopPivot);
    group.add(yawPivot);
    windsocks.push({ x: wx, z: wz, yawPivot, droopPivot, phase });
  };

  for (const ap of airports) {
    for (const rwy of ap.runways) {
      const [e0, e1] = rwy.ends;
      const cx = (e0.x + e1.x) * 0.5;
      const cz = (e0.z + e1.z) * 0.5;
      const y = rwy.elevationM + 1.15;

      const rotY = -e0.headingDeg * DEG_TO_RAD;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const halfL = rwy.lengthM * 0.5;
      const halfW = rwy.widthM * 0.5;

      const toWorld = (lx: number, ly: number, lz: number, target: number[]) => {
        target.push(cx + lx * cosY + lz * sinY, y + ly, cz - lx * sinY + lz * cosY);
      };

      if (rwy.surface === 'paved') {
        appendRunwayRect(bPaved, cx, y, cz, cosY, sinY, 0, 0, rwy.widthM, rwy.lengthM);

        // Touchdown rubber skid zones at both ends
        const tdzLen = Math.min(360, rwy.lengthM * 0.24);
        const tdzStartFromThr = Math.min(130, rwy.lengthM * 0.12);
        const tdzCenterFromCenter = halfL - tdzStartFromThr - tdzLen * 0.5;
        if (tdzLen > 60 && tdzCenterFromCenter > 20) {
          const trackOffset = Math.min(6.5, rwy.widthM * 0.14);
          const trackW = Math.min(6.0, rwy.widthM * 0.15);
          for (const endSign of [-1, 1]) {
            const zc = endSign * tdzCenterFromCenter;
            appendRunwayRect(bPavedTdzOut, cx, y + 0.02, cz, cosY, sinY, 0, zc, rwy.widthM * 0.52, tdzLen);
            appendRunwayRect(bPavedTdzCore, cx, y + 0.03, cz, cosY, sinY, -trackOffset, zc, trackW, tdzLen * 0.72);
            appendRunwayRect(bPavedTdzCore, cx, y + 0.03, cz, cosY, sinY, trackOffset, zc, trackW, tdzLen * 0.72);
          }
        }

        // Edge lines
        for (const side of [-1, 1]) {
          appendRunwayRect(bMarking, cx, y + 0.05, cz, cosY, sinY, side * (halfW - 1.4), 0, 0.9, rwy.lengthM - 12);
        }

        // Centerline dashes
        for (let z = -halfL + 90; z <= halfL - 90; z += 50) {
          appendRunwayRect(bMarking, cx, y + 0.05, cz, cosY, sinY, 0, z, 0.9, 30);
        }

        // Threshold piano-key bars, aiming blocks & threshold lights
        for (const endSign of [-1, 1]) {
          const barCount = Math.min(12, Math.max(6, Math.floor(rwy.widthM / 4)));
          const span = rwy.widthM - 6;
          for (let i = 0; i < barCount; i++) {
            const bx = -span * 0.5 + (i + 0.5) * (span / barCount);
            if (Math.abs(bx) < 2.2) continue;
            appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, bx, endSign * (halfL - 22), 1.6, 28);
          }

          if (rwy.lengthM >= 1200) {
            for (const side of [-1, 1]) {
              appendRunwayRect(
                bMarking,
                cx,
                y + 0.06,
                cz,
                cosY,
                sinY,
                side * (halfW * 0.45),
                endSign * (halfL - 300),
                6.5,
                45,
              );
            }
          }

          const lightBucket = endSign === 1 ? greenLights : redLights;
          for (let i = -3; i <= 3; i++) {
            const lx = (i / 3) * (halfW - 1);
            toWorld(lx, 0.6, endSign * (halfL + 1.5), lightBucket);
          }
        }

        // Runway edge lights along length
        for (let z = -halfL + 60; z <= halfL - 60; z += 120) {
          for (const side of [-1, 1]) {
            toWorld(side * (halfW + 2.5), 0.55, z, edgeLights);
          }
        }
      } else {
        // Grass runway
        appendRunwayRect(bGrass, cx, y, cz, cosY, sinY, 0, 0, rwy.widthM, rwy.lengthM);

        const edgeBandW = Math.min(4.2, Math.max(2.2, rwy.widthM * 0.1));
        for (const side of [-1, 1]) {
          appendRunwayRect(
            bGrassEdge,
            cx,
            y + 0.02,
            cz,
            cosY,
            sinY,
            side * (halfW - edgeBandW * 0.5),
            0,
            edgeBandW,
            rwy.lengthM,
          );
        }

        const innerW = Math.max(6, rwy.widthM - edgeBandW * 2);
        for (let z = -halfL + 24; z <= halfL - 24; z += 48) {
          appendRunwayRect(bGrassMow, cx, y + 0.02, cz, cosY, sinY, 0, z, innerW, 22);
        }

        const tdzLen = Math.min(200, rwy.lengthM * 0.24);
        const tdzStart = Math.min(70, rwy.lengthM * 0.1);
        const tdzCenter = halfL - tdzStart - tdzLen * 0.5;
        if (tdzLen > 45 && tdzCenter > 15) {
          const trackOff = Math.min(4.2, innerW * 0.16);
          const trackW = Math.min(3.2, innerW * 0.14);
          for (const endSign of [-1, 1]) {
            const zc = endSign * tdzCenter;
            appendRunwayRect(bGrassTdzOut, cx, y + 0.035, cz, cosY, sinY, 0, zc, innerW * 0.58, tdzLen);
            appendRunwayRect(bGrassTdzCore, cx, y + 0.045, cz, cosY, sinY, -trackOff, zc, trackW, tdzLen * 0.72);
            appendRunwayRect(bGrassTdzCore, cx, y + 0.045, cz, cosY, sinY, trackOff, zc, trackW, tdzLen * 0.72);
          }
        }

        // White side boundary markers every 60 m
        for (let z = -halfL + 50; z <= halfL - 50; z += 60) {
          for (const side of [-1, 1]) {
            appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, side * (halfW - 1.6), z, 3.2, 1.1);
          }
        }

        // Threshold white corner L-markers
        for (const endSign of [-1, 1]) {
          for (const side of [-1, 1]) {
            appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, side * (halfW - 1.4), endSign * (halfL - 7), 2.2, 12);
            appendRunwayRect(bMarking, cx, y + 0.06, cz, cosY, sinY, side * (halfW - 4.6), endSign * (halfL - 1.6), 8.5, 2.0);
          }
        }
      }

      // Dynamic 4-light PAPI units (distance-culled in updatePapi)
      for (const end of rwy.ends) {
        if (!end.papi) continue;
        const rad = end.headingDeg * DEG_TO_RAD;
        const dirX = Math.sin(rad);
        const dirZ = -Math.cos(rad);
        const rightX = -dirZ;
        const rightZ = dirX;

        const tdzDist = Math.min(300, rwy.lengthM * 0.16);
        const papiCenterX = end.x + dirX * tdzDist - rightX * (halfW + 20);
        const papiCenterZ = end.z + dirZ * tdzDist - rightZ * (halfW + 20);
        const papiY = rwy.elevationM + 2.4;

        const papiGroup = new THREE.Group();
        papiGroup.visible = false;
        const lights: THREE.Mesh[] = [];
        const materials: THREE.MeshBasicMaterial[] = [];

        for (let i = 0; i < 4; i++) {
          const offsetLeft = (3 - i) * 9;
          const mat = new THREE.MeshBasicMaterial({ color: COLOR_WHITE.clone() });
          const mesh = new THREE.Mesh(papiSphereGeom, mat);
          mesh.position.set(
            papiCenterX - rightX * offsetLeft,
            papiY,
            papiCenterZ - rightZ * offsetLeft,
          );
          papiGroup.add(mesh);
          lights.push(mesh);
          materials.push(mat);
        }
        group.add(papiGroup);

        papiUnits.push({
          x: papiCenterX,
          y: papiY,
          z: papiCenterZ,
          dirX,
          dirZ,
          group: papiGroup,
          lights,
          materials,
          wasVisible: false,
        });
      }
    }

    // 3D windsock(s) beside primary runway
    if (ap.runways.length > 0) {
      const rwy = ap.runways[0];
      const [e0, e1] = rwy.ends;
      const rad = e0.headingDeg * DEG_TO_RAD;
      const dirX = Math.sin(rad);
      const dirZ = -Math.cos(rad);
      const rightX = -dirZ;
      const rightZ = dirX;
      const sideOffset = rwy.widthM * 0.5 + 34;

      const ws1X = e0.x + dirX * Math.min(180, rwy.lengthM * 0.25) + rightX * sideOffset;
      const ws1Z = e0.z + dirZ * Math.min(180, rwy.lengthM * 0.25) + rightZ * sideOffset;
      createWindsock(ws1X, rwy.elevationM + 1.0, ws1Z, ap.x * 0.001);

      if (rwy.lengthM >= 900) {
        const ws2X = e1.x - dirX * Math.min(180, rwy.lengthM * 0.25) - rightX * sideOffset;
        const ws2Z = e1.z - dirZ * Math.min(180, rwy.lengthM * 0.25) - rightZ * sideOffset;
        createWindsock(ws2X, rwy.elevationM + 1.0, ws2Z, ap.z * 0.001 + 1.7);
      }
    }
  }

  // Emit 9 merged runway surface/marking meshes (9 draw calls for all 126 airports!)
  const makePolyMat = (color: string, factor: number, basic = false) =>
    basic
      ? new THREE.MeshBasicMaterial({
          color,
          polygonOffset: true,
          polygonOffsetFactor: factor,
          polygonOffsetUnits: factor,
        })
      : new THREE.MeshLambertMaterial({
          color,
          flatShading: true,
          polygonOffset: true,
          polygonOffsetFactor: factor,
          polygonOffsetUnits: factor,
        });

  const mergedLayers: [number[], THREE.Material, number][] = [
    [bPaved, makePolyMat('#676e77', -8), 5],
    [bPavedTdzOut, makePolyMat('#484e56', -9), 6],
    [bPavedTdzCore, makePolyMat('#292d33', -10), 6],
    [bGrass, makePolyMat('#8bb85c', -8), 5],
    [bGrassEdge, makePolyMat('#638c40', -9), 6],
    [bGrassMow, makePolyMat('#96c466', -9), 6],
    [bGrassTdzOut, makePolyMat('#9a8c57', -10), 6],
    [bGrassTdzCore, makePolyMat('#856e43', -11), 6],
    [bMarking, makePolyMat('#f2f4f7', -12, true), 7],
  ];
  for (const [pos, mat, order] of mergedLayers) {
    const m = makeMergedMesh(pos, mat, order);
    if (m) group.add(m);
  }

  // Emit 3 instanced meshes for all runway lights + 1 instanced mesh for all windsock poles
  const lightSphereGeom = new THREE.SphereGeometry(1.1, 6, 5);
  const gLightMesh = makeInstancedSpheres(greenLights, lightSphereGeom, new THREE.MeshBasicMaterial({ color: '#39ff7a' }));
  const rLightMesh = makeInstancedSpheres(redLights, lightSphereGeom, new THREE.MeshBasicMaterial({ color: '#ff3b3b' }));
  const eLightMesh = makeInstancedSpheres(edgeLights, lightSphereGeom, new THREE.MeshBasicMaterial({ color: '#ffe599' }));
  if (gLightMesh) group.add(gLightMesh);
  if (rLightMesh) group.add(rLightMesh);
  if (eLightMesh) group.add(eLightMesh);

  const poleGeom = new THREE.CylinderGeometry(0.16, 0.24, 9.5, 6);
  const poleMesh = makeInstancedSpheres(
    poleCoords,
    poleGeom,
    new THREE.MeshLambertMaterial({ color: '#e2e8f0', flatShading: true }),
  );
  if (poleMesh) group.add(poleMesh);

  function updatePapi(aircraftPos: THREE.Vector3): void {
    for (let i = 0; i < papiUnits.length; i++) {
      const p = papiUnits[i];
      const rx = aircraftPos.x - p.x;
      const rz = aircraftPos.z - p.z;
      const distSq = rx * rx + rz * rz;

      // Distance-cull PAPI outside 14 km (zero GPU/CPU work for distant Czech airports)
      if (distSq > 14000 * 14000) {
        if (p.wasVisible) {
          p.group.visible = false;
          p.wasVisible = false;
        }
        continue;
      }

      if (!p.wasVisible) {
        p.group.visible = true;
        p.wasVisible = true;
      }

      const distAhead = -(rx * p.dirX + rz * p.dirZ);
      const horizDist = Math.sqrt(distSq);

      if (distAhead < 20 || horizDist > 12000) {
        for (let k = 0; k < 4; k++) {
          p.materials[k].color.copy(COLOR_OFF);
          p.lights[k].scale.setScalar(1);
        }
        continue;
      }

      const angleDeg = Math.atan2(aircraftPos.y - p.y, distAhead) * RAD_TO_DEG;
      const visScale = Math.max(1, Math.min(7.5, horizDist / 750));

      for (let k = 0; k < 4; k++) {
        p.materials[k].color.copy(angleDeg >= PAPI_THRESHOLDS_DEG[k] ? COLOR_WHITE : COLOR_RED);
        p.lights[k].scale.setScalar(visScale);
      }
    }
  }

  function updateWindsocks(
    aircraftPos: THREE.Vector3,
    windFromDeg: number,
    windSpeedKt: number,
    timeSec: number,
  ): void {
    const downwindRad = ((windFromDeg + 180) % 360) * DEG_TO_RAD;
    const fill = Math.min(1, Math.max(0, windSpeedKt / 15));
    const baseDroop = -(1 - fill) * 1.22;
    const flutterAmp = Math.min(0.16, (windSpeedKt / 35) * 0.14);
    const maxDistSq = 9500 * 9500;

    for (let i = 0; i < windsocks.length; i++) {
      const ws = windsocks[i];
      const dx = aircraftPos.x - ws.x;
      const dz = aircraftPos.z - ws.z;
      if (dx * dx + dz * dz > maxDistSq) {
        if (ws.yawPivot.visible) ws.yawPivot.visible = false;
        continue;
      }
      if (!ws.yawPivot.visible) ws.yawPivot.visible = true;

      const yawFlutter = Math.sin(timeSec * 4.5 + ws.phase) * flutterAmp;
      const droopFlutter = Math.sin(timeSec * 6.2 + ws.phase * 1.7) * flutterAmp * 0.65;
      ws.yawPivot.rotation.y = -downwindRad + yawFlutter;
      ws.droopPivot.rotation.x = baseDroop + droopFlutter;
    }
  }

  return { group, updatePapi, updateWindsocks };
}
