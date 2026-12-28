import type { WorldPoint } from './isoMath';
import { buildWalkGrid, type WalkGrid } from './pathfinding';
import type { Footprint, FurniturePlacement, StairSlope, WorldSceneState } from './types';

/**
 * The University Coffee Atrium. Prop and station ids match the rows seeded by
 * ensure_player_bootstrap and tools/art-pipeline/manifest.json. The rest is
 * scenery that only exists here.
 */
export const ATRIUM_HUB_ID = 'university-coffee-atrium';
export const ATRIUM_WIDTH = 24;
export const ATRIUM_HEIGHT = 20;
export const MEZZANINE_Z = 2;
/** Rows 0 to 5 are the mezzanine. */
export const MEZZANINE_DEPTH = 6;
const STAIR_COLUMNS = [8, 9, 10];
const STAIR_ROWS = 4;

/** At the foot of the stairs. The space owner takes the first, the partner the second. */
export const ATRIUM_SPAWNS: readonly [WorldPoint, WorldPoint] = [
  { x: 9.5, y: 11.5, z: 0 },
  { x: 11.5, y: 11.5, z: 0 },
];

/** Generated shell art, passed in only for files that really exist. */
export interface AtriumArt {
  cleanPlateUrl?: string;
  topOverlayUrl?: string;
}

interface CatalogItem extends Footprint {
  color?: string;
  /** Things can stand on top, at the item's full height. */
  surface?: boolean;
  walkable?: boolean;
  layer?: FurniturePlacement['layer'];
  /** Part of the building, so the painted shell replaces it. */
  architecture?: boolean;
}

function size(width: number, depth: number, height: number, rest: Omit<CatalogItem, keyof Footprint> = {}) {
  return { width, depth, height, ...rest };
}

const CATALOG = {
  espresso_counter_oak: size(3, 1, 1.1, { color: '#b9794d', surface: true }),
  espresso_machine_mint: size(1, 1, 1),
  pastry_display_case: size(2, 1, 1.2, { color: '#b9794d', surface: true }),
  back_bar_shelf: size(3, 1, 2, { color: '#c98d5e' }),
  bar_stool_oak: size(1, 1, 0.9, { color: '#d9a06c' }),
  study_table_oval: size(3, 2, 0.9, { color: '#d9a06c', surface: true }),
  study_chair_oak: size(1, 1, 1.1, { color: '#c98d5e' }),
  cafe_table_round: size(1, 1, 0.8, { color: '#e2ad79', surface: true }),
  leather_diary_table: size(1, 1, 0.7, { color: '#c98d5e', surface: true }),
  armchair_plush: size(1, 1, 1, { color: '#d58a63' }),
  slatted_booth_sofa: size(2, 1, 1.1, { color: '#6fa394' }),
  window_seat: size(3, 1, 0.6, { color: '#87b3a3' }),
  curved_bookshelf_oak: size(2, 1, 2.2, { color: '#c98d5e' }),
  wall_corkboard: size(2, 1, 1.4),
  arched_brass_mirror: size(1, 1, 2.1),
  brass_desk_lamp: size(1, 1, 0.6),
  floor_lamp_warm: size(1, 1, 2),
  ceramic_coffee_mug: size(1, 1, 0.3),
  open_laptop: size(1, 1, 0.45),
  pet_cushion_bed: size(1, 1, 0.4),
  vintage_travel_suitcase: size(1, 1, 0.8),
  gym_locker_mat: size(1, 1, 2),
  potted_fern: size(1, 1, 1.4),
  courtyard_tree: size(1, 1, 3),
  planter_box: size(1, 3, 1),
  rug_sage: size(4, 3, 0, { color: '#9dbfae', walkable: true, layer: 'floor_decal' }),
  rug_terracotta: size(5, 4, 0, { color: '#dba283', walkable: true, layer: 'floor_decal' }),
  lamp_glow: size(4, 4, 0, { walkable: true, layer: 'floor_decal' }),
  wall_plaster: size(1, 0.3, 3, { color: '#f3dfc3', walkable: true, architecture: true }),
  window_tall: size(2, 0.01, 1.9, { walkable: true, architecture: true }),
  railing_oak: size(1, 0.06, 0.8, { walkable: true, architecture: true }),
} satisfies Record<string, CatalogItem>;

