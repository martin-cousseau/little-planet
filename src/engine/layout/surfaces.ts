import { assemblyOfMember } from './definitions';
import level from '@/data/sunlitHubLevel.json';
import type { SunlitHubLevel } from '../sunlitHubLevel';

export const MATERIALS = {
  stone: ['Stone', 'item_7_terrace_stone_tile', 4],
  deck: ['Deck', 'item_9_mezzanine_deck_tile', 2],
  oak: ['Honey oak', 'item_21_honey_oak_floor_tile', 6],
  lounge: ['Lounge wood', 'item_22_lounge_wood_floor_tile', 6],
  plank: ['Planks', 'item_23_mezzanine_plank_floor_tile', 6],
  ceramic: ['Ceramic', 'item_24_patterned_ceramic_floor_tile', 6],
  coffee: ['Coffee bar', 'item_25_coffee_bar_wood_inset_tile', 6],
  bistro: ['Bistro', 'item_26_bistro_wood_inset_tile', 6],
} as const;

export type SurfaceValue = keyof typeof MATERIALS | null;
export type Surfaces = Record<string, { value: SurfaceValue; revision: number }>;
export type SurfaceOp = { kind: 'surface.set'; key: string; value: SurfaceValue; baseRevision: number };

export const edges = level.segments.filter(({ id }) => assemblyOfMember(id)?.placement === 'edge');

export const floorKey = (id: string, x: number, y: number) => `f:${id}:${x}:${y}`;

export interface FloorCell {
  levelId: string;
  x: number;
  y: number;
}

type FloorSource = Pick<SunlitHubLevel, 'levels' | 'stairs'>;

function deriveFloorCells(source: FloorSource): Map<string, FloorCell> {
  // As in deriveFloors, the top base floor owns the tile centre. A deck has its own layer.
  const floors = new Map<string, FloorCell>();
  for (const floor of [...source.levels].sort((a, b) => a.elevationSteps - b.elevationSteps)) {
    for (const region of floor.tileRegions) {
      for (let y = Math.ceil(region.y - 0.5); y + 0.5 < region.y + region.depth; y++) {
        for (let x = Math.ceil(region.x - 0.5); x + 0.5 < region.x + region.width; x++) {
          floors.set(`${floor.floorRenderLayer}:${x}:${y}`, { levelId: floor.id, x, y });
        }
      }
    }
  }
  const cells = new Map([...floors.values()].map(cell => [floorKey(cell.levelId, cell.x, cell.y), cell]));
  for (const stair of source.stairs) {
    for (const { tileX, tileY } of stair.tiles) {
      for (const id of [stair.fromLevel, stair.toLevel]) cells.delete(floorKey(id, tileX, tileY));
    }
  }
  return cells;
}

export const floorCells = deriveFloorCells(level as unknown as FloorSource);

const dynamicFloorCells = new WeakMap<FloorSource, Map<string, FloorCell>>();

/** Floor cells of a resolved level (accounts for reshaped lounge platform and moved stairs). */
export function floorCellsOf(source: FloorSource): Map<string, FloorCell> {
  let cells = dynamicFloorCells.get(source);
  if (!cells) {
    cells = deriveFloorCells(source);
    dynamicFloorCells.set(source, cells);
  }
  return cells;
}

export function surfaceLevel(key: string, value: SurfaceValue) {
  return value === null || Object.hasOwn(MATERIALS, value) ? floorCells.get(key)?.levelId : undefined;
}

export function surfaceLevelIn(source: FloorSource, key: string, value: SurfaceValue) {
  return value === null || Object.hasOwn(MATERIALS, value) ? floorCellsOf(source).get(key)?.levelId : undefined;
}
