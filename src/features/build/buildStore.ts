import { create } from 'zustand';
import type { ScreenPoint } from '@/engine/isoMath';
import {
  furnitureKey, invertOps, opKey, rebaseOps, revisionOf, withBaseRevision, type FurniturePatch,
} from '@/engine/layout/ops';
import { editsKey, NO_EDITS, type LayoutEdits } from '@/engine/layout/resolve';
import type { WalkGrid } from '@/engine/pathfinding';
import { audioEngine } from '@/lib/audio';
import { liveScope, type FeatureScope } from '@/lib/supabase/features';
import { LOCAL_OWNER, newId } from '../shared/sync';
import {
  centerTile, DEFAULT_LEVEL, levelCenter, levelForTile, nearestFit, nextFacing, previewPlacement, turnedOrigin,
  type PlacementPreview,
} from './buildGrid';
import { findCatalogItem, findVariant, type CatalogItem, type Rotation } from './catalog';
import { draftPlacement, planLayoutOps, REFUSALS, standAt, visibleFurniture, withGeometry } from './layoutCommit';
import { toRequestOps, type LayoutPlacement } from './layoutContracts';
import { LayoutSync, subjectOf, type FurnitureOp } from './layoutSync';
import { levelIdAt } from './layoutWorld';
import { isCarrying, rotatedSize, settlePlacements } from './placement';

/** A step back, or a step forward again. */
interface HistoryStep {
  /** The edit that it reverses. */
  mutationId: string;
  ops: readonly FurnitureOp[];
}

/**
 * What last moved the item in hand. While that is the mouse, it follows the mouse.
 * After a key, a finger or a drag it waits where it is.
 */
export type AimSource = 'start' | 'hover' | 'pointer' | 'key';

const NO_SCOPE: FeatureScope = { spaceId: null, userId: null, worldId: null };

interface BuildState {
  buildModeActive: boolean;
  /**
   * How this space has changed the default map. Null until that is known, and until then
   * the room must not be shown. The same object as long as the map stays the same.
   */
  edits: LayoutEdits | null;
  /** Why `edits` is still missing, if asking for it has failed. */
  loadError: string | null;
  /** Where the avatar can walk. Furniture only goes on tiles that are open here. */
  grid: WalkGrid | null;
  /** The item that the next tap places. */
  selectedCatalogItemId: string | null;
  selectedVariant: string | null;
  selectedPlacementId: string | null;
  /** The selected item is in hand, and has not been put down yet. */
  moving: boolean;
  /** Hidden on the canvas, because the item in hand is drawn instead. */
  hiddenPlacementId: string | null;
  /** Of the item in hand. */
  rotation: Rotation;
  /** The back corner of the footprint of the item in hand, or null before it is on the map. */
  aim: ScreenPoint | null;
  aimSource: AimSource;
  /** A finger or the mouse is holding the item in hand right now. */
  dragging: boolean;
  /** The floor that is being arranged. Its tiles are shown. */
  level: string;
  placements: LayoutPlacement[];
  /** Every change since build mode was opened, oldest first. */
  undoStack: HistoryStep[];
  /** What was undone since the last change, oldest first. */
  redoStack: HistoryStep[];
  /** Why the last tap did nothing, or what could not be saved. */
  notice: string | null;
}

interface BuildActions {
  setGrid: (grid: WalkGrid) => void;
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
  selectPlacement: (id: string | null) => void;
  /** Takes the selected item in hand. False if it has to stay, because something stands on it. */
  startMoving: () => boolean;
  /** Shows another floor, and takes the item in hand there. */
  setLevel: (level: string) => void;
  /** Holds the item in hand over a tile. Nothing happens as long as the tile stays the same. */
  aimAt: (x: number, y: number, source: AimSource, level?: string) => void;
  /** One tile further. Takes the selected item in hand first. */
  nudge: (dx: number, dy: number) => boolean;
  setDragging: (dragging: boolean) => void;
  /** Puts down the item in hand, and saves that. False if it does not fit there. */
  confirm: () => boolean;
  /** Stops placing or moving, then lets go of the selection. False if there was nothing to stop. */
  stepBack: () => boolean;
  /** x and y are the back corner of the footprint. */
  placeAt: (x: number, y: number) => LayoutPlacement | null;
  moveSelectedTo: (x: number, y: number) => boolean;
  rotate: () => boolean;
  removeSelected: () => boolean;
  undo: () => boolean;
  redo: () => boolean;
  setNotice: (notice: string | null) => void;
  reset: () => void;
}

