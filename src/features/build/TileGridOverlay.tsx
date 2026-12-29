import { memo, useMemo } from 'react';
import type { WalkGrid } from '@/engine/pathfinding';
import { furnitureTiles, levelTiles, tilesPath } from './buildGrid';
import type { BuildItem } from './buildItem';
import type { LayoutPlacement } from './layoutContracts';

interface TileGridProps {
  /** Without the item in hand, whose old tiles are free again. */
  grid: WalkGrid;
  level: string;
  /** Whether the tiles below the loft can be seen. */
  throughDeck: boolean;
  /** Everything but the item in hand. */
  placements: readonly LayoutPlacement[];
  item: BuildItem | undefined;
}

/**
 * The real tiles of one floor in world pixels, so that they stay on the map at
 * every zoom. One path for each kind keeps this at a handful of elements.
 */
export const TileGrid = memo(function TileGrid({ grid, level, throughDeck, placements, item }: TileGridProps) {
  const room = useMemo(() => {
    const { open, blocked, stairs, landings } = levelTiles(grid, level, throughDeck);
    const path = (tiles: typeof open) => tilesPath(grid, tiles, level);
    return { open: path(open), blocked: path(blocked), stairs: path(stairs), landing: path(landings) };
  }, [grid, level, throughDeck]);
  const taken = useMemo(
    () => tilesPath(grid, furnitureTiles(placements, level, item), level),
    [grid, placements, level, item],
  );
  return (
    <svg
      aria-hidden="true"
      data-tile-grid={level}
      data-holding={item !== undefined || undefined}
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