type CatalogId = keyof typeof CATALOG;
interface PlaceOptions extends Partial<Footprint> {
  rotation?: FurniturePlacement['rotation'];
  station?: string;
  color?: string;
}

function place(catalogId: CatalogId, x: number, y: number, z = 0, options: PlaceOptions = {}): FurniturePlacement {
  const { surface, walkable, layer, color, ...footprint }: CatalogItem = CATALOG[catalogId];
  const { rotation = 0, station, width, depth, height, color: tint } = options;
  const item: FurniturePlacement = {
    id: `${catalogId}@${x},${y},${z}`, catalogId, x, y, z, rotation,
    width: width ?? footprint.width, depth: depth ?? footprint.depth, height: height ?? footprint.height,
    color: tint ?? color, walkable, layer, stationId: station,
  };
  if (surface) item.stackableSurfaceZ = z + item.height;
  return item;
}

// Seats face +y, down and left on screen. These turn them the other ways.
const FACE_BACK = { rotation: 180 } as const;
const FACE_LEFT = { rotation: 90 } as const;
const FACE_RIGHT = { rotation: 270 } as const;
const M = MEZZANINE_Z;
// Walls stand just outside the grid, clear of an actor leaning on its edge.
const OUTSIDE = -0.31;
const PANE = -0.01;

function buildFurniture(): FurniturePlacement[] {
  const leftWall = { rotation: 270 } as const;
  return [
    // Walls and windows
    place('wall_plaster', 0, OUTSIDE, M, { width: ATRIUM_WIDTH }),
    place('wall_plaster', OUTSIDE, 0, M, { ...leftWall, width: MEZZANINE_DEPTH }),
    place('wall_plaster', OUTSIDE, MEZZANINE_DEPTH, 0, {
      ...leftWall, width: ATRIUM_HEIGHT - MEZZANINE_DEPTH, height: M + 3,
    }),
    ...[2, 9, 13, 18].map(x => place('window_tall', x, PANE, M + 0.7)),
    place('window_tall', PANE, 2, M + 0.7, leftWall),
    ...[7, 11.5, 15.5].map(y => place('window_tall', PANE, y, 1, { ...leftWall, height: 3 })),
    place('railing_oak', 0, MEZZANINE_DEPTH, M, { width: STAIR_COLUMNS[0]! }),
    place('railing_oak', STAIR_COLUMNS.at(-1)! + 1, MEZZANINE_DEPTH, M, {
      width: ATRIUM_WIDTH - STAIR_COLUMNS.at(-1)! - 1,
    }),

    // Rugs and pools of lamplight
    place('rug_sage', 14, 2, M, { width: 5, depth: 4 }),
    place('rug_terracotta', 17, 11, 0),
    place('rug_sage', 12, 12, 0),
    place('lamp_glow', 14, 1.5, M),
    place('lamp_glow', 5, 0, M),
    place('lamp_glow', 20, 9.5, 0),
    place('lamp_glow', 0, 12.5, 0),
    place('lamp_glow', 7.5, 15.5, 0),

    // Mezzanine study
    place('study_table_oval', 15, 3, M, { station: 'goals_quests' }),
    place('brass_desk_lamp', 15, 3, M + 0.9),
    place('open_laptop', 16, 3, M + 0.9),
    place('ceramic_coffee_mug', 17, 4, M + 0.9),
    place('wall_corkboard', 15, 1, M, { station: 'sticky_notes' }),
    place('study_chair_oak', 14, 3, M, FACE_RIGHT),
    place('study_chair_oak', 18, 4, M, FACE_LEFT),
    place('arched_brass_mirror', 3, 2, M, { station: 'wardrobe' }),
    place('curved_bookshelf_oak', 4, 0, M),
    place('curved_bookshelf_oak', 11, 0, M),
    place('curved_bookshelf_oak', 20, 0, M),
    place('floor_lamp_warm', 6, 1, M),
    place('armchair_plush', 7, 1, M),
    place('cafe_table_round', 21, 3, M),
    place('ceramic_coffee_mug', 21, 3, M + 0.8),
    place('armchair_plush', 20, 3, M, { ...FACE_RIGHT, color: '#d9b36c' }),
    place('armchair_plush', 22, 3, M, { ...FACE_LEFT, color: '#d9b36c' }),
    place('potted_fern', 0, 0, M),
    place('potted_fern', 23, 0, M),
    place('potted_fern', 12, 4, M),

    // Espresso bar
    place('espresso_counter_oak', 4, 14, 0, { station: 'daily_checkin' }),
    place('espresso_machine_mint', 5, 14, 1.1, { station: 'daily_checkin' }),
    place('pastry_display_case', 7, 14, 0, { station: 'shopping_list' }),
    place('back_bar_shelf', 4, 12, 0),
    place('bar_stool_oak', 4, 15, 0),
    place('bar_stool_oak', 6, 15, 0),

    // Window seating
    place('window_seat', 0, 11, 0, FACE_RIGHT),
    place('window_seat', 0, 15, 0, FACE_RIGHT),
    place('floor_lamp_warm', 0, 14, 0),
    place('potted_fern', 0, 10, 0),
    place('potted_fern', 0, 18, 0),
    place('gym_locker_mat', 2, 9, 0, { station: 'gym_tracker' }),

    // Courtyard. The planter hides the open side of the stairs.
    place('planter_box', 7, 6, 0),
    place('courtyard_tree', 13, 8, 0),
    place('pet_cushion_bed', 12, 9, 0, { station: 'pet_care' }),

    // Cafe tables
    place('cafe_table_round', 14, 13, 0),
    place('ceramic_coffee_mug', 14, 13, 0.8),
    place('armchair_plush', 13, 13, 0, FACE_RIGHT),
    place('armchair_plush', 15, 13, 0, FACE_LEFT),
    place('cafe_table_round', 18, 16, 0),
    place('open_laptop', 18, 16, 0.8),
    place('study_chair_oak', 17, 16, 0, FACE_RIGHT),
    place('study_chair_oak', 18, 17, 0, FACE_BACK),

    // Private nook
    place('slatted_booth_sofa', 19, 12, 0, { station: 'private_journal' }),
    place('leather_diary_table', 21, 12, 0, { station: 'cycle_tracker' }),
    place('floor_lamp_warm', 22, 11, 0),
    place('potted_fern', 23, 14, 0),
    place('curved_bookshelf_oak', 18, 7, 0),
    place('curved_bookshelf_oak', 20, 7, 0),

    // Library stacks
    place('curved_bookshelf_oak', 11, 17, 0, { station: 'trips_memories' }),
    place('vintage_travel_suitcase', 14, 17, 0, { station: 'trips_memories' }),
    place('floor_lamp_warm', 9, 17, 0),
    place('armchair_plush', 8, 17, 0),
  ];
}

