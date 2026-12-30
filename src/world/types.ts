export interface RegionMetadata {
  region: string;
  originLat: number;
  originLon: number;
  halfSizeX: number;
  halfSizeZ: number;
  gridX: number;
  gridZ: number;
  stepX: number;
  stepZ: number;
  elevationScale: number;
  minElevM: number;
  maxElevM: number;
}

export interface IlsSpec {
  ident: string;
  freqMhz: number;
  glideslopeDeg: number;
}

export interface RunwayEndData {
  ident: string;
  x: number;
  z: number;
  headingDeg: number;
  papi: boolean;
  ils: IlsSpec | null;
}

export interface RunwayData {
  id: string;
  surface: 'paved' | 'grass';
  lengthM: number;
  widthM: number;
  elevationM: number;
  ends: [RunwayEndData, RunwayEndData];
}

export interface AirportData {
  icao: string;
  name: string;
  type: string;
  lat: number;
  lon: number;
  x: number;
  z: number;
  elevationM: number;
  runways: RunwayData[];
}

export interface InfraData {
  water: number[][];
  waterways: number[][];
  /** Road/rail polylines: m=motorway, t=trunk, p=primary, s=secondary, r=rail */
  roads: { c: 'm' | 't' | 'p' | 's' | 'r'; p: number[] }[];
}

export interface CoverData {
  forest: number[][];
  urban: number[][];
}

export interface OverviewData {
  water: number[][];
  waterways: number[][];
  roads: { c: 'm' | 't'; p: number[] }[];
  urban: number[][];
}

export interface MapPlaceLabel {
  name: string;
  cls: 'city' | 'town' | 'village';
  x: number;
  z: number;
  rank: number;
}

export interface MapPeakLabel {
  name: string;
  eleM: number;
  x: number;
  z: number;
}

export interface DynamicTilePayload {
  tileKey: string;
  tx: number;
  ty: number;
  /** m=motorway, t=trunk, p=primary, s=secondary, e=tertiary, l=minor/local, r=rail, tr=transit/tram */
  roads: { c: 'm' | 't' | 'p' | 's' | 'e' | 'l' | 'r' | 'tr'; p: number[] }[];
  urbanPolys: number[][];
  waterPolys: number[][];
  waterways: number[][];
  places: MapPlaceLabel[];
  peaks: MapPeakLabel[];
}

export type BuildingMode = 'auto' | 'high' | 'off';

export interface ApronData {
  icao: string;
  elev: number;
  pts: number[];
}

export interface TaxiwayData {
  icao: string;
  elev: number;
  w: number;
  pts: number[];
}

export interface AirportBuildingData {
  icao: string;
  x: number;
  z: number;
  y: number;
  w: number;
  d: number;
  h: number;
  yaw: number;
}

export interface AirportGroundData {
  aprons: ApronData[];
  taxiways: TaxiwayData[];
  buildings?: AirportBuildingData[];
}

export interface EuropeOutlineData {
  land: number[][];
  lakes: number[][];
  borders: number[][];
  rivers: number[][];
}

export interface AirspaceData {
  cls: string;
  name: string;
  lower: string;
  upper: string;
  freq?: string;
  cx: number;
  cz: number;
  pts: number[];
}

export interface FlightDestination {
  icao: string;
  airportName: string;
  runwayIdent: string;
  x: number;
  z: number;
  elevationM: number;
  headingDeg: number;
  ilsId: string | null;
  ilsFreqMhz: number | null;
}

export interface FlightPlanWaypoint {
  id: string;
  label: string;
  kind: 'waypoint' | 'airport';
  x: number;
  z: number;
  passed: boolean;
  skipped: boolean;
  destination?: FlightDestination;
}

export interface FlightPlanSnapshot {
  origin: { label: string; x: number; z: number } | null;
  waypoints: FlightPlanWaypoint[];
  activeIndex: number; // -1 if no active waypoint remains
}

export interface IlsStation {
  id: string;
  label: string;
  icao: string;
  runwayIdent: string;
  ident: string;
  freqMhz: number;
  glideslopeDeg: number;
  /** Touchdown point (300 m past threshold along runway) */
  tdzX: number;
  tdzZ: number;
  /** Threshold coordinates */
  thrX: number;
  thrZ: number;
  /** Runway elevation (m) */
  elevationM: number;
  /** Runway length (m) */
  lengthM: number;
  /** True approach course heading (deg, direction aircraft flies during landing) */
  courseDeg: number;
  /** Unit vector pointing in landing direction (from threshold toward far end) */
  dirX: number;
  dirZ: number;
  /** Unit vector pointing to pilot's right during approach */
  rightX: number;
  rightZ: number;
}
