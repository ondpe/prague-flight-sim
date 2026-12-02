import * as THREE from 'three';
import { DEG_TO_RAD, RAD_TO_DEG } from '../physics/atmosphere';
import type { AirportData } from './types';

interface PapiUnit {
  /** World position of the PAPI bar */
  x: number;
  y: number;
  z: number;
  /** Landing direction unit vector (from threshold toward far end) */
  dirX: number;
  dirZ: number;
  /** 4 light meshes ordered left (outer, 3.5°) to right (inner, 2.5°) */
  lights: THREE.Mesh[];
  materials: THREE.MeshBasicMaterial[];
}

const PAPI_THRESHOLDS_DEG = [3.5, 3.17, 2.83, 2.5];
const COLOR_WHITE = new THREE.Color('#fff9e6');
const COLOR_RED = new THREE.Color('#ff2424');
const COLOR_OFF = new THREE.Color('#2a2a2a');

export interface AirportWorldHandle {
  group: THREE.Group;
  updatePapi(aircraftPos: THREE.Vector3): void;
}

export function buildAirportsWorld(airports: AirportData[]): AirportWorldHandle {
  const group = new THREE.Group();
  const papiUnits: PapiUnit[] = [];

  const pavedMat = new THREE.MeshLambertMaterial({
    color: '#2c3036',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  });
  const grassMat = new THREE.MeshLambertMaterial({
    color: '#4e7d3c',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  });
  const markingMat = new THREE.MeshBasicMaterial({
    color: '#f2f4f7',
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -7,
  });
  const greenLightMat = new THREE.MeshBasicMaterial({ color: '#39ff7a' });
  const redLightMat = new THREE.MeshBasicMaterial({ color: '#ff3b3b' });
  const edgeLightMat = new THREE.MeshBasicMaterial({ color: '#ffe599' });

  const lightSphereGeom = new THREE.SphereGeometry(1.1, 6, 6);
  const papiSphereGeom = new THREE.SphereGeometry(1.8, 8, 8);

  for (const ap of airports) {
    for (const rwy of ap.runways) {
      const [e0, e1] = rwy.ends;
      const cx = (e0.x + e1.x) * 0.5;
      const cz = (e0.z + e1.z) * 0.5;
      const y = rwy.elevationM + 0.14;

      const rwyGroup = new THREE.Group();
      rwyGroup.position.set(cx, y, cz);
      // Runway local -Z points from e0 toward e1 (heading e0.headingDeg)
      rwyGroup.rotation.y = -e0.headingDeg * DEG_TO_RAD;

      // Main runway strip
      const stripGeom = new THREE.PlaneGeometry(rwy.widthM, rwy.lengthM);
      stripGeom.rotateX(-Math.PI / 2);
      const strip = new THREE.Mesh(stripGeom, rwy.surface === 'paved' ? pavedMat : grassMat);
      rwyGroup.add(strip);

      const halfL = rwy.lengthM * 0.5;
      const halfW = rwy.widthM * 0.5;

      if (rwy.surface === 'paved') {
        // Edge lines
        for (const side of [-1, 1]) {
          const edgeG = new THREE.PlaneGeometry(0.9, rwy.lengthM - 12);
          edgeG.rotateX(-Math.PI / 2);
          const edgeM = new THREE.Mesh(edgeG, markingMat);
          edgeM.position.set(side * (halfW - 1.4), 0.03, 0);
          rwyGroup.add(edgeM);
        }

        // Centerline dashes
        const dashLen = 30;
        const dashStep = 50;
        for (let z = -halfL + 90; z <= halfL - 90; z += dashStep) {
          const dashG = new THREE.PlaneGeometry(0.9, dashLen);
          dashG.rotateX(-Math.PI / 2);
          const dashM = new THREE.Mesh(dashG, markingMat);
          dashM.position.set(0, 0.03, z);
          rwyGroup.add(dashM);
        }

        // Threshold piano-key bars & aiming point blocks at both ends
        for (const endSign of [-1, 1]) {
          const barCount = Math.min(12, Math.max(6, Math.floor(rwy.widthM / 4)));
          const span = rwy.widthM - 6;
          for (let i = 0; i < barCount; i++) {
            const bx = -span * 0.5 + (i + 0.5) * (span / barCount);
            if (Math.abs(bx) < 2.2) continue;
            const barG = new THREE.PlaneGeometry(1.6, 28);
            barG.rotateX(-Math.PI / 2);
            const barM = new THREE.Mesh(barG, markingMat);
            barM.position.set(bx, 0.04, endSign * (halfL - 22));
            rwyGroup.add(barM);
          }

          // Aiming point blocks (300 m inside threshold)
          if (rwy.lengthM >= 1200) {
            for (const side of [-1, 1]) {
              const aimG = new THREE.PlaneGeometry(6.5, 45);
              aimG.rotateX(-Math.PI / 2);
              const aimM = new THREE.Mesh(aimG, markingMat);
              aimM.position.set(side * (halfW * 0.45), 0.04, endSign * (halfL - 300));
              rwyGroup.add(aimM);
            }
          }

          // Threshold green/red edge lights
          for (let i = -3; i <= 3; i++) {
            const lx = (i / 3) * (halfW - 1);
            const lm = new THREE.Mesh(lightSphereGeom, endSign === 1 ? greenLightMat : redLightMat);
            lm.position.set(lx, 0.6, endSign * (halfL + 1.5));
            rwyGroup.add(lm);
          }
        }

        // Runway edge lights along length (every 120 m for crisp visual approach cue)
        for (let z = -halfL + 60; z <= halfL - 60; z += 120) {
          for (const side of [-1, 1]) {
            const el = new THREE.Mesh(lightSphereGeom, edgeLightMat);
            el.position.set(side * (halfW + 2.5), 0.55, z);
            rwyGroup.add(el);
          }
        }
      } else {
        // Simple white threshold corner markers for grass airfields (LKLT, LKTC, etc.)
        for (const endSign of [-1, 1]) {
          for (const side of [-1, 1]) {
            const mkG = new THREE.PlaneGeometry(4, 14);
            mkG.rotateX(-Math.PI / 2);
            const mkM = new THREE.Mesh(mkG, markingMat);
            mkM.position.set(side * (halfW - 2), 0.04, endSign * (halfL - 10));
            rwyGroup.add(mkM);
          }
        }
      }

      group.add(rwyGroup);

      // Build dynamic 4-light PAPI units in world coordinates for each PAPI-equipped runway end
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
        const papiY = rwy.elevationM + 1.8;

        const lights: THREE.Mesh[] = [];
        const materials: THREE.MeshBasicMaterial[] = [];

        // 4 lights spaced 9 m apart perpendicular to runway (leftmost = 3.5°, rightmost = 2.5°)
        for (let i = 0; i < 4; i++) {
          const offsetLeft = (3 - i) * 9;
          const mat = new THREE.MeshBasicMaterial({ color: COLOR_WHITE.clone() });
          const mesh = new THREE.Mesh(papiSphereGeom, mat);
          mesh.position.set(
            papiCenterX - rightX * offsetLeft,
            papiY,
            papiCenterZ - rightZ * offsetLeft,
          );
          group.add(mesh);
          lights.push(mesh);
          materials.push(mat);
        }

        papiUnits.push({
          x: papiCenterX,
          y: papiY,
          z: papiCenterZ,
          dirX,
          dirZ,
          lights,
          materials,
        });
      }
    }
  }

  function updatePapi(aircraftPos: THREE.Vector3): void {
    for (let i = 0; i < papiUnits.length; i++) {
      const p = papiUnits[i];
      const rx = aircraftPos.x - p.x;
      const rz = aircraftPos.z - p.z;
      // Positive distAhead when aircraft is on approach side of this PAPI
      const distAhead = -(rx * p.dirX + rz * p.dirZ);
      const horizDist = Math.hypot(rx, rz);

      if (distAhead < 20 || horizDist > 12000) {
        for (let k = 0; k < 4; k++) {
          p.materials[k].color.copy(COLOR_OFF);
          p.lights[k].scale.setScalar(1);
        }
        continue;
      }

      const angleDeg = Math.atan2(aircraftPos.y - p.y, distAhead) * RAD_TO_DEG;
      // Scale PAPI lamps mildly with distance so 4 distinct dots stay crisp on 5 NM final!
      const visScale = Math.max(1, Math.min(7.5, horizDist / 750));

      for (let k = 0; k < 4; k++) {
        // Above threshold angle -> WHITE, below -> RED
        p.materials[k].color.copy(angleDeg >= PAPI_THRESHOLDS_DEG[k] ? COLOR_WHITE : COLOR_RED);
        p.lights[k].scale.setScalar(visScale);
      }
    }
  }

  return { group, updatePapi };
}
