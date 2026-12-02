import * as THREE from 'three';
import earcut from 'earcut';
import { DEG_TO_RAD, RAD_TO_DEG } from '../physics/atmosphere';
import { appendSmoothRibbon } from './ribbon';
import type { AirportData, AirportGroundData } from './types';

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

interface WindsockUnit {
  /** Rotates around Y to point downwind */
  yawPivot: THREE.Group;
  /** Pitches down in calm air, lifts horizontal in strong wind */
  droopPivot: THREE.Group;
  phase: number;
}

export interface AirportWorldHandle {
  group: THREE.Group;
  updatePapi(aircraftPos: THREE.Vector3): void;
  updateWindsocks(windFromDeg: number, windSpeedKt: number, timeSec: number): void;
}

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
    if (apronPos.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(apronPos, 3));
      g.computeVertexNormals();
      const m = new THREE.Mesh(
        g,
        new THREE.MeshLambertMaterial({
          color: '#808791',
          flatShading: true,
          polygonOffset: true,
          polygonOffsetFactor: -6,
          polygonOffsetUnits: -6,
        }),
      );
      m.renderOrder = 3;
      group.add(m);
    }

    const taxiPos: number[] = [];
    const taxiLinePos: number[] = [];
    for (const tw of groundData.taxiways) {
      if (tw.pts.length < 4) continue;
      const ySurf = tw.elev + 1.07;
      const yLine = tw.elev + 1.11;
      appendSmoothRibbon(tw.pts, tw.w * 0.5, () => ySurf, taxiPos, 2, 2.5);
      appendSmoothRibbon(tw.pts, 0.35, () => yLine, taxiLinePos, 2, 2.5);
    }
    if (taxiPos.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(taxiPos, 3));
      g.computeVertexNormals();
      const m = new THREE.Mesh(
        g,
        new THREE.MeshLambertMaterial({
          color: '#575e68',
          flatShading: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -7,
          polygonOffsetUnits: -7,
        }),
      );
      m.renderOrder = 4;
      group.add(m);
    }
    if (taxiLinePos.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(taxiLinePos, 3));
      g.computeVertexNormals();
      const m = new THREE.Mesh(
        g,
        new THREE.MeshBasicMaterial({
          color: '#eab308',
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -7.5,
          polygonOffsetUnits: -7.5,
        }),
      );
      m.renderOrder = 4;
      group.add(m);
    }
  }

  const poleMat = new THREE.MeshLambertMaterial({ color: '#e2e8f0', flatShading: true });
  const sockRedMat = new THREE.MeshLambertMaterial({ color: '#ef4444', flatShading: true, side: THREE.DoubleSide });
  const sockWhiteMat = new THREE.MeshLambertMaterial({ color: '#f8fafc', flatShading: true, side: THREE.DoubleSide });
  const poleGeom = new THREE.CylinderGeometry(0.16, 0.24, 9.5, 6);
  // 5 tapered red/white rings extending along local -Z (so yawPivot.rotation.y = -downwindDeg points downwind!)
  const sockSegGeoms = [
    new THREE.CylinderGeometry(0.75, 0.85, 1.0, 8, 1, true),
    new THREE.CylinderGeometry(0.64, 0.75, 1.0, 8, 1, true),
    new THREE.CylinderGeometry(0.53, 0.64, 1.0, 8, 1, true),
    new THREE.CylinderGeometry(0.42, 0.53, 1.0, 8, 1, true),
    new THREE.CylinderGeometry(0.30, 0.42, 1.0, 8, 1, true),
  ];
  for (const sg of sockSegGeoms) sg.rotateX(Math.PI / 2);

  const createWindsock = (wx: number, wy: number, wz: number, phase: number) => {
    const base = new THREE.Group();
    base.position.set(wx, wy, wz);
    const pole = new THREE.Mesh(poleGeom, poleMat);
    pole.position.y = 4.75;
    base.add(pole);

    const yawPivot = new THREE.Group();
    yawPivot.position.y = 9.3;
    const droopPivot = new THREE.Group();
    for (let s = 0; s < 5; s++) {
      const seg = new THREE.Mesh(sockSegGeoms[s], s % 2 === 0 ? sockRedMat : sockWhiteMat);
      seg.position.z = -(0.55 + s * 1.0);
      droopPivot.add(seg);
    }
    yawPivot.add(droopPivot);
    base.add(yawPivot);
    group.add(base);
    windsocks.push({ yawPivot, droopPivot, phase });
  };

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

    // Place 3D windsock(s) beside the airport's primary runway (clearly visible at takeoff & landing)
    if (ap.runways.length > 0) {
      const rwy = ap.runways[0];
      const [e0, e1] = rwy.ends;
      const rad = e0.headingDeg * DEG_TO_RAD;
      const dirX = Math.sin(rad);
      const dirZ = -Math.cos(rad);
      const rightX = -dirZ;
      const rightZ = dirX;
      const sideOffset = rwy.widthM * 0.5 + 34;

      // Put one windsock ~160 m inside each threshold on the right side (so visible right from takeoff!)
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

  function updateWindsocks(windFromDeg: number, windSpeedKt: number, timeSec: number): void {
    // Windsock points DOWNWIND (180° opposite of windFromDeg)
    const downwindRad = ((windFromDeg + 180) % 360) * DEG_TO_RAD;
    // Standard FAA/ICAO windsock extends fully horizontal at ~15 kt, droops ~70° at 0 kt
    const fill = Math.min(1, Math.max(0, windSpeedKt / 15));
    const baseDroop = -(1 - fill) * 1.22; // negative X rotation pitches -Z downward

    for (let i = 0; i < windsocks.length; i++) {
      const ws = windsocks[i];
      const flutterAmp = Math.min(0.16, (windSpeedKt / 35) * 0.14);
      const yawFlutter = Math.sin(timeSec * 4.5 + ws.phase) * flutterAmp;
      const droopFlutter = Math.sin(timeSec * 6.2 + ws.phase * 1.7) * flutterAmp * 0.65;
      ws.yawPivot.rotation.y = -downwindRad + yawFlutter;
      ws.droopPivot.rotation.x = baseDroop + droopFlutter;
    }
  }

  return { group, updatePapi, updateWindsocks };
}
