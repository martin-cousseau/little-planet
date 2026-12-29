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

/** The floor that a height belongs to. Boards and rugs differ from their floor by a hair. */
export function levelIdAt(elevation: number): string {
  const distance = (level: { elevationSteps: number }) => Math.abs(level.elevationSteps - elevation);
  return levelJson.levels.reduce((best, level) => (distance(level) < distance(best) ? level : best)).id;
}
