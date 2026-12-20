import * as THREE from 'three';
import { DEG_TO_RAD, FT_TO_M, KT_TO_MPS, M_TO_FT, M_TO_NM } from '../physics/atmosphere';
import type { RegionMetadata } from './types';

export interface LiveTrafficAircraft {
  hex: string;
  callsign: string;
  type: string;
  x: number;
  y: number;
  z: number;
  altFt: number;
  gsKt: number;
  trackDeg: number;
  vsiFpm: number;
}

interface ApiTrafficRecord {
  hex: string;
  callsign: string;
  type: string;
  lat: number;
  lon: number;
  altFt: number;
  gsKt: number;
  trackDeg: number;
  vsiFpm: number;
}

interface TrackedPlane {
  data: LiveTrafficAircraft;
  /** Residual reconciliation offset smoothly blended to 0 after each ADS-B poll */
  errX: number;
  errY: number;
  errZ: number;
  lastSeenMs: number;
  mesh: THREE.Group;
  strobeMesh: THREE.Mesh;
  contrailMesh: THREE.Mesh;
  labelEl: HTMLDivElement;
  strobePhase: number;
}

const POLL_INTERVAL_MS = 45_000;
const STALE_TIMEOUT_MS = 140_000;
const MAX_LABEL_DIST_M = 18 * 1852; // 18 NM visibility for proximity callsign tags
const MAX_RENDER_DIST_M = 75 * 1852;

const FALLBACK_CALLSIGNS = [
  { call: 'DLH412', type: 'A320' },
  { call: 'RYR7842', type: 'B738' },
  { call: 'CSA618', type: 'A223' },
  { call: 'AUA314', type: 'E195' },
  { call: 'EZY4921', type: 'A319' },
  { call: 'BAW854', type: 'A320' },
  { call: 'AFR1382', type: 'A223' },
  { call: 'ITY209', type: 'A320' },
];

/**
 * Live Air Traffic Manager:
 * - Periodically fetches real-world ADS-B traffic near the player via `/api/traffic` (~every 45s)
 * - Smoothly extrapolates each aircraft along its heading, speed, and vertical rate between polls
 * - Reconciles drift smoothly without teleporting on each poll
 * - Renders lightweight 3D aircraft models + nav/strobe lights + contrails + proximity callsign tags
 */
export class AirTrafficSystem {
  readonly group = new THREE.Group();
  private readonly meta: RegionMetadata;
  private readonly mPerLon: number;
  private readonly labelLayer: HTMLDivElement;
  private readonly planes = new Map<string, TrackedPlane>();
  private readonly snapshotCache: LiveTrafficAircraft[] = [];

  private lastPollMs = 0;
  private lastPollX = Infinity;
  private lastPollZ = Infinity;
  private polling = false;
  private usingFallback = false;
  private strobeClock = 0;
  private readonly projVec = new THREE.Vector3();

  // Shared geometries & materials for ultra-low draw-call overhead
  private readonly fuselageGeo = new THREE.CylinderGeometry(1.7, 1.5, 34, 8);
  private readonly wingGeo = new THREE.BoxGeometry(34, 0.55, 5.2);
  private readonly tailFinGeo = new THREE.BoxGeometry(0.6, 7.5, 5.0);
  private readonly tailPlaneGeo = new THREE.BoxGeometry(12, 0.45, 2.8);
  private readonly lightGeo = new THREE.SphereGeometry(1.05, 6, 6);
  private readonly contrailGeo = new THREE.PlaneGeometry(5.5, 1600);

  private readonly bodyMat = new THREE.MeshLambertMaterial({ color: '#eef3f8' });
  private readonly wingMat = new THREE.MeshLambertMaterial({ color: '#cbd5e1' });
  private readonly tailMat = new THREE.MeshLambertMaterial({ color: '#1d4ed8' });
  private readonly redNavMat = new THREE.MeshBasicMaterial({ color: '#ff3b30' });
  private readonly greenNavMat = new THREE.MeshBasicMaterial({ color: '#22c55e' });
  private readonly strobeMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  private readonly contrailMat = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  constructor(meta: RegionMetadata) {
    this.meta = meta;
    this.mPerLon = 111320 * Math.cos(meta.originLat * DEG_TO_RAD);

    this.fuselageGeo.rotateX(Math.PI / 2);
    this.contrailGeo.rotateX(-Math.PI / 2);

    document.getElementById('traffic-labels-layer')?.remove();
    this.labelLayer = document.createElement('div');
    this.labelLayer.id = 'traffic-labels-layer';
    this.labelLayer.className = 'traffic-labels-layer';
    document.body.appendChild(this.labelLayer);
  }

