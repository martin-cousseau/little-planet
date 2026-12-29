import { create } from 'zustand';
import type { ScreenPoint, WorldPoint } from '@/engine/isoMath';
import { findAssembly } from '@/engine/layout/definitions';
import { mountHostsOf, mountLevelsOf, pointOnMountHost } from '@/engine/layout/mounts';
import {
  furnitureKey, invertOps, objectKey, opKey, rebaseOps, revisionOf, withBaseRevision, type LayoutState,
} from '@/engine/layout/ops';
import { NO_EDITS, type LayoutEdits } from '@/engine/layout/resolve';
import {
  cellId, isDefaultLoungeCell, LOUNGE_STEPS_HOME, loungeStepsPlacement, parsePlatformKey, resolvedLoungeCells,
  type PlatformOp, type PlatformValue,
} from '@/engine/layout/structure';
import { surfaceLevelIn, type SurfaceOp, type SurfaceValue } from '@/engine/layout/surfaces';
import { pointOn } from '@/engine/layout/tabletops';
import { turnedBack } from '@/engine/layout/validate';
import { arrangeLevel } from '@/engine/sunlitHubLevel';
import { audioEngine } from '@/lib/audio';
import { liveScope, type FeatureScope } from '@/lib/supabase/features';
import { memoizeLast } from '../shared/memoizeLast';
import { LOCAL_OWNER, newId } from '../shared/sync';
import {
  carriedBy, deletionOf, isArrangeable, isObjectKey, levelOf, moveFurniture, moveObject, needsDeleted, positionOf,
  removeFurniture, rowOf, store as putAway, type ArrangeOp, type Deletion,
} from './arrange';
import {
  BUILD_LEVELS, centerTile, DEFAULT_LEVEL, levelCenter, levelForTile, nearestFit, nextFacing, previewPlacement, topsIn,
  turnedOrigin, type PlacementPreview,
} from './buildGrid';
import { canRotateItem, isFine, isMapItem, mapItem, normalizeFacing, type BuildItem } from './buildItem';
import { findCatalogItem, findVariant, type Rotation } from './catalog';
import {
  draftPlacement, planLayoutOps, REFUSALS, visibleFurniture, withGeometry, type LayoutContents,
} from './layoutCommit';
import { toRequestOps, type LayoutPlacement } from './layoutContracts';
import { isOffline, LayoutSync } from './layoutSync';
import { layoutEdits, layoutRoom, levelElevation, type BuildRoom } from './layoutWorld';
import { rotatedSize, settlePlacements } from './placement';
import { findStuckThings, rescueOf, stuckThings, type Rescue, type Stuck } from './rescue';

/** A step back, or a step forward again. */
interface HistoryStep {
  /** The edit that it reverses. */
  mutationId: string;
  ops: readonly ArrangeOp[];
}

/**
 * What last moved the item in hand. While that is the mouse, it follows the mouse.
 * After a key, a finger or a drag it waits where it is.
 */
export type AimSource = 'start' | 'hover' | 'pointer' | 'key';

/** A question that is waiting for an answer: whether to delete an object of the map for good. */
export interface DeletionQuestion {
  objectId: string;
  /** What the player is told, and what the server compares before it deletes anything. */
  told: Deletion;
  /**
   * checking: makes sure that this is how the room is right now. ready: may be confirmed.
   * offline: cannot be confirmed until there is a connection. preview: there is no planet to
   * delete it from. Nothing is ever kept for later.
   */
  status: 'checking' | 'ready' | 'deleting' | 'offline' | 'preview';
  /** Why the player is asked again, or what has gone wrong. */
  problem: string | null;
  /** Goes up whenever the player is asked anew. */
  round: number;
}

/** A confirmation dialog waiting to reset the room back to its default layout (owner only). */
export interface ResetQuestion {
  mutationId: string;
  status: 'ready' | 'resetting' | 'offline' | 'preview';
  problem: string | null;
  round: number;
}

const NO_SCOPE: FeatureScope = { spaceId: null, userId: null, worldId: null };

export type Brush = SurfaceValue | 'edges' | 'pan' | 'arrange' | 'platform-raise' | 'platform-lower';

interface BuildState {
  brush: Brush;
  buildModeActive: boolean;
  /**
   * How this space has changed the default map. Null until that is known, and until then
   * the room must not be shown. The same object as long as the map stays the same.
   */
  edits: LayoutEdits | null;
  /** Why `edits` is still missing, if asking for it has failed. */
  loadError: string | null;
  /** Everything that there is, also in storage. */
  layout: LayoutContents;
  /** The item that the next tap places. */
  selectedCatalogItemId: string | null;
  selectedVariant: string | null;
  /** `u:<placement id>` for furniture, `a:<assembly id>` for an object of the original map. */
  selectedKey: string | null;
  /** The selected item is in hand, and has not been put down yet. It may have come out of storage. */
  moving: boolean;
  /** Of the item in hand. */
  rotation: Rotation;
  /** The back corner of the footprint of the item in hand, or null before it is on the map. */
  aim: ScreenPoint | null;
  aimSource: AimSource;
  /** A finger or the mouse is holding the item in hand right now. */
  dragging: boolean;
  /** The floor below the item in hand, or the one that is being arranged. Its tiles are shown. */
  level: string;
  /**
   * The floor that was chosen, by its name or along with an item. The item in hand can be
   * dragged over the edge to another one. From below the loft, the loft is looked through.
   */
  homeLevel: string;
  /** The furniture on the map. */
  placements: LayoutPlacement[];
  /** Every change since build mode was opened, oldest first. */
  undoStack: HistoryStep[];
  /** What was undone since the last change, oldest first. */
  redoStack: HistoryStep[];
  /** Why the last tap did nothing, or what could not be saved. */
  notice: string | null;
  deletion: DeletionQuestion | null;
  resetPrompt: ResetQuestion | null;
}

