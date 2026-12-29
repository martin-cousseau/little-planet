import { memo, useMemo } from 'react';
import type { WalkGrid } from '@/engine/pathfinding';
import { furnitureTiles, levelTiles, tilesPath } from './buildGrid';
import type { LayoutPlacement } from './layoutContracts';
import type { Hand } from './buildStore';

interface TileGridProps {
  grid: WalkGrid;
  level: string;
  placements: readonly LayoutPlacement[];
  hand: Pick<Hand, 'item' | 'placementId'> | null;
}

/**
 * The real tiles of one floor in world pixels, so that they stay on the map at
 * every zoom. One path for each kind keeps this at a handful of elements.
 */
export const TileGrid = memo(function TileGrid({ grid, level, placements, hand }: TileGridProps) {
  const room = useMemo(() => {
    const { open, blocked, stairs, landings } = levelTiles(grid, level);
    const path = (tiles: typeof open) => tilesPath(grid, tiles, level);
    return { open: path(open), blocked: path(blocked), stairs: path(stairs), landing: path(landings) };
  }, [grid, level]);
  const item = hand?.item;
  const ignoreId = hand?.placementId;
  const taken = useMemo(
    () => tilesPath(grid, furnitureTiles(grid, placements, level, item, ignoreId), level),
    [grid, placements, level, item, ignoreId],
  );
  return (
    <svg
      aria-hidden="true"
      data-tile-grid={level}
      data-holding={hand !== null || undefined}
      className="lp-tile-grid pointer-events-none absolute left-0 top-0 h-px w-px overflow-visible"
    >
      <path className="lp-tile" data-tile="open" d={room.open} />
      <path className="lp-tile" data-tile="landing" d={room.landing} />
      <path className="lp-tile" data-tile="stairs" d={room.stairs} />
      <path className="lp-tile" data-tile="blocked" d={room.blocked} />
      <path className="lp-tile" data-tile="taken" d={taken} />
    </svg>
  );
});