  getAircraftSnapshot(): readonly LiveTrafficAircraft[] {
    this.snapshotCache.length = 0;
    for (const p of this.planes.values()) {
      this.snapshotCache.push(p.data);
    }
    return this.snapshotCache;
  }

  private toXZ(lat: number, lon: number): [number, number] {
    return [(lon - this.meta.originLon) * this.mPerLon, (this.meta.originLat - lat) * 111320];
  }

  private toLatLon(x: number, z: number): [number, number] {
    return [this.meta.originLat - z / 111320, this.meta.originLon + x / this.mPerLon];
  }

  private createPlaneMesh(): { mesh: THREE.Group; strobeMesh: THREE.Mesh; contrailMesh: THREE.Mesh } {
    const g = new THREE.Group();

    const fuselage = new THREE.Mesh(this.fuselageGeo, this.bodyMat);
    g.add(fuselage);

    const wing = new THREE.Mesh(this.wingGeo, this.wingMat);
    wing.position.set(0, -0.3, 1.0);
    g.add(wing);

    const tailFin = new THREE.Mesh(this.tailFinGeo, this.tailMat);
    tailFin.position.set(0, 3.8, 14.5);
    g.add(tailFin);

    const tailPlane = new THREE.Mesh(this.tailPlaneGeo, this.wingMat);
    tailPlane.position.set(0, 0.8, 15.2);
    g.add(tailPlane);

    const redNav = new THREE.Mesh(this.lightGeo, this.redNavMat);
    redNav.position.set(-17.2, -0.2, 1.2);
    g.add(redNav);

    const greenNav = new THREE.Mesh(this.lightGeo, this.greenNavMat);
    greenNav.position.set(17.2, -0.2, 1.2);
    g.add(greenNav);

    const strobeMesh = new THREE.Mesh(this.lightGeo, this.strobeMat);
    strobeMesh.position.set(0, 7.8, 14.8);
    g.add(strobeMesh);

    const contrailMesh = new THREE.Mesh(this.contrailGeo, this.contrailMat);
    contrailMesh.position.set(0, 0, 825);
    g.add(contrailMesh);

    return { mesh: g, strobeMesh, contrailMesh };
  }

  private removePlane(hex: string): void {
    const p = this.planes.get(hex);
    if (!p) return;
    this.group.remove(p.mesh);
    p.labelEl.remove();
    this.planes.delete(hex);
  }

  private upsertRecords(records: ApiTrafficRecord[], nowMs: number): void {
    for (const r of records) {
      const [nx, nz] = this.toXZ(r.lat, r.lon);
      const ny = r.altFt * FT_TO_M;
      const existing = this.planes.get(r.hex);

      if (existing) {
        // Store residual error so the plane blends smoothly to the newly polled ADS-B position
        existing.errX = existing.data.x - nx;
        existing.errY = existing.data.y - ny;
        existing.errZ = existing.data.z - nz;
        // Clamp huge stale jumps
        if (Math.hypot(existing.errX, existing.errZ) > 15000) {
          existing.errX = 0;
          existing.errY = 0;
          existing.errZ = 0;
        }
        existing.data.x = nx;
        existing.data.y = ny;
        existing.data.z = nz;
        existing.data.altFt = r.altFt;
        existing.data.gsKt = r.gsKt;
        existing.data.trackDeg = r.trackDeg;
        existing.data.vsiFpm = r.vsiFpm;
        if (r.callsign) existing.data.callsign = r.callsign;
        if (r.type) existing.data.type = r.type;
        existing.lastSeenMs = nowMs;
      } else {
        const { mesh, strobeMesh, contrailMesh } = this.createPlaneMesh();
        this.group.add(mesh);

        const labelEl = document.createElement('div');
        labelEl.className = 'traffic-tag';
        labelEl.style.display = 'none';
        this.labelLayer.appendChild(labelEl);

        this.planes.set(r.hex, {
          data: {
            hex: r.hex,
            callsign: r.callsign,
            type: r.type,
            x: nx,
            y: ny,
            z: nz,
            altFt: r.altFt,
            gsKt: r.gsKt,
            trackDeg: r.trackDeg,
            vsiFpm: r.vsiFpm,
          },
          errX: 0,
          errY: 0,
          errZ: 0,
          lastSeenMs: nowMs,
          mesh,
          strobeMesh,
          contrailMesh,
          labelEl,
          strobePhase: Math.random() * 1.4,
        });
      }
    }
  }