interface BuildActions {
  setBrush: (brush: Brush) => void;
  toggleEdge: (id: string) => void;
  paint: (keys: string[], value: SurfaceValue) => void;
  reshapePlatform: (keys: string[], value: PlatformValue) => boolean;
  hydrate: (scope: FeatureScope) => Promise<void>;
  /** Picks up what the partner has changed. */
  refresh: () => Promise<void>;
  /** The shared layout of a world has reached this revision. */
  catchUp: (worldId: string, revision: number) => void;
  enter: (level?: string) => void;
  /** Keeps every change. */
  done: () => void;
  /** Takes back every change since `enter`, and leaves build mode. */
  cancel: () => void;
  selectCatalogItem: (id: string | null) => void;
  /** Recolors the selected item, or the one about to be placed. */
  setVariant: (variant: string) => void;
  select: (key: string | null) => void;
  /** Takes the selected item in hand, with everything on it. */
  startMoving: () => boolean;
  /** Takes something out of storage and in hand. It stays in storage until it is put down. */
  takeStored: (key: string) => void;
  /** Shows another floor, and takes the item in hand there. */
  setLevel: (level: string) => void;
  /** Holds the item in hand over a tile. Nothing happens as long as the tile stays the same. */
  aimAt: (x: number, y: number, source: AimSource, level?: string) => void;
  /** One step further, which is half a tile on a table. Takes the selected item in hand first. */
  nudge: (dx: number, dy: number) => boolean;
  setDragging: (dragging: boolean) => void;
  /** Puts down the item in hand, and saves that. False if it does not fit there. */
  confirm: () => boolean;
  /** Stops placing or moving, then lets go of the selection. False if there was nothing to stop. */
  stepBack: () => boolean;
  /** x and y are the back corner of the footprint. Without a level, it goes on the highest floor there. */
  placeAt: (x: number, y: number, level?: string) => LayoutPlacement | null;
  /** Without a level, it stays on its own as long as there is one. */
  moveSelectedTo: (x: number, y: number, level?: string) => boolean;
  /** Moves one stuck item to its nearest free spot, keeping carried items along. */
  rescue: (key: string) => boolean;
  rotate: () => boolean;
  /** Takes furniture off the map. An object of the original map only goes to storage. */
  removeSelected: () => boolean;
  /** Puts the selected item away, with everything on it. */
  storeSelected: () => boolean;
  /** Asks whether to delete an object of the map for good. False for what cannot be deleted. */
  askToDelete: (key: string) => boolean;
  /** Looks at the room again, and lets the player confirm if there is a connection. */
  recheckDeletion: () => Promise<void>;
  /** Deletes what the player was asked about. There is no way back. */
  confirmDeletion: () => Promise<boolean>;
  /** Leaves everything as it is. Too late once it has been confirmed. */
  cancelDeletion: () => void;
  /** Puts it away instead, which can be undone. */
  storeInstead: () => boolean;
  /** Opens the owner-only room reset confirmation dialog. */
  askToReset: () => boolean;
  /** Updates offline/preview availability for the open reset dialog. */
  recheckReset: () => void;
  /** Resets the room to default (owner-only on server; tombstones are never revived). */
  confirmReset: () => Promise<boolean>;
  /** Closes the reset confirmation dialog unless a reset is in flight. */
  cancelReset: () => void;
  undo: () => boolean;
  redo: () => boolean;
  setNotice: (notice: string | null) => void;
  reset: () => void;
}

export type BuildStore = BuildState & BuildActions;

const EMPTY_HAND = {
  moving: false, aim: null, aimSource: 'start', dragging: false,
} satisfies Partial<BuildState>;

const NOTHING_CHOSEN = {
  brush: 'arrange',
  ...EMPTY_HAND, selectedCatalogItemId: null, selectedVariant: null, selectedKey: null, rotation: 0,
} satisfies Partial<BuildState>;

export interface Hand {
  item: BuildItem;
  variant: string | null;
  rotation: Rotation;
  /** What is being moved. Undefined for something new from the catalog. */
  key?: string;
}

/** What a key stands for. Null for what cannot be arranged. */
export function itemOf(layout: LayoutContents, key: string | null): { item: BuildItem; variant: string | null } | null {
  if (!key) return null;
  if (isObjectKey(key)) {
    const item = mapItem(key.slice(2));
    return item && { item, variant: null };
  }
  const row = rowOf(layout, key);
  const item = findCatalogItem(row?.catalog_item_id);
  return row && item ? { item, variant: row.variant } : null;
}

type HandState = Pick<BuildState, 'selectedCatalogItemId' | 'selectedVariant' | 'selectedKey' | 'moving' | 'rotation' | 'layout'>;

/** The item that is waiting to be put down, new or picked up from where it was. */
export function handOf({ selectedCatalogItemId, selectedVariant, selectedKey, moving, rotation, layout }: HandState): Hand | null {
  const fresh = findCatalogItem(selectedCatalogItemId);
  if (fresh) return { item: fresh, variant: selectedVariant, rotation };
  const held = moving ? itemOf(layout, selectedKey) : null;
  return held && { ...held, rotation, key: selectedKey! };
}

/** The room around the item in hand: without the item itself, and without what stands on it. */
export interface Setting {
  room: BuildRoom;
  others: LayoutPlacement[];
}

const workSetting = memoizeLast((
  edits: LayoutEdits, layout: LayoutContents, placements: LayoutPlacement[], key: string | undefined,
): Setting => {
  if (!key) return { room: layoutRoom(edits), others: placements };
  const along = new Set([key, ...carriedBy(layout, key).furniture.map(({ id }) => furnitureKey(id))]);
  const others = placements.filter(({ id }) => !along.has(furnitureKey(id)));
  if (!isObjectKey(key)) return { room: layoutRoom(edits), others };
  const objectId = key.slice(2);
  // A route stays in the room until its replacement is validated.
  if (!findAssembly(objectId)?.deletable) return { room: layoutRoom(edits), others };
  const objects = [
    ...edits.objects.filter(({ object_id }) => object_id !== objectId),
    { object_id: objectId, revision: 0, state: 'stored' as const },
  ];
  return { room: layoutRoom({ ...edits, objects }), others };
});

export const settingOf = (
  { edits, layout, placements }: Pick<BuildState, 'edits' | 'layout' | 'placements'>, key?: string,
): Setting => workSetting(edits ?? NO_EDITS, layout, placements, key);

