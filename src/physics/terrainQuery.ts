import type { AirportData, RegionMetadata } from '../world/types';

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

export class TerrainQuery {
  readonly meta: RegionMetadata;
  readonly heights: Float32Array;
  private readonly runwayBoxes: RunwayBox[] = [];

  constructor(meta: RegionMetadata, int16Buffer: ArrayBuffer, airports: AirportData[]) {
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
  }

  sampleRawHeight(x: number, z: number): number {
    const { halfSizeM, gridSize, stepM } = this.meta;
    const gx = (x + halfSizeM) / stepM;
    const gz = (z + halfSizeM) / stepM;
    const ix = Math.max(0, Math.min(gridSize - 2, Math.floor(gx)));
    const iz = Math.max(0, Math.min(gridSize - 2, Math.floor(gz)));
    const fx = Math.max(0, Math.min(1, gx - ix));
    const fz = Math.max(0, Math.min(1, gz - iz));
    const h00 = this.heights[iz * gridSize + ix];
    const h10 = this.heights[iz * gridSize + ix + 1];
    const h01 = this.heights[(iz + 1) * gridSize + ix];
    const h11 = this.heights[(iz + 1) * gridSize + ix + 1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
  }

  sample(x: number, z: number): GroundSample {
    // Check runway surfaces first for exact flat elevation and paved rolling grip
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
