import levelJson from '@/data/sunlitHubLevel.json';
import { createAtriumWorld } from '@/engine/atriumWorld';
import type { WalkGrid } from '@/engine/pathfinding';

/**
 * The room as the shared layout sees it. This is the only place where layouts
 * touch the engine, so that the browser and the route judge a spot the same way.
 */

let grid: WalkGrid | undefined;

/** The floor plan of the default map, built once per process. */
export function layoutGrid(): WalkGrid {
  return (grid ??= createAtriumWorld().grid);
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
