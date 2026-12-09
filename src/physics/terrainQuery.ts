import type { AirportData, AirportGroundData, RegionMetadata } from '../world/types';

export interface GroundSample {
  heightM: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  surface: 'paved' | 'grass' | 'terrain';
}

interface RunwayBox {
  cx: number;
  cz: number;
  ux: number;
  uz: number;
  rx: number;
  rz: number;
  halfLen: number;
  halfWid: number;
  elevationM: number;
  surface: 'paved' | 'grass';
}

interface AirportGroundPlateau {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  elevationM: number;
}

export const DETAIL_DEM_ZOOM = 12;
const DEM_N = 2 ** DETAIL_DEM_ZOOM;
const DEM_RES = 256;

export class TerrainQuery {
  readonly meta: RegionMetadata;
  readonly heights: Float32Array;
  private readonly mPerLat = 111320;
  private readonly mPerLon: number;
  private readonly runwayBoxes: RunwayBox[] = [];
  private readonly airportPlateaus: AirportGroundPlateau[] = [];

  /** High-resolution (~24.5 m) streamed z=12 Terrarium DEM tiles keyed by `${tx}_${ty}` */
  private readonly demTiles = new Map<string, Float32Array>();

  constructor(
    meta: RegionMetadata,
    int16Buffer: ArrayBuffer,
    airports: AirportData[],
    groundData?: AirportGroundData,
  ) {
    this.meta = meta;
    this.mPerLon = 111320 * Math.cos((meta.originLat * Math.PI) / 180);

    const raw = new Int16Array(int16Buffer);
    this.heights = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      this.heights[i] = raw[i] * meta.elevationScale;
    }

    for (const ap of airports) {
      for (const rwy of ap.runways) {
        const [e0, e1] = rwy.ends;
        const dx = e1.x - e0.x;
        const dz = e1.z - e0.z;
        const len = Math.hypot(dx, dz);
        if (len < 1) continue;
        const ux = dx / len;
        const uz = dz / len;
        this.runwayBoxes.push({
          cx: (e0.x + e1.x) * 0.5,
          cz: (e0.z + e1.z) * 0.5,
          ux,
          uz,
          rx: -uz,
          rz: ux,
          halfLen: len * 0.5 + 30,
          halfWid: rwy.widthM * 0.5 + 12,
          elevationM: rwy.elevationM,
          surface: rwy.surface,
        });
      }
    }

