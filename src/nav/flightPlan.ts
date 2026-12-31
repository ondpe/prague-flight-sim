import { M_TO_NM, RAD_TO_DEG } from '../physics/atmosphere';
import type { FlightDestination, FlightPlanSnapshot, FlightPlanWaypoint } from '../world/types';

/** Auto-sequence passing radius for intermediate waypoints (5 km as requested) */
export const WAYPOINT_PASS_RADIUS_M = 5000;

export interface ActiveNavLeg {
  waypoint: FlightPlanWaypoint;
  index: number;
  total: number;
  isFinalDestination: boolean;
  fromX: number;
  fromZ: number;
  distM: number;
  bearingDeg: number;
  nextWaypoint?: FlightPlanWaypoint | null;
  nextDistM?: number;
  nextBearingDeg?: number;
}

/**
 * Simple sequential Flight Plan manager:
 * - Origin is automatically derived from the selected start position.
 * - Pilot picks a destination from the map and optionally inserts intermediate waypoints.
 * - Intermediate waypoints auto-advance when flown within 5 km (WAYPOINT_PASS_RADIUS_M).
 * - Pilot can skip the active waypoint or remove individual waypoints at any time.
 */
export class FlightPlanManager {
  origin: { label: string; x: number; z: number } | null = null;
  waypoints: FlightPlanWaypoint[] = [];
  activeIndex = -1;

  private nextWpNum = 1;
  private nextId = 1;

  setOrigin(label: string, x: number, z: number): void {
    this.origin = { label, x, z };
  }

  /** Set or replace the final destination airport/runway at the end of the flight plan */
  setDestination(dest: FlightDestination): void {
    const label = `${dest.icao} ${dest.runwayIdent}`;
    const existingIdx = this.waypoints.findIndex((w) => w.destination !== undefined);
    const wp: FlightPlanWaypoint = {
      id: `wp_${this.nextId++}`,
      label,
      kind: 'airport',
      x: dest.x,
      z: dest.z,
      passed: false,
      skipped: false,
      destination: dest,
    };

    if (existingIdx !== -1) {
      this.waypoints[existingIdx] = wp;
    } else {
      this.waypoints.push(wp);
    }
    this.recomputeActiveIndex();
  }

  /**
   * Add a waypoint to the flight plan.
   * If a final airport destination already exists at the end, inserts right before it
   * so the pilot can pick destination first and still add en-route waypoints effortlessly.
   */
  addWaypoint(x: number, z: number, customLabel?: string, kind: 'waypoint' | 'airport' = 'waypoint'): FlightPlanWaypoint {
    const label = (customLabel && customLabel.trim()) || `WP${this.nextWpNum++}`;
    const wp: FlightPlanWaypoint = {
      id: `wp_${this.nextId++}`,
      label,
      kind,
      x,
      z,
      passed: false,
      skipped: false,
    };

    const destIdx = this.waypoints.findIndex((w) => w.destination !== undefined);
    if (destIdx !== -1) {
      this.waypoints.splice(destIdx, 0, wp);
    } else {
      this.waypoints.push(wp);
    }
    this.recomputeActiveIndex();
    return wp;
  }

  /** Skip the currently active waypoint and advance to the next one in sequence */
  skipActive(): boolean {
    if (this.activeIndex < 0 || this.activeIndex >= this.waypoints.length) return false;
    const cur = this.waypoints[this.activeIndex];
    cur.skipped = true;
    this.recomputeActiveIndex();
    return true;
  }

  /** Mark the currently active waypoint as passed (used when ATC proactively clears direct to next waypoint) */
  markActivePassed(): boolean {
    if (this.activeIndex < 0 || this.activeIndex >= this.waypoints.length) return false;
    const cur = this.waypoints[this.activeIndex];
    cur.passed = true;
    this.recomputeActiveIndex();
    return true;
  }

  /** Remove a specific waypoint by id */
  removeWaypoint(id: string): boolean {
    const idx = this.waypoints.findIndex((w) => w.id === id);
    if (idx === -1) return false;
    this.waypoints.splice(idx, 1);
    this.recomputeActiveIndex();
    return true;
  }

  /** Clear all waypoints & destination (keeps origin) */
  clear(): void {
    this.waypoints = [];
    this.activeIndex = -1;
    this.nextWpNum = 1;
  }

  /** Reset passed/skipped flags (e.g. when restarting from origin) */
  resetProgress(): void {
    for (const w of this.waypoints) {
      w.passed = false;
      w.skipped = false;
    }
    this.recomputeActiveIndex();
  }

