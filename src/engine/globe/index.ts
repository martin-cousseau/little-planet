export {
  DEFAULT_GLOBE_CAMERA,
  GLOBE_CAMERA,
  GlobeCameraController,
  clampZoom,
  type ActivePointer,
  type CameraStepResult,
  type GlobeCameraControllerOptions,
  type GlobeInteractionState,
} from './camera';

export {
  COUNTRY_DWELL_MS,
  MIN_REGIONAL_CONFIDENCE,
  OCEAN_DWELL_MS,
  SAMPLE_INTERVAL_MS,
  SWITCH_LEAD_CONFIDENCE,
  createCountryFocusState,
  detectVisibleCountry,
  hasPendingCountryCandidate,
  lockCountryFocus,
  shouldSampleCountry,
  stepCountryFocus,
  unlockCountryFocus,
} from './countryDetection';

export {
  ATLAS_NAME_EXCEPTION_MAP,
  buildGeography,
  countryAtPoint,
  getCountryFocusPoint,
  isPointInBounds,
  resolveAtlasCountryCode,
} from './geography';

export { GlobeRenderer } from './GlobeRenderer';

export {
  angularDistanceDegrees,
  buildChronologicalArcs,
  buildGreatCircle,
  projectVisibleArc,
  type ChronologicalStayInput,
} from './greatCircle';

export {
  CLUSTER_DISTANCE_PX,
  MARKER_HIT_RADIUS_PX,
  clusterMarkers,
  hitTestMarkers,
  isValidMarkerPosition,
  projectVisibleMarkers,
  type MarkerCluster,
  type ProjectedMarker,
} from './markers';

export {
  DEFAULT_MAX_LATITUDE,
  DEG_TO_RAD,
  HORIZON_TOLERANCE,
  RAD_TO_DEG,
  clampLatitude,
  computeEffectiveDpr,
  computeGlobeViewport,
  createOrthographicProjection,
  geoToUnitVector,
  invertPoint,
  projectPoint,
  syncOrthographicProjection,
  wrapLongitude,
  type ViewportLayoutOptions,
} from './projection';

export { createStarfield, renderStarfield, type Star } from './starfield';

export {
  GLOBE_PALETTE,
  type CountryDetectionResult,
  type CountryFocusState,
  type GeoBoundsBox,
  type GeoPoint,
  type GlobeArc,
  type GlobeCallbacks,
  type GlobeCamera,
  type GlobeGeography,
  type GlobeMarker,
  type GlobeMarkerStatus,
  type GlobeRendererOptions,
  type GlobeScene,
  type GlobeViewport,
  type IndexedCountry,
  type ProjectedPoint,
  type ScreenPoint,
} from './types';
