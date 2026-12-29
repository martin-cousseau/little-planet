import type { HubStation, StationId } from '@/engine/sunlitHubLevel';
import type { FeaturePanel, LifeTab } from './shared/featureUi';
import { onSameFloor } from './shared/sameFloor';

export interface StationAction {
  label: string;
  panel: Exclude<FeaturePanel, 'none'>;
  tab?: LifeTab;
}

/** What each corner of the conservatory opens. */
export const STATION_ACTIONS: Record<StationId, StationAction> = {
  espresso_bar: { label: 'Daily check-in', panel: 'life', tab: 'checkin' },
  living_nook: { label: 'Journal & feelings', panel: 'life', tab: 'journal' },
  goals_desk: { label: 'Goals & Tasks', panel: 'life', tab: 'goals' },
  botanical_pet_corner: { label: 'Pets', panel: 'pets' },
  reading_bookshelf: { label: 'Journal', panel: 'life', tab: 'journal' },
  world_portal: { label: 'Trips planner', panel: 'life', tab: 'trips' },
};

/** In tiles, so a metre and a half. */
export const STATION_RADIUS = 3;

export function nearestStation(
  stations: readonly HubStation[], at: { x: number; y: number; z: number },
): StationId | null {
  let best: { id: StationId; distance: number } | null = null;
  for (const { id, x, y, z } of stations) {
    const distance = Math.hypot(x - at.x, y - at.y);
    if (distance > STATION_RADIUS || !onSameFloor(z, at.z)) continue;
    if (!best || distance < best.distance) best = { id, distance };
  }
  return best?.id ?? null;
}
