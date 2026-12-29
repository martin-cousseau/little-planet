import type { WorldPoint } from './isoMath';
import type { WalkGrid } from './pathfinding';
import type { PetAnchorPoint } from './petAi';
import type { LayoutEdits } from './layout/resolve';
import { resolveSunlitHub, type HubStation } from './sunlitHubLevel';
import type { WorldSceneState } from './types';

/** The Sunlit Conservatory & Coffee Loft, the room that everybody starts in. */
export const ATRIUM_HUB_ID = 'sunlit-conservatory-coffee-loft';

type Spawn = WorldPoint & { dir: 'se' | 'sw' };

/**
 * On the open honey-oak floor in front of the central tree planter, turned
 * towards each other. The space owner takes the first, the partner the second.
 */
export const ATRIUM_SPAWNS: readonly [Spawn, Spawn] = [
  { x: 20.5, y: 22.5, z: 0, dir: 'se' },
  { x: 22.5, y: 21.5, z: 0, dir: 'sw' },
];

export interface AtriumWorld {
  /** Without players or pets. Spread it and add them for each frame. */
  scene: WorldSceneState;
  grid: WalkGrid;
  stations: readonly HubStation[];
  /** Where pets like to go. */
  petAnchors: readonly PetAnchorPoint[];
}

/** The room as one space has arranged it, or the default one. Everything that depends on the room comes from here. */
export function createAtriumWorld(edits?: LayoutEdits): AtriumWorld {
  const { grid, floorHeightmap, stairs, stations, petAnchors, layout } = resolveSunlitHub(edits);
  return {
    grid, stations, petAnchors,
    scene: {
      hubId: ATRIUM_HUB_ID, gridWidth: grid.width, gridHeight: grid.height,
      floorHeightmap, stairs, modularLayout: layout, furniture: [], players: [], pets: [],
    },
  };
}