export type BuildStore = BuildState & BuildActions;

const EMPTY_HAND = {
  moving: false, hiddenPlacementId: null, aim: null, aimSource: 'start', dragging: false,
} satisfies Partial<BuildState>;

const NOTHING_CHOSEN = {
  ...EMPTY_HAND, selectedCatalogItemId: null, selectedVariant: null, selectedPlacementId: null, rotation: 0,
} satisfies Partial<BuildState>;

export interface Hand {
  item: CatalogItem;
  variant: string | null;
  rotation: Rotation;
  /** The placement that is being moved. Undefined for a new item. */
  placementId?: string;
}

/** The item that is waiting to be put down, new or picked up from where it was. */
export function handOf(state: Pick<
  BuildState, 'selectedCatalogItemId' | 'selectedVariant' | 'selectedPlacementId' | 'moving' | 'rotation' | 'placements'
>): Hand | null {
  const { rotation } = state;
  const fresh = findCatalogItem(state.selectedCatalogItemId);
  if (fresh) return { item: fresh, variant: state.selectedVariant, rotation };
  const placement = state.moving ? state.placements.find((row) => row.id === state.selectedPlacementId) : undefined;
  const item = findCatalogItem(placement?.catalog_item_id);
  return placement && item ? { item, variant: placement.variant, rotation, placementId: placement.id } : null;
}

/** Keeps the old edits if the new ones give the same map, so that nobody builds that again. */
function editsOf(layout: LayoutEdits, known: LayoutEdits | null): LayoutEdits {
  const key = editsKey(layout);
  return [known, NO_EDITS].find((edits) => edits && editsKey(edits) === key) ??
    { objects: layout.objects, deletedObjectIds: layout.deletedObjectIds };
}

let lastPreview: { key: readonly unknown[]; preview: PlacementPreview } | null = null;

/**
 * Whether the item in hand fits where it is held. Worked out again only when the
 * tile, the rotation or the level changes, or the furniture around it.
 */
export function previewOf(state: BuildState): PlacementPreview | null {
  const hand = handOf(state);
  const { aim, grid, placements, level } = state;
  if (!hand || !aim || !grid) return null;
  const { item, rotation, placementId } = hand;
  const key = [grid, placements, item, aim.x, aim.y, rotation, level, placementId];
  if (!lastPreview?.key.every((value, index) => value === key[index])) {
    lastPreview = { key, preview: previewPlacement(grid, placements, item, aim, rotation, level, placementId) };
  }
  return lastPreview!.preview;
}

/** How far outside of the map an item can be held. */
const AIM_MARGIN = 3;
const clamp = (value: number, size: number) => Math.min(size + AIM_MARGIN, Math.max(-AIM_MARGIN, value));

function initialState(): BuildState {
  return {
    buildModeActive: false,
    edits: null,
    loadError: null,
    grid: null,
    ...NOTHING_CHOSEN,
    level: DEFAULT_LEVEL,
    placements: [],
    undoStack: [],
    redoStack: [],
    notice: null,
  };
}

