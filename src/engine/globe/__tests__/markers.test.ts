import { describe, expect, it } from 'vitest';
import {
  CLUSTER_DISTANCE_PX,
  clusterMarkers,
  hitTestMarkers,
  MARKER_HIT_RADIUS_PX,
  projectVisibleMarkers,
} from '../markers';
import type { GlobeCamera, GlobeMarker, GlobeViewport } from '../types';

const CAMERA: GlobeCamera = { centerLat: 0, centerLng: 0, zoom: 1 };
const VIEWPORT: GlobeViewport = {
  width: 800,
  height: 600,
  dpr: 2,
  cx: 400,
  cy: 300,
  radius: 240,
};

function makeMarker(
  id: string,
  lat: number,
  lng: number,
  status: GlobeMarker['status'] = 'completed',
): GlobeMarker {
  return {
    id,
    position: { lat, lng },
    countryCode: 'IS',
    status,
    archived: false,
  };
}

describe('globe markers, clustering, and hit testing', () => {
  it('excludes hidden-hemisphere markers and invalid/empty coordinates', () => {
    const markers: GlobeMarker[] = [
      makeMarker('front', 5, 5),
      makeMarker('back', 0, 170),
      makeMarker('nan-coord', Number.NaN, 0),
      makeMarker('out-of-range', 95, 10),
    ];

    const visible = projectVisibleMarkers(markers, CAMERA, VIEWPORT);
    expect(visible.map((m) => m.marker.id)).toEqual(['front']);

    const clusters = clusterMarkers(markers, CAMERA, VIEWPORT);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.ids).toEqual(['front']);
  });

  it('clusters overlapping pins within CLUSTER_DISTANCE_PX while separating distant pins', () => {
    const markers: GlobeMarker[] = [
      makeMarker('near-1', 0, 0),
      makeMarker('near-2', 0.2, 0.2), // ~1px away on 240px radius
      makeMarker('far-1', 0, 30), // >120px away
    ];

    const clusters = clusterMarkers(markers, CAMERA, VIEWPORT, null, CLUSTER_DISTANCE_PX);
    expect(clusters).toHaveLength(2);

    const grouped = clusters.find((c) => c.count === 2);
    const single = clusters.find((c) => c.count === 1);
    expect(grouped).toBeDefined();
    expect(grouped!.ids).toEqual(['near-1', 'near-2']);
    expect(single!.ids).toEqual(['far-1']);
  });

  it('hit-tests clusters within MARKER_HIT_RADIUS_PX and rejects distant clicks', () => {
    const markers: GlobeMarker[] = [makeMarker('pin-a', 0, 0)];
    const clusters = clusterMarkers(markers, CAMERA, VIEWPORT);

    const inside = hitTestMarkers(
      { x: VIEWPORT.cx + MARKER_HIT_RADIUS_PX - 2, y: VIEWPORT.cy },
      clusters,
      MARKER_HIT_RADIUS_PX,
    );
    expect(inside?.ids).toEqual(['pin-a']);

    const outside = hitTestMarkers(
      { x: VIEWPORT.cx + MARKER_HIT_RADIUS_PX + 5, y: VIEWPORT.cy },
      clusters,
      MARKER_HIT_RADIUS_PX,
    );
    expect(outside).toBeNull();
  });

  it('gives visual ordering and hit-testing priority to the selected marker', () => {
    // Place two separate pins ~24px apart (outside cluster threshold 18px, both inside hit radius 20px of midpoint).
    const markers: GlobeMarker[] = [
      makeMarker('unselected', 0, 0, 'completed'),
      makeMarker('selected-pin', 0, 5.8, 'planned'),
    ];

    const clusters = clusterMarkers(markers, CAMERA, VIEWPORT, 'selected-pin', CLUSTER_DISTANCE_PX);
    expect(clusters).toHaveLength(2);

    // Selected cluster is sorted last so it renders on top of all other markers.
    expect(clusters[clusters.length - 1]!.hasSelected).toBe(true);
    expect(clusters[clusters.length - 1]!.ids).toEqual(['selected-pin']);

    // Clicking slightly closer to 'unselected', but still within hit radius of 'selected-pin',
    // prioritizes 'selected-pin'.
    const unselectedCluster = clusters.find((c) => !c.hasSelected)!;
    const selectedCluster = clusters.find((c) => c.hasSelected)!;
    const probeX = unselectedCluster.x + (selectedCluster.x - unselectedCluster.x) * 0.4;

    const hit = hitTestMarkers({ x: probeX, y: VIEWPORT.cy }, clusters, MARKER_HIT_RADIUS_PX);
    expect(hit?.ids).toEqual(['selected-pin']);
  });
});