const workPreview = memoizeLast((
  { room, others }: Setting, item: BuildItem, x: number, y: number, rotation: Rotation, level: string,
) => previewPlacement(room, others, item, { x, y }, rotation, level));

/** Whether the item in hand fits where it is held. The same object until something about that changes. */
export function previewOf(state: BuildState): PlacementPreview | null {
  const hand = handOf(state);
  const { aim, level } = state;
  if (!hand || !aim) return null;
  return workPreview(settingOf(state, hand.key), hand.item, aim.x, aim.y, hand.rotation, level);
}

/** Everything currently stuck on the map, memoized by layout and placements. */
export const stuckIn = ({ layout, placements }: Pick<BuildState, 'layout' | 'placements'>): readonly Stuck[] =>
  stuckThings(layout, placements);

const cachedRescue = memoizeLast((layout: LayoutContents, key: string): Rescue | null => rescueOf(layout, key));

/** The nearest free spot for the selected stuck item, or null. Never searches for unselected items. */
export function rescueFor(
  state: Pick<BuildState, 'layout' | 'placements' | 'selectedKey' | 'moving' | 'selectedCatalogItemId' | 'selectedVariant' | 'rotation'>,
): Rescue | null {
  if (handOf(state) !== null || !state.selectedKey) return null;
  if (!stuckIn(state).some(({ key }) => key === state.selectedKey)) return null;
  return cachedRescue(state.layout, state.selectedKey);
}

/** The middle of something on the map, to hear it from there or bring it into view. */
export function worldCenterOf(layout: LayoutContents, key: string): WorldPoint | null {
  const row = rowOf(layout, key);
  const item = findCatalogItem(row?.catalog_item_id);
  if (row && item) {
    const { width, depth } = rotatedSize(item, row.rotation);
    return row.stored ? null : { x: row.tile_x + width / 2, y: row.tile_y + depth / 2, z: row.elevation };
  }
  const { segments, props } = arrangeLevel(layoutEdits(layout));
  const members = findAssembly(key.slice(2))?.members ?? [];
  const part = [...segments, ...props].find(({ id }) => members.includes(id));
  return part ? {
    x: part.tileX + part.footprint.width / 2, y: part.tileY + part.footprint.depth / 2, z: levelElevation(part.levelId),
  } : null;
}

/**
 * The inverse edit for undo or redo. Marks furniture and object placements with `restore`
 * only if something in the edit was stuck before, so every other undo stays as strict as today.
 */
function reverseOf(before: LayoutState<LayoutPlacement>, ops: readonly ArrangeOp[]): ArrangeOp[] {
  const inverse = invertOps(before, ops);
  const stuck = new Set(findStuckThings(before, visibleFurniture(before.furniture)).map(({ key }) => key));
  if (!ops.some((op) => stuck.has(opKey(op)))) return inverse;
  return inverse.map((op): ArrangeOp => {
    if (op.kind === 'furniture.insert' && !op.item.stored) return { ...op, restore: true };
    if (
      op.kind === 'furniture.update' &&
      !op.patch.stored &&
      op.patch.tile_x !== undefined &&
      op.patch.tile_y !== undefined &&
      op.patch.rotation !== undefined
    ) {
      return { ...op, restore: true };
    }
    if (op.kind === 'object.set') return { ...op, restore: true };
    return op;
  });
}

/** How far outside of the map an item can be held. */
const AIM_MARGIN = 3;
const clamp = (value: number, size: number) => Math.min(size + AIM_MARGIN, Math.max(-AIM_MARGIN, value));

const NOTHING: LayoutContents = { furniture: [], objects: [], deletedObjectIds: [] };

/** Whether something is still there to be selected. What is in hand may have come out of storage. */
function isThere(layout: LayoutContents, key: string, moving: boolean): boolean {
  if (moving) return isObjectKey(key) ? !layout.deletedObjectIds.includes(key.slice(2)) : rowOf(layout, key) !== undefined;
  return levelOf(layout, key) !== null;
}

/** Lets go of the item in hand, which is still in its old place. What came out of storage is back there. */
function putBack({ layout, selectedKey, homeLevel }: BuildState): Partial<BuildState> {
  const level = selectedKey === null ? null : levelOf(layout, selectedKey);
  return { ...EMPTY_HAND, level: level ?? homeLevel, ...(level === null && { selectedKey: null }) };
}

/** Whether players may delete something for good. The database has the last word. */
export function isDeletable(key: string | null): key is string {
  const assembly = key !== null && isObjectKey(key) ? findAssembly(key.slice(2)) : undefined;
  return assembly !== undefined && assembly.deletable && (isArrangeable(assembly) || assembly.placement === 'edge');
}

const isSameDeletion = (a: Deletion, b: Deletion) =>
  a.revision === b.revision && a.childKeys.join() === b.childKeys.join();

const ASK_AGAIN = 'Somebody just changed this. Nothing was deleted. Check it again before you go on.';

const NO_ANSWER = 'No answer came back, so it may or may not be gone. You’ll see as soon as you’re connected again.';

/** A question about a room that has changed is asked again, with what is true now. */
function askedAgain(question: DeletionQuestion | null, layout: LayoutContents): DeletionQuestion | null {
  if (!question) return null;
  const told = deletionOf(layout, question.objectId);
  // It is gone. Whoever has deleted it says so.
  if (!told) return question.status === 'deleting' ? question : null;
  if (isSameDeletion(told, question.told)) return question;
  // While that is still being checked, nobody could have confirmed anything.
  if (question.status === 'checking') return { ...question, told };
  return { ...question, told, problem: ASK_AGAIN, round: question.round + 1 };
}

const labelOf = (objectId: string) => findAssembly(objectId)?.label ?? 'Something';

function initialState(): BuildState {
  return {
    buildModeActive: false,
    edits: null,
    loadError: null,
    layout: NOTHING,
    ...NOTHING_CHOSEN,
    level: DEFAULT_LEVEL,
    homeLevel: DEFAULT_LEVEL,
    placements: [],
    undoStack: [],
    redoStack: [],
    notice: null,
    deletion: null,
    resetPrompt: null,
  };
}

