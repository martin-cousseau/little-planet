import { SUNLIT_STATIONS } from '@/engine/sunlitHubData';
import type { FeaturePanel, LifeTab } from './shared/featureUi';

export type StationId = (typeof SUNLIT_STATIONS)[number]['id'];

export interface StationAction {
  label: string;
  panel: Exclude<FeaturePanel, 'none'>;
  tab?: LifeTab;
}

/** What each corner of the conservatory opens. */
export const STATION_ACTIONS: Record<StationId, StationAction> = {
  espresso_bar: { label: 'Daily check-in', panel: 'life', tab: 'checkin' },
  living_nook: { label: 'Journal & feelings', panel: 'life', tab: 'journal' },
  goals_desk: { label: 'Project goals', panel: 'life', tab: 'goals' },
  botanical_pet_corner: { label: 'Pets', panel: 'pets' },
  reading_bookshelf: { label: 'Private journal', panel: 'life', tab: 'journal' },
  world_portal: { label: 'Trips planner', panel: 'life', tab: 'trips' },
};

/** In tiles, so a metre and a half. */
export const STATION_RADIUS = 3;
/** The mezzanine is above the ground floor, not next to it. */
const SAME_FLOOR = 1.5;

export function nearestStation(at: { x: number; y: number; z: number }): StationId | null {
  let best: { id: StationId; distance: number } | null = null;
  for (const { id, x, y, z } of SUNLIT_STATIONS) {
    const distance = Math.hypot(x - at.x, y - at.y);
    if (distance > STATION_RADIUS || Math.abs(z - at.z) > SAME_FLOOR) continue;
    if (!best || distance < best.distance) best = { id, distance };
  }
  return best?.id ?? null;
}
