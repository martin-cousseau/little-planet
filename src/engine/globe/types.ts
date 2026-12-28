export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface ProjectedPoint extends ScreenPoint {
  depth: number;
  visible: boolean;
}

export interface GlobeCamera {
  centerLat: number;
  centerLng: number;
  zoom: number;
}

export interface GlobeViewport {
  width: number;
  height: number;
  dpr: number;
  cx: number;
  cy: number;
  radius: number;
}

export type GlobeMarkerStatus = 'planned' | 'active' | 'completed';

export interface GlobeMarker {
  id: string;
  position: GeoPoint;
  countryCode: string;
  status: GlobeMarkerStatus;
  archived: boolean;
}

export interface GlobeArc {
  id: string;
  fromId: string;
  toId: string;
  from: GeoPoint;
  to: GeoPoint;
  planned: boolean;
}

export interface GlobeScene {
  visitedCountries: ReadonlySet<string>;
  plannedCountries: ReadonlySet<string>;
  markers: readonly GlobeMarker[];
  arcs: readonly GlobeArc[];
  focusedCountryCode: string | null;
  selectedTripId: string | null;
}

export interface GlobeCallbacks {
  onCountryFocus: (code: string | null) => void;
  onMarkerSelect: (ids: readonly string[]) => void;
  onInteractionChange?: (active: boolean) => void;
}

export type GeoBoundsBox = readonly [
  readonly [number, number],
  readonly [number, number],
];

export interface IndexedCountry {
  code: string | null;
  geometry: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
  bounds: GeoBoundsBox;
  boundsArea: number;
}

export interface GlobeGeography {
  countries: readonly IndexedCountry[];
  byCode: ReadonlyMap<string, IndexedCountry[]>;
  resolution: '110m' | '50m';
}

export interface CountryDetectionResult {
  code: string | null;
  confidence: number;
}

export interface CountryFocusState {
  currentCode: string | null;
  candidateCode: string | null;
  candidateSinceMs: number;
  lastSampleMs: number;
  lockedCode: string | null;
}

export interface GlobeRendererOptions {
  camera?: Partial<GlobeCamera>;
  callbacks: GlobeCallbacks;
  reducedMotion?: boolean;
  sideReservePx?: number;
  verticalReservePx?: number;
}

export const GLOBE_PALETTE = {
  deepSpace: '#050711',
  spaceSecondary: '#0B1020',
  oceanShadow: '#08223D',
  oceanMid: '#0D3B5C',
  oceanIlluminated: '#155879',
  graticule: 'rgba(131, 202, 236, 0.11)',
  unvisitedLand: '#456E73',
  visitedLand: '#73C6AC',
  focusedCountry: '#B6E9CE',
  countryBorder: 'rgba(11, 24, 38, 0.42)',
  focusedBorder: 'rgba(232, 249, 241, 0.72)',
  plannedOutline: '#D8AE78',
  currentMarkerCore: '#FFF2CB',
  currentMarkerRing: '#73C6AC',
  historicalMarker: '#F5C78C',
  plannedMarker: '#D8AE78',
  selectedHalo: '#FFF6DC',
  arcHighlight: '#F5D4A3',
  arcPlanned: 'rgba(216, 174, 120, 0.72)',
  atmosphere: '#83CAEC',
} as const;
