// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screenToWorld, type CameraState } from '@/engine/isoMath';
import { furnitureKey } from '@/engine/layout/ops';
import { NO_EDITS } from '@/engine/layout/resolve';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import type { WorldView } from '@/features/shared/worldView';
import { floorTile } from '../buildGrid';
import { BuildModeDrawer } from '../BuildModeDrawer';
import { BuildModeOverlay } from '../BuildModeOverlay';
import { stuckIn, useBuildStore } from '../buildStore';
import type { LayoutPlacement } from '../layoutContracts';
import { layoutRoom, levelElevation } from '../layoutWorld';
import { stubDialogServer } from './dialogServer';
import { FakeDatabase, LIVE_SCOPE, placed, testId } from './fakeDatabase';

const SOFA = 'lp2_linen_sofa';
const STOOL = 'lp2_rattan_stool';
const TREE = 'lp2_olive_tree';
const store = useBuildStore.getState;
const camera: CameraState = { originX: 200, originY: -500, zoom: 1 };
const setZoom = vi.fn();
const view: { current: WorldView } = {
  current: {
    screenToWorld: (screen, z = 0) => screenToWorld(screen, camera, z),
    pickTile(screen) {
      const { x, y } = screenToWorld(screen, camera);
      return { x: Math.floor(x), y: Math.floor(y), z: 0 };
    },
    pickPet: () => null,
    setZoom,
  },
};

let database: FakeDatabase;
let page: Awaited<ReturnType<typeof mount>> | null = null;

async function openWith(furniture: LayoutPlacement[], level = 'ground') {
  database.furniture = furniture;
  store().reset();
  store().enter(level);
  await act(async () => { await store().hydrate(LIVE_SCOPE); });
  setZoom.mockClear();
  page = await mount(createElement(Fragment, null,
    createElement(BuildModeOverlay, { view }),
    createElement(BuildModeDrawer, { view, onClose: vi.fn() })));
}

beforeEach(() => {
  database = new FakeDatabase();
  stubDialogServer(database);
  setZoom.mockClear();
});

