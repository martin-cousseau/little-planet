import { create } from 'zustand';
import {
  invertOps, opKey, rebaseOps, revisionOf, withBaseRevision, type FurniturePatch,
} from '@/engine/layout/ops';
import type { WalkGrid } from '@/engine/pathfinding';
import { audioEngine } from '@/lib/audio';
import { liveScope, type FeatureScope } from '@/lib/supabase/features';
import { LOCAL_OWNER, newId } from '../shared/sync';
import { findCatalogItem, findVariant, type CatalogItem, type Rotation } from './catalog';
import { draftPlacement, planLayoutOps, REFUSALS, standAt, visibleFurniture, withGeometry } from './layoutCommit';
import { toRequestOps, type LayoutPlacement } from './layoutContracts';
import { LayoutSync, subjectOf, type FurnitureOp } from './layoutSync';
import { isCarrying, rotatedSize } from './placement';

interface UndoStep {
  /** The edit that it takes back. */
  mutationId: string;
  ops: readonly FurnitureOp[];
}

const NO_SCOPE: FeatureScope = { spaceId: null, userId: null, worldId: null };

interface BuildState {
  buildModeActive: boolean;
  /** Where the avatar can walk. Furniture only goes on tiles that are open here. */
  grid: WalkGrid | null;
  /** The item that the next tap places. */
  selectedCatalogItemId: string | null;
  selectedVariant: string | null;
  selectedPlacementId: string | null;
  /** The next tap moves the selected item. */
  moving: boolean;
  /** Placement ID temporarily hidden from the canvas while its move ghost is aimed. */
  hiddenPlacementId: string | null;
  /** Of the item about to be placed. */
  rotation: Rotation;
  placements: LayoutPlacement[];
  /** Every change since build mode was opened, oldest first. */
  undoStack: UndoStep[];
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
  enter: () => void;
  /** Keeps every change. */
  done: () => void;
  /** Takes back every change since `enter`, and leaves build mode. */
  cancel: () => void;
  selectCatalogItem: (id: string | null) => void;
  /** Recolors the selected item, or the one about to be placed. */
  setVariant: (variant: string) => void;
  selectPlacement: (id: string | null) => void;
  startMoving: () => void;
  setHiddenPlacementId: (id: string | null) => void;
  /** Stops placing or moving, then lets go of the selection. False if there was nothing to stop. */
  stepBack: () => boolean;
  /** x and y are the back corner of the footprint. */
  placeAt: (x: number, y: number) => LayoutPlacement | null;
  moveSelectedTo: (x: number, y: number) => boolean;
  rotate: () => boolean;
  removeSelected: () => boolean;
  undo: () => boolean;
  setNotice: (notice: string | null) => void;
  reset: () => void;
}

export type BuildStore = BuildState & BuildActions;