    // Group apron & taxiway footprints per airport into fast flat plateau boxes for smooth taxiing
    if (groundData) {
      const byIcao = new Map<string, AirportGroundPlateau>();
      const extend = (icao: string, elev: number, pts: number[]) => {
        let p = byIcao.get(icao);
        if (!p) {
          p = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, elevationM: elev };
          byIcao.set(icao, p);
        }
        for (let i = 0; i < pts.length; i += 2) {
          const x = pts[i], z = pts[i + 1];
          if (x < p.minX) p.minX = x;
          if (x > p.maxX) p.maxX = x;
          if (z < p.minZ) p.minZ = z;
          if (z > p.maxZ) p.maxZ = z;
        }
      };
      for (const apr of groundData.aprons) extend(apr.icao, apr.elev, apr.pts);
      for (const tw of groundData.taxiways) extend(tw.icao, tw.elev, tw.pts);
      for (const p of byIcao.values()) {
        p.minX -= 25;
        p.maxX += 25;
        p.minZ -= 25;
        p.maxZ += 25;
        this.airportPlateaus.push(p);
      }
    }
  }

  /**
   * Register a streamed z=12 Terrarium DEM tile (256x256 floats, ~24.5 m spacing).
   * Smoothly flattens nearby runways & airport aprons directly inside the tile grid so
   * high-res valley/hill relief never clips through runways or taxiways.
   */
  registerDemTile(tx: number, ty: number, grid256: Float32Array): void {
    // Compute tile world bounding box
    const lon0 = (tx / DEM_N) * 360 - 180;
    const lon1 = ((tx + 1) / DEM_N) * 360 - 180;
    const latTop = (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / DEM_N))) * 180) / Math.PI;
    const latBot = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + 1)) / DEM_N))) * 180) / Math.PI;

    const minX = (lon0 - this.meta.originLon) * this.mPerLon;
    const maxX = (lon1 - this.meta.originLon) * this.mPerLon;
    const minZ = -(latTop - this.meta.originLat) * this.mPerLat;
    const maxZ = -(latBot - this.meta.originLat) * this.mPerLat;

    const pad = 1600;
    const nearRunways: RunwayBox[] = [];
    for (let i = 0; i < this.runwayBoxes.length; i++) {
      const r = this.runwayBoxes[i];
      const maxR = r.halfLen + pad;
      if (r.cx + maxR >= minX && r.cx - maxR <= maxX && r.cz + maxR >= minZ && r.cz - maxR <= maxZ) {
        nearRunways.push(r);
      }
    }
    const nearPlateaus: AirportGroundPlateau[] = [];
    for (let i = 0; i < this.airportPlateaus.length; i++) {
      const p = this.airportPlateaus[i];
      if (p.maxX + pad >= minX && p.minX - pad <= maxX && p.maxZ + pad >= minZ && p.minZ - pad <= maxZ) {
        nearPlateaus.push(p);
      }
    }

    if (nearRunways.length > 0 || nearPlateaus.length > 0) {
      const spanX = maxX - minX;
      const spanZ = maxZ - minZ;
      for (let py = 0; py < DEM_RES; py++) {
        const wz = minZ + (py / (DEM_RES - 1)) * spanZ;
        for (let px = 0; px < DEM_RES; px++) {
          const wx = minX + (px / (DEM_RES - 1)) * spanX;
          let bestW = 0;
          let targetElev = 0;

          for (let i = 0; i < nearRunways.length; i++) {
            const b = nearRunways[i];
            const vx = wx - b.cx;
            const vz = wz - b.cz;
            const along = Math.abs(vx * b.ux + vz * b.uz);
            const across = Math.abs(vx * b.rx + vz * b.rz);
            const dAlong = Math.max(0, along - (b.halfLen + 260));
            const dAcross = Math.max(0, across - (b.halfWid + 240));
            const dist = Math.hypot(dAlong, dAcross);
            if (dist < 480) {
              const w = 0.5 * (1 + Math.cos((Math.PI * dist) / 480));
              if (w > bestW) {
                bestW = w;
                targetElev = b.elevationM;
              }
            }
          }

          for (let i = 0; i < nearPlateaus.length; i++) {
            const p = nearPlateaus[i];
            const dX = Math.max(0, Math.max(p.minX - 180 - wx, wx - (p.maxX + 180)));
            const dZ = Math.max(0, Math.max(p.minZ - 180 - wz, wz - (p.maxZ + 180)));
            const dist = Math.hypot(dX, dZ);
            if (dist < 460) {
              const w = 0.5 * (1 + Math.cos((Math.PI * dist) / 460));
              if (w > bestW) {
                bestW = w;
                targetElev = p.elevationM;
              }
            }
          }

          if (bestW > 0) {
            const idx = py * DEM_RES + px;
            grid256[idx] = grid256[idx] * (1 - bestW) + targetElev * bestW;
          }
        }
      }
    }

    this.demTiles.set(`${tx}_${ty}`, grid256);
  }

  unregisterDemTile(tx: number, ty: number): void {
    this.demTiles.delete(`${tx}_${ty}`);
  }

  /** Check whether a high-res streamed z=12 DEM tile is currently registered at world (x, z) */
  hasDetailDemAt(x: number, z: number): boolean {
    if (this.demTiles.size === 0) return false;
    const lon = this.meta.originLon + x / this.mPerLon;
    const lat = this.meta.originLat - z / this.mPerLat;
    const tx = Math.floor(((lon + 180) / 360) * DEM_N);
    const latRad = (lat * Math.PI) / 180;
    const ty = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * DEM_N);
    return this.demTiles.has(`${tx}_${ty}`);
  }

  /** Fast check to keep streamed z=14 3D buildings clear of all runways & safety strips */
  isInsideRunwayStrip(x: number, z: number, padM = 35): boolean {
    for (let i = 0; i < this.runwayBoxes.length; i++) {
      const b = this.runwayBoxes[i];
      const vx = x - b.cx;
      const vz = z - b.cz;
      if (Math.abs(vx) > b.halfLen + padM + 40 || Math.abs(vz) > b.halfLen + padM + 40) continue;
      const along = Math.abs(vx * b.ux + vz * b.uz);
      const across = Math.abs(vx * b.rx + vz * b.rz);
      if (along <= b.halfLen + padM && across <= b.halfWid + padM) return true;
    }
    return false;
  }

  /** Fast check to keep streamed z=14 service/minor OSM roads from drawing across runways & aprons */
  isInsideAirportFootprint(x: number, z: number, padM = 30): boolean {
    if (this.isInsideRunwayStrip(x, z, padM)) return true;
    for (let i = 0; i < this.airportPlateaus.length; i++) {
      const p = this.airportPlateaus[i];
      if (x >= p.minX - padM && x <= p.maxX + padM && z >= p.minZ - padM && z <= p.maxZ + padM) {
        return true;
      }
    }
    return false;
  }

  /** Sample the nationwide 1 km static elevation grid (elevation.bin) */
  sampleBaseHeight(x: number, z: number): number {
    const { halfSizeX, halfSizeZ, gridX, gridZ, stepX, stepZ } = this.meta;
    const gx = (x + halfSizeX) / stepX;
    const gz = (z + halfSizeZ) / stepZ;
    const ix = Math.max(0, Math.min(gridX - 2, Math.floor(gx)));
    const iz = Math.max(0, Math.min(gridZ - 2, Math.floor(gz)));
    const fx = Math.max(0, Math.min(1, gx - ix));
    const fz = Math.max(0, Math.min(1, gz - iz));
    const h00 = this.heights[iz * gridX + ix];
    const h10 = this.heights[iz * gridX + ix + 1];
    const h01 = this.heights[(iz + 1) * gridX + ix];
    const h11 = this.heights[(iz + 1) * gridX + ix + 1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
  }

  /**
   * Sample highest-available ground elevation at (x, z):
   * uses streamed ~49 m z=11 Terrarium DEM when loaded for this tile, else falls back to 1 km base DEM.
   */
  sampleRawHeight(x: number, z: number): number {
    if (this.demTiles.size > 0) {
      const lon = this.meta.originLon + x / this.mPerLon;
      const lat = this.meta.originLat - z / this.mPerLat;
      const fxTile = ((lon + 180) / 360) * DEM_N;
      const latRad = (lat * Math.PI) / 180;
      const fyTile = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * DEM_N;
      const tx = Math.floor(fxTile);
      const ty = Math.floor(fyTile);
      const grid = this.demTiles.get(`${tx}_${ty}`);
      if (grid) {
        const px = Math.max(0, Math.min(DEM_RES - 1.001, (fxTile - tx) * (DEM_RES - 1)));
        const py = Math.max(0, Math.min(DEM_RES - 1.001, (fyTile - ty) * (DEM_RES - 1)));
        const ix = Math.floor(px);
        const iy = Math.floor(py);
        const fx = px - ix;
        const fy = py - iy;
        const i00 = iy * DEM_RES + ix;
        const h00 = grid[i00];
        const h10 = grid[i00 + 1];
        const h01 = grid[i00 + DEM_RES];
        const h11 = grid[i00 + DEM_RES + 1];
        return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
      }
    }
    return this.sampleBaseHeight(x, z);
  }

  /**
   * Sample elevation directly from a specific z=12 DEM tile (tx, ty) at normalized UV (u, v in [0..1]).
   * Guarantees exact shared border heights between neighboring tiles regardless of load order.
   */
  sampleTileDem(tx: number, ty: number, u: number, v: number, fallbackX: number, fallbackZ: number): number {
    const grid = this.demTiles.get(`${tx}_${ty}`);
    if (!grid) return this.sampleBaseHeight(fallbackX, fallbackZ);
    const px = Math.max(0, Math.min(DEM_RES - 1, u * (DEM_RES - 1)));
    const py = Math.max(0, Math.min(DEM_RES - 1, v * (DEM_RES - 1)));
    const ix = Math.min(DEM_RES - 2, Math.floor(px));
    const iy = Math.min(DEM_RES - 2, Math.floor(py));
    const fx = px - ix;
    const fy = py - iy;
    const i00 = iy * DEM_RES + ix;
    const h00 = grid[i00];
    const h10 = grid[i00 + 1];
    const h01 = grid[i00 + DEM_RES];
    const h11 = grid[i00 + DEM_RES + 1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
  }

  /** True if (x, z) is covered by the base Czechia DEM or by a loaded z=12 Terrarium DEM tile */
  hasDemTileAt(x: number, z: number): boolean {
    if (Math.abs(x) <= this.meta.halfSizeX && Math.abs(z) <= this.meta.halfSizeZ) return true;
    const lon = this.meta.originLon + x / this.mPerLon;
    const lat = this.meta.originLat - z / this.mPerLat;
    const tx = Math.floor(((lon + 180) / 360) * DEM_N);
    const latRad = (lat * Math.PI) / 180;
    const ty = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * DEM_N);
    return this.demTiles.has(`${tx}_${ty}`);
  }

  /**
   * Sample elevation for vector ribbons/buildings inside or slightly outside z=12 tile (hintTx, hintTy):
   * - Uses exact covering z=12 DEM tile if loaded.
   * - Otherwise clamps to the hint tile's own DEM border (preventing 400m vertical spikes outside Czechia!).
   */
  sampleNearestLoadedHeight(x: number, z: number, hintTx?: number, hintTy?: number): number {
    const lon = this.meta.originLon + x / this.mPerLon;
    const lat = this.meta.originLat - z / this.mPerLat;
    const fxTile = ((lon + 180) / 360) * DEM_N;
    const latRad = (lat * Math.PI) / 180;
    const fyTile = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * DEM_N;
    const tx = Math.floor(fxTile);
    const ty = Math.floor(fyTile);

    const exact = this.demTiles.get(`${tx}_${ty}`);
    if (exact) {
      return this.sampleTileDem(tx, ty, fxTile - tx, fyTile - ty, x, z);
    }
    if (hintTx !== undefined && hintTy !== undefined && this.demTiles.has(`${hintTx}_${hintTy}`)) {
      return this.sampleTileDem(hintTx, hintTy, fxTile - hintTx, fyTile - hintTy, x, z);
    }
    if (Math.abs(x) <= this.meta.halfSizeX && Math.abs(z) <= this.meta.halfSizeZ) {
      return this.sampleBaseHeight(x, z);
    }
    // Check 8 neighboring z=12 tiles before giving up
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const ntx = tx + dx;
        const nty = ty + dy;
        if (this.demTiles.has(`${ntx}_${nty}`)) {
          return this.sampleTileDem(ntx, nty, fxTile - ntx, fyTile - nty, x, z);
        }
      }
    }
    return 0;
  }

  sample(x: number, z: number): GroundSample {
    // 1. Check runway surfaces first for exact flat elevation
    for (let i = 0; i < this.runwayBoxes.length; i++) {
      const b = this.runwayBoxes[i];
      const vx = x - b.cx;
      const vz = z - b.cz;
      const along = Math.abs(vx * b.ux + vz * b.uz);
      if (along > b.halfLen) continue;
      const across = Math.abs(vx * b.rx + vz * b.rz);
      if (across <= b.halfWid) {
        return {
          heightM: b.elevationM + 1.15,
          normalX: 0,
          normalY: 1,
          normalZ: 0,
          surface: b.surface,
        };
      }
    }

    // 2. Check airport taxiway/apron plateaus for smooth taxiing off runways
    for (let i = 0; i < this.airportPlateaus.length; i++) {
      const p = this.airportPlateaus[i];
      if (x >= p.minX && x <= p.maxX && z >= p.minZ && z <= p.maxZ) {
        return {
          heightM: p.elevationM + 1.07,
          normalX: 0,
          normalY: 1,
          normalZ: 0,
          surface: 'paved',
        };
      }
    }

    const h = this.sampleRawHeight(x, z);
    const eps = 8;
    const hx = this.sampleRawHeight(x + eps, z) - this.sampleRawHeight(x - eps, z);
    const hz = this.sampleRawHeight(x, z + eps) - this.sampleRawHeight(x, z - eps);
    let nx = -hx / (2 * eps);
    let ny = 1;
    let nz = -hz / (2 * eps);
    const inv = 1 / Math.hypot(nx, ny, nz);
    nx *= inv;
    ny *= inv;
    nz *= inv;
    return { heightM: h, normalX: nx, normalY: ny, normalZ: nz, surface: 'terrain' };
  }
}
