import { HORIZON_TOLERANCE, projectPoint } from './projection';
import type {
  GeoPoint,
  GlobeCamera,
  GlobeMarker,
  GlobeViewport,
  ScreenPoint,
} from './types';

export const CLUSTER_DISTANCE_PX = 18;
export const MARKER_HIT_RADIUS_PX = 20;

export interface ProjectedMarker {
  marker: GlobeMarker;
  x: number;
  y: number;
  depth: number;
}

export interface MarkerCluster {
  id: string;
  x: number;
  y: number;
  depth: number;
  markers: readonly GlobeMarker[];
  ids: readonly string[];
  count: number;
  hasSelected: boolean;
  hasActive: boolean;
  allPlanned: boolean;
}

interface MutableCluster {
  x: number;
  y: number;
  sumX: number;
  sumY: number;
  maxDepth: number;
  markers: GlobeMarker[];
  hasSelected: boolean;
  hasActive: boolean;
  allPlanned: boolean;
  anchorToSelected: boolean;
}

export function isValidMarkerPosition(position: GeoPoint | null | undefined): position is GeoPoint {
  if (!position) return false;
  return (
    Number.isFinite(position.lat) &&
    Number.isFinite(position.lng) &&
    position.lat >= -90 &&
    position.lat <= 90 &&
    position.lng >= -180 &&
    position.lng <= 180
  );
}

function markerPriority(marker: GlobeMarker, selectedTripId: string | null): number {
  if (selectedTripId !== null && marker.id === selectedTripId) return 0;
  if (marker.status === 'active') return 1;
  if (marker.status === 'completed') return 2;
  return 3;
}

/**
 * Projects markers onto the visible hemisphere in CSS pixels.
 * Strictly excludes invalid/missing coordinates and back-side hemisphere markers.
 */
export function projectVisibleMarkers(
  markers: readonly GlobeMarker[],
  camera: GlobeCamera,
  viewport: GlobeViewport,
): ProjectedMarker[] {
  if (viewport.radius <= 0 || markers.length === 0) {
    return [];
  }

  const visible: ProjectedMarker[] = [];

  for (const marker of markers) {
    if (!isValidMarkerPosition(marker.position)) {
      continue;
    }
    const projected = projectPoint(marker.position, camera, viewport);
    if (!projected.visible || projected.depth < -HORIZON_TOLERANCE) {
      continue;
    }
    visible.push({
      marker,
      x: projected.x,
      y: projected.y,
      depth: projected.depth,
    });
  }

  return visible;
}

/**
 * Clusters nearby visible markers in CSS pixels using a spatial hash grid.
 *
 * - Hidden hemisphere and invalid-coordinate markers are excluded.
 * - Selected markers have visual, ordering, and coordinate anchor priority.
 * - Returned clusters are ordered back-to-front with selected clusters last (drawn on top).
 */