afterEach(async () => {
  await page?.unmount();
  page = null;
  store().reset();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('stuck furniture UI (LIT-169)', () => {
  it('shows no strip, no badge, no outline and no extra button when nothing is stuck', async () => {
    await openWith([placed({ id: testId(1), catalog_item_id: SOFA, tile_x: 20, tile_y: 24, level_id: 'ground' })]);
    expect(document.querySelector('[data-stuck-strip]')).toBeNull();
    expect(page!.container.querySelector('[data-stuck-badge]')).toBeNull();
    expect(page!.container.querySelector('[data-rescue-outline]')).toBeNull();

    await act(async () => { store().select(furnitureKey(testId(1))); });
    expect(document.querySelector('[data-rescue-action]')).toBeNull();
    expect(document.querySelector('[data-rescue-none]')).toBeNull();
    expect(byLabel('Select Linen sofa')).not.toBeNull();
  });

  it('guides the player through Show, Move, Next and Done while sending nothing unasked and keeping focus on the button', async () => {
    const first = placed({ id: testId(1), catalog_item_id: SOFA, tile_x: 20, tile_y: 0, level_id: 'ground' });
    const second = placed({ id: testId(2), catalog_item_id: TREE, tile_x: 12, tile_y: 13, level_id: 'ground' });
    const loftStuck = placed({ id: testId(3), catalog_item_id: STOOL, tile_x: 0, tile_y: 0, elevation: 4.9, level_id: 'mezzanine' });
    await openWith([first, second, loftStuck], 'ground');

    // Opening build mode sends nothing.
    expect(database.commits).toEqual([]);

    // Strip shows count and Show button while nothing is selected.
    const strip = document.querySelector('[data-stuck-strip]')!;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain('3 things are stuck');
    expect(document.querySelector('[data-build-card]')).toBeNull();

    // Map badges are hidden from screen readers, ignore taps, use lp-unzoom, and dim on the loft while on ground.
    const badges = [...page!.container.querySelectorAll<HTMLElement>('[data-stuck-badge]')];
    expect(badges).toHaveLength(3);
    for (const badge of badges) {
      expect(badge.getAttribute('aria-hidden')).toBe('true');
      expect(badge.classList.contains('pointer-events-none')).toBe(true);
      expect(badge.querySelector('.lp-unzoom')).not.toBeNull();
    }
    const loftBadge = page!.container.querySelector<HTMLElement>(`[data-stuck-badge="${furnitureKey(loftStuck.id)}"]`)!;
    expect(loftBadge.hasAttribute('data-dimmed')).toBe(true);
    const groundBadge = page!.container.querySelector<HTMLElement>(`[data-stuck-badge="${furnitureKey(first.id)}"]`)!;
    expect(groundBadge.hasAttribute('data-dimmed')).toBe(false);

    // Hit area labels name the stuck reason.
    expect(byLabel('Select Linen sofa, stuck: Blocked tile')).not.toBeNull();
    expect(byLabel('Select Olive tree, stuck: Too tall for this spot')).not.toBeNull();

    // Clicking Show selects the first stuck item, frames the camera, and STILL sends nothing.
    await click(button('Show'));
    expect(database.commits).toEqual([]);
    expect(store().selectedKey).toBe(furnitureKey(first.id));
    expect(setZoom).toHaveBeenCalled();
    expect(document.querySelector('[data-stuck-strip]')).toBeNull();

    // Dashed destination outline appears on the map.
    expect(page!.container.querySelector('[data-rescue-outline]')).not.toBeNull();

    // Action card shows the stuck reason and the >=44px rescue button.
    const status = document.querySelector('[data-build-card] [role="status"]')!;
    expect(status.textContent).toContain('Stuck: Blocked tile');
    const rescueBtn = document.querySelector<HTMLButtonElement>('[data-rescue-action="move"]')!;
    expect(rescueBtn).not.toBeNull();
    expect(rescueBtn.classList.contains('min-h-11')).toBe(true);
    expect(rescueBtn.textContent).toBe('Move to nearest free spot');

    // Focus the rescue button and click it: item moves, stays selected, focus stays on the button,
    // and the button becomes "Next stuck item (2)".
    rescueBtn.focus();
    setZoom.mockClear();
    await click(rescueBtn);
    await act(async () => { await store().refresh(); });

    expect(database.commits).toHaveLength(1);
    expect(store().selectedKey).toBe(furnitureKey(first.id));
    expect(setZoom).toHaveBeenCalled();
    expect(document.activeElement).toBe(rescueBtn);
    expect(rescueBtn.dataset.rescueAction).toBe('next');
    expect(rescueBtn.textContent).toBe('Next stuck item (2)');

    // Click Next stuck item (2): moves selection to the second stuck item and keeps focus on the button.
    await click(rescueBtn);
    expect(store().selectedKey).toBe(furnitureKey(second.id));
    expect(document.activeElement).toBe(rescueBtn);
    expect(rescueBtn.dataset.rescueAction).toBe('move');

    // Rescue second, step to third (on loft -> switches floor, un-dims loft badge), rescue third -> done.
    await click(rescueBtn);
    await act(async () => { await store().refresh(); });
    expect(rescueBtn.textContent).toBe('Next stuck item (1)');

    await click(rescueBtn);
    expect(store().selectedKey).toBe(furnitureKey(loftStuck.id));
    expect(store().level).toBe('mezzanine');
    expect(page!.container.querySelector<HTMLElement>(`[data-stuck-badge="${furnitureKey(loftStuck.id)}"]`)!.hasAttribute('data-dimmed')).toBe(false);

    await click(rescueBtn);
    await act(async () => { await store().refresh(); });
    expect(stuckIn(store())).toEqual([]);
    expect(document.querySelector('[data-rescue-action]')).toBeNull();
    expect(page!.container.querySelector('[data-stuck-badge]')).toBeNull();
    expect(document.querySelector('[data-stuck-strip]')).toBeNull();
  });

  it('hides the strip along with the badges while floors are painted', async () => {
    await openWith([placed({ id: testId(1), catalog_item_id: SOFA, tile_x: 20, tile_y: 0, level_id: 'ground' })]);
    expect(document.querySelector('[data-stuck-strip]')).not.toBeNull();

    await act(async () => { store().setBrush('pan'); });
    expect(document.querySelector('[data-stuck-strip]')).toBeNull();
    expect(page!.container.querySelector('[data-stuck-badge]')).toBeNull();

    await act(async () => { store().setBrush('arrange'); });
    expect(document.querySelector('[data-stuck-strip]')).not.toBeNull();
    expect(database.commits).toEqual([]);
  });

  it('names the target floor on the rescue button when a rescue changes floors', async () => {
    // On the terrace entrance steps (22, 34), the nearest valid spot is on Ground.
    const stool = placed({
      id: testId(1), catalog_item_id: STOOL, tile_x: 22, tile_y: 34,
      elevation: levelElevation('terrace'), level_id: 'terrace',
    });
    await openWith([stool], 'terrace');
    await click(button('Show'));
    const rescueBtn = document.querySelector<HTMLButtonElement>('[data-rescue-action="move"]')!;
    expect(rescueBtn.textContent).toBe('Move to free spot on Ground');
  });

  it('announces "no free spot" while keeping Remove, Store and Move available when the room is full', async () => {
    const { grid } = layoutRoom(NO_EDITS);
    const stuckSofa = placed({ id: testId(1), catalog_item_id: SOFA, tile_x: 20, tile_y: 0, level_id: 'ground' });
    const fillers: LayoutPlacement[] = [];
    let next = 100;
    for (const level of ['terrace', 'ground', 'lounge', 'mezzanine']) {
      const elevation = levelElevation(level);
      for (let y = 0; y < grid.height; y++) {
        for (let x = 0; x < grid.width; x++) {
          if (floorTile(grid, { x, y }, level)?.walkable) {
            fillers.push(placed({
              id: testId(next++), catalog_item_id: STOOL, tile_x: x, tile_y: y, elevation, level_id: level,
            }));
          }
        }
      }
    }
    await openWith([stuckSofa, ...fillers], 'ground');
    await click(button('Show'));
    expect(document.querySelector('[data-rescue-action]')).toBeNull();
    expect(page!.container.querySelector('[data-rescue-outline]')).toBeNull();
    const none = document.querySelector('[data-rescue-none]')!;
    expect(none).not.toBeNull();
    expect(none.getAttribute('role')).toBe('status');
    expect(none.textContent).toBe('No free spot for this. Make room, or store it.');
    expect(button('Remove')).not.toBeNull();
    expect(button('Store')).not.toBeNull();
    expect(button('Move')).not.toBeNull();
  });
});
