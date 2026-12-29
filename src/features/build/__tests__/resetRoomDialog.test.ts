// @vitest-environment happy-dom
import { act, createElement, Fragment, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screenToWorld } from '@/engine/isoMath';
import { objectKey } from '@/engine/layout/ops';
import { button, click, mount } from '@/features/shared/__tests__/dom';
import type { WorldView } from '@/features/shared/worldView';
import { DEFAULT_OUTFIT, useWorldStore } from '@/store/worldStore';
import { levelOf, storedThings } from '../arrange';
import { BuildModeDrawer } from '../BuildModeDrawer';
import { BuildModeOverlay } from '../BuildModeOverlay';
import { useBuildStore } from '../buildStore';
import { stubDialogServer } from './dialogServer';
import { FakeDatabase, LIVE_SCOPE, ME, placed, SPACE, testId, WORLD } from './fakeDatabase';

const store = useBuildStore.getState;
const camera = { originX: 200, originY: -500, zoom: 1 };
const view: { current: WorldView } = {
  current: {
    screenToWorld: (screen, z = 0) => screenToWorld(screen, camera, z),
    pickTile: () => ({ x: 20, y: 24, z: 0 }), pickPet: () => null, setZoom: vi.fn(),
  },
};

function hydrateRole(role?: 'owner' | 'member') {
  useWorldStore.getState().hydrateSession({
    spaceId: SPACE,
    worldId: WORLD,
    userId: ME,
    partnerUserId: null,
    partnerNickname: null,
    spawnIndex: role === 'member' ? 1 : 0,
    localRole: role,
    worlds: [],
    localOutfit: { ...DEFAULT_OUTFIT },
    partnerOutfit: { ...DEFAULT_OUTFIT },
    wardrobes: {},
  });
}

describe('Build Mode Reset Room UI & live sync', () => {
  let database: FakeDatabase;
  let page: Awaited<ReturnType<typeof mount>>;
  let onClose: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(async () => {
    database = new FakeDatabase();
    stubDialogServer(database);
    database.furniture = [placed({ id: testId(1), tile_x: 20, tile_y: 24 })];
    database.moveObject('sofa', 24, 26);
    database.deleteObject('floor_lamp');
    useWorldStore.getState().resetStore();
    store().reset();
    await store().hydrate(LIVE_SCOPE);
    store().enter();
    onClose = vi.fn<() => void>();
    page = await mount(createElement(StrictMode, null, createElement(Fragment, null,
      createElement(BuildModeOverlay, { view }), createElement(BuildModeDrawer, { view, onClose }))));
  });
  afterEach(async () => {
    await page.unmount();
    store().reset();
    useWorldStore.getState().resetStore();
    document.body.innerHTML = '';
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const dialog = () => document.querySelector<HTMLDialogElement>('dialog[data-reset-dialog]');
  const settle = () => act(async () => { await store().refresh(); });

  it('shows Reset room ONLY to the space owner and hides it from non-owner partner and offline preview', async () => {
    // Offline preview (spaceRole: null) -> hidden.
    expect(button('Reset room')).toBeNull();

    await act(async () => { hydrateRole(); });
    expect(useWorldStore.getState().spaceRole).toBeNull();
    expect(button('Reset room')).toBeNull();

    // Non-owner partner -> hidden.
    await act(async () => { hydrateRole('member'); });
    expect(button('Reset room')).toBeNull();

    // Space owner -> visible.
    await act(async () => { hydrateRole('owner'); });
    expect(button('Reset room')).not.toBeNull();
  });

  it('opens an accessible confirmation dialog with Cancel focused, resets room, clears undo/redo, and keeps tombstones', async () => {
    await act(async () => { hydrateRole('owner'); });

    // Perform an edit so undoStack is non-empty and an object is selected.
    await act(async () => {
      store().select(objectKey('armchair'));
      store().moveSelectedTo(24, 28, 'ground');
    });
    await settle();
    expect(store().undoStack.length).toBeGreaterThan(0);
    expect(store().selectedKey).toBe(objectKey('armchair'));

    await click(button('Reset room'));
    const box = dialog()!;
    expect(box.open).toBe(true);
    expect(box.getAttribute('role')).toBe('alertdialog');
    expect(box.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(button('Cancel'));
    expect(box.textContent).toMatch(/return to their default positions/i);
    expect(box.textContent).toMatch(/move to Stored/i);
    expect(box.textContent).toMatch(/default host was deleted forever/i);
    expect(box.textContent).toMatch(/deleted forever will never come back/i);

    // Confirming reset clears undo/redo, clears selection, stores catalog furniture, restores sofa/armchair, keeps tombstone!
    const confirmBtn = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Reset room')!;
    await click(confirmBtn);
    await settle();

    expect(dialog()).toBeNull();
    expect(store().undoStack).toEqual([]);
    expect(store().redoStack).toEqual([]);
    expect(store().selectedKey).toBeNull();
    expect(store().moving).toBe(false);
    expect(store().layout.objects.every(({ state }) => state === 'default')).toBe(true);
    expect(store().layout.deletedObjectIds).toEqual(['floor_lamp']);
    expect(levelOf(store().layout, objectKey('floor_lamp'))).toBeNull();
    expect(levelOf(store().layout, objectKey('sofa'))).toBe('lounge');
    expect(storedThings(store().layout)).toEqual([`u:${testId(1)}`]);
  });

  it('disables confirmation offline and in local preview', async () => {
    await act(async () => { hydrateRole('owner'); });
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      await click(button('Reset room'));
      const box = dialog()!;
      const confirmBtn = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Reset room')!;
      expect(confirmBtn.disabled).toBe(true);
      expect(box.textContent).toMatch(/offline/i);
      await click(button('Cancel'));
      expect(dialog()).toBeNull();
    } finally {
      online.mockRestore();
    }

    // Local preview (no worldId).
    await act(async () => {
      store().reset();
      await store().hydrate({ spaceId: null, userId: null, worldId: null });
      store().enter();
      store().askToReset();
    });
    const box = dialog()!;
    const confirmBtn = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Reset room')!;
    expect(confirmBtn.disabled).toBe(true);
    expect(box.textContent).toMatch(/preview/i);
  });

  it('propagates owner reset to partner via catchUp without reload and preserves tombstones', async () => {
    await act(async () => { hydrateRole('member'); });
    // Partner has sofa selected mid-drag.
    await act(async () => {
      store().select(objectKey('sofa'));
      store().startMoving();
    });

    // Owner executes reset on server.
    database.call('reset_world_layout', { p_world_id: WORLD, p_mutation_id: testId(901) });

    // Partner receives realtime revision bump via catchUp.
    await act(async () => {
      store().catchUp(WORLD, database.revision);
      await store().refresh();
    });

    expect(store().moving).toBe(false);
    expect(store().layout.objects.every(({ state }) => state === 'default')).toBe(true);
    expect(store().layout.deletedObjectIds).toEqual(['floor_lamp']);
    expect(storedThings(store().layout)).toEqual([`u:${testId(1)}`]);
  });
});