export function clusterMarkers(
  markers: readonly GlobeMarker[],
  camera: GlobeCamera,
  viewport: GlobeViewport,
  selectedTripId: string | null = null,
  clusterDistancePx = CLUSTER_DISTANCE_PX,
): MarkerCluster[] {
  const projected = projectVisibleMarkers(markers, camera, viewport);
  if (projected.length === 0) {
    return [];
  }

  projected.sort((a, b) => {
    const prioDiff =
      markerPriority(a.marker, selectedTripId) - markerPriority(b.marker, selectedTripId);
    if (prioDiff !== 0) return prioDiff;
    if (b.depth !== a.depth) return b.depth - a.depth;
    return a.marker.id < b.marker.id ? -1 : a.marker.id > b.marker.id ? 1 : 0;
  });

  const safeDistance = Math.max(1, Number.isFinite(clusterDistancePx) ? clusterDistancePx : CLUSTER_DISTANCE_PX);
  const distSqLimit = safeDistance * safeDistance;
  const grid = new Map<string, MutableCluster[]>();
  const clusters: MutableCluster[] = [];

  const cellKey = (gx: number, gy: number) => `${gx},${gy}`;

  for (const item of projected) {
    const isSelected = selectedTripId !== null && item.marker.id === selectedTripId;
    const gx = Math.floor(item.x / safeDistance);
    const gy = Math.floor(item.y / safeDistance);

    let bestCluster: MutableCluster | null = null;
    let bestDistSq = distSqLimit;

    // Selected marker always seeds its own prioritized cluster first (since sorted first).
    if (!isSelected) {
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          const bucket = grid.get(cellKey(gx + ox, gy + oy));
          if (!bucket) continue;
          for (const candidate of bucket) {
            const dx = item.x - candidate.x;
            const dy = item.y - candidate.y;
            const dSq = dx * dx + dy * dy;
            if (dSq <= bestDistSq) {
              bestDistSq = dSq;
              bestCluster = candidate;
            }
          }
        }
      }
    }

    if (bestCluster) {
      bestCluster.markers.push(item.marker);
      bestCluster.sumX += item.x;
      bestCluster.sumY += item.y;
      if (!bestCluster.anchorToSelected) {
        bestCluster.x = bestCluster.sumX / bestCluster.markers.length;
        bestCluster.y = bestCluster.sumY / bestCluster.markers.length;
      }
      if (item.depth > bestCluster.maxDepth) {
        bestCluster.maxDepth = item.depth;
      }
      if (item.marker.status === 'active') {
        bestCluster.hasActive = true;
      }
      if (item.marker.status !== 'planned') {
        bestCluster.allPlanned = false;
      }
    } else {
      const created: MutableCluster = {
        x: item.x,
        y: item.y,
        sumX: item.x,
        sumY: item.y,
        maxDepth: item.depth,
        markers: [item.marker],
        hasSelected: isSelected,
        hasActive: item.marker.status === 'active',
        allPlanned: item.marker.status === 'planned',
        anchorToSelected: isSelected,
      };
      clusters.push(created);
      const key = cellKey(gx, gy);
      const bucket = grid.get(key);
      if (bucket) {
        bucket.push(created);
      } else {
        grid.set(key, [created]);
      }
    }
  }

  const finalized: MarkerCluster[] = clusters.map((cluster) => ({
    id: cluster.markers[0]!.id,
    x: cluster.x,
    y: cluster.y,
    depth: cluster.maxDepth,
    markers: cluster.markers,
    ids: cluster.markers.map((m) => m.id),
    count: cluster.markers.length,
    hasSelected: cluster.hasSelected,
    hasActive: cluster.hasActive,
    allPlanned: cluster.allPlanned,
  }));

  // Draw back-to-front, with active and selected clusters drawn last (highest visual priority).
  finalized.sort((a, b) => {
    if (a.hasSelected !== b.hasSelected) return a.hasSelected ? 1 : -1;
    if (a.hasActive !== b.hasActive) return a.hasActive ? 1 : -1;
    return a.depth - b.depth;
  });

  return finalized;
}

/**
 * Hit-tests screen CSS pixel coordinates against projected marker clusters.
 * Selected markers/clusters take priority when multiple clusters fall within `hitRadiusPx`.
 */
export function hitTestMarkers(
  point: ScreenPoint,
  clusters: readonly MarkerCluster[],
  hitRadiusPx = MARKER_HIT_RADIUS_PX,
): MarkerCluster | null {
  if (clusters.length === 0 || hitRadiusPx <= 0) {
    return null;
  }

  const maxDistSq = hitRadiusPx * hitRadiusPx;
  let winner: MarkerCluster | null = null;
  let winnerDistSq = Infinity;

  for (const cluster of clusters) {
    const dx = point.x - cluster.x;
    const dy = point.y - cluster.y;
    const distSq = dx * dx + dy * dy;
    if (distSq > maxDistSq) {
      continue;
    }

    if (winner === null) {
      winner = cluster;
      winnerDistSq = distSq;
      continue;
    }

    // Selected cluster always wins within the hit radius.
    if (cluster.hasSelected !== winner.hasSelected) {
      if (cluster.hasSelected) {
        winner = cluster;
        winnerDistSq = distSq;
      }
      continue;
    }

    if (distSq < winnerDistSq) {
      winner = cluster;
      winnerDistSq = distSq;
    }
  }

  return winner;
}