  /** Seed realistic regional airway traffic if live /api/traffic is offline or local-dev */
  private seedFallbackTraffic(playerX: number, playerY: number, playerZ: number, nowMs: number): void {
    const [pLat, pLon] = this.toLatLon(playerX, playerZ);
    const records: ApiTrafficRecord[] = [];
    for (let i = 0; i < FALLBACK_CALLSIGNS.length; i++) {
      const f = FALLBACK_CALLSIGNS[i];
      const angle = (i / FALLBACK_CALLSIGNS.length) * Math.PI * 2 + 0.35;
      const distKm = 10 + (i % 4) * 14;
      const dx = Math.sin(angle) * distKm * 1000;
      const dz = -Math.cos(angle) * distKm * 1000;
      const [lat, lon] = this.toLatLon(playerX + dx, playerZ + dz);
      const baseAltFt = Math.max(4500, Math.round((playerY * M_TO_FT) / 2000) * 2000 + ((i % 5) - 2) * 3000);
      const trackDeg = Math.round(((angle * 180) / Math.PI + 95 + i * 25) % 360);
      records.push({
        hex: `sim-${i}`,
        callsign: f.call,
        type: f.type,
        lat: Number.isFinite(lat) ? lat : pLat,
        lon: Number.isFinite(lon) ? lon : pLon,
        altFt: Math.min(37000, Math.max(4500, baseAltFt)),
        gsKt: baseAltFt > 18000 ? 410 + (i % 3) * 25 : 230 + (i % 3) * 20,
        trackDeg,
        vsiFpm: 0,
      });
    }
    this.upsertRecords(records, nowMs);
    this.usingFallback = true;
  }

  private async pollLiveTraffic(playerX: number, playerY: number, playerZ: number): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    const nowMs = performance.now();
    this.lastPollMs = nowMs;
    this.lastPollX = playerX;
    this.lastPollZ = playerZ;

    try {
      const [lat, lon] = this.toLatLon(playerX, playerZ);
      const res = await fetch(`/api/traffic?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&dist=85`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { aircraft?: ApiTrafficRecord[] };
      if (!Array.isArray(json.aircraft)) throw new Error('Invalid traffic payload');

      // Clear fallback planes once real live ADS-B traffic arrives
      if (this.usingFallback) {
        for (const hex of [...this.planes.keys()]) {
          if (hex.startsWith('sim-')) this.removePlane(hex);
        }
        this.usingFallback = false;
      }

      this.upsertRecords(json.aircraft, performance.now());
    } catch {
      if (this.planes.size === 0) {
        this.seedFallbackTraffic(playerX, playerY, playerZ, performance.now());
      }
    } finally {
      this.polling = false;
    }
  }

