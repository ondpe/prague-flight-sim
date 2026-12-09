import type { DynamicTilePayload, MapPeakLabel, MapPlaceLabel } from './types';

/**
 * Compact, simplified representation of an already-flown z=12 map tile (~1.5–4 KB)
 * persisted in IndexedDB so previously explored regions across Europe render immediately
 * on the Navigation Map without re-fetching or holding full 3D tile geometry in RAM.
 */
export interface ExploredTileRecord {
  tileKey: string;
  ts: number;
  hw: number[][];
  pri: number[][];
  rail: number[][];
  urb: number[][];
  wat: number[][];
  wtr: number[][];
  places: MapPlaceLabel[];
  peaks: MapPeakLabel[];
}

function simplifyLine(pts: number[], minStepM: number): number[] {
  if (pts.length < 4) return [];
  const minSq = minStepM * minStepM;
  const out: number[] = [Math.round(pts[0]), Math.round(pts[1])];
  let lx = pts[0];
  let lz = pts[1];
  const lastIdx = pts.length - 2;
  for (let i = 2; i < lastIdx; i += 2) {
    const x = pts[i];
    const z = pts[i + 1];
    const dx = x - lx;
    const dz = z - lz;
    if (dx * dx + dz * dz >= minSq) {
      out.push(Math.round(x), Math.round(z));
      lx = x;
      lz = z;
    }
  }
  out.push(Math.round(pts[lastIdx]), Math.round(pts[lastIdx + 1]));
  return out.length >= 4 ? out : [];
}

function simplifyPoly(pts: number[], minExtentM: number, minStepM: number): number[] {
  if (pts.length < 6) return [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i], z = pts[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (Math.max(maxX - minX, maxZ - minZ) < minExtentM) return [];
  const simplified = simplifyLine(pts, minStepM);
  return simplified.length >= 6 ? simplified : [];
}

/** Compress a live z=12 DynamicTilePayload into a lightweight persistent map record */
export function simplifyTilePayload(payload: DynamicTilePayload): ExploredTileRecord {
  const hw: number[][] = [];
  const pri: number[][] = [];
  const rail: number[][] = [];

  for (let i = 0; i < payload.roads.length; i++) {
    const r = payload.roads[i];
    if (r.c === 'm' || r.c === 't') {
      const s = simplifyLine(r.p, 150);
      if (s.length >= 4) hw.push(s);
    } else if (r.c === 'p') {
      const s = simplifyLine(r.p, 190);
      if (s.length >= 4) pri.push(s);
    } else if (r.c === 'r') {
      const s = simplifyLine(r.p, 220);
      if (s.length >= 4) rail.push(s);
    }
  }

  const urb: number[][] = [];
  for (let i = 0; i < payload.urbanPolys.length; i++) {
    const s = simplifyPoly(payload.urbanPolys[i], 280, 180);
    if (s.length >= 6) urb.push(s);
  }

  const wat: number[][] = [];
  for (let i = 0; i < payload.waterPolys.length; i++) {
    const s = simplifyPoly(payload.waterPolys[i], 240, 170);
    if (s.length >= 6) wat.push(s);
  }

  const wtr: number[][] = [];
  for (let i = 0; i < payload.waterways.length; i++) {
    const s = simplifyLine(payload.waterways[i], 220);
    if (s.length >= 4) wtr.push(s);
  }

  const places = payload.places
    .filter((p) => p.cls === 'city' || p.cls === 'town')
    .map((p) => ({ ...p, x: Math.round(p.x), z: Math.round(p.z) }));

  const peaks = payload.peaks
    .slice(0, 8)
    .map((p) => ({ ...p, x: Math.round(p.x), z: Math.round(p.z) }));

  return {
    tileKey: payload.tileKey,
    ts: Date.now(),
    hw,
    pri,
    rail,
    urb,
    wat,
    wtr,
    places,
    peaks,
  };
}

const DB_NAME = 'sfs3d-explored-v1';
const STORE_NAME = 'tiles';
const MAX_EXPLORED_TILES = 2500;

/**
 * Persistent IndexedDB store for simplified explored-area map tiles.
 * Gracefully no-ops in private/restricted environments where IndexedDB is unavailable.
 */
export class ExploredMapStore {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private writesSinceTrim = 0;

  private openDb(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }
    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'tileKey' });
            store.createIndex('ts', 'ts', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  async loadAll(): Promise<ExploredTileRecord[]> {
    const db = await this.openDb();
    if (!db) return [];
    return new Promise<ExploredTileRecord[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as ExploredTileRecord[]) ?? []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  saveTile(record: ExploredTileRecord): void {
    void this.openDb().then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        this.writesSinceTrim++;
        if (this.writesSinceTrim >= 80) {
          this.writesSinceTrim = 0;
          this.trimOldest(db);
        }
      } catch {
        // Ignore quota / transient IDB errors
      }
    });
  }

  private trimOldest(db: IDBDatabase): void {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - MAX_EXPLORED_TILES;
        if (excess <= 0) return;
        let removed = 0;
        const idx = store.index('ts');
        const cursorReq = idx.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor && removed < excess) {
            cursor.delete();
            removed++;
            cursor.continue();
          }
        };
      };
    } catch {
      // Ignore
    }
  }
}