export interface AtriumWorld {
  /** Without players or pets. Spread it and add them for each frame. */
  scene: WorldSceneState;
  grid: WalkGrid;
}

export function createAtriumWorld(art: AtriumArt = {}): AtriumWorld {
  const stairs: StairSlope[] = STAIR_COLUMNS.flatMap(tileX =>
    Array.from({ length: STAIR_ROWS }, (_, i) => ({
      axis: 'y' as const, tileX, tileY: MEZZANINE_DEPTH + i,
      zStart: M - i * M / STAIR_ROWS, zEnd: M - (i + 1) * M / STAIR_ROWS,
    })));
  const floorHeightmap = Array.from({ length: ATRIUM_HEIGHT }, (_, y) =>
    Array.from({ length: ATRIUM_WIDTH }, (): number => (y < MEZZANINE_DEPTH ? M : 0)));
  for (const { tileX, tileY, zStart, zEnd } of stairs) {
    floorHeightmap[tileY]![tileX] = (zStart + zEnd) / 2;
  }

  const shell = art.cleanPlateUrl !== undefined;
  const furniture = buildFurniture().filter(item =>
    !shell || !(CATALOG[item.catalogId as CatalogId] as CatalogItem).architecture);
  return {
    grid: buildWalkGrid(ATRIUM_WIDTH, ATRIUM_HEIGHT, floorHeightmap, furniture, stairs),
    scene: {
      hubId: ATRIUM_HUB_ID, renderMode: shell ? 'shell_hybrid' : 'modular_grid',
      gridWidth: ATRIUM_WIDTH, gridHeight: ATRIUM_HEIGHT, floorHeightmap, stairs,
      cleanPlateUrl: art.cleanPlateUrl, topOverlayUrl: shell ? art.topOverlayUrl : undefined,
      topOverlayElevationBand: M, furniture, players: [], pets: [], timeOfDayTint: '#ff9d4a12',
    },
  };
}