  /** Step dead-reckoning, reconciliation, 3D meshes, and projected proximity callsign labels */
  update(
    simDt: number,
    frameDt: number,
    playerX: number,
    playerY: number,
    playerZ: number,
    camera: THREE.PerspectiveCamera,
  ): void {
    const nowMs = performance.now();
    const movedSincePoll = Math.hypot(playerX - this.lastPollX, playerZ - this.lastPollZ);
    if (!this.polling && (this.lastPollMs === 0 || nowMs - this.lastPollMs >= POLL_INTERVAL_MS || movedSincePoll > 50_000)) {
      void this.pollLiveTraffic(playerX, playerY, playerZ);
    }

    this.strobeClock += frameDt;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const playerAltFt = playerY * M_TO_FT;
    const blendDecay = Math.exp(-frameDt * 0.45);

    for (const [hex, p] of this.planes) {
      const d = p.data;

      // Dead-reckon smoothly along heading, ground speed, and vertical rate
      const rad = d.trackDeg * DEG_TO_RAD;
      const spdMps = d.gsKt * KT_TO_MPS;
      d.x += Math.sin(rad) * spdMps * simDt;
      d.z += -Math.cos(rad) * spdMps * simDt;
      if (d.vsiFpm !== 0) {
        const vsMps = d.vsiFpm / 196.85;
        d.y = Math.max(250, d.y + vsMps * simDt);
        d.altFt = Math.round(d.y * M_TO_FT);
      }

      // Smoothly decay reconciliation residual
      p.errX *= blendDecay;
      p.errY *= blendDecay;
      p.errZ *= blendDecay;

      const rx = d.x + p.errX;
      const ry = d.y + p.errY;
      const rz = d.z + p.errZ;

      const distM = Math.hypot(rx - playerX, rz - playerZ);
      if ((!hex.startsWith('sim-') && nowMs - p.lastSeenMs > STALE_TIMEOUT_MS) || distM > MAX_RENDER_DIST_M * 1.3) {
        this.removePlane(hex);
        continue;
      }

      // Keep fallback traffic looping cleanly near the player
      if (hex.startsWith('sim-') && distM > 65_000) {
        d.trackDeg = (d.trackDeg + 180) % 360;
      }

      // Slightly exaggerate aircraft scale at long distances so traffic is realistically visible to the eye
      const visScale = Math.max(1.0, Math.min(4.2, 1.0 + distM / 9000));
      p.mesh.visible = distM <= MAX_RENDER_DIST_M;
      p.mesh.position.set(rx, ry, rz);
      p.mesh.rotation.set(0, -rad, 0);
      p.mesh.scale.setScalar(visScale);

      // Blinking white strobe light & high-altitude contrail (> FL240)
      const strobePhase = (this.strobeClock + p.strobePhase) % 1.35;
      p.strobeMesh.visible = strobePhase < 0.09 || (strobePhase > 0.17 && strobePhase < 0.24);
      p.contrailMesh.visible = d.altFt >= 24000;

      // Project 3D position to screen for proximity callsign tags (within 18 NM)
      if (distM <= MAX_LABEL_DIST_M && distM > 35) {
        this.projVec.set(rx, ry + 18 * visScale, rz).project(camera);
        if (
          this.projVec.z > -1 &&
          this.projVec.z < 1 &&
          this.projVec.x >= -0.96 &&
          this.projVec.x <= 0.96 &&
          this.projVec.y >= -0.92 &&
          this.projVec.y <= 0.92
        ) {
          const sx = (this.projVec.x * 0.5 + 0.5) * vw;
          const sy = (-this.projVec.y * 0.5 + 0.5) * vh - 8;
          const distNm = distM * M_TO_NM;
          const relAltFt = Math.round((d.altFt - playerAltFt) / 100) * 100;
          const altStr = d.altFt >= 6000 ? `FL${String(Math.round(d.altFt / 100)).padStart(3, '0')}` : `${Math.round(d.altFt / 100) * 100}ft`;
          const vsArrow = d.vsiFpm > 250 ? '▲' : d.vsiFpm < -250 ? '▼' : '';
          const typeStr = d.type ? ` ${d.type}` : '';
          const isClose = distNm < 3.5 && Math.abs(relAltFt) < 1500;

          p.labelEl.style.display = 'block';
          p.labelEl.style.transform = `translate(${sx.toFixed(0)}px, ${sy.toFixed(0)}px) translate(-50%, -100%)`;
          p.labelEl.classList.toggle('close', isClose);
          const nextHtml = `<span class="t-call">${d.callsign}${typeStr}</span><br><span class="t-meta">${altStr}${vsArrow} · ${distNm.toFixed(1)}NM</span>`;
          if (p.labelEl.innerHTML !== nextHtml) {
            p.labelEl.innerHTML = nextHtml;
          }
          continue;
        }
      }
      if (p.labelEl.style.display !== 'none') {
        p.labelEl.style.display = 'none';
      }
    }
  }
}
