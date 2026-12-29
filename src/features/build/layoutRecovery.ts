import { findAssembly, SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { furnitureKey, objectKey, type ObjectOverride } from '@/engine/layout/ops';
import { cutsOff } from '@/engine/layout/reachability';
import { NO_EDITS, type LayoutEdits } from '@/engine/layout/resolve';
import { bareRoom, checkObject, checkStructure, reachesEveryLevel, type SpotProblem } from '@/engine/layout/validate';
import { tileAt } from '@/engine/pathfinding';
import { resolveWalkGrid } from '@/engine/sunlitHubLevel';
import {
  furnitureFootprints, surroundingsOf, visibleFurniture, type LayoutContents, type LayoutSqlOp,
} from './layoutCommit';
import type { LayoutPlacement } from './layoutContracts';
import { layoutEdits, levelElevation } from './layoutWorld';

/**
 * Judges a layout as it is stored, and mends one that does not hold together.
 *
 * `planLayoutOps` judges an edit before it is made. A layout can still turn out wrong
 * afterwards: from before the database left that to the server, or because an old tab has
 * moved furniture by itself. The room must open all the same, so whatever does not fit
 * gives way, the latest change first, and everything else stays where the players put it.
 *
 * Furniture that is merely in the way is left alone. `avatarGrid` lets people through it
 * and `settlePlacements` sets it down on the floor, as in every room from before.
 */

/** The parts of the building that can be reshaped. The steps go with the platform that they lead up to. */
const STAIRS = objectKey('main_staircase');
const PLATFORM = 'platform';
const PARTS = [STAIRS, PLATFORM] as const;
type Part = (typeof PARTS)[number];
/** What each of them moves as an object. */
const FLIGHTS: Record<string, Part> = { main_staircase: STAIRS, lounge_steps: PLATFORM };
/** Each edit may close off a gap of `MAX_POCKET`. This many tiles are no longer a few such gaps. */
const MAX_CLOSED_OFF = 12;

export interface LayoutFault {
  /** What has to give way: `a:<object>`, `u:<furniture>`, or `platform` for the platform with its steps. */
  keys: readonly string[];
  problem: SpotProblem;
}

type PlacedObject = Extract<ObjectOverride, { state: 'placed' }>;

const isPlaced = (row: ObjectOverride): row is PlacedObject => row.state === 'placed';

const putBack = ({ object_id, revision }: ObjectOverride, state: 'default' | 'stored'): ObjectOverride =>
  ({ object_id, revision, state });

/** The layout with some parts of the building as they are by default, and nothing else changed. */
function withDefault<T extends LayoutContents>(layout: T, parts: readonly Part[]): T {
  return {
    ...layout,
    objects: layout.objects.map((row) => (parts.includes(FLIGHTS[row.object_id]!) ? putBack(row, 'default') : row)),
    ...(layout.platforms && parts.includes(PLATFORM) && {
      platforms: Object.fromEntries(Object.entries(layout.platforms).map(([key, cell]) => [key, { ...cell, value: null }])),
    }),
  };
}

interface Reshaped { part: Part; revision: number }

/** The parts of the building that are not as they are by default, the latest change first. */
function reshapedParts({ objects, platforms = {} }: LayoutContents): Reshaped[] {
  return PARTS.flatMap((part): Reshaped[] => {
    const revisions = [
      ...objects.filter((row) => row.state === 'placed' && FLIGHTS[row.object_id] === part),
      ...(part === PLATFORM ? Object.values(platforms).filter(({ value }) => value !== null) : []),
    ].map(({ revision }) => revision);
    return revisions.length > 0 ? [{ part, revision: Math.max(...revisions) }] : [];
  }).sort((a, b) => b.revision - a.revision);
}

/** Whether there is level floor of the right height below all of a piece of furniture. */
function hasFloor(edits: LayoutEdits, { levelId, tiles }: ReturnType<typeof furnitureFootprints>[number]): boolean {
  const floor = bareRoom(edits);
  const level = levelElevation(levelId);
  return tiles.every(({ x, y }) => {
    const tile = tileAt(floor, x, y, level);
    return tile !== undefined && !tile.stairSlope && tile.elevation === level;
  });
}

/** Furniture that has no floor in a layout, but had one in another. What never had any is as it was before. */
function unsupported(layout: LayoutContents, before: LayoutContents): LayoutPlacement[] {
  const [edits, old] = [layoutEdits(layout), layoutEdits(before)];
  return visibleFurniture(layout.furniture).filter((row) => {
    const [footprint] = furnitureFootprints([row]);
    return footprint && !hasFloor(edits, footprint) && hasFloor(old, footprint);
  });
}

/**
 * Only new spots are refused for these. What stands there already stays: it was fine before the rule
 * for its height, and whether it closes something off is for the room as a whole.
 */
const TOLERATED: ReadonlySet<SpotProblem> = new Set(['landing', 'cutoff', 'headroom']);

/** What is wrong with an object where it is. */
function objectProblem(layout: LayoutContents, edits: LayoutEdits, row: ObjectOverride): SpotProblem | null {
  const assembly = findAssembly(row.object_id);
  if (row.state === 'stored') return assembly?.deletable ? null : 'unknown';
  if (row.state === 'placed' && (!assembly?.movable || assembly.placement === 'edge' || assembly.placement === 'shell')) return 'unknown';
  // Furniture that came later had to fit around the object, not the other way round.
  const earlier = visibleFurniture(layout.furniture).filter((item) => item.layout_revision <= row.revision);
  const { tops, things } = surroundingsOf(visibleFurniture(layout.furniture));
  const { obstacles, rugs } = surroundingsOf(earlier);
  const problem = checkObject(edits, row.object_id, { tops, things, obstacles, rugs })?.problem ?? null;
  return problem !== null && TOLERATED.has(problem) ? null : problem;
}

/** A default object that hangs on one that was moved, and no longer fits there. */
function lostChild(edits: LayoutEdits, host: PlacedObject): SpotProblem | null {
  for (const child of SUNLIT_LAYOUT.assemblies) {
    if (child.host !== host.object_id || child.placement !== 'mounted' || edits.deletedObjectIds.includes(child.id) ||
        edits.objects.some((row) => row.object_id === child.id && row.state !== 'default')) continue;
    const wrong = checkObject(edits, child.id);
    if (wrong) return wrong.problem;
  }
  return null;
}

/** What is wrong with the room as a whole, furniture aside. */
function roomProblem(edits: LayoutEdits): SpotProblem | null {
  const wrong = checkStructure(edits);
  if (wrong) return wrong.problem;
  const grid = resolveWalkGrid(edits);
  return !reachesEveryLevel(grid) || cutsOff(resolveWalkGrid(NO_EDITS), grid, MAX_CLOSED_OFF) ? 'cutoff' : null;
}

/** The latest change that the room would be fine without, or else simply the latest one. */
function culpritOf(layout: LayoutContents): string {
  const changes = [
    ...layout.objects.filter((row) => isPlaced(row) && !FLIGHTS[row.object_id])
      .map(({ object_id, revision }) => ({ key: objectKey(object_id), revision })),
    ...reshapedParts(layout).map(({ part, revision }) => ({ key: part as string, revision })),
  ].sort((a, b) => b.revision - a.revision || (a.key < b.key ? 1 : -1));
  const culprit = changes.find(({ key }) => roomProblem(layoutEdits(giveWay(layout, [key]))) === null);
  return (culprit ?? changes[0])?.key ?? PLATFORM;
}

/** The first thing that does not fit into a layout, or null for a sound one. */
export function findLayoutFault(layout: LayoutContents): LayoutFault | null {
  const edits = layoutEdits(layout);
  const reshaped = reshapedParts(layout);
  const objects = layout.objects.filter(({ object_id, state }) =>
    state !== 'default' && !layout.deletedObjectIds.includes(object_id)).sort((a, b) => b.revision - a.revision);
  for (const row of objects) {
    const problem = objectProblem(layout, edits, row) ?? (isPlaced(row) ? lostChild(edits, row) : null);
    if (!problem) continue;
    // It may have stood well until the building was changed around it.
    const own = isPlaced(row) ? FLIGHTS[row.object_id] : undefined;
    const later = reshaped.find(({ part, revision }) => {
      if (part === own || revision <= row.revision) return false;
      const without = withDefault(layout, [part]);
      return objectProblem(without, layoutEdits(without), row) === null;
    });
    return { keys: [later?.part ?? own ?? objectKey(row.object_id)], problem };
  }

  if (reshaped.length > 0) {
    const fallen = unsupported(layout, withDefault(layout, PARTS));
    if (fallen.length > 0) {
      // The floor was changed below furniture, or an old tab has put furniture where the floor was changed.
      const later = reshaped.find(({ part, revision }) => {
        const below = fallen.filter((row) => row.layout_revision < revision);
        return below.length > 0 && unsupported({ ...layout, furniture: below }, withDefault(layout, [part])).length > 0;
      });
      return { keys: later ? [later.part] : fallen.map(({ id }) => furnitureKey(id)), problem: 'uneven' };
    }
  }

  const problem = roomProblem(edits);
  return problem && { keys: [culpritOf(layout)], problem };
}

const store = (row: LayoutPlacement): LayoutPlacement =>
  ({ ...row, stored: true, host_key: null, host_x: null, host_y: null });

/** The layout without the changes that a few things stand for. Nothing is lost by it: all of them can be put back. */
function giveWay<T extends LayoutContents>(layout: T, keys: readonly string[]): T {
  return keys.reduce((next, key) => {
    const part = PARTS.find((one) => one === key);
    if (part) return withPartHome(next, part);
    return key.startsWith('u:') ? next : withObjectHome(next, key.slice(2));
  }, withStored(layout, (row) => keys.includes(furnitureKey(row.id))));
}

const withStored = <T extends LayoutContents>(layout: T, isStored: (row: LayoutPlacement) => boolean): T =>
  ({ ...layout, furniture: layout.furniture.map((row) => (!row.stored && isStored(row) ? store(row) : row)) });

/** Along with what stood on a part of the platform that is gone. */
function withPartHome<T extends LayoutContents>(layout: T, part: Part): T {
  const next = withDefault(layout, [part]);
  const fallen = new Set(unsupported(next, layout).map(({ id }) => id));
  return withStored(next, ({ id }) => fallen.has(id));
}

function withObjectHome<T extends LayoutContents>(layout: T, objectId: string): T {
  const change = (state: 'default' | 'stored'): T => ({
    ...layout, objects: layout.objects.map((row) => (row.object_id === objectId ? putBack(row, state) : row)),
  });
  const home = change('default');
  const assembly = findAssembly(objectId);
  const row = home.objects.find(({ object_id }) => object_id === objectId);
  if (!assembly?.deletable || !row) return home;
  // Its own place may be taken, or the host that it came with is gone.
  const homeless = (assembly.host !== undefined && layout.deletedObjectIds.includes(assembly.host)) ||
    objectProblem(home, layoutEdits(home), row) !== null;
  return homeless ? change('stored') : home;
}

/** The default map, with everything of the players' in storage. */
function emptied<T extends LayoutContents>(layout: T): T {
  const next = withDefault(layout, PARTS);
  return withStored({
    ...next,
    objects: next.objects.map((row) => {
      const { deletable, host } = findAssembly(row.object_id) ?? {};
      const homeless = host !== undefined && layout.deletedObjectIds.includes(host);
      return putBack(row, deletable && (row.state === 'stored' || homeless) ? 'stored' : 'default');
    }),
  }, () => true);
}

/** What has to be written to turn one layout into its mended version. */
function repairOf(layout: LayoutContents, mended: LayoutContents): LayoutSqlOp[] {
  const cells = Object.keys(layout.platforms ?? {})
    .filter((key) => layout.platforms![key]!.value !== mended.platforms?.[key]?.value);
  return [
    ...(cells.length > 0
      ? [{ op: 'platform.set' as const, changes: Object.fromEntries(cells.map((key) => [key, null])) }] : []),
    ...mended.objects.flatMap(({ object_id, state }, i): LayoutSqlOp[] =>
      (state === layout.objects[i]!.state ? [] : [{ op: state === 'stored' ? 'object.store' : 'object.default', object_id }])),
    ...mended.furniture.flatMap(({ id, stored }, i): LayoutSqlOp[] =>
      (stored === layout.furniture[i]!.stored ? [] : [{ op: 'furniture.update', id, stored }])),
  ];
}

/**
 * The layout that can be shown, and the operations that would make it so for good. A sound
 * layout comes back as it is. The result follows from the layout alone, so everybody in the
 * space sees the same room, and what was deleted forever stays deleted.
 */
export function recoverLayout<T extends LayoutContents>(layout: T): { layout: T; repair: LayoutSqlOp[] } {
  let mended = layout;
  let fault = findLayoutFault(mended);
  // Everything gives way at most once.
  const given = new Set<string>();
  while (fault && !fault.keys.some((key) => given.has(key))) {
    for (const key of fault.keys) given.add(key);
    mended = giveWay(mended, fault.keys);
    fault = findLayoutFault(mended);
  }
  if (fault) mended = emptied(layout);
  return { layout: mended, repair: mended === layout ? [] : repairOf(layout, mended) };
}