  getDestination(): FlightDestination | null {
    for (let i = this.waypoints.length - 1; i >= 0; i--) {
      if (this.waypoints[i].destination) return this.waypoints[i].destination!;
    }
    return null;
  }

  getActiveWaypoint(): FlightPlanWaypoint | null {
    if (this.activeIndex < 0 || this.activeIndex >= this.waypoints.length) return null;
    return this.waypoints[this.activeIndex];
  }

  /**
   * Check whether the aircraft has entered the 5 km pass radius of the active waypoint.
   * Returns true if the active waypoint sequenced to the next leg.
   */
  updatePosition(acX: number, acZ: number): boolean {
    const wp = this.getActiveWaypoint();
    if (!wp) return false;

    const distM = Math.hypot(wp.x - acX, wp.z - acZ);
    const isFinalAirport = this.activeIndex === this.waypoints.length - 1 && wp.destination !== undefined;

    // Auto-sequence intermediate waypoints (and non-airport final waypoints) when within 5 km
    if (!isFinalAirport && distM <= WAYPOINT_PASS_RADIUS_M) {
      wp.passed = true;
      this.recomputeActiveIndex();
      return true;
    }
    return false;
  }

  getActiveLeg(acX: number, acZ: number): ActiveNavLeg | null {
    const wp = this.getActiveWaypoint();
    if (!wp) return null;

    let fromX = this.origin?.x ?? acX;
    let fromZ = this.origin?.z ?? acZ;
    for (let i = this.activeIndex - 1; i >= 0; i--) {
      const prev = this.waypoints[i];
      if (!prev.skipped) {
        fromX = prev.x;
        fromZ = prev.z;
        break;
      }
    }

    const dx = wp.x - acX;
    const dz = wp.z - acZ;
    const distM = Math.hypot(dx, dz);
    const bearingDeg = ((Math.atan2(dx, -dz) * RAD_TO_DEG) + 360) % 360;
    const isFinalDestination = this.activeIndex === this.waypoints.length - 1 && wp.destination !== undefined;

    let nextWaypoint: FlightPlanWaypoint | null = null;
    let nextDistM: number | undefined;
    let nextBearingDeg: number | undefined;
    for (let i = this.activeIndex + 1; i < this.waypoints.length; i++) {
      const cand = this.waypoints[i];
      if (!cand.passed && !cand.skipped) {
        nextWaypoint = cand;
        const ndx = cand.x - acX;
        const ndz = cand.z - acZ;
        nextDistM = Math.hypot(ndx, ndz);
        nextBearingDeg = ((Math.atan2(ndx, -ndz) * RAD_TO_DEG) + 360) % 360;
        break;
      }
    }

    return {
      waypoint: wp,
      index: this.activeIndex,
      total: this.waypoints.length,
      isFinalDestination,
      fromX,
      fromZ,
      distM,
      bearingDeg,
      nextWaypoint,
      nextDistM,
      nextBearingDeg,
    };
  }

  getHudSummary(acX: number, acZ: number): string | null {
    const leg = this.getActiveLeg(acX, acZ);
    if (!leg) return null;
    const distNm = leg.distM * M_TO_NM;
    const brgStr = String(Math.round(leg.bearingDeg) % 360).padStart(3, '0');
    const stepTag = leg.total > 1 ? ` [${leg.index + 1}/${leg.total}]` : '';
    return `▸ ${leg.waypoint.label} • ${distNm.toFixed(1)} NM • ${brgStr}°${stepTag}`;
  }

  getTotalRemainingNm(acX: number, acZ: number): number {
    if (this.activeIndex < 0) return 0;
    let totalM = 0;
    let prevX = acX;
    let prevZ = acZ;
    for (let i = this.activeIndex; i < this.waypoints.length; i++) {
      const w = this.waypoints[i];
      if (w.passed || w.skipped) continue;
      totalM += Math.hypot(w.x - prevX, w.z - prevZ);
      prevX = w.x;
      prevZ = w.z;
    }
    return totalM * M_TO_NM;
  }

  getSnapshot(): FlightPlanSnapshot {
    return {
      origin: this.origin ? { ...this.origin } : null,
      waypoints: this.waypoints.map((w) => ({ ...w })),
      activeIndex: this.activeIndex,
    };
  }

  private recomputeActiveIndex(): void {
    this.activeIndex = this.waypoints.findIndex((w) => !w.passed && !w.skipped);
  }
}
