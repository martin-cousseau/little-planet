import { TILE_WIDTH, type WorldPoint } from './isoMath';
import { buildWalkGrid, type WalkGrid } from './pathfinding';
import {
  SUNLIT_COLS, SUNLIT_ELEVATION, SUNLIT_ROWS, SUNLIT_STAIRS, SUNLIT_STATIONS, SUNLIT_WALKABLE,
} from './sunlitHubData';
import type { PlatePlacement, StairSlope, WorldSceneState } from './types';

/**
 * The Sunlit Conservatory & Coffee Loft: the Gemini Nano Banana 3 plate and the
 * walk map of its floor, calibrated from the Three.js 7-pass greybox it was painted over.
 */
export const ATRIUM_HUB_ID = 'sunlit-conservatory-coffee-loft';
export const ATRIUM_PLATE_URL = '/assets/hubs/sunlit-hub.webp';
/** Foreground rails, front walls and the garden arch, cut from the same plate. */
export const ATRIUM_RAILS_URL = '/assets/hubs/sunlit-hub-rails.webp';
/** Lossless 16-bit foot-row depth + overhead mask for pixel-accurate occlusion. */
export const ATRIUM_DEPTH_URL = '/assets/hubs/sunlit-hub-depth.png';

/*
 * Calibration. The greybox camera is a 2:1 dimetric orthographic view at 32 px/m
 * on a 1280 × 720 logical frame; the plate is that frame at 2.1× (2688 × 1512).
 * One engine tile is one 0.5 m grid cell, so a logical pixel is 2·√2 world pixels
 * and a plate pixel is 2·√2 / 2.1. Engine x follows Three.js +X (screen
 * south-east), engine y follows Three.js +Z (screen south-west), and tile (0, 0)
 * starts at the back corner of the grid, world (-11, -9).
 * One metre of height is 32·cos 30° logical pixels, i.e. 2.4495 elevation steps.
 */
const PLATE_PIXELS_PER_LOGICAL = 2.1;
const LOGICAL_ORIGIN = { u: 606.060966, v: 170.00683 };

export const SUNLIT_ELEVATION_PER_METRE = 2.4494897427831783;

export const ATRIUM_PLATE: PlatePlacement = {
  width: 2688,
  height: 1512,
  originX: LOGICAL_ORIGIN.u * PLATE_PIXELS_PER_LOGICAL,
  originY: LOGICAL_ORIGIN.v * PLATE_PIXELS_PER_LOGICAL,
  scale: (TILE_WIDTH / 2) / (0.5 * (32 / Math.SQRT2)) / PLATE_PIXELS_PER_LOGICAL,
  // The building and its garden terrace, without the flat green backdrop.
  building: { left: 135 * PLATE_PIXELS_PER_LOGICAL, top: 30 * PLATE_PIXELS_PER_LOGICAL, right: 1131 * PLATE_PIXELS_PER_LOGICAL, bottom: 673 * PLATE_PIXELS_PER_LOGICAL },
};

const SIZE_X = SUNLIT_COLS;
const SIZE_Y = SUNLIT_ROWS;

type Spawn = WorldPoint & { dir: 'se' | 'sw' };

/**
 * On the open honey-oak floor in front of the central tree planter, turned
 * towards each other. The space owner takes the first, the partner the second.
 */
export const ATRIUM_SPAWNS: readonly [Spawn, Spawn] = [
  { x: 20.5, y: 22.5, z: 0, dir: 'se' },
  { x: 22.5, y: 21.5, z: 0, dir: 'sw' },
];

/** Where the hub's stations stand, in engine tile coordinates. */
export const ATRIUM_STATIONS = SUNLIT_STATIONS;

/** Replaces the plate, or adds a painting of what hangs in front of the avatars. */
export interface AtriumArt {
  cleanPlateUrl?: string;
  topOverlayUrl?: string;
  depthMapUrl?: string;
}

export interface AtriumWorld {
  /** Without players or pets. Spread it and add them for each frame. */
  scene: WorldSceneState;
  grid: WalkGrid;
}

export function createAtriumWorld(art: AtriumArt = {}): AtriumWorld {
  const stairs: StairSlope[] = SUNLIT_STAIRS.map(s => ({ ...s }));
  const floorHeightmap = SUNLIT_ELEVATION.map((row, y) => row.map((z, x) => {
    const slope = stairs.find(s => s.tileX === x && s.tileY === y);
    return slope ? (slope.zStart + slope.zEnd) / 2 : z;
  }));
  const grid = buildWalkGrid(SIZE_X, SIZE_Y, floorHeightmap, [], stairs);
  for (const tile of grid.tiles.flat()) tile.walkable = SUNLIT_WALKABLE[tile.y]![tile.x] === '1';
  return {
    grid,
    scene: {
      hubId: ATRIUM_HUB_ID, renderMode: 'shell_hybrid', gridWidth: SIZE_X, gridHeight: SIZE_Y,
      floorHeightmap, stairs, cleanPlateUrl: art.cleanPlateUrl ?? ATRIUM_PLATE_URL,
      topOverlayUrl: art.topOverlayUrl ?? ATRIUM_RAILS_URL, depthMapUrl: art.depthMapUrl ?? ATRIUM_DEPTH_URL, plate: ATRIUM_PLATE, furniture: [],
      players: [], pets: [],
    },
  };
}
