import type { AirportData, IlsSpec, RegionMetadata, RunwayData } from './types';

/** Expanded navigable & streaming world bounds covering Europe (Lisbon/Dublin to Athens/Helsinki) */
export const EUROPE_WORLD_HALF_X = 2_200_000;
export const EUROPE_WORLD_HALF_Z = 1_800_000;

export interface EuropeanAtcSpec {
  icao: string;
  cityCz: string;
  twrName: string;
  twrFreq: string;
  appName: string;
  appFreq: string;
}

interface EuroRunwayEndSpec {
  ident: string;
  ils?: IlsSpec;
}

interface EuroRunwaySpec {
  lengthM: number;
  widthM: number;
  headingDeg: number;
  /** Lateral offset from airport center (m, perpendicular right of headingDeg) for parallel runways */
  latOffsetM?: number;
  /** Longitudinal offset from airport center (m, along headingDeg) */
  lonOffsetM?: number;
  endA: EuroRunwayEndSpec;
  endB: EuroRunwayEndSpec;
}

interface EuroAirportSpec {
  icao: string;
  name: string;
  lat: number;
  lon: number;
  elevationM: number;
  atc: Omit<EuropeanAtcSpec, 'icao'>;
  runways: EuroRunwaySpec[];
}

const EUROPEAN_AIRPORT_SPECS: EuroAirportSpec[] = [
  // ── Central Europe & Immediate Neighbors ─────────────────────────────────────
  {
    icao: 'LOWW',
    name: 'Vídeň — Vienna International (AT)',
    lat: 48.1103,
    lon: 16.5697,
    elevationM: 183,
    atc: { cityCz: 'Vídeň', twrName: 'Wien Tower', twrFreq: '119.405', appName: 'Wien Radar', appFreq: '124.550' },
    runways: [
      {
        lengthM: 3500,
        widthM: 45,
        headingDeg: 115,
        latOffsetM: -320,
        endA: { ident: '11', ils: { ident: 'OEX', freqMhz: 110.30, glideslopeDeg: 3.0 } },
        endB: { ident: '29', ils: { ident: 'OEN', freqMhz: 109.55, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3600,
        widthM: 45,
        headingDeg: 162,
        latOffsetM: 650,
        lonOffsetM: 450,
        endA: { ident: '16', ils: { ident: 'OEX', freqMhz: 108.50, glideslopeDeg: 3.0 } },
        endB: { ident: '34', ils: { ident: 'OEC', freqMhz: 108.10, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LOWI',
    name: 'Innsbruck — Kranebitten (AT)',
    lat: 47.2602,
    lon: 11.3440,
    elevationM: 581,
    atc: { cityCz: 'Innsbruck', twrName: 'Innsbruck Tower', twrFreq: '120.105', appName: 'Innsbruck Radar', appFreq: '119.275' },
    runways: [
      {
        lengthM: 2000,
        widthM: 45,
        headingDeg: 80,
        endA: { ident: '08', ils: { ident: 'OEJ', freqMhz: 109.70, glideslopeDeg: 3.5 } },
        endB: { ident: '26', ils: { ident: 'OEV', freqMhz: 111.10, glideslopeDeg: 3.5 } },
      },
    ],
  },
  {
    icao: 'LOWS',
    name: 'Salzburg — W. A. Mozart (AT)',
    lat: 47.7933,
    lon: 13.0043,
    elevationM: 430,
    atc: { cityCz: 'Salzburg', twrName: 'Salzburg Tower', twrFreq: '118.100', appName: 'Salzburg Radar', appFreq: '123.725' },
    runways: [
      {
        lengthM: 2750,
        widthM: 45,
        headingDeg: 155,
        endA: { ident: '15', ils: { ident: 'OES', freqMhz: 109.90, glideslopeDeg: 3.0 } },
        endB: { ident: '33', ils: { ident: 'OEA', freqMhz: 109.90, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LZIB',
    name: 'Bratislava — M. R. Štefánika (SK)',
    lat: 48.1702,
    lon: 17.2127,
    elevationM: 133,
    atc: { cityCz: 'Bratislava', twrName: 'Bratislava Věž', twrFreq: '118.305', appName: 'Bratislava Radar', appFreq: '120.905' },
    runways: [
      {
        lengthM: 3190,
        widthM: 45,
        headingDeg: 131,
        endA: { ident: '13', ils: { ident: 'OKR', freqMhz: 108.30, glideslopeDeg: 3.0 } },
        endB: { ident: '31', ils: { ident: 'OB', freqMhz: 110.70, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 2900,
        widthM: 60,
        headingDeg: 42,
        lonOffsetM: 220,
        endA: { ident: '04' },
        endB: { ident: '22', ils: { ident: 'OKB', freqMhz: 109.90, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LZKZ',
    name: 'Košice International (SK)',
    lat: 48.6631,
    lon: 21.2411,
    elevationM: 230,
    atc: { cityCz: 'Košice', twrName: 'Košice Věž', twrFreq: '120.405', appName: 'Košice Radar', appFreq: '120.405' },
    runways: [
      {
        lengthM: 3100,
        widthM: 45,
        headingDeg: 12,
        endA: { ident: '01', ils: { ident: 'OKS', freqMhz: 108.50, glideslopeDeg: 3.0 } },
        endB: { ident: '19' },
      },
    ],
  },
  {
    icao: 'EDDM',
    name: 'Mnichov — Munich (DE)',
    lat: 48.3538,
    lon: 11.7861,
    elevationM: 453,
    atc: { cityCz: 'Mnichov', twrName: 'München Tower', twrFreq: '118.705', appName: 'München Radar', appFreq: '120.775' },
    runways: [
      {
        lengthM: 4000,
        widthM: 60,
        headingDeg: 81,
        latOffsetM: -1150,
        lonOffsetM: -750,
        endA: { ident: '08L', ils: { ident: 'IMNE', freqMhz: 109.50, glideslopeDeg: 3.0 } },
        endB: { ident: '26R', ils: { ident: 'IMNW', freqMhz: 108.70, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 4000,
        widthM: 60,
        headingDeg: 81,
        latOffsetM: 1150,
        lonOffsetM: 750,
        endA: { ident: '08R', ils: { ident: 'IMSE', freqMhz: 109.30, glideslopeDeg: 3.0 } },
        endB: { ident: '26L', ils: { ident: 'IMSW', freqMhz: 108.30, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EDDF',
    name: 'Frankfurt am Main (DE)',
    lat: 50.0333,
    lon: 8.5706,
    elevationM: 111,
    atc: { cityCz: 'Frankfurt', twrName: 'Frankfurt Tower', twrFreq: '119.905', appName: 'Langen Radar', appFreq: '120.805' },
    runways: [
      {
        lengthM: 4000,
        widthM: 60,
        headingDeg: 69,
        latOffsetM: -260,
        endA: { ident: '07C', ils: { ident: 'IFCE', freqMhz: 110.55, glideslopeDeg: 3.0 } },
        endB: { ident: '25C', ils: { ident: 'IFCW', freqMhz: 111.55, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 4000,
        widthM: 45,
        headingDeg: 69,
        latOffsetM: 260,
        endA: { ident: '07R', ils: { ident: 'IFSE', freqMhz: 110.95, glideslopeDeg: 3.0 } },
        endB: { ident: '25L', ils: { ident: 'IFSW', freqMhz: 111.15, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EDDB',
    name: 'Berlín — Brandenburg (DE)',
    lat: 52.3667,
    lon: 13.5033,
    elevationM: 47,
    atc: { cityCz: 'Berlín', twrName: 'Berlin Tower', twrFreq: '120.030', appName: 'Bremen Radar', appFreq: '121.130' },
    runways: [
      {
        lengthM: 3600,
        widthM: 45,
        headingDeg: 70,
        latOffsetM: -950,
        endA: { ident: '07L', ils: { ident: 'IBNE', freqMhz: 110.70, glideslopeDeg: 3.0 } },
        endB: { ident: '25R', ils: { ident: 'IBNW', freqMhz: 109.90, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 4000,
        widthM: 60,
        headingDeg: 70,
        latOffsetM: 950,
        endA: { ident: '07R', ils: { ident: 'IBSE', freqMhz: 109.70, glideslopeDeg: 3.0 } },
        endB: { ident: '25L', ils: { ident: 'IBSW', freqMhz: 110.15, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EDDC',
    name: 'Drážďany — Dresden (DE)',
    lat: 51.1328,
    lon: 13.7672,
    elevationM: 230,
    atc: { cityCz: 'Drážďany', twrName: 'Dresden Tower', twrFreq: '122.930', appName: 'München Radar', appFreq: '125.875' },
    runways: [
      {
        lengthM: 2850,
        widthM: 60,
        headingDeg: 40,
        endA: { ident: '04', ils: { ident: 'IDRE', freqMhz: 109.75, glideslopeDeg: 3.0 } },
        endB: { ident: '22', ils: { ident: 'IDRW', freqMhz: 110.50, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EDDN',
    name: 'Norimberk — Nürnberg (DE)',
    lat: 49.4987,
    lon: 11.0669,
    elevationM: 319,
    atc: { cityCz: 'Norimberk', twrName: 'Nürnberg Tower', twrFreq: '118.305', appName: 'München Radar', appFreq: '119.475' },
    runways: [
      {
        lengthM: 2700,
        widthM: 45,
        headingDeg: 99,
        endA: { ident: '10', ils: { ident: 'INUE', freqMhz: 109.10, glideslopeDeg: 3.0 } },
        endB: { ident: '28', ils: { ident: 'INUW', freqMhz: 111.75, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EDDH',
    name: 'Hamburk — Hamburg (DE)',
    lat: 53.6304,
    lon: 9.9882,
    elevationM: 16,
    atc: { cityCz: 'Hamburk', twrName: 'Hamburg Tower', twrFreq: '126.855', appName: 'Bremen Radar', appFreq: '118.205' },
    runways: [
      {
        lengthM: 3250,
        widthM: 45,
        headingDeg: 49,
        endA: { ident: '05', ils: { ident: 'IHHE', freqMhz: 110.50, glideslopeDeg: 3.0 } },
        endB: { ident: '23', ils: { ident: 'IHHW', freqMhz: 111.50, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3666,
        widthM: 45,
        headingDeg: 150,
        endA: { ident: '15', ils: { ident: 'IHHS', freqMhz: 111.35, glideslopeDeg: 3.0 } },
        endB: { ident: '33', ils: { ident: 'IHHN', freqMhz: 109.90, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EPWA',
    name: 'Varšava — Chopin (PL)',
    lat: 52.1657,
    lon: 20.9671,
    elevationM: 110,
    atc: { cityCz: 'Varšava', twrName: 'Warszawa Tower', twrFreq: '118.305', appName: 'Warszawa Approach', appFreq: '128.805' },
    runways: [
      {
        lengthM: 3690,
        widthM: 60,
        headingDeg: 149,
        endA: { ident: '15', ils: { ident: 'WAW', freqMhz: 109.10, glideslopeDeg: 3.0 } },
        endB: { ident: '33', ils: { ident: 'WAS', freqMhz: 110.30, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 2800,
        widthM: 50,
        headingDeg: 112,
        endA: { ident: '11', ils: { ident: 'WA', freqMhz: 109.90, glideslopeDeg: 3.0 } },
        endB: { ident: '29' },
      },
    ],
  },
  {
    icao: 'EPKK',
    name: 'Krakov — John Paul II (PL)',
    lat: 50.0777,
    lon: 19.7848,
    elevationM: 241,
    atc: { cityCz: 'Krakov', twrName: 'Kraków Tower', twrFreq: '123.255', appName: 'Kraków Approach', appFreq: '121.080' },
    runways: [
      {
        lengthM: 2550,
        widthM: 60,
        headingDeg: 74,
        endA: { ident: '07' },
        endB: { ident: '25', ils: { ident: 'KRK', freqMhz: 110.30, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LHBP',
    name: 'Budapešť — Ferenc Liszt (HU)',
    lat: 47.4369,
    lon: 19.2556,
    elevationM: 151,
    atc: { cityCz: 'Budapešť', twrName: 'Budapest Tower', twrFreq: '118.105', appName: 'Budapest Approach', appFreq: '119.505' },
    runways: [
      {
        lengthM: 3707,
        widthM: 45,
        headingDeg: 132,
        latOffsetM: 750,
        endA: { ident: '13R', ils: { ident: 'BPR', freqMhz: 109.50, glideslopeDeg: 3.0 } },
        endB: { ident: '31L', ils: { ident: 'BPL', freqMhz: 110.50, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3010,
        widthM: 45,
        headingDeg: 132,
        latOffsetM: -750,
        endA: { ident: '13L', ils: { ident: 'BP', freqMhz: 109.15, glideslopeDeg: 3.0 } },
        endB: { ident: '31R', ils: { ident: 'BPR', freqMhz: 111.50, glideslopeDeg: 3.0 } },
      },
    ],
  },

  // ── Alps & Western Europe ────────────────────────────────────────────────────
  {
    icao: 'LSZH',
    name: 'Curych — Zürich (CH)',
    lat: 47.4647,
    lon: 8.5492,
    elevationM: 432,
    atc: { cityCz: 'Curych', twrName: 'Zürich Tower', twrFreq: '118.105', appName: 'Zürich Arrival', appFreq: '118.005' },
    runways: [
      {
        lengthM: 3700,
        widthM: 60,
        headingDeg: 156,
        endA: { ident: '16', ils: { ident: 'IZH', freqMhz: 110.50, glideslopeDeg: 3.0 } },
        endB: { ident: '34', ils: { ident: 'IZN', freqMhz: 110.75, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3300,
        widthM: 60,
        headingDeg: 136,
        latOffsetM: -520,
        lonOffsetM: -420,
        endA: { ident: '14', ils: { ident: 'IKL', freqMhz: 108.30, glideslopeDeg: 3.0 } },
        endB: { ident: '32' },
      },
    ],
  },
  {
    icao: 'LSGG',
    name: 'Ženeva — Genève (CH)',
    lat: 46.2381,
    lon: 6.1089,
    elevationM: 430,
    atc: { cityCz: 'Ženeva', twrName: 'Geneva Tower', twrFreq: '118.705', appName: 'Geneva Approach', appFreq: '131.325' },
    runways: [
      {
        lengthM: 3900,
        widthM: 50,
        headingDeg: 44,
        endA: { ident: '04', ils: { ident: 'IGV', freqMhz: 110.90, glideslopeDeg: 3.0 } },
        endB: { ident: '22', ils: { ident: 'IGE', freqMhz: 109.90, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EHAM',
    name: 'Amsterdam — Schiphol (NL)',
    lat: 52.3086,
    lon: 4.7639,
    elevationM: -3,
    atc: { cityCz: 'Amsterdam', twrName: 'Schiphol Tower', twrFreq: '119.230', appName: 'Schiphol Approach', appFreq: '119.055' },
    runways: [
      {
        lengthM: 3800,
        widthM: 60,
        headingDeg: 183,
        latOffsetM: 1850,
        lonOffsetM: -1200,
        endA: { ident: '18R', ils: { ident: 'VPH', freqMhz: 110.10, glideslopeDeg: 3.0 } },
        endB: { ident: '36L' },
      },
      {
        lengthM: 3300,
        widthM: 45,
        headingDeg: 183,
        latOffsetM: 120,
        endA: { ident: '18C', ils: { ident: 'ZWA', freqMhz: 109.50, glideslopeDeg: 3.0 } },
        endB: { ident: '36C', ils: { ident: 'ZWB', freqMhz: 108.75, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3453,
        widthM: 45,
        headingDeg: 87,
        latOffsetM: 420,
        endA: { ident: '09' },
        endB: { ident: '27', ils: { ident: 'BVB', freqMhz: 111.55, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EBBR',
    name: 'Brusel — Brussels (BE)',
    lat: 50.9014,
    lon: 4.4844,
    elevationM: 56,
    atc: { cityCz: 'Brusel', twrName: 'Brussels Tower', twrFreq: '118.605', appName: 'Brussels Approach', appFreq: '118.255' },
    runways: [
      {
        lengthM: 3638,
        widthM: 45,
        headingDeg: 67,
        latOffsetM: -520,
        endA: { ident: '07L', ils: { ident: 'IBR', freqMhz: 108.90, glideslopeDeg: 3.0 } },
        endB: { ident: '25R', ils: { ident: 'IBX', freqMhz: 110.35, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3211,
        widthM: 45,
        headingDeg: 67,
        latOffsetM: 520,
        endA: { ident: '07R' },
        endB: { ident: '25L', ils: { ident: 'IBL', freqMhz: 111.15, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LFPG',
    name: 'Paříž — Charles de Gaulle (FR)',
    lat: 49.0097,
    lon: 2.5478,
    elevationM: 119,
    atc: { cityCz: 'Paříž', twrName: 'De Gaulle Tower', twrFreq: '119.255', appName: 'De Gaulle Approach', appFreq: '118.155' },
    runways: [
      {
        lengthM: 4215,
        widthM: 45,
        headingDeg: 85,
        latOffsetM: 1150,
        endA: { ident: '08L', ils: { ident: 'CGE', freqMhz: 110.10, glideslopeDeg: 3.0 } },
        endB: { ident: '26R', ils: { ident: 'CGW', freqMhz: 109.10, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 4200,
        widthM: 45,
        headingDeg: 85,
        latOffsetM: -1150,
        endA: { ident: '09R', ils: { ident: 'DGE', freqMhz: 110.35, glideslopeDeg: 3.0 } },
        endB: { ident: '27L', ils: { ident: 'DGW', freqMhz: 111.95, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LFPO',
    name: 'Paříž — Orly (FR)',
    lat: 48.7233,
    lon: 2.3794,
    elevationM: 89,
    atc: { cityCz: 'Paříž Orly', twrName: 'Orly Tower', twrFreq: '118.705', appName: 'Orly Approach', appFreq: '123.880' },
    runways: [
      {
        lengthM: 3650,
        widthM: 45,
        headingDeg: 61,
        endA: { ident: '06', ils: { ident: 'OLN', freqMhz: 110.90, glideslopeDeg: 3.0 } },
        endB: { ident: '24', ils: { ident: 'ORE', freqMhz: 108.15, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3320,
        widthM: 45,
        headingDeg: 74,
        latOffsetM: 680,
        endA: { ident: '07', ils: { ident: 'OLE', freqMhz: 108.50, glideslopeDeg: 3.0 } },
        endB: { ident: '25', ils: { ident: 'OLO', freqMhz: 111.75, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LFMN',
    name: 'Nice — Côte d’Azur (FR)',
    lat: 43.6584,
    lon: 7.2159,
    elevationM: 4,
    atc: { cityCz: 'Nice', twrName: 'Nice Tower', twrFreq: '118.705', appName: 'Nice Approach', appFreq: '124.175' },
    runways: [
      {
        lengthM: 2960,
        widthM: 45,
        headingDeg: 43,
        latOffsetM: 180,
        endA: { ident: '04R', ils: { ident: 'NI', freqMhz: 110.70, glideslopeDeg: 3.0 } },
        endB: { ident: '22L' },
      },
      {
        lengthM: 2570,
        widthM: 45,
        headingDeg: 43,
        latOffsetM: -180,
        endA: { ident: '04L', ils: { ident: 'NC', freqMhz: 109.95, glideslopeDeg: 3.0 } },
        endB: { ident: '22R' },
      },
    ],
  },
  {
    icao: 'EGLL',
    name: 'Londýn — Heathrow (UK)',
    lat: 51.4700,
    lon: -0.4543,
    elevationM: 25,
    atc: { cityCz: 'Londýn', twrName: 'Heathrow Tower', twrFreq: '118.505', appName: 'Heathrow Director', appFreq: '119.730' },
    runways: [
      {
        lengthM: 3902,
        widthM: 50,
        headingDeg: 90,
        latOffsetM: -720,
        endA: { ident: '09L', ils: { ident: 'IAA', freqMhz: 110.30, glideslopeDeg: 3.0 } },
        endB: { ident: '27R', ils: { ident: 'IRR', freqMhz: 110.30, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3660,
        widthM: 50,
        headingDeg: 90,
        latOffsetM: 720,
        endA: { ident: '09R', ils: { ident: 'IBB', freqMhz: 109.50, glideslopeDeg: 3.0 } },
        endB: { ident: '27L', ils: { ident: 'ILL', freqMhz: 109.50, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EGKK',
    name: 'Londýn — Gatwick (UK)',
    lat: 51.1481,
    lon: -0.1903,
    elevationM: 62,
    atc: { cityCz: 'Gatwick', twrName: 'Gatwick Tower', twrFreq: '124.230', appName: 'Gatwick Director', appFreq: '126.825' },
    runways: [
      {
        lengthM: 3316,
        widthM: 45,
        headingDeg: 78,
        endA: { ident: '08R', ils: { ident: 'IGG', freqMhz: 110.90, glideslopeDeg: 3.0 } },
        endB: { ident: '26L', ils: { ident: 'IWW', freqMhz: 110.90, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EGSS',
    name: 'Londýn — Stansted (UK)',
    lat: 51.8850,
    lon: 0.2350,
    elevationM: 106,
    atc: { cityCz: 'Stansted', twrName: 'Stansted Tower', twrFreq: '123.805', appName: 'Essex Radar', appFreq: '120.625' },
    runways: [
      {
        lengthM: 3049,
        widthM: 46,
        headingDeg: 41,
        endA: { ident: '04', ils: { ident: 'ISED', freqMhz: 110.50, glideslopeDeg: 3.0 } },
        endB: { ident: '22', ils: { ident: 'ISX', freqMhz: 110.50, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EGGW',
    name: 'Londýn — Luton (UK)',
    lat: 51.8747,
    lon: -0.3683,
    elevationM: 160,
    atc: { cityCz: 'Luton', twrName: 'Luton Tower', twrFreq: '132.555', appName: 'Luton Radar', appFreq: '129.550' },
    runways: [
      {
        lengthM: 2160,
        widthM: 46,
        headingDeg: 73,
        endA: { ident: '07', ils: { ident: 'ILTN', freqMhz: 109.15, glideslopeDeg: 3.0 } },
        endB: { ident: '25', ils: { ident: 'ILJ', freqMhz: 109.15, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EGLC',
    name: 'Londýn — City (UK)',
    lat: 51.5053,
    lon: 0.0553,
    elevationM: 6,
    atc: { cityCz: 'London City', twrName: 'City Tower', twrFreq: '118.080', appName: 'Thames Director', appFreq: '132.700' },
    runways: [
      {
        lengthM: 1508,
        widthM: 30,
        headingDeg: 93,
        endA: { ident: '09', ils: { ident: 'ILST', freqMhz: 111.15, glideslopeDeg: 5.5 } },
        endB: { ident: '27', ils: { ident: 'ILSR', freqMhz: 111.15, glideslopeDeg: 5.5 } },
      },
    ],
  },
  {
    icao: 'EGMC',
    name: 'Londýn — Southend (UK)',
    lat: 51.5714,
    lon: 0.6956,
    elevationM: 15,
    atc: { cityCz: 'Southend', twrName: 'Southend Tower', twrFreq: '127.730', appName: 'Southend Radar', appFreq: '130.780' },
    runways: [
      {
        lengthM: 1856,
        widthM: 37,
        headingDeg: 55,
        endA: { ident: '05', ils: { ident: 'ISND', freqMhz: 111.35, glideslopeDeg: 3.0 } },
        endB: { ident: '23', ils: { ident: 'ISSO', freqMhz: 111.35, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EGPH',
    name: 'Edinburgh (UK)',
    lat: 55.9500,
    lon: -3.3725,
    elevationM: 41,
    atc: { cityCz: 'Edinburgh', twrName: 'Edinburgh Tower', twrFreq: '118.705', appName: 'Edinburgh Radar', appFreq: '121.205' },
    runways: [
      {
        lengthM: 2556,
        widthM: 46,
        headingDeg: 61,
        endA: { ident: '06', ils: { ident: 'IED', freqMhz: 108.90, glideslopeDeg: 3.0 } },
        endB: { ident: '24', ils: { ident: 'ITH', freqMhz: 108.90, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EGPE',
    name: 'Inverness (UK)',
    lat: 57.5425,
    lon: -4.0475,
    elevationM: 9,
    atc: { cityCz: 'Inverness', twrName: 'Inverness Tower', twrFreq: '118.405', appName: 'Inverness Radar', appFreq: '122.605' },
    runways: [
      {
        lengthM: 1887,
        widthM: 46,
        headingDeg: 52,
        endA: { ident: '05', ils: { ident: 'IINV', freqMhz: 109.75, glideslopeDeg: 3.0 } },
        endB: { ident: '23', ils: { ident: 'IVR', freqMhz: 109.75, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EGPC',
    name: 'Wick — John O’Groats (UK)',
    lat: 58.4589,
    lon: -3.0931,
    elevationM: 38,
    atc: { cityCz: 'Wick', twrName: 'Wick Tower', twrFreq: '119.705', appName: 'Wick Approach', appFreq: '119.705' },
    runways: [
      {
        lengthM: 1825,
        widthM: 45,
        headingDeg: 131,
        endA: { ident: '13' },
        endB: { ident: '31', ils: { ident: 'IWK', freqMhz: 109.10, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EGPA',
    name: 'Kirkwall — Orkneje (UK)',
    lat: 58.9578,
    lon: -2.9050,
    elevationM: 15,
    atc: { cityCz: 'Kirkwall', twrName: 'Kirkwall Tower', twrFreq: '118.305', appName: 'Kirkwall Approach', appFreq: '118.305' },
    runways: [
      {
        lengthM: 1428,
        widthM: 46,
        headingDeg: 90,
        endA: { ident: '09', ils: { ident: 'IKWL', freqMhz: 108.95, glideslopeDeg: 3.0 } },
        endB: { ident: '27', ils: { ident: 'IKW', freqMhz: 108.95, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 680,
        widthM: 18,
        headingDeg: 145,
        endA: { ident: '14' },
        endB: { ident: '32' },
      },
    ],
  },
  {
    icao: 'EIDW',
    name: 'Dublin International (IE)',
    lat: 53.4213,
    lon: -6.2701,
    elevationM: 74,
    atc: { cityCz: 'Dublin', twrName: 'Dublin Tower', twrFreq: '118.600', appName: 'Dublin Approach', appFreq: '121.100' },
    runways: [
      {
        lengthM: 2637,
        widthM: 45,
        headingDeg: 98,
        latOffsetM: 840,
        endA: { ident: '10R', ils: { ident: 'IDW', freqMhz: 111.35, glideslopeDeg: 3.0 } },
        endB: { ident: '28L', ils: { ident: 'IDE', freqMhz: 111.35, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3110,
        widthM: 45,
        headingDeg: 98,
        latOffsetM: -840,
        endA: { ident: '10L', ils: { ident: 'IDN', freqMhz: 109.55, glideslopeDeg: 3.0 } },
        endB: { ident: '28R', ils: { ident: 'IDS', freqMhz: 109.55, glideslopeDeg: 3.0 } },
      },
    ],
  },

  // ── Southern Europe ──────────────────────────────────────────────────────────
  {
    icao: 'LIMC',
    name: 'Milán — Malpensa (IT)',
    lat: 45.6306,
    lon: 8.7281,
    elevationM: 234,
    atc: { cityCz: 'Milán', twrName: 'Malpensa Tower', twrFreq: '119.005', appName: 'Milano Radar', appFreq: '126.305' },
    runways: [
      {
        lengthM: 3920,
        widthM: 60,
        headingDeg: 169,
        latOffsetM: -410,
        endA: { ident: '17L', ils: { ident: 'MLP', freqMhz: 109.90, glideslopeDeg: 3.0 } },
        endB: { ident: '35R', ils: { ident: 'MLN', freqMhz: 109.90, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3920,
        widthM: 60,
        headingDeg: 169,
        latOffsetM: 410,
        endA: { ident: '17R', ils: { ident: 'MXP', freqMhz: 109.10, glideslopeDeg: 3.0 } },
        endB: { ident: '35L', ils: { ident: 'MXL', freqMhz: 109.10, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LIRF',
    name: 'Řím — Fiumicino (IT)',
    lat: 41.8003,
    lon: 12.2389,
    elevationM: 4,
    atc: { cityCz: 'Řím', twrName: 'Fiumicino Tower', twrFreq: '118.705', appName: 'Roma Radar', appFreq: '119.205' },
    runways: [
      {
        lengthM: 3900,
        widthM: 60,
        headingDeg: 162,
        latOffsetM: 1250,
        endA: { ident: '16R', ils: { ident: 'FCO', freqMhz: 109.75, glideslopeDeg: 3.0 } },
        endB: { ident: '34L', ils: { ident: 'FCL', freqMhz: 108.90, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3900,
        widthM: 60,
        headingDeg: 162,
        latOffsetM: -1250,
        endA: { ident: '16L', ils: { ident: 'FCI', freqMhz: 110.30, glideslopeDeg: 3.0 } },
        endB: { ident: '34R', ils: { ident: 'FCR', freqMhz: 110.75, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LIRA',
    name: 'Řím — Ciampino (IT)',
    lat: 41.7994,
    lon: 12.5949,
    elevationM: 130,
    atc: { cityCz: 'Řím Ciampino', twrName: 'Ciampino Tower', twrFreq: '120.505', appName: 'Roma Radar', appFreq: '119.205' },
    runways: [
      {
        lengthM: 2207,
        widthM: 45,
        headingDeg: 153,
        endA: { ident: '15', ils: { ident: 'CI', freqMhz: 110.50, glideslopeDeg: 3.0 } },
        endB: { ident: '33' },
      },
    ],
  },
  {
    icao: 'LIME',
    name: 'Bergamo — Orio al Serio (IT)',
    lat: 45.6739,
    lon: 9.7042,
    elevationM: 238,
    atc: { cityCz: 'Bergamo', twrName: 'Bergamo Tower', twrFreq: '120.505', appName: 'Milano Radar', appFreq: '126.305' },
    runways: [
      {
        lengthM: 2937,
        widthM: 45,
        headingDeg: 104,
        endA: { ident: '10' },
        endB: { ident: '28', ils: { ident: 'ORY', freqMhz: 108.70, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LIPZ',
    name: 'Benátky — Venezia Marco Polo (IT)',
    lat: 45.5053,
    lon: 12.3519,
    elevationM: 2,
    atc: { cityCz: 'Benátky', twrName: 'Venezia Tower', twrFreq: '120.205', appName: 'Padova Radar', appFreq: '118.905' },
    runways: [
      {
        lengthM: 3300,
        widthM: 45,
        headingDeg: 42,
        latOffsetM: 100,
        endA: { ident: '04R', ils: { ident: 'VEN', freqMhz: 109.95, glideslopeDeg: 3.0 } },
        endB: { ident: '22L' },
      },
      {
        lengthM: 2780,
        widthM: 45,
        headingDeg: 42,
        latOffsetM: -100,
        endA: { ident: '04L' },
        endB: { ident: '22R' },
      },
    ],
  },
  {
    icao: 'LIPB',
    name: 'Bolzano — Dolomiti (IT)',
    lat: 46.4602,
    lon: 11.3264,
    elevationM: 240,
    atc: { cityCz: 'Bolzano', twrName: 'Bolzano Tower', twrFreq: '120.605', appName: 'Padova Radar', appFreq: '124.150' },
    runways: [
      {
        lengthM: 1462,
        widthM: 30,
        headingDeg: 12,
        endA: { ident: '01', ils: { ident: 'BZO', freqMhz: 109.75, glideslopeDeg: 3.5 } },
        endB: { ident: '19' },
      },
    ],
  },
  {
    icao: 'LIRN',
    name: 'Neapol — Napoli Capodichino (IT)',
    lat: 40.8860,
    lon: 14.2908,
    elevationM: 90,
    atc: { cityCz: 'Neapol', twrName: 'Napoli Tower', twrFreq: '118.505', appName: 'Napoli Approach', appFreq: '124.355' },
    runways: [
      {
        lengthM: 2628,
        widthM: 45,
        headingDeg: 58,
        endA: { ident: '06' },
        endB: { ident: '24', ils: { ident: 'NAP', freqMhz: 110.15, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LIBP',
    name: 'Pescara — Abruzzo (IT)',
    lat: 42.4317,
    lon: 14.1811,
    elevationM: 15,
    atc: { cityCz: 'Pescara', twrName: 'Pescara Tower', twrFreq: '118.455', appName: 'Pescara Approach', appFreq: '120.075' },
    runways: [
      {
        lengthM: 2419,
        widthM: 45,
        headingDeg: 42,
        endA: { ident: '04' },
        endB: { ident: '22', ils: { ident: 'PES', freqMhz: 109.75, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LIBD',
    name: 'Bari — Karol Wojtyła (IT)',
    lat: 41.1389,
    lon: 16.7606,
    elevationM: 54,
    atc: { cityCz: 'Bari', twrName: 'Bari Tower', twrFreq: '118.305', appName: 'Bari Approach', appFreq: '119.355' },
    runways: [
      {
        lengthM: 3000,
        widthM: 45,
        headingDeg: 70,
        endA: { ident: '07', ils: { ident: 'BRI', freqMhz: 111.35, glideslopeDeg: 3.0 } },
        endB: { ident: '25', ils: { ident: 'BAR', freqMhz: 109.10, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LIBR',
    name: 'Brindisi — Casale (IT)',
    lat: 40.6576,
    lon: 17.9470,
    elevationM: 15,
    atc: { cityCz: 'Brindisi', twrName: 'Brindisi Tower', twrFreq: '122.105', appName: 'Brindisi Approach', appFreq: '119.755' },
    runways: [
      {
        lengthM: 3048,
        widthM: 45,
        headingDeg: 135,
        endA: { ident: '13' },
        endB: { ident: '31', ils: { ident: 'BRD', freqMhz: 110.55, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 1940,
        widthM: 45,
        headingDeg: 50,
        endA: { ident: '05' },
        endB: { ident: '23' },
      },
    ],
  },
  {
    icao: 'LICJ',
    name: 'Palermo — Falcone Borsellino (IT)',
    lat: 38.1760,
    lon: 13.0910,
    elevationM: 20,
    atc: { cityCz: 'Palermo', twrName: 'Palermo Tower', twrFreq: '118.805', appName: 'Palermo Approach', appFreq: '120.205' },
    runways: [
      {
        lengthM: 3326,
        widthM: 60,
        headingDeg: 66,
        endA: { ident: '07' },
        endB: { ident: '25', ils: { ident: 'PMO', freqMhz: 109.50, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 2068,
        widthM: 45,
        headingDeg: 22,
        endA: { ident: '02' },
        endB: { ident: '20', ils: { ident: 'PRS', freqMhz: 110.15, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LICC',
    name: 'Catania — Fontanarossa (IT)',
    lat: 37.4668,
    lon: 15.0664,
    elevationM: 12,
    atc: { cityCz: 'Catania', twrName: 'Catania Tower', twrFreq: '118.705', appName: 'Catania Approach', appFreq: '119.255' },
    runways: [
      {
        lengthM: 2435,
        widthM: 45,
        headingDeg: 78,
        endA: { ident: '08', ils: { ident: 'CAT', freqMhz: 109.90, glideslopeDeg: 3.0 } },
        endB: { ident: '26' },
      },
    ],
  },
  {
    icao: 'LEBL',
    name: 'Barcelona — El Prat (ES)',
    lat: 41.2971,
    lon: 2.0785,
    elevationM: 4,
    atc: { cityCz: 'Barcelona', twrName: 'Barcelona Tower', twrFreq: '118.105', appName: 'Barcelona Approach', appFreq: '127.705' },
    runways: [
      {
        lengthM: 3352,
        widthM: 45,
        headingDeg: 65,
        latOffsetM: -680,
        endA: { ident: '06L', ils: { ident: 'BCN', freqMhz: 110.30, glideslopeDeg: 3.0 } },
        endB: { ident: '24R', ils: { ident: 'BLA', freqMhz: 110.75, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 2660,
        widthM: 60,
        headingDeg: 65,
        latOffsetM: 680,
        endA: { ident: '06R', ils: { ident: 'BLB', freqMhz: 109.50, glideslopeDeg: 3.0 } },
        endB: { ident: '24L', ils: { ident: 'BLC', freqMhz: 108.75, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LEMD',
    name: 'Madrid — Barajas (ES)',
    lat: 40.4719,
    lon: -3.5626,
    elevationM: 610,
    atc: { cityCz: 'Madrid', twrName: 'Madrid Tower', twrFreq: '118.155', appName: 'Madrid Approach', appFreq: '127.105' },
    runways: [
      {
        lengthM: 4179,
        widthM: 60,
        headingDeg: 181,
        latOffsetM: 650,
        endA: { ident: '18R', ils: { ident: 'MAA', freqMhz: 109.10, glideslopeDeg: 3.0 } },
        endB: { ident: '36L' },
      },
      {
        lengthM: 4100,
        widthM: 60,
        headingDeg: 143,
        latOffsetM: -750,
        endA: { ident: '14R' },
        endB: { ident: '32L', ils: { ident: 'MBB', freqMhz: 109.90, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LPPT',
    name: 'Lisabon — Humberto Delgado (PT)',
    lat: 38.7813,
    lon: -9.1359,
    elevationM: 114,
    atc: { cityCz: 'Lisabon', twrName: 'Lisboa Tower', twrFreq: '118.105', appName: 'Lisboa Approach', appFreq: '119.105' },
    runways: [
      {
        lengthM: 3705,
        widthM: 45,
        headingDeg: 25,
        endA: { ident: '02', ils: { ident: 'ILI', freqMhz: 109.10, glideslopeDeg: 3.0 } },
        endB: { ident: '20', ils: { ident: 'ILB', freqMhz: 109.50, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LGAV',
    name: 'Athény — Eleftherios Venizelos (GR)',
    lat: 37.9364,
    lon: 23.9445,
    elevationM: 94,
    atc: { cityCz: 'Athény', twrName: 'Athens Tower', twrFreq: '118.625', appName: 'Athens Approach', appFreq: '132.975' },
    runways: [
      {
        lengthM: 3800,
        widthM: 45,
        headingDeg: 35,
        latOffsetM: -780,
        endA: { ident: '03L', ils: { ident: 'ILW', freqMhz: 110.50, glideslopeDeg: 3.0 } },
        endB: { ident: '21R', ils: { ident: 'IRW', freqMhz: 111.10, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 4000,
        widthM: 45,
        headingDeg: 35,
        latOffsetM: 780,
        endA: { ident: '03R', ils: { ident: 'ILE', freqMhz: 111.50, glideslopeDeg: 3.0 } },
        endB: { ident: '21L', ils: { ident: 'IRE', freqMhz: 109.55, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'LDZA',
    name: 'Záhřeb — Franjo Tuđman (HR)',
    lat: 45.7429,
    lon: 16.0688,
    elevationM: 108,
    atc: { cityCz: 'Záhřeb', twrName: 'Zagreb Tower', twrFreq: '118.305', appName: 'Zagreb Radar', appFreq: '120.705' },
    runways: [
      {
        lengthM: 3252,
        widthM: 45,
        headingDeg: 47,
        endA: { ident: '04', ils: { ident: 'IZG', freqMhz: 109.50, glideslopeDeg: 3.0 } },
        endB: { ident: '22', ils: { ident: 'IZA', freqMhz: 110.30, glideslopeDeg: 3.0 } },
      },
    ],
  },

  // ── Northern Europe ──────────────────────────────────────────────────────────
  {
    icao: 'EKCH',
    name: 'Kodaň — Kastrup (DK)',
    lat: 55.6179,
    lon: 12.6560,
    elevationM: 5,
    atc: { cityCz: 'Kodaň', twrName: 'Kastrup Tower', twrFreq: '118.105', appName: 'København Approach', appFreq: '119.805' },
    runways: [
      {
        lengthM: 3600,
        widthM: 45,
        headingDeg: 41,
        latOffsetM: -520,
        endA: { ident: '04L', ils: { ident: 'IKL', freqMhz: 110.50, glideslopeDeg: 3.0 } },
        endB: { ident: '22R', ils: { ident: 'IKR', freqMhz: 110.90, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 3300,
        widthM: 45,
        headingDeg: 41,
        latOffsetM: 520,
        endA: { ident: '04R', ils: { ident: 'CH', freqMhz: 109.30, glideslopeDeg: 3.0 } },
        endB: { ident: '22L', ils: { ident: 'OXS', freqMhz: 109.50, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'ESSA',
    name: 'Stockholm — Arlanda (SE)',
    lat: 59.6519,
    lon: 17.9186,
    elevationM: 42,
    atc: { cityCz: 'Stockholm', twrName: 'Arlanda Tower', twrFreq: '118.505', appName: 'Stockholm Approach', appFreq: '126.655' },
    runways: [
      {
        lengthM: 3301,
        widthM: 45,
        headingDeg: 11,
        latOffsetM: -950,
        endA: { ident: '01L', ils: { ident: 'ALN', freqMhz: 109.90, glideslopeDeg: 3.0 } },
        endB: { ident: '19R', ils: { ident: 'ALS', freqMhz: 110.70, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 2500,
        widthM: 45,
        headingDeg: 11,
        latOffsetM: 950,
        endA: { ident: '01R', ils: { ident: 'ARE', freqMhz: 110.10, glideslopeDeg: 3.0 } },
        endB: { ident: '19L', ils: { ident: 'ARW', freqMhz: 109.55, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'ENGM',
    name: 'Oslo — Gardermoen (NO)',
    lat: 60.1939,
    lon: 11.1004,
    elevationM: 208,
    atc: { cityCz: 'Oslo', twrName: 'Gardermoen Tower', twrFreq: '118.305', appName: 'Oslo Approach', appFreq: '120.455' },
    runways: [
      {
        lengthM: 3600,
        widthM: 45,
        headingDeg: 14,
        latOffsetM: -850,
        endA: { ident: '01L', ils: { ident: 'OAW', freqMhz: 110.30, glideslopeDeg: 3.0 } },
        endB: { ident: '19R', ils: { ident: 'OSL', freqMhz: 111.95, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 2950,
        widthM: 45,
        headingDeg: 14,
        latOffsetM: 850,
        endA: { ident: '01R', ils: { ident: 'OAE', freqMhz: 110.55, glideslopeDeg: 3.0 } },
        endB: { ident: '19L', ils: { ident: 'OSR', freqMhz: 111.30, glideslopeDeg: 3.0 } },
      },
    ],
  },
  {
    icao: 'EFHK',
    name: 'Helsinky — Vantaa (FI)',
    lat: 60.3172,
    lon: 24.9633,
    elevationM: 55,
    atc: { cityCz: 'Helsinky', twrName: 'Helsinki Tower', twrFreq: '118.605', appName: 'Helsinki Radar', appFreq: '119.105' },
    runways: [
      {
        lengthM: 3500,
        widthM: 60,
        headingDeg: 42,
        endA: { ident: '04R', ils: { ident: 'HK', freqMhz: 110.30, glideslopeDeg: 3.0 } },
        endB: { ident: '22L', ils: { ident: 'HKK', freqMhz: 109.10, glideslopeDeg: 3.0 } },
      },
      {
        lengthM: 2901,
        widthM: 60,
        headingDeg: 149,
        endA: { ident: '15', ils: { ident: 'HKV', freqMhz: 110.50, glideslopeDeg: 3.0 } },
        endB: { ident: '33' },
      },
    ],
  },
];

export const EUROPE_CONTROLLED_AIRPORTS: Record<string, EuropeanAtcSpec> = Object.fromEntries(
  EUROPEAN_AIRPORT_SPECS.map((s) => [s.icao, { icao: s.icao, ...s.atc }]),
);

/**
 * Project all major European international airports into the simulator's world coordinate frame
 * so they align seamlessly with streamed z=12 AWS Terrarium DEM, VersaTiles landcover/roads,
 * and z=14 3D buildings anywhere in Europe.
 */
export function buildEuropeanAirports(meta: RegionMetadata): AirportData[] {
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos((meta.originLat * Math.PI) / 180);

  return EUROPEAN_AIRPORT_SPECS.map((spec) => {
    const cx = Math.round((spec.lon - meta.originLon) * mPerLon);
    const cz = Math.round(-(spec.lat - meta.originLat) * mPerLat);

    const runways: RunwayData[] = spec.runways.map((r) => {
      const hdgRad = (r.headingDeg * Math.PI) / 180;
      const dirX = Math.sin(hdgRad);
      const dirZ = -Math.cos(hdgRad);
      const rightX = -dirZ;
      const rightZ = dirX;

      const rCx = cx + dirX * (r.lonOffsetM ?? 0) + rightX * (r.latOffsetM ?? 0);
      const rCz = cz + dirZ * (r.lonOffsetM ?? 0) + rightZ * (r.latOffsetM ?? 0);
      const halfL = r.lengthM * 0.5;

      const recipHdg = ((r.headingDeg + 180) % 360 + 360) % 360;

      return {
        id: `${spec.icao}_${r.endA.ident}_${r.endB.ident}`,
        surface: 'paved',
        lengthM: r.lengthM,
        widthM: r.widthM,
        elevationM: spec.elevationM,
        ends: [
          {
            ident: r.endA.ident,
            x: Math.round(rCx - dirX * halfL),
            z: Math.round(rCz - dirZ * halfL),
            headingDeg: r.headingDeg,
            papi: true,
            ils: r.endA.ils ?? null,
          },
          {
            ident: r.endB.ident,
            x: Math.round(rCx + dirX * halfL),
            z: Math.round(rCz + dirZ * halfL),
            headingDeg: recipHdg,
            papi: true,
            ils: r.endB.ils ?? null,
          },
        ],
      };
    });

    return {
      icao: spec.icao,
      name: spec.name,
      type: 'large_airport',
      lat: spec.lat,
      lon: spec.lon,
      x: cx,
      z: cz,
      elevationM: spec.elevationM,
      runways,
    };
  });
}
