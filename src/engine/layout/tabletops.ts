import type { ScreenPoint } from '../isoMath';
import { arrangeLevel } from '../sunlitHubLevel';
import { SUNLIT_LAYOUT } from './definitions';
import { takenBy, type TileBox } from './occupancy';
import { objectKey, type ObjectPosition } from './ops';
import { NO_EDITS, type LayoutEdits } from './resolve';

/**
 * What small things can stand on, and whether there is room for one more. Tables of the
 * default map lie between two tiles, so this counts in half tiles and not in whole ones.
 */

export interface TableTop {
  /** `a:<assembly id>`, or `u:<placement id>` for furniture from the catalog. */
  key: string;
  levelId: string;
  /** In elevation steps. */
  z: number;
  /** What carries, side by side. */
  boxes: readonly TileBox[];
  /** Where offsets count from, on whole tiles. */
  corner: ScreenPoint;
  /** Whether the two axes of an offset are swapped, because the table was turned. */
  turned: boolean;
}

/** Something that stands on a table. */
export interface SmallThing extends TileBox {
  key: string;
  z: number;
}

/** How far something may reach over the edge, or into its neighbor, in tiles. */
const OVERHANG = 0.1;
/** Two tops at about the same height are the same one. In elevation steps. */
const SAME_HEIGHT = 0.2;

function overlap(a: TileBox, b: TileBox): number {
  const along = (from: number, size: number, other: number, otherSize: number) =>
    Math.max(0, Math.min(from + size, other + otherSize) - Math.max(from, other));
  return along(a.tileX, a.width, b.tileX, b.width) * along(a.tileY, a.depth, b.tileY, b.depth);
}

const shrink = ({ tileX, tileY, width, depth }: TileBox): TileBox => ({
  tileX: tileX + OVERHANG, tileY: tileY + OVERHANG, width: width - 2 * OVERHANG, depth: depth - 2 * OVERHANG,
});

/** Whether the top carries all of a box. A counter in two parts carries what stands across both. */
export function carries(top: TableTop, box: TileBox): boolean {
  const base = shrink(box);
  const carried = top.boxes.reduce((sum, part) => sum + overlap(base, part), 0);
  return carried >= base.width * base.depth - 1e-6;
}

/** Whether something else stands there already. */
export function isTaken(top: TableTop, box: TileBox, things: readonly SmallThing[], ignoreKey?: string): boolean {
  const base = shrink(box);
  return things.some((thing) =>
    thing.key !== ignoreKey && Math.abs(thing.z - top.z) < SAME_HEIGHT && overlap(base, thing) > 1e-6);
}

const swapped = ({ x, y }: ScreenPoint, turned: boolean) => (turned ? { x: y, y: x } : { x, y });

/** Where an offset in half tiles leads to on the map. */
export function pointOn({ corner, turned }: TableTop, { pos_x, pos_y }: Pick<ObjectPosition, 'pos_x' | 'pos_y'>): ScreenPoint {
  const { x, y } = swapped({ x: pos_x / 2, y: pos_y / 2 }, turned);
  return { x: corner.x + x, y: corner.y + y };
}

/** The closest offset to a point of the map. */
export function offsetOn({ corner, turned }: TableTop, { x, y }: ScreenPoint): Pick<ObjectPosition, 'pos_x' | 'pos_y'> {
  const offset = swapped({ x: x - corner.x, y: y - corner.y }, turned);
  // Adding zero turns -0 into 0.
  return { pos_x: Math.round(offset.x * 2) + 0, pos_y: Math.round(offset.y * 2) + 0 };
}

export interface Tabletops {
  tops: readonly TableTop[];
  things: readonly SmallThing[];
}

const known = new WeakMap<LayoutEdits, Tabletops>();

/** The tables of the map itself, and the small things of the map wherever they stand. */
export function tabletopsOf(edits: LayoutEdits): Tabletops {
  const cached = known.get(edits);
  if (cached) return cached;
  const level = arrangeLevel(edits);
  const objects = new Map([...level.segments, ...level.props].map((object) => [object.id, object]));
  const authored = new Map(arrangeLevel(NO_EDITS).props.map((object) => [object.id, object]));
  const floors = new Map(level.levels.map(({ id, elevationSteps }) => [id, elevationSteps]));
  const tops: TableTop[] = [];
  const things: SmallThing[] = [];
  for (const { id, members, placement, surface } of SUNLIT_LAYOUT.assemblies) {
    const parts = members.flatMap((member) => objects.get(member) ?? []);
    const [first] = parts;
    if (!first || (surface === undefined && placement !== 'surface')) continue;
    const floor = floors.get(first.levelId) ?? 0;
    const boxes = parts.map(({ tileX, tileY, footprint: { width, depth } }) => ({ tileX, tileY, width, depth }));
    if (surface === undefined) {
      things.push(...boxes.map((box) => ({ ...box, key: objectKey(id), z: floor + first.zOffset })));
      continue;
    }
    const rects = parts.flatMap((part) => takenBy(part) ?? []);
    tops.push({
      key: objectKey(id), levelId: first.levelId, z: floor + surface, boxes,
      corner: { x: Math.min(...rects.map(({ x }) => x)), y: Math.min(...rects.map(({ y }) => y)) },
      turned: first.flipX !== authored.get(first.id)?.flipX,
    });
  }
  const result = { tops, things };
  known.set(edits, result);
  return result;
}
