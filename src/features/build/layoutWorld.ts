import levelJson from '@/data/sunlitHubLevel.json';
import type { FurnitureItem, LayoutState } from '@/engine/layout/ops';
import { editsKey, NO_EDITS, type FurnitureHost, type LayoutEdits } from '@/engine/layout/resolve';
import { tabletopsOf, type SmallThing, type TableTop } from '@/engine/layout/tabletops';
import { bareRoom } from '@/engine/layout/validate';
import type { WalkGrid } from '@/engine/pathfinding';
import { arrangeLevel, resolveWalkGrid, type SunlitHubLevel } from '@/engine/sunlitHubLevel';
import { findCatalogItem } from './catalog';

/** The room as the shared layout sees it, so that the browser and the route judge a spot the same way. */

/** The floors of the default map, from the lowest to the highest. */
export const LAYOUT_LEVELS: readonly { id: string; elevation: number }[] = levelJson.levels
  .map(({ id, elevationSteps }) => ({ id, elevation: elevationSteps }))
  .sort((a, b) => a.elevation - b.elevation);

export const levelElevation = (levelId: string) => LAYOUT_LEVELS.find(({ id }) => id === levelId)?.elevation ?? 0;

const stairLevelsByLevel = new WeakMap<SunlitHubLevel, Map<string, readonly string[]>>();

function stairLevelsMap(level: SunlitHubLevel): Map<string, readonly string[]> {
  let map = stairLevelsByLevel.get(level);
  if (!map) {
    map = new Map(level.stairs.flatMap(({ fromLevel, toLevel, tiles }) =>
      tiles.map(({ tileX, tileY }) => [`${tileX},${tileY}`, [fromLevel, toLevel]] as const)));
    stairLevelsByLevel.set(level, map);
  }
  return map;
}

/** The two floors that a stair tile connects (reflects moved stairs and steps). */
export function stairLevelsAt(x: number, y: number, edits: LayoutEdits = NO_EDITS): readonly string[] {
  return stairLevelsMap(arrangeLevel(edits)).get(`${x},${y}`) ?? [];
}

/** The floor that a height belongs to. Boards and rugs differ from their floor by a hair. */
export function levelIdAt(elevation: number): string {
  const distance = (level: { elevationSteps: number }) => Math.abs(level.elevationSteps - elevation);
  return levelJson.levels.reduce((best, level) => (distance(level) < distance(best) ? level : best)).id;
}

const DECKS = levelJson.levels.filter(({ floorRenderLayer }) => floorRenderLayer === 'mezzanine');

/** Whether a floor lies above others, like the loft. */
export const isDeck = (levelId: string) => DECKS.some(({ id }) => id === levelId);

/** The room that something is put into. Only the floor is needed for what stands on it. */
export interface BuildRoom {
  grid: WalkGrid;
  /** The default map if they are missing. */
  edits?: LayoutEdits;
  /** The floor without anything on it that can be moved, for a rug. The same as `grid` if it is missing. */
  bare?: WalkGrid;
  /** The tables of the map, and what stands on them. */
  tops?: readonly TableTop[];
  things?: readonly SmallThing[];
}

const rooms = new WeakMap<LayoutEdits, BuildRoom>();

export function layoutRoom(edits: LayoutEdits): BuildRoom {
  let room = rooms.get(edits);
  if (!room) rooms.set(edits, room = { grid: resolveWalkGrid(edits), edits, bare: bareRoom(edits), ...tabletopsOf(edits) });
  return room;
}

/** The floor of a row, also of one from before rows said so: things could only be put on the highest one then. */
export function levelOfRow({ level_id, tile_x, tile_y, elevation }: Pick<FurnitureItem, 'tile_x' | 'tile_y' | 'elevation'> & {
  level_id?: string | null;
}): string {
  return level_id ?? levelIdAt(bareRoom().tiles[tile_y]?.[tile_x]?.elevation ?? elevation);
}

/** The rooms of the last few layouts. An edit is looked at several times on its way: as a preview, a plan and a change. */
const recent = new Map<string, LayoutEdits>();
const MAX_RECENT = 8;

/**
 * What a layout says about the map itself, with the furniture that carries a part of it.
 * The same object as before for a layout that gives the same map.
 */
export function layoutEdits(
  { objects, deletedObjectIds, surfaces, platforms, furniture }: Pick<
    LayoutState, 'objects' | 'deletedObjectIds' | 'surfaces' | 'platforms' | 'furniture'
  >,
): LayoutEdits {
  const wanted = new Set(objects.flatMap((object) =>
    (object.state === 'placed' && object.host_key?.startsWith('u:') ? [object.host_key.slice(2)] : [])));
  const hosts = wanted.size === 0 ? [] : furniture.flatMap((row): FurnitureHost[] => {
    const item = findCatalogItem(row.catalog_item_id);
    if (!wanted.has(row.id) || row.stored || item?.surface === undefined) return [];
    const { width, depth } = item.footprint;
    return [{
      id: row.id, levelId: levelOfRow(row), x: row.tile_x, y: row.tile_y, width, depth,
      turned: row.rotation % 2 === 1, surface: item.surface,
    }];
  });
  const edits = { objects, deletedObjectIds, surfaces, platforms, ...(hosts.length > 0 && { hosts }) };
  const key = editsKey(edits);
  if (key === editsKey(NO_EDITS)) return NO_EDITS;
  const known = recent.get(key) ?? edits;
  recent.delete(key);
  recent.set(key, known);
  if (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value!);
  return known;
}