function initialState(): BuildState {
  return {
    buildModeActive: false,
    grid: null,
    selectedCatalogItemId: null,
    selectedVariant: null,
    selectedPlacementId: null,
    moving: false,
    hiddenPlacementId: null,
    rotation: 0,
    placements: [],
    undoStack: [],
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
        const placements = visibleFurniture(layout.furniture);
        set((state) => ({
          placements,
          ...(placements.some((row) => row.id === state.selectedPlacementId)
            ? {}
            : { selectedPlacementId: null, moving: false, hiddenPlacementId: null }),
        }));
      },
      onForeignChange: (keys) => set((state) => ({
        undoStack: state.undoStack.filter(({ ops }) => !ops.some((op) => keys.has(opKey(op)))),
      })),
      onDrop: (mutationIds) => set((state) => ({
        undoStack: state.undoStack.filter(({ mutationId }) => !mutationIds.has(mutationId)),
      })),
      onProblem: (notice) => set({ notice }),
    });
  }

  /** Makes a change, and notes how to take it back. */
  function change(op: FurnitureOp) {
    const ops = invertOps(sync.layout, [op]);
    const mutationId = sync.commit([op]);
    set((state) => ({ undoStack: [...state.undoStack, { mutationId, ops }] }));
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
  function currentOps({ ops }: UndoStep): { ops: FurnitureOp[]; problem?: string } {
    const { layout } = sync;
    const { grid } = get();
    const current = withBaseRevision(ops, (key) => revisionOf(layout, key));
    const rebased = rebaseOps(layout, current);
    if (!grid || rebased.conflicts.length > 0) return { ops: [] };
    const plan = planLayoutOps(grid, layout.furniture, toRequestOps(rebased.ops));
    return plan.ok ? { ops: withGeometry(rebased.ops, plan.geometry) } : { ops: [], problem: REFUSALS[plan.reason] };
  }

  function popUndo(): { x: number; y: number; z: number } | null {
    set({ notice: null });
    for (;;) {
      const step = get().undoStack.at(-1);
      if (!step) return null;
      set((state) => ({ undoStack: state.undoStack.slice(0, -1), moving: false, hiddenPlacementId: null }));
      const { ops, problem } = currentOps(step);
      const [first] = ops;
      // Skips a step that no longer applies.
      if (!first) {
        if (problem) set({ notice: `One step couldn’t be undone. ${problem}` });
        continue;
      }
      const target = subjectOf(first, sync.layout);
      sync.commit(ops);
      return target ? centerOf(target, findCatalogItem(target.catalog_item_id)) : null;
    }
  }

  /** Edits the selected item. */
  function editSelected(placement: LayoutPlacement, patch: FurniturePatch) {
    change({ kind: 'furniture.update', id: placement.id, baseRevision: placement.layout_revision, patch });
  }

  return {
    ...initialState(),

    setGrid: (grid) => set({ grid }),

    async hydrate(next) {
      if (next.spaceId !== scope.spaceId || next.userId !== scope.userId || next.worldId !== scope.worldId) {
        sync.stop();
        const { grid, buildModeActive } = get();
        set({ ...initialState(), grid, buildModeActive });
        scope = next;
        sync = startSync();
      }
      await get().refresh();
    },

    refresh: () => sync.refresh(),

    catchUp(worldId, revision) {
      if (worldId === scope.worldId) void sync.catchUp(revision);
    },

    enter: () => set({ buildModeActive: true, undoStack: [], notice: null }),

    done: () =>
      set({
        buildModeActive: false, selectedCatalogItemId: null, selectedVariant: null,
        selectedPlacementId: null, moving: false, hiddenPlacementId: null, rotation: 0, undoStack: [], notice: null,
      }),

    cancel() {
      let undone = false;
      while (popUndo()) undone = true;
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
          selectedPlacementId: null, moving: false, hiddenPlacementId: null, notice: null,
          rotation: item?.id === state.selectedCatalogItemId ? state.rotation : 0,
        };
      }),

    setVariant(variant) {
      const placement = selected();
      if (get().selectedCatalogItemId) set({ selectedVariant: variant });
      else if (placement && placement.variant !== variant) editSelected(placement, { variant });
    },

    selectPlacement: (id) =>
      set((state) => ({
        selectedPlacementId: state.placements.some((row) => row.id === id) ? id : null,
        selectedCatalogItemId: null, selectedVariant: null, moving: false, hiddenPlacementId: null, notice: null,
      })),

    startMoving() {
      const placement = selected();
      if (!placement) return;
      if (isCarrying(get().placements, placement.id)) set({ notice: REFUSALS.carrying });
      else set({ moving: true, notice: null });
    },

    setHiddenPlacementId: (id) =>
      set((state) => (state.hiddenPlacementId === id ? state : { hiddenPlacementId: id })),

    stepBack() {
      const { selectedCatalogItemId, moving, selectedPlacementId } = get();
      if (moving) set({ moving: false, hiddenPlacementId: null, notice: null });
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
      const { grid, placements } = get();
      const placement = selected();
      const item = findCatalogItem(placement?.catalog_item_id);
      if (!grid || !placement || !item) return false;
      if (isCarrying(placements, placement.id)) return refuse(REFUSALS.carrying);
      const standing = standAt(grid, placements, item, x, y, placement.rotation, placement.id);
      if (!standing.ok) return refuse(REFUSALS[standing.reason]);
      if (x !== placement.tile_x || y !== placement.tile_y) editSelected(placement, standing.geometry);
      set({ moving: false, hiddenPlacementId: null, notice: null });
      audioEngine.playSpatial(
        'build.place',
        centerOf({ ...placement, ...standing.geometry }, item),
        undefined,
        { category: item.category },
      );
      return true;
    },

    rotate() {
      const { grid, placements, selectedCatalogItemId, rotation } = get();
      if (selectedCatalogItemId) {
        set({ rotation: ((rotation + 1) % 4) as Rotation });
        audioEngine.play('build.rotate');
        return true;
      }
      const placement = selected();
      const item = findCatalogItem(placement?.catalog_item_id);
      if (!grid || !placement || !item) return false;
      if (isCarrying(placements, placement.id)) return refuse(REFUSALS.carrying);
      // Next to a wall a long item may only fit the other way round.
      for (let turn = 1; turn < 4; turn++) {
        const next = ((placement.rotation + turn) % 4) as Rotation;
        const standing = standAt(
          grid, placements, item, placement.tile_x, placement.tile_y, next, placement.id);
        if (!standing.ok) continue;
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
      set({ selectedPlacementId: null, moving: false, hiddenPlacementId: null, notice: null });
      audioEngine.playSpatial('build.remove', centerOf(placement, item));
      return true;
    },

    undo() {
      const pos = popUndo();
      if (!pos) return false;
      audioEngine.playSpatial('build.remove', pos, undefined, { gain: 0.85 });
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