export const useBuildStore = create<BuildStore>()((set, get) => {
  let scope = NO_SCOPE;
  let sync = startSync();

  /** Follows the layout of the current scope. Each player gets their own, so nothing leaks into the next one. */
  function startSync(): LayoutSync {
    const live = liveScope(scope);
    return new LayoutSync(live && live.worldId, {
      onChange({ furniture, objects, deletedObjectIds, surfaces, platforms, resetRevision }) {
        // Settled heights are only for showing. What is saved comes from `sync.layout`.
        const edits = layoutEdits({ furniture, objects, deletedObjectIds, surfaces, platforms });
        const placements = settlePlacements(layoutRoom(edits), visibleFurniture(furniture));
        const settled = new Map(placements.map((row) => [row.id, row]));
        const layout = { furniture: furniture.map((row) => settled.get(row.id) ?? row), objects, deletedObjectIds, surfaces, platforms, resetRevision };
        set((state) => ({
          layout, placements, deletion: askedAgain(state.deletion, layout),
          ...(sync.ready ? { edits, loadError: null } : {}),
          // A new item in hand has nothing to do with the selection.
          ...(state.selectedKey && !isThere(layout, state.selectedKey, state.moving)
            ? { ...EMPTY_HAND, selectedKey: null } : {}),
        }));
      },
      onDeleted: (objectIds) => set((state) => {
        // Nothing may bring it back, or put something on it again.
        const possible = ({ ops }: HistoryStep) => !ops.some((op) => needsDeleted(op, objectIds));
        const { selectedKey, deletion, homeLevel } = state;
        const lost = objectIds.find((id) => objectKey(id) === selectedKey);
        const own = deletion?.status === 'deleting' && objectIds.includes(deletion.objectId);
        const known = lost ?? objectIds.find((id) => id === deletion?.objectId);
        return {
          undoStack: state.undoStack.filter(possible),
          redoStack: state.redoStack.filter(possible),
          ...(lost !== undefined && { ...EMPTY_HAND, selectedKey: null, level: homeLevel }),
          ...(known !== undefined && !own && { notice: `“${labelOf(known)}” was just deleted forever.` }),
        };
      }),
      onReset: () => set(state => ({
        ...NOTHING_CHOSEN, brush: state.brush === 'arrange' ? 'arrange' : 'pan',
        undoStack: [], redoStack: [], deletion: null, resetPrompt: null,
      })),
      onForeignChange: (keys) => set((state) => {
        const untouched = ({ ops }: HistoryStep) => !ops.some((op) => keys.has(opKey(op)));
        // Putting it down now would undo what the partner has just done to it.
        const taken = state.moving && keys.has(state.selectedKey!);
        return {
          undoStack: state.undoStack.filter(untouched),
          redoStack: state.redoStack.filter(untouched),
          ...(taken ? { ...putBack(state), notice: 'Somebody else just changed that, so it was put back.' } : {}),
        };
      }),
      onDrop: (mutationIds) => set((state) => {
        const kept = ({ mutationId }: HistoryStep) => !mutationIds.has(mutationId);
        return { undoStack: state.undoStack.filter(kept), redoStack: state.redoStack.filter(kept) };
      }),
      onProblem: (notice) => set({ notice }),
      onUnavailable: (loadError) => set({ loadError }),
    });
  }

  /**
   * Makes a change if the rules allow it, and notes how to take it back. All of it is one
   * edit: it is saved, refused and undone as a whole.
   */
  function change(ops: ArrangeOp[]): { ok: true } | { ok: false; notice: string } {
    const plan = planLayoutOps(sync.layout, toRequestOps(ops));
    if (!plan.ok) return { ok: false, notice: REFUSALS[plan.reason] };
    const planned = withGeometry(ops, plan.geometry);
    const reverse = reverseOf(sync.layout, planned);
    const mutationId = sync.commit(planned);
    // What was undone before belongs to a room that is no longer there.
    set((state) => ({ undoStack: [...state.undoStack, { mutationId, ops: reverse }], redoStack: [] }));
    return { ok: true };
  }

  const selected = () => itemOf(get().layout, get().selectedKey);

  /** The middle of something on the map, to hear it from there. */
  const centerOf = (key: string): WorldPoint | null => worldCenterOf(get().layout, key);

  function playAt(sound: 'build.place' | 'build.rotate' | 'build.remove', at: WorldPoint | null, item?: BuildItem) {
    if (!at) audioEngine.play(sound);
    else if (item && !isMapItem(item)) audioEngine.playSpatial(sound, at, undefined, { category: item.category });
    else audioEngine.playSpatial(sound, at);
  }

  function refuse(notice: string) {
    set({ notice });
    audioEngine.play('build.refuse');
    return false;
  }

  /** The way that something faces, whichever way its host was turned. */
  function facingOf(key: string): Rotation {
    const { layout } = get();
    const held = itemOf(layout, key)?.item;
    const row = rowOf(layout, key);
    if (row) return normalizeFacing(row.rotation, held);
    const position = positionOf(layout, key.slice(2));
    if (!position) return 0;
    const top = topOf(position.host_key);
    const mountHost = top ? undefined : mountHostOf(position.host_key);
    const hostTurned = top?.turned ?? mountHost?.turned ?? false;
    return normalizeFacing(hostTurned ? turnedBack(position.rotation) : position.rotation, held);
  }

  function topOf(key: string | null) {
    const { layout, placements } = get();
    return key === null ? undefined : topsIn(layoutRoom(layoutEdits(layout)), placements).find((top) => top.key === key);
  }

  function mountHostOf(key: string | null) {
    const { layout } = get();
    return key === null ? undefined : mountHostsOf(layoutEdits(layout)).find((host) => host.key === key);
  }

  /** The back corner of something on the map, on whole or half tiles. */
  function cornerOf(key: string): ScreenPoint | null {
    const { layout } = get();
    const row = rowOf(layout, key);
    if (row) return { x: row.tile_x, y: row.tile_y };
    const position = positionOf(layout, key.slice(2));
    if (!position) return null;
    const top = topOf(position.host_key);
    if (top) return pointOn(top, position);
    const mountHost = mountHostOf(position.host_key);
    if (mountHost) return pointOnMountHost(mountHost, position);
    return { x: position.pos_x, y: position.pos_y };
  }

  /** The edit that puts the selected item on a spot, or undefined if it is there already. */
  function moveTo(key: string, corner: ScreenPoint, rotation: Rotation, level: string): ArrangeOp[] | undefined {
    const { layout } = sync;
    const row = rowOf(layout, key);
    if (row) {
      const spot = { tile_x: corner.x, tile_y: corner.y, rotation, level_id: level };
      const same = !row.stored && row.tile_x === corner.x && row.tile_y === corner.y && row.rotation === rotation &&
        levelOf(layout, key) === level;
      return same ? undefined : moveFurniture(layout, row, spot);
    }
    const objectId = key.slice(2);
    const { room, others } = settingOf(get(), key);
    const { position } = previewPlacement(room, others, mapItem(objectId)!, corner, rotation, level);
    // On nothing that it could stand on. The rules say so in their own words.
    const wanted = position ?? { level_id: level, pos_x: 0, pos_y: 0, rotation, host_key: null };
    const now = levelOf(layout, key) === null ? null : positionOf(layout, objectId);
    const same = now !== null && (Object.keys(wanted) as (keyof typeof wanted)[]).every((field) => now[field] === wanted[field]);
    return same ? undefined : moveObject(layout, objectId, wanted);
  }

  /** Whether a step still fits what has happened since, and what it says to the server if so. */
  function currentOps({ ops }: HistoryStep): { ops: ArrangeOp[]; problem?: string } {
    const { layout } = sync;
    const current = withBaseRevision(ops, (key) => revisionOf(layout, key));
    const rebased = rebaseOps(layout, current);
    if (rebased.conflicts.length > 0 || rebased.deletedObjectIds.length > 0) return { ops: [] };
    const plan = planLayoutOps(layout, toRequestOps(rebased.ops));
    return plan.ok ? { ops: withGeometry(rebased.ops, plan.geometry) } : { ops: [], problem: REFUSALS[plan.reason] };
  }

  /** Takes the newest step of one stack that still applies, and puts its reverse on the other. */
  function step(from: 'undoStack' | 'redoStack', to: 'undoStack' | 'redoStack') {
    set({ notice: null });
    for (;;) {
      const next = get()[from].at(-1);
      if (!next) return null;
      set((state) => ({ [from]: state[from].slice(0, -1), ...(state.moving ? putBack(state) : {}) }));
      const { ops, problem } = currentOps(next);
      const [first] = ops;
      // Skips a step that no longer applies.
      if (!first) {
        if (problem) set({ notice: `One step couldn’t be ${from === 'undoStack' ? 'undone' : 'redone'}. ${problem}` });
        continue;
      }
      const before = sync.layout;
      const reverse = reverseOf(before, ops);
      const was = centerOf(opKey(first));
      const mutationId = sync.commit(ops);
      set((state) => ({ [to]: [...state[to], { mutationId, ops: reverse }] }));
      const at = centerOf(opKey(first));
      return { removed: at === null, at: at ?? was };
    }
  }

  return {
    ...initialState(),

    async hydrate(next) {
      if (next.spaceId !== scope.spaceId || next.userId !== scope.userId || next.worldId !== scope.worldId) {
        sync.stop();
        const { buildModeActive } = get();
        set({ ...initialState(), buildModeActive });
        scope = next;
        sync = startSync();
      }
      // Without a world to ask for, this is the default map.
      if (sync.ready && !get().edits) set({ edits: NO_EDITS });
      await get().refresh();
    },

    refresh() {
      if (get().loadError) set({ loadError: null });
      return sync.refresh();
    },

    catchUp(worldId, revision) {
      if (worldId === scope.worldId) void sync.catchUp(revision);
    },

    enter: (level = DEFAULT_LEVEL) =>
      set({
        ...NOTHING_CHOSEN, buildModeActive: true, level, homeLevel: level,
        undoStack: [], redoStack: [], notice: null, deletion: null, resetPrompt: null,
      }),

    done: () => set({
      ...NOTHING_CHOSEN, buildModeActive: false, undoStack: [], redoStack: [],
      notice: null, deletion: null, resetPrompt: null,
    }),

    cancel() {
      let undone = false;
      while (step('undoStack', 'redoStack')) undone = true;
      if (undone) audioEngine.play('build.remove', { gain: 0.85 });
      get().done();
    },

    setBrush(brush) {
      set({ ...NOTHING_CHOSEN, brush, notice: null, level: get().homeLevel });
    },

    toggleEdge(objectId) {
      const { layout } = sync;
      if (findAssembly(objectId)?.placement !== 'edge' || layout.deletedObjectIds.includes(objectId)) return;
      const row = layout.objects.find(o => o.object_id === objectId);
      const kind = row?.state === 'stored' ? 'object.default' : 'object.store';
      const result = change([{ kind, objectId, baseRevision: row?.revision ?? 0 }]);
      if (!result.ok) refuse(result.notice);
    },

    paint(keys, value) {
      const { layout } = sync;
      const resolvedLevel = arrangeLevel(layoutEdits(layout));
      const ops: SurfaceOp[] = [];
      for (const key of new Set(keys)) {
        if (surfaceLevelIn(resolvedLevel, key, value) !== get().level || (layout.surfaces?.[key]?.value ?? null) === value) continue;
        ops.push({ kind: 'surface.set', key, value, baseRevision: revisionOf(layout, key) ?? 0 });
      }
      if (!ops.length) return;
      const result = change(ops);
      if (!result.ok) refuse(result.notice);
    },

    reshapePlatform(keys, value) {
      const { layout } = sync;
      const currentCells = resolvedLoungeCells(layout.platforms);
      const platformOps: PlatformOp[] = [];
      for (const key of new Set(keys)) {
        const pt = parsePlatformKey(key);
        if (!pt) continue;
        const stored = layout.platforms?.[key]?.value ?? null;
        if (value === null) {
          if (stored === null) continue;
        } else {
          const isNowLounge = currentCells.has(cellId(pt.x, pt.y));
          if ((value === 'lounge') === isNowLounge) continue;
        }
        const canonicalValue: PlatformValue =
          value !== null && (value === 'lounge') === isDefaultLoungeCell(pt.x, pt.y) ? null : value;
        if (stored === canonicalValue) continue;
        platformOps.push({ kind: 'platform.set', key, value: canonicalValue, baseRevision: revisionOf(layout, key) ?? 0 });
      }
      if (platformOps.length === 0) return false;

      const ops: ArrangeOp[] = [...platformOps];
      // If reshaping the platform edge moves the wall that `lounge_steps` sits against, carry
      // `lounge_steps` onto the new exposed edge atomically in the same commit and undo step.
      const nextPlatforms = { ...layout.platforms };
      for (const op of platformOps) nextPlatforms[op.key] = { value: op.value, revision: op.baseRevision };
      const targetCells = resolvedLoungeCells(nextPlatforms);
      const curSteps = positionOf(layout, 'lounge_steps') ?? LOUNGE_STEPS_HOME;
      if (!loungeStepsPlacement(targetCells, curSteps)) {
        const stepShifts = curSteps.rotation === 0
          ? [1, -1, 2, -2, 3, -3, 4, -4].map((dx) => ({ ...curSteps, pos_x: curSteps.pos_x + dx }))
          : [1, -1, 2, -2, 3, -3, 4, -4].map((dy) => ({ ...curSteps, pos_y: curSteps.pos_y + dy }));
        const shifted = stepShifts.find((candidate) => {
          if (!loungeStepsPlacement(targetCells, candidate)) return false;
          const trialOps: ArrangeOp[] = [...platformOps, ...moveObject(layout, 'lounge_steps', candidate)];
          return planLayoutOps(layout, toRequestOps(trialOps)).ok;
        });
        if (shifted) ops.push(...moveObject(layout, 'lounge_steps', shifted));
      }

      const result = change(ops);
      if (!result.ok) return refuse(result.notice);
      set({ notice: null });
      audioEngine.play('build.place');
      return true;
    },

    selectCatalogItem: (id) =>
      set((state) => {
        const item = findCatalogItem(id);
        return {
          selectedCatalogItemId: item?.id ?? null,
          selectedVariant: item
            ? item.id === state.selectedCatalogItemId ? state.selectedVariant : item.variants[0].id
            : null,
          selectedKey: null, notice: null,
          ...(item && item.id === state.selectedCatalogItemId ? {} : { ...EMPTY_HAND, rotation: 0 }),
        };
      }),

    setVariant(variant) {
      const { selectedCatalogItemId, selectedKey } = get();
      const row = selectedKey ? rowOf(sync.layout, selectedKey) : undefined;
      if (selectedCatalogItemId) set({ selectedVariant: variant });
      else if (row && row.variant !== variant) {
        change([{ kind: 'furniture.update', id: row.id, baseRevision: row.layout_revision, patch: { variant } }]);
      }
    },

    select: (key) =>
      set(({ layout }) => {
        const level = key && itemOf(layout, key) ? levelOf(layout, key) : null;
        return { ...NOTHING_CHOSEN, notice: null, ...(level && { selectedKey: key, level, homeLevel: level }) };
      }),

    startMoving() {
      const { selectedKey, layout } = get();
      const level = selectedKey && levelOf(layout, selectedKey);
      if (!selectedKey || !level) return false;
      set({
        ...EMPTY_HAND, moving: true, rotation: facingOf(selectedKey), aim: cornerOf(selectedKey),
        level, homeLevel: level, notice: null,
      });
      return true;
    },

    takeStored: (key) =>
      set(({ layout, level, homeLevel }) => {
        const found = itemOf(layout, key);
        if (!found || levelOf(layout, key) !== null) return {};
        let targetLevel = level;
        let targetHome = homeLevel;
        if (isMapItem(found.item) && found.item.mounted) {
          const levels = mountLevelsOf(found.item.objectId);
          if (levels.length > 0 && !levels.includes(level)) {
            targetLevel = levels[0]!;
            targetHome = levels[0]!;
          }
        } else if (isMapItem(found.item) && found.item.structureKind === 'column') {
          targetLevel = 'ground';
          targetHome = 'ground';
        }
        return {
          ...NOTHING_CHOSEN, selectedKey: key, moving: true, rotation: facingOf(key),
          level: targetLevel, homeLevel: targetHome, notice: null,
        };
      }),

    setLevel(level) {
      const state = get();
      const hand = handOf(state);
      set({ level, homeLevel: level });
      if (!hand) return;
      const { room, others } = settingOf(state, hand.key);
      const { x, y } = levelCenter(room.grid, level);
      const middle = { x: Math.floor(x), y: Math.floor(y) };
      const aim = nearestFit(room, others, hand.item, hand.rotation, middle, level) ?? middle;
      set({ aim, aimSource: 'key' });
    },

    aimAt(x, y, aimSource, wanted) {
      const state = get();
      const hand = handOf(state);
      if (!hand) return;
      const { grid } = settingOf(state, hand.key).room;
      const aim = { x: clamp(x, grid.width), y: clamp(y, grid.height) };
      const level = levelForTile(grid, centerTile(hand.item, hand.rotation, aim), wanted ?? state.level);
      const same = aim.x === state.aim?.x && aim.y === state.aim.y && level === state.level;
      if (same && aimSource === state.aimSource) return;
      set(same ? { aimSource } : { aim, aimSource, level });
    },

    nudge(dx, dy) {
      if (!handOf(get()) && !get().startMoving()) return false;
      const { aim } = get();
      if (!aim) return false;
      const step = isFine(handOf(get())!.item) ? 0.5 : 1;
      get().aimAt(aim.x + dx * step, aim.y + dy * step, 'key');
      return true;
    },

    setDragging: (dragging) => set((state) => (state.dragging === dragging ? state : { dragging })),

    confirm() {
      const { aim, moving, level } = get();
      const preview = previewOf(get());
      if (!aim || !preview) return false;
      if (!preview.ok) {
        // The reason is on the map already, next to the item.
        audioEngine.play('build.refuse');
        return false;
      }
      return moving ? get().moveSelectedTo(aim.x, aim.y, level) : get().placeAt(aim.x, aim.y, level) !== null;
    },

    stepBack() {
      const { selectedCatalogItemId, moving, selectedKey } = get();
      if (moving) set((state) => ({ ...putBack(state), notice: null }));
      else if (selectedCatalogItemId) get().selectCatalogItem(null);
      else if (selectedKey) get().select(null);
      else return false;
      return true;
    },

    placeAt(x, y, level) {
      const { selectedCatalogItemId, selectedVariant, rotation, buildModeActive } = get();
      const item = findCatalogItem(selectedCatalogItemId);
      if (!buildModeActive || !item) return null;
      if (!sync.ready) {
        void sync.refresh();
        refuse('Your furniture is still loading. Try again in a moment.');
        return null;
      }
      const placement = draftPlacement(
        {
          id: newId(), catalog_item_id: item.id, variant: findVariant(item, selectedVariant).id,
          // The plan works out the rest.
          tile_x: x, tile_y: y, rotation, level_id: level ?? null, elevation: 0, host_key: null, host_x: null, host_y: null,
        },
        {
          world_id: scope.worldId ?? LOCAL_OWNER,
          space_id: scope.spaceId ?? LOCAL_OWNER,
          placed_by: scope.userId,
          updated_at: new Date().toISOString(),
        },
      );
      const result = change([{ kind: 'furniture.insert', item: placement }]);
      if (!result.ok) {
        refuse(result.notice);
        return null;
      }
      // It stays selected, so that it can be turned or moved right away.
      const key = furnitureKey(placement.id);
      get().select(key);
      playAt('build.place', centerOf(key), item);
      return rowOf(get().layout, key) ?? null;
    },

    moveSelectedTo(x, y, wanted) {
      const { selectedKey: key, layout, moving } = get();
      const held = selected();
      if (!key || !held) return false;
      // It may have been turned in the hand.
      const rotation = moving ? get().rotation : facingOf(key);
      const { grid } = settingOf(get(), key).room;
      const level = wanted ??
        levelForTile(grid, centerTile(held.item, rotation, { x, y }), levelOf(layout, key) ?? get().level);
      const ops = moveTo(key, { x, y }, rotation, level);
      const result = ops ? change(ops) : { ok: true as const };
      if (!result.ok) return refuse(result.notice);
      set({ ...EMPTY_HAND, level, homeLevel: level, notice: null });
      playAt('build.place', centerOf(key), held.item);
      return true;
    },

    rescue(key) {
      if (!get().buildModeActive) return false;
      const { layout } = sync;
      const held = itemOf(layout, key);
      if (!held || !findStuckThings(layout, visibleFurniture(layout.furniture)).some((entry) => entry.key === key)) {
        return false;
      }
      const plan = rescueOf(layout, key);
      if (!plan) return refuse('No free spot for this. Make room, or store it.');
      const fromLevel = levelOf(layout, key);
      const result = change(plan.ops);
      if (!result.ok) return refuse(result.notice);
      const floor = BUILD_LEVELS.find(({ id }) => id === plan.level)?.label ?? plan.level;
      const notice = plan.level !== fromLevel
        ? `Moved ${held.item.label} to a free spot on ${floor}.`
        : `Moved ${held.item.label} to the nearest free spot.`;
      set({ ...EMPTY_HAND, selectedKey: key, level: plan.level, homeLevel: plan.level, notice });
      playAt('build.place', centerOf(key), held.item);
      return true;
    },

    rotate() {
      const { aim, layout, selectedKey: key } = get();
      const hand = handOf(get());
      if (hand) {
        if (!canRotateItem(hand.item)) return false;
        const rotation = nextFacing(hand.rotation, hand.item);
        if (rotation === hand.rotation) return false;
        let nextAim = aim && turnedOrigin(hand.item, aim, hand.rotation, rotation);
        if (aim && isMapItem(hand.item) && (hand.item.structureKind === 'main_staircase' || hand.item.structureKind === 'lounge_steps')) {
          const { room, others } = settingOf(get(), hand.key);
          const targetLevel = hand.item.structureKind === 'main_staircase' ? 'ground' : 'lounge';
          nextAim = nearestFit(room, others, hand.item, rotation, aim, targetLevel) ?? nextAim;
        }
        set({ rotation, aim: nextAim });
        audioEngine.play('build.rotate');
        return true;
      }
      const held = selected();
      const corner = key && cornerOf(key);
      const level = key && levelOf(layout, key);
      if (!key || !held || !corner || !level || !canRotateItem(held.item)) return false;
      const facing = facingOf(key);
      const rotation = nextFacing(facing, held.item);
      if (rotation === facing) return false;
      const candidates = [corner, turnedOrigin(held.item, corner, facing, rotation)];
      if (isMapItem(held.item) && (held.item.structureKind === 'main_staircase' || held.item.structureKind === 'lounge_steps')) {
        const { room, others } = settingOf(get(), key);
        const fit = nearestFit(room, others, held.item, rotation, corner, level);
        if (fit) candidates.push(fit);
      }
      // Next to a wall a long item may only fit if it turns around its middle.
      for (const spot of candidates) {
        const ops = moveTo(key, spot, rotation, level);
        if (!ops || !change(ops).ok) continue;
        set({ notice: null });
        playAt('build.rotate', centerOf(key));
        return true;
      }
      return refuse('There’s no room to turn it here.');
    },

    removeSelected() {
      const { selectedKey: key, moving } = get();
      const row = key ? rowOf(sync.layout, key) : undefined;
      if (!key || !selected()) return false;
      if (!row) return get().storeSelected();
      const at = centerOf(key);
      const result = change(removeFurniture(sync.layout, row));
      if (!result.ok) return refuse(result.notice);
      set({ ...NOTHING_CHOSEN, notice: null, ...(moving && { level: get().homeLevel }) });
      playAt('build.remove', at);
      return true;
    },

    storeSelected() {
      const { selectedKey: key, layout } = get();
      if (!key || !selected()) return false;
      if (isObjectKey(key) && !findAssembly(key.slice(2))?.deletable) {
        return refuse('This route is needed to reach a level and can’t be removed.');
      }
      // Taken out and put back, which changes nothing.
      if (levelOf(layout, key) === null) return get().stepBack();
      const at = centerOf(key);
      const result = change(putAway(sync.layout, key));
      if (!result.ok) return refuse(result.notice);
      set({ ...NOTHING_CHOSEN, notice: null });
      playAt('build.remove', at);
      return true;
    },

    askToDelete(key) {
      const { layout, buildModeActive } = get();
      // A boundary is removed reversibly first. Permanent deletion is only
      // offered on its entry in Stored.
      if (findAssembly(key.slice(2))?.placement === 'edge' && levelOf(layout, key) !== null) return false;
      const told = isDeletable(key) ? deletionOf(layout, key.slice(2)) : null;
      if (!buildModeActive || !told) return false;
      set((state) => ({
        ...(state.moving ? putBack(state) : {}), notice: null,
        deletion: { objectId: key.slice(2), told, status: 'checking', problem: null, round: 0 },
      }));
      void get().recheckDeletion();
      return true;
    },

    async recheckDeletion() {
      const asked = get().deletion;
      if (!asked || asked.status === 'deleting') return;
      const answer = (status: DeletionQuestion['status']) =>
        set(({ deletion }) => (deletion ? { deletion: { ...deletion, status, problem: null } } : {}));
      if (sync.local) return answer('preview');
      if (isOffline()) return answer('offline');
      answer('checking');
      const mine = sync;
      const fresh = await mine.check();
      const now = get().deletion;
      if (sync !== mine || now?.objectId !== asked.objectId || now.status !== 'checking') return;
      answer(fresh ? 'ready' : mine.local ? 'preview' : 'offline');
    },

    async confirmDeletion() {
      const { deletion } = get();
      // Also the second press of a double click.
      if (deletion?.status !== 'ready') return false;
      const { objectId, told } = deletion;
      const at = centerOf(objectKey(objectId));
      set({ deletion: { ...deletion, status: 'deleting', problem: null } });
      const mine = sync;
      const result = await mine.deleteForever(objectId, told);
      if (sync !== mine) return result.status === 'deleted';
      if (result.status === 'deleted') {
        set({ deletion: null, notice: `“${labelOf(objectId)}” is gone for good.` });
        playAt('build.remove', at);
        return true;
      }
      set((state) => {
        const now = state.deletion;
        if (now?.objectId !== objectId) return {};
        const round = now.round + 1;
        if (result.status === 'offline') {
          return { deletion: { ...now, status: 'offline', problem: result.sent ? NO_ANSWER : null, round } };
        }
        const problem = result.status === 'changed' ? ASK_AGAIN : result.message;
        return { deletion: { ...now, status: 'ready', problem, round } };
      });
      return false;
    },

    cancelDeletion: () => set(({ deletion }) => (deletion?.status === 'deleting' ? {} : { deletion: null })),

    storeInstead() {
      const { deletion, layout } = get();
      if (!deletion || deletion.status === 'deleting') return false;
      const key = objectKey(deletion.objectId);
      set({ deletion: null });
      if (levelOf(layout, key) === null) return false;
      get().select(key);
      return get().storeSelected();
    },

    askToReset() {
      if (!get().buildModeActive) return false;
      const status: ResetQuestion['status'] = sync.local ? 'preview' : isOffline() ? 'offline' : 'ready';
      set((state) => ({
        ...(state.moving ? putBack(state) : {}),
        deletion: null,
        notice: null,
        resetPrompt: { mutationId: newId(), status, problem: null, round: 0 },
      }));
      return true;
    },

    recheckReset() {
      const current = get().resetPrompt;
      if (!current || current.status === 'resetting') return;
      const status: ResetQuestion['status'] = sync.local ? 'preview' : isOffline() ? 'offline' : 'ready';
      if (status !== current.status) {
        set({ resetPrompt: { ...current, status, problem: null } });
      }
    },

    async confirmReset() {
      const prompt = get().resetPrompt;
      if (prompt?.status !== 'ready') return false;
      set({ resetPrompt: { ...prompt, status: 'resetting', problem: null } });
      const mine = sync;
      const result = await mine.resetRoom(prompt.mutationId);
      if (sync !== mine) return result.status === 'reset';
      if (result.status === 'reset') {
        set({
          ...NOTHING_CHOSEN, brush: get().brush,
          undoStack: [],
          redoStack: [],
          deletion: null,
          resetPrompt: null,
          notice: 'Room reset to default.',
        });
        audioEngine.play('build.remove', { gain: 0.85 });
        return true;
      }
      set((state) => {
        const now = state.resetPrompt;
        if (!now) return {};
        const round = now.round + 1;
        if (result.status === 'offline') {
          return { resetPrompt: {
            ...now, status: 'offline', round,
            problem: result.sent ? 'No answer came back. Reconnect to check whether the room was reset.' : null,
          } };
        }
        return { resetPrompt: { ...now, status: 'ready', problem: result.message, round } };
      });
      return false;
    },

    cancelReset: () => set(({ resetPrompt }) => (resetPrompt?.status === 'resetting' ? {} : { resetPrompt: null })),

    undo() {
      const undone = step('undoStack', 'redoStack');
      if (!undone) return false;
      if (undone.at) audioEngine.playSpatial('build.remove', undone.at, undefined, { gain: 0.85 });
      return true;
    },

    redo() {
      const redone = step('redoStack', 'undoStack');
      if (!redone) return false;
      if (redone.at) {
        audioEngine.playSpatial(redone.removed ? 'build.remove' : 'build.place', redone.at, undefined, { gain: 0.85 });
      }
      return true;
    },

    setNotice: (notice) => set({ notice }),

    reset() {
      sync.stop();
      scope = NO_SCOPE;
      sync = startSync();
      set(initialState());
    },
  };
});