export const useBuildStore = create<BuildStore>()((set, get) => {
  let scope = NO_SCOPE;
  let sync = startSync();

  /** Follows the layout of the current scope. Each player gets their own, so nothing leaks into the next one. */
  function startSync(): LayoutSync {
    const live = liveScope(scope);
    return new LayoutSync(live && live.worldId, {
      onChange(layout) {
        const known = visibleFurniture(layout.furniture);
        const { grid } = get();
        const placements = grid ? settlePlacements(grid, known) : known;
        set((state) => ({
          placements,
          ...(sync.ready ? { edits: editsOf(layout, state.edits), loadError: null } : {}),
          ...(placements.some((row) => row.id === state.selectedPlacementId)
            ? {}
            // A new item in hand has nothing to do with the selection.
            : state.selectedPlacementId ? { selectedPlacementId: null, ...EMPTY_HAND } : {}),
        }));
      },
      onForeignChange: (keys) => set((state) => {
        const untouched = ({ ops }: HistoryStep) => !ops.some((op) => keys.has(opKey(op)));
        // Putting it down now would undo what the partner has just done to it.
        const taken = state.moving && keys.has(furnitureKey(state.selectedPlacementId!));
        return {
          undoStack: state.undoStack.filter(untouched),
          redoStack: state.redoStack.filter(untouched),
          ...(taken ? { ...EMPTY_HAND, notice: 'Somebody else just changed that, so it was put back.' } : {}),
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

  /** Makes a change, and notes how to take it back. */
  function change(op: FurnitureOp) {
    const ops = invertOps(sync.layout, [op]);
    const mutationId = sync.commit([op]);
    // What was undone before belongs to a room that is no longer there.
    set((state) => ({ undoStack: [...state.undoStack, { mutationId, ops }], redoStack: [] }));
  }

  /** Rows from before layouts were shared do not say it. Then the height does, or that of the table below. */
  function levelOf({ level_id, elevation, tile_x, tile_y }: LayoutPlacement): string {
    const floor = get().grid?.tiles[tile_y]?.[tile_x]?.elevation;
    return level_id ?? levelIdAt(floor ?? elevation);
  }

  const selected = () => get().placements.find((row) => row.id === get().selectedPlacementId);
  function centerOf(
    placement: Pick<LayoutPlacement, 'tile_x' | 'tile_y' | 'elevation' | 'rotation'>,
    item: CatalogItem | undefined,
  ) {
    if (!item) return { x: placement.tile_x + 0.5, y: placement.tile_y + 0.5, z: placement.elevation };
    const { width, depth } = rotatedSize(item, placement.rotation);
    return { x: placement.tile_x + width / 2, y: placement.tile_y + depth / 2, z: placement.elevation };
  }
  function refuse(notice: string) {
    set({ notice });
    audioEngine.play('build.refuse');
    return false;
  }

  /** Whether a step still fits what has happened since, and what it says to the server if so. */
  function currentOps({ ops }: HistoryStep): { ops: FurnitureOp[]; problem?: string } {
    const { layout } = sync;
    const { grid } = get();
    const current = withBaseRevision(ops, (key) => revisionOf(layout, key));
    const rebased = rebaseOps(layout, current);
    if (!grid || rebased.conflicts.length > 0) return { ops: [] };
    const plan = planLayoutOps(grid, layout.furniture, toRequestOps(rebased.ops));
    return plan.ok ? { ops: withGeometry(rebased.ops, plan.geometry) } : { ops: [], problem: REFUSALS[plan.reason] };
  }

  /** Takes the newest step of one stack that still applies, and puts its reverse on the other. */
  function step(from: 'undoStack' | 'redoStack', to: 'undoStack' | 'redoStack') {
    set({ notice: null });
    for (;;) {
      const next = get()[from].at(-1);
      if (!next) return null;
      set((state) => ({ [from]: state[from].slice(0, -1), ...(state.moving ? EMPTY_HAND : {}) }));
      const { ops, problem } = currentOps(next);
      const [first] = ops;
      // Skips a step that no longer applies.
      if (!first) {
        if (problem) set({ notice: `One step couldn’t be ${from === 'undoStack' ? 'undone' : 'redone'}. ${problem}` });
        continue;
      }
      const before = sync.layout;
      const target = subjectOf(first, before);
      const reverse = invertOps(before, ops);
      const mutationId = sync.commit(ops);
      set((state) => ({ [to]: [...state[to], { mutationId, ops: reverse }] }));
      return {
        removed: first.kind === 'furniture.delete',
        at: target ? centerOf(target, findCatalogItem(target.catalog_item_id)) : null,
      };
    }
  }

  /** Edits the selected item. */
  function editSelected(placement: LayoutPlacement, patch: FurniturePatch) {
    change({ kind: 'furniture.update', id: placement.id, baseRevision: placement.layout_revision, patch });
  }

  return {
    ...initialState(),

    setGrid: (grid) =>
      set((state) => ({ grid, placements: settlePlacements(grid, state.placements) })),

    async hydrate(next) {
      if (next.spaceId !== scope.spaceId || next.userId !== scope.userId || next.worldId !== scope.worldId) {
        sync.stop();
        const { grid, buildModeActive } = get();
        set({ ...initialState(), grid, buildModeActive });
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
      set({ ...NOTHING_CHOSEN, buildModeActive: true, level, undoStack: [], redoStack: [], notice: null }),

    done: () => set({ ...NOTHING_CHOSEN, buildModeActive: false, undoStack: [], redoStack: [], notice: null }),

    cancel() {
      let undone = false;
      while (step('undoStack', 'redoStack')) undone = true;
      if (undone) audioEngine.play('build.remove', { gain: 0.85 });
      get().done();
    },

    selectCatalogItem: (id) =>
      set((state) => {
        const item = findCatalogItem(id);
        return {
          selectedCatalogItemId: item?.id ?? null,
          selectedVariant: item
            ? item.id === state.selectedCatalogItemId ? state.selectedVariant : item.variants[0].id
            : null,
          selectedPlacementId: null, notice: null,
          ...(item && item.id === state.selectedCatalogItemId ? {} : { ...EMPTY_HAND, rotation: 0 }),
        };
      }),

    setVariant(variant) {
      const placement = selected();
      if (get().selectedCatalogItemId) set({ selectedVariant: variant });
      else if (placement && placement.variant !== variant) editSelected(placement, { variant });
    },

    selectPlacement: (id) =>
      set((state) => {
        const placement = state.placements.find((row) => row.id === id);
        return {
          ...NOTHING_CHOSEN, notice: null,
          ...(placement ? { selectedPlacementId: placement.id, level: levelOf(placement) } : {}),
        };
      }),

    startMoving() {
      const placement = selected();
      if (!placement) return false;
      if (isCarrying(get().placements, placement.id)) return refuse(REFUSALS.carrying);
      const { id, tile_x: x, tile_y: y, rotation } = placement;
      set({
        ...EMPTY_HAND, moving: true, hiddenPlacementId: id, rotation, aim: { x, y }, level: levelOf(placement), notice: null,
      });
      return true;
    },

    setLevel(level) {
      const { grid, placements } = get();
      const hand = handOf(get());
      set({ level });
      if (!grid || !hand) return;
      const { x, y } = levelCenter(grid, level);
      const middle = { x: Math.floor(x), y: Math.floor(y) };
      const aim = nearestFit(grid, placements, hand.item, hand.rotation, middle, level, hand.placementId) ?? middle;
      set({ aim, aimSource: 'key' });
    },

    aimAt(x, y, aimSource, wanted) {
      const state = get();
      const hand = handOf(state);
      if (!hand || !state.grid) return;
      const aim = { x: clamp(x, state.grid.width), y: clamp(y, state.grid.height) };
      const level = levelForTile(state.grid, centerTile(hand.item, hand.rotation, aim), wanted ?? state.level);
      const same = aim.x === state.aim?.x && aim.y === state.aim.y && level === state.level;
      if (same && aimSource === state.aimSource) return;
      set(same ? { aimSource } : { aim, aimSource, level });
    },

    nudge(dx, dy) {
      if (!handOf(get()) && !get().startMoving()) return false;
      const { aim } = get();
      if (!aim) return false;
      get().aimAt(aim.x + dx, aim.y + dy, 'key');
      return true;
    },

    setDragging: (dragging) => set((state) => (state.dragging === dragging ? state : { dragging })),

    confirm() {
      const { aim, moving } = get();
      const preview = previewOf(get());
      if (!aim || !preview) return false;
      if (!preview.ok) {
        // The reason is on the map already, next to the item.
        audioEngine.play('build.refuse');
        return false;
      }
      return moving ? get().moveSelectedTo(aim.x, aim.y) : get().placeAt(aim.x, aim.y) !== null;
    },

    stepBack() {
      const { selectedCatalogItemId, moving, selectedPlacementId } = get();
      if (moving) set({ ...EMPTY_HAND, notice: null });
      else if (selectedCatalogItemId) get().selectCatalogItem(null);
      else if (selectedPlacementId) get().selectPlacement(null);
      else return false;
      return true;
    },

    placeAt(x, y) {
      const { grid, placements, selectedCatalogItemId, selectedVariant, rotation, buildModeActive } = get();
      const item = findCatalogItem(selectedCatalogItemId);
      if (!buildModeActive || !grid || !item) return null;
      if (!sync.ready) {
        void sync.refresh();
        refuse('Your furniture is still loading. Try again in a moment.');
        return null;
      }
      const standing = standAt(grid, placements, item, x, y, rotation);
      if (!standing.ok) {
        refuse(REFUSALS[standing.reason]);
        return null;
      }
      const placement = draftPlacement(
        { id: newId(), catalog_item_id: item.id, variant: findVariant(item, selectedVariant).id, ...standing.geometry },
        {
          world_id: scope.worldId ?? LOCAL_OWNER,
          space_id: scope.spaceId ?? LOCAL_OWNER,
          placed_by: scope.userId,
          updated_at: new Date().toISOString(),
        },
      );
      change({ kind: 'furniture.insert', item: placement });
      // It stays selected, so that it can be turned or moved right away.
      get().selectPlacement(placement.id);
      audioEngine.playSpatial('build.place', centerOf(placement, item), undefined, { category: item.category });
      return placement;
    },

    moveSelectedTo(x, y) {
      const { grid, placements, moving } = get();
      const placement = selected();
      const item = findCatalogItem(placement?.catalog_item_id);
      if (!grid || !placement || !item) return false;
      if (isCarrying(placements, placement.id)) return refuse(REFUSALS.carrying);
      // It may have been turned in the hand.
      const rotation = moving ? get().rotation : placement.rotation;
      const standing = standAt(grid, placements, item, x, y, rotation, placement.id);
      if (!standing.ok) return refuse(REFUSALS[standing.reason]);
      if (x !== placement.tile_x || y !== placement.tile_y || rotation !== placement.rotation) {
        editSelected(placement, standing.geometry);
      }
      set({ ...EMPTY_HAND, notice: null });
      audioEngine.playSpatial(
        'build.place',
        centerOf({ ...placement, ...standing.geometry }, item),
        undefined,
        { category: item.category },
      );
      return true;
    },

    rotate() {
      const { grid, placements, aim } = get();
      const hand = handOf(get());
      if (hand) {
        const rotation = nextFacing(hand.rotation);
        set({ rotation, aim: aim && turnedOrigin(hand.item, aim, hand.rotation, rotation) });
        audioEngine.play('build.rotate');
        return true;
      }
      const placement = selected();
      const item = findCatalogItem(placement?.catalog_item_id);
      if (!grid || !placement || !item) return false;
      if (isCarrying(placements, placement.id)) return refuse(REFUSALS.carrying);
      const rotation = nextFacing(placement.rotation);
      const corner = { x: placement.tile_x, y: placement.tile_y };
      // Next to a wall a long item may only fit if it turns around its middle.
      for (const { x, y } of [corner, turnedOrigin(item, corner, placement.rotation, rotation)]) {
        const standing = standAt(grid, placements, item, x, y, rotation, placement.id);
        if (!standing.ok || standing.geometry.level_id !== levelOf(placement)) continue;
        editSelected(placement, standing.geometry);
        set({ notice: null });
        audioEngine.playSpatial(
          'build.rotate',
          centerOf({ ...placement, ...standing.geometry }, item),
        );
        return true;
      }
      return refuse('There’s no room to turn it here.');
    },

    removeSelected() {
      const placement = selected();
      if (!placement) return false;
      if (isCarrying(get().placements, placement.id)) return refuse(REFUSALS.carrying);
      const item = findCatalogItem(placement.catalog_item_id);
      change({ kind: 'furniture.delete', id: placement.id, baseRevision: placement.layout_revision });
      set({ ...NOTHING_CHOSEN, notice: null });
      audioEngine.playSpatial('build.remove', centerOf(placement, item));
      return true;
    },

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
