import levelJson from '@/data/sunlitHubLevel.json';
import type { LayoutEdits } from '@/engine/layout/resolve';
import type { WalkGrid } from '@/engine/pathfinding';
import { resolveWalkGrid } from '@/engine/sunlitHubLevel';

/** The room as the shared layout sees it, so that the browser and the route judge a spot the same way. */

/** Where one can walk in a space with these edits, or on the default map. Without any furniture. */
export function layoutGrid(edits?: LayoutEdits): WalkGrid {
  return resolveWalkGrid(edits);
}

/** The floors of the default map, from the lowest to the highest. */
export const LAYOUT_LEVELS: readonly { id: string; elevation: number }[] = levelJson.levels
  .map(({ id, elevationSteps }) => ({ id, elevation: elevationSteps }))
  .sort((a, b) => a.elevation - b.elevation);

const stairLevels = new Map(levelJson.stairs.flatMap(({ fromLevel, toLevel, tiles }) =>
  tiles.map(({ tileX, tileY }) => [`${tileX},${tileY}`, [fromLevel, toLevel]] as const)));

/** The two floors that a stair tile connects. */
export function stairLevelsAt(x: number, y: number): readonly string[] {
  return stairLevels.get(`${x},${y}`) ?? [];
}

/** The floor that a height belongs to. Boards and rugs differ from their floor by a hair. */
export function levelIdAt(elevation: number): string {
  const distance = (level: { elevationSteps: number }) => Math.abs(level.elevationSteps - elevation);
  return levelJson.levels.reduce((best, level) => (distance(level) < distance(best) ? level : best)).id;
}
