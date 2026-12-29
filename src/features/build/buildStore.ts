import { create } from 'zustand';
import type { WalkGrid } from '@/engine/pathfinding';
import { audioEngine } from '@/lib/audio';
import type { WorldPlacement } from '@/lib/supabase/client';
import { placementsApi, type FeatureScope } from '@/lib/supabase/features';
import { createSyncQueue, LOCAL_OWNER, newId, patchRow, revertRow, syncMessage } from '../shared/sync';
import { findCatalogItem, findVariant, type CatalogItem, type Rotation } from './catalog';
import { checkPlacement, isCarrying, PLACEMENT_REASONS, rotatedSize, settlePlacements } from './placement';

type Edit = Partial<
  Pick<WorldPlacement, 'tile_x' | 'tile_y' | 'elevation' | 'rotation' | 'variant'>
>;

type UndoStep =
  | { kind: 'place'; id: string }
  | { kind: 'edit'; id: string; before: Edit }
  | { kind: 'remove'; placement: WorldPlacement };

const NO_SCOPE: FeatureScope = { spaceId: null, userId: null, worldId: null };
const CARRYING = 'Something is standing on this. Move that first.';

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
  placements: WorldPlacement[];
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
  placeAt: (x: number, y: number) => WorldPlacement | null;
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
  let queue = createSyncQueue();
  /** Goes up when the player changes. Answers to an earlier player are dropped. */
  let session = 0;
  /** Goes up with every local change, so that a slow list never overwrites one. */
  let revision = 0;

  function send(request: () => Promise<unknown>, rollback: () => void) {
    const mine = session;
    void queue.run(request).catch((error) => {
      if (mine !== session) return;
      rollback();
      set({ notice: syncMessage(error, 'That change wasn’t saved.') });
    });
  }

  function insert(placement: WorldPlacement) {
    revision++;
    set((state) => ({ placements: [...state.placements, placement] }));
    const target = scope;
    send(
      () => placementsApi.insert(target, placement),
      () => set((state) => ({
        placements: state.placements.filter((row) => row.id !== placement.id),
        selectedPlacementId: state.selectedPlacementId === placement.id ? null : state.selectedPlacementId,
      })),
    );
  }

  function edit(before: WorldPlacement, patch: Edit) {
    revision++;
    set((state) => ({ placements: patchRow(state.placements, before.id, patch) }));
    const target = scope;
    send(
      () => placementsApi.update(target, before.id, patch),
      () => set((state) => ({ placements: revertRow(state.placements, before.id, patch, before) })),
    );
  }

  function remove(placement: WorldPlacement) {
    revision++;
    set((state) => ({ placements: state.placements.filter((row) => row.id !== placement.id) }));
    const target = scope;
    send(
      () => placementsApi.remove(target, placement.id),
      () => set((state) => ({ placements: [...state.placements, placement] })),
    );
  }

  const selected = () => get().placements.find((row) => row.id === get().selectedPlacementId);
  const remember = (step: UndoStep) => set((state) => ({ undoStack: [...state.undoStack, step] }));
  function centerOf(
    placement: Pick<WorldPlacement, 'tile_x' | 'tile_y' | 'elevation' | 'rotation'>,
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

  function popUndo(): { x: number; y: number; z: number } | null {
    for (;;) {
      const step = get().undoStack.at(-1);
      if (!step) return null;
      set((state) => ({ undoStack: state.undoStack.slice(0, -1), moving: false, hiddenPlacementId: null, notice: null }));
      const id = step.kind === 'remove' ? step.placement.id : step.id;
      const current = get().placements.find((row) => row.id === id);
      // Skips a step that no longer applies, because it was never saved or
      // because the partner has removed the item since.
      let target: WorldPlacement;
      if (step.kind === 'remove') {
        if (current) continue;
        insert(step.placement);
        target = step.placement;
      } else {
        if (!current) continue;
        target = current;
        if (step.kind === 'place') remove(current);
        else edit(current, step.before);
      }
      if (!get().placements.some((row) => row.id === get().selectedPlacementId)) {
        set({ selectedPlacementId: null });
      }
      return centerOf(target, findCatalogItem(target.catalog_item_id));
    }
  }

  /** Edits the selected item and notes how to take it back. */
  function editSelected(placement: WorldPlacement, patch: Edit) {
    const before = Object.fromEntries(
      (Object.keys(patch) as (keyof Edit)[]).map((key) => [key, placement[key]]),
    ) as Edit;
    edit(placement, patch);
    remember({ kind: 'edit', id: placement.id, before });
  }

  return {
    ...initialState(),

    setGrid: (grid) =>
      set((state) => ({ grid, placements: settlePlacements(grid, state.placements) })),

    async hydrate(next) {
      if (next.spaceId !== scope.spaceId || next.userId !== scope.userId || next.worldId !== scope.worldId) {
        session++;
        queue = createSyncQueue();
        const { grid, buildModeActive } = get();
        set({ ...initialState(), grid, buildModeActive });
      }
      scope = next;
      await get().refresh();
    },

    async refresh() {
      if (!scope.spaceId || !scope.userId || !scope.worldId) return;
      const mine = session;
      await queue.idle();
      const before = revision;
      try {
        const rows = await placementsApi.list(scope);
        if (mine !== session || before !== revision) return;
        // The first migration seeded props for the old atrium. They have no art
        // here and their tiles mean other places, so they are left alone.
        const known = rows.filter((row) => findCatalogItem(row.catalog_item_id));
        const { grid } = get();
        const placements = grid ? settlePlacements(grid, known) : known;
        set((state) => ({
          placements,
          ...(placements.some((row) => row.id === state.selectedPlacementId)
            ? {}
            : { selectedPlacementId: null, moving: false, hiddenPlacementId: null }),
        }));
      } catch (error) {
        if (mine === session) set({ notice: syncMessage(error, 'Your furniture couldn’t be loaded.') });
      }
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
      if (isCarrying(get().placements, placement.id)) set({ notice: CARRYING });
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
      const check = checkPlacement(grid, placements, item, x, y, rotation);
      if (!check.ok) {
        refuse(PLACEMENT_REASONS[check.reason]);
        return null;
      }
      const placement: WorldPlacement = {
        id: newId(),
        world_id: scope.worldId ?? LOCAL_OWNER,
        space_id: scope.spaceId ?? LOCAL_OWNER,
        catalog_item_id: item.id,
        tile_x: x,
        tile_y: y,
        elevation: check.elevation,
        rotation,
        variant: findVariant(item, selectedVariant).id,
        station_module: null,
        portal_target_world_id: null,
        portal_target_x: null,
        portal_target_y: null,
        placed_by: scope.userId,
        updated_at: new Date().toISOString(),
      };
      insert(placement);
      remember({ kind: 'place', id: placement.id });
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
      if (isCarrying(placements, placement.id)) return refuse(CARRYING);
      const check = checkPlacement(grid, placements, item, x, y, placement.rotation, placement.id);
      if (!check.ok) return refuse(PLACEMENT_REASONS[check.reason]);
      if (x !== placement.tile_x || y !== placement.tile_y) {
        editSelected(placement, { tile_x: x, tile_y: y, elevation: check.elevation });
      }
      set({ moving: false, hiddenPlacementId: null, notice: null });
      audioEngine.playSpatial(
        'build.place',
        centerOf({ ...placement, tile_x: x, tile_y: y, elevation: check.elevation }, item),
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
      if (isCarrying(placements, placement.id)) return refuse(CARRYING);
      // Next to a wall a long item may only fit the other way round.
      for (let turn = 1; turn < 4; turn++) {
        const next = ((placement.rotation + turn) % 4) as Rotation;
        const check = checkPlacement(
          grid, placements, item, placement.tile_x, placement.tile_y, next, placement.id);
        if (!check.ok) continue;
        editSelected(placement, { rotation: next, elevation: check.elevation });
        set({ notice: null });
        audioEngine.playSpatial(
          'build.rotate',
          centerOf({ ...placement, rotation: next, elevation: check.elevation }, item),
        );
        return true;
      }
      return refuse('There’s no room to turn it here.');
    },

    removeSelected() {
      const placement = selected();
      if (!placement) return false;
      if (isCarrying(get().placements, placement.id)) return refuse(CARRYING);
      const item = findCatalogItem(placement.catalog_item_id);
      remove(placement);
      remember({ kind: 'remove', placement });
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
      session++;
      scope = NO_SCOPE;
      queue = createSyncQueue();
      set(initialState());
    },
  };
});
