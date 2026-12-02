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

export class TerrainQuery {
  readonly meta: RegionMetadata;
  readonly heights: Float32Array;
  private readonly runwayBoxes: RunwayBox[] = [];
  private readonly airportPlateaus: AirportGroundPlateau[] = [];

  constructor(
    meta: RegionMetadata,
    int16Buffer: ArrayBuffer,
    airports: AirportData[],
    groundData?: AirportGroundData,
  ) {
    this.meta = meta;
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

  sampleRawHeight(x: number, z: number): number {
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
    const eps = 12;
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
