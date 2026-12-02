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

  // Paved runways: medium concrete/asphalt grey (not black) + darker grey/black touchdown rubber marks
  const pavedMat = new THREE.MeshLambertMaterial({
    color: '#676e77',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8,
  });
  const pavedTdzOuterMat = new THREE.MeshLambertMaterial({
    color: '#484e56',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -9,
    polygonOffsetUnits: -9,
  });
  const pavedTdzCoreMat = new THREE.MeshLambertMaterial({
    color: '#292d33',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -10,
    polygonOffsetUnits: -10,
  });

  // Grass runways: brighter mowed green than surrounding countryside + darker green borders,
  // subtle mowed bands for speed perception, and brownish worn-grass touchdown zones
  const grassMat = new THREE.MeshLambertMaterial({
    color: '#8bb85c',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8,
  });
  const grassMowBandMat = new THREE.MeshLambertMaterial({
    color: '#96c466',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -9,
    polygonOffsetUnits: -9,
  });
  const grassEdgeBandMat = new THREE.MeshLambertMaterial({
    color: '#638c40',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -9,
    polygonOffsetUnits: -9,
  });
  const grassTdzOuterMat = new THREE.MeshLambertMaterial({
    color: '#9a8c57',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -10,
    polygonOffsetUnits: -10,
  });
  const grassTdzCoreMat = new THREE.MeshLambertMaterial({
    color: '#856e43',
    flatShading: true,
    polygonOffset: true,
    polygonOffsetFactor: -11,
    polygonOffsetUnits: -11,
  });

  const markingMat = new THREE.MeshBasicMaterial({
    color: '#f2f4f7',
    polygonOffset: true,
    polygonOffsetFactor: -12,
    polygonOffsetUnits: -12,
  });
  const greenLightMat = new THREE.MeshBasicMaterial({ color: '#39ff7a' });
  const redLightMat = new THREE.MeshBasicMaterial({ color: '#ff3b3b' });
  const edgeLightMat = new THREE.MeshBasicMaterial({ color: '#ffe599' });

  const lightSphereGeom = new THREE.SphereGeometry(1.1, 6, 6);
  const papiSphereGeom = new THREE.SphereGeometry(1.8, 8, 8);

  const addFlatRect = (
    parent: THREE.Group,
    w: number,
    l: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
    renderOrder: number,
  ) => {
    const g = new THREE.PlaneGeometry(w, l);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, mat);
    m.position.set(x, y, z);
    m.renderOrder = renderOrder;
    parent.add(m);
  };

  for (const ap of airports) {
    for (const rwy of ap.runways) {
      const [e0, e1] = rwy.ends;
      const cx = (e0.x + e1.x) * 0.5;
      const cz = (e0.z + e1.z) * 0.5;
      // Cleanly above terrain/landuse/aeroway aprons so nothing ever pokes through runways
      const y = rwy.elevationM + 1.15;

      const rwyGroup = new THREE.Group();
      rwyGroup.position.set(cx, y, cz);
      // Runway local -Z points from e0 toward e1 (heading e0.headingDeg)
      rwyGroup.rotation.y = -e0.headingDeg * DEG_TO_RAD;

      const halfL = rwy.lengthM * 0.5;
      const halfW = rwy.widthM * 0.5;

      // Main runway strip
      addFlatRect(
        rwyGroup,
        rwy.widthM,
        rwy.lengthM,
        0,
        0,
        0,
        rwy.surface === 'paved' ? pavedMat : grassMat,
        5,
      );

      if (rwy.surface === 'paved') {
        // Touchdown rubber skid zones at both ends (darker grey outer + dark charcoal wheel tracks)
        const tdzLen = Math.min(360, rwy.lengthM * 0.24);
        const tdzStartFromThr = Math.min(130, rwy.lengthM * 0.12);
        const tdzCenterFromCenter = halfL - tdzStartFromThr - tdzLen * 0.5;
        if (tdzLen > 60 && tdzCenterFromCenter > 20) {
          for (const endSign of [-1, 1]) {
            const zc = endSign * tdzCenterFromCenter;
            addFlatRect(rwyGroup, rwy.widthM * 0.52, tdzLen, 0, 0.02, zc, pavedTdzOuterMat, 6);
            // Twin darker tire-wear strips left & right of centerline
            const trackOffset = Math.min(6.5, rwy.widthM * 0.14);
            const trackW = Math.min(6.0, rwy.widthM * 0.15);
            addFlatRect(rwyGroup, trackW, tdzLen * 0.72, -trackOffset, 0.03, zc, pavedTdzCoreMat, 6);
            addFlatRect(rwyGroup, trackW, tdzLen * 0.72, trackOffset, 0.03, zc, pavedTdzCoreMat, 6);
          }
        }

        // Edge lines
        for (const side of [-1, 1]) {
          addFlatRect(rwyGroup, 0.9, rwy.lengthM - 12, side * (halfW - 1.4), 0.05, 0, markingMat, 7);
        }

        // Centerline dashes
        for (let z = -halfL + 90; z <= halfL - 90; z += 50) {
          addFlatRect(rwyGroup, 0.9, 30, 0, 0.05, z, markingMat, 7);
        }

        // Threshold piano-key bars & aiming point blocks at both ends
        for (const endSign of [-1, 1]) {
          const barCount = Math.min(12, Math.max(6, Math.floor(rwy.widthM / 4)));
          const span = rwy.widthM - 6;
          for (let i = 0; i < barCount; i++) {
            const bx = -span * 0.5 + (i + 0.5) * (span / barCount);
            if (Math.abs(bx) < 2.2) continue;
            addFlatRect(rwyGroup, 1.6, 28, bx, 0.06, endSign * (halfL - 22), markingMat, 7);
          }

          if (rwy.lengthM >= 1200) {
            for (const side of [-1, 1]) {
              addFlatRect(rwyGroup, 6.5, 45, side * (halfW * 0.45), 0.06, endSign * (halfL - 300), markingMat, 7);
            }
          }

          // Threshold green/red lights
          for (let i = -3; i <= 3; i++) {
            const lx = (i / 3) * (halfW - 1);
            const lm = new THREE.Mesh(lightSphereGeom, endSign === 1 ? greenLightMat : redLightMat);
            lm.position.set(lx, 0.6, endSign * (halfL + 1.5));
            rwyGroup.add(lm);
          }
        }

        // Runway edge lights along length
        for (let z = -halfL + 60; z <= halfL - 60; z += 120) {
          for (const side of [-1, 1]) {
            const el = new THREE.Mesh(lightSphereGeom, edgeLightMat);
            el.position.set(side * (halfW + 2.5), 0.55, z);
            rwyGroup.add(el);
          }
        }
      } else {
        // Grass runway: contrasting darker green side edge strips
        const edgeBandW = Math.min(4.2, Math.max(2.2, rwy.widthM * 0.1));
        for (const side of [-1, 1]) {
          addFlatRect(
            rwyGroup,
            edgeBandW,
            rwy.lengthM,
            side * (halfW - edgeBandW * 0.5),
            0.02,
            0,
            grassEdgeBandMat,
            6,
          );
        }

        // Subtle mowed cross-bands every 48 m for clear optical-flow speed perception
        const innerW = Math.max(6, rwy.widthM - edgeBandW * 2);
        for (let z = -halfL + 24; z <= halfL - 24; z += 48) {
          addFlatRect(rwyGroup, innerW, 22, 0, 0.02, z, grassMowBandMat, 6);
        }

        // Brownish worn-grass touchdown zones near both ends (shows frequent landing areas)
        const tdzLen = Math.min(200, rwy.lengthM * 0.24);
        const tdzStart = Math.min(70, rwy.lengthM * 0.1);
        const tdzCenter = halfL - tdzStart - tdzLen * 0.5;
        if (tdzLen > 45 && tdzCenter > 15) {
          for (const endSign of [-1, 1]) {
            const zc = endSign * tdzCenter;
            addFlatRect(rwyGroup, innerW * 0.58, tdzLen, 0, 0.035, zc, grassTdzOuterMat, 6);
            // Twin browner wheel-track strips inside worn touchdown zone
            const trackOff = Math.min(4.2, innerW * 0.16);
            const trackW = Math.min(3.2, innerW * 0.14);
            addFlatRect(rwyGroup, trackW, tdzLen * 0.72, -trackOff, 0.045, zc, grassTdzCoreMat, 6);
            addFlatRect(rwyGroup, trackW, tdzLen * 0.72, trackOff, 0.045, zc, grassTdzCoreMat, 6);
          }
        }

        // White side boundary markers every 60 m (classic Czech grass airfield edge markers -> crisp speed reference)
        for (let z = -halfL + 50; z <= halfL - 50; z += 60) {
          for (const side of [-1, 1]) {
            addFlatRect(rwyGroup, 3.2, 1.1, side * (halfW - 1.6), 0.06, z, markingMat, 7);
          }
        }

        // Threshold white corner L-markers at both ends
        for (const endSign of [-1, 1]) {
          for (const side of [-1, 1]) {
            addFlatRect(rwyGroup, 2.2, 12, side * (halfW - 1.4), 0.06, endSign * (halfL - 7), markingMat, 7);
            addFlatRect(rwyGroup, 8.5, 2.0, side * (halfW - 4.6), 0.06, endSign * (halfL - 1.6), markingMat, 7);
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
        const papiY = rwy.elevationM + 2.4;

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
      const visScale = Math.max(1, Math.min(7.5, horizDist / 750));

      for (let k = 0; k < 4; k++) {
        p.materials[k].color.copy(angleDeg >= PAPI_THRESHOLDS_DEG[k] ? COLOR_WHITE : COLOR_RED);
        p.lights[k].scale.setScalar(visScale);
      }
    }
  }

  return { group, updatePapi };
}
