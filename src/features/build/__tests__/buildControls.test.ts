// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement, Fragment } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screenToWorld, worldToScreen, type CameraState, type ScreenPoint } from '@/engine/isoMath';
import { furnitureKey, objectKey } from '@/engine/layout/ops';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import type { WorldView } from '@/features/shared/worldView';
import { LONG_PRESS_MS } from '../buildGesture';
import { BuildModeDrawer } from '../BuildModeDrawer';
import { BuildModeOverlay } from '../BuildModeOverlay';
import { previewOf, useBuildStore } from '../buildStore';
import { CATALOG } from '../catalog';

const SOFA = 'lp2_linen_sofa';
const STOOL = 'lp2_rattan_stool';
const store = useBuildStore.getState;
const camera: CameraState = { originX: 200, originY: -500, zoom: 1 };
const setZoom = vi.fn();
const view: { current: WorldView } = {
  current: {
    screenToWorld: (screen, z = 0) => screenToWorld(screen, camera, z),
    // Everything that these tests point at is on the ground floor.
    pickTile(screen) {
      const { x, y } = screenToWorld(screen, camera);
      return { x: Math.floor(x), y: Math.floor(y), z: 0 };
    },
    pickPet: () => null,
    setZoom,
  },
};
/** The middle of a footprint on the screen. */
const at = (x: number, y: number) => worldToScreen({ x, y, z: 0 }, camera);

let page: Awaited<ReturnType<typeof mount>>;
let onClose: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  store().reset();
  store().enter();
  setZoom.mockClear();
  onClose = vi.fn<() => void>();
  page = await mount(createElement(Fragment, null,
    createElement(BuildModeOverlay, { view }),
    createElement(BuildModeDrawer, { view, onClose })));
});
afterEach(async () => {
  vi.useRealTimers();
  await page.unmount();
  store().reset();
  document.body.innerHTML = '';
});

const surface = () => page.container.querySelector<HTMLElement>('[data-build-surface]')!;
const ghost = () => page.container.querySelector<HTMLElement>('[data-build-ghost]');
const targetOf = (key: string) => page.container.querySelector<HTMLElement>(`[data-build-key="${key}"]`);
const placedTarget = (id: string) => targetOf(furnitureKey(id))!.querySelector('path')!;
const objectTarget = (id: string) => targetOf(objectKey(id))!.querySelector('path')!;

async function pointer(
  type: 'down' | 'move' | 'up' | 'cancel', point: ScreenPoint,
  { id = 1, kind = 'touch', target = surface() }: { id?: number; kind?: string; target?: Element } = {},
) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent(`pointer${type}`, {
      bubbles: true, cancelable: true, pointerId: id, pointerType: kind, isPrimary: id === 1, button: 0,
      clientX: point.x, clientY: point.y,
    }));
  });
}
const longPress = () => act(async () => { vi.advanceTimersByTime(LONG_PRESS_MS); });
async function key(name: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}
async function place(id: string, x: number, y: number) {
  await act(async () => {
    store().selectCatalogItem(id);
    store().placeAt(x, y);
    store().select(null);
  });
  return store().placements.at(-1)!;
}
async function hold(id: string, x: number, y: number) {
  await act(async () => { store().selectCatalogItem(id); });
  await act(async () => { store().aimAt(x, y, 'pointer', 'ground'); });
}

describe('with a finger', () => {
  it('picks up furniture with a long press, holds it above the finger, and waits for Confirm', async () => {
    const sofa = await place(SOFA, 20, 24);
    vi.useFakeTimers();
    const from = at(22, 25);
    await pointer('down', from, { target: placedTarget(sofa.id) });
    expect(ghost()).toBeNull();
    await longPress();
    expect(ghost()).not.toBeNull();
    expect(store()).toMatchObject({ moving: true, dragging: true, aim: { x: 20, y: 24 } });
    // The buttons leave the map to the drag.
    expect(document.querySelector('[data-build-card]')!.hasAttribute('data-dragging')).toBe(true);

    const finger = at(25, 29);
    await pointer('move', finger);
    const { aim } = store();
    const middle = at(aim!.x + 2, aim!.y + 1);
    // Half of the footprint is 48 pixels high. All of it has to be clear of the finger.
    expect(middle.y + 48).toBeLessThan(finger.y - 20);
    expect(Math.abs(middle.x - finger.x)).toBeLessThanOrEqual(32);

    await pointer('up', finger);
    expect(store()).toMatchObject({ moving: true, dragging: false, undoStack: { length: 1 } });
    expect(store().placements[0]).toMatchObject({ tile_x: 20, tile_y: 24 });
    for (const name of ['Cancel', 'Remove', 'Rotate', 'Confirm']) {
      const { classList } = button(name)!;
      expect(classList.contains('h-11') && classList.contains('min-w-11')).toBe(true);
    }

    await click(button('Confirm'));
    expect(store()).toMatchObject({ moving: false, aim: null, undoStack: { length: 2 } });
    expect(store().placements[0]).toMatchObject({ tile_x: aim!.x, tile_y: aim!.y });
  });

  it('puts it back with Cancel', async () => {
    const sofa = await place(SOFA, 20, 24);
    vi.useFakeTimers();
    await pointer('down', at(22, 25), { target: placedTarget(sofa.id) });
    await longPress();
    await pointer('move', at(25, 29));
    await pointer('up', at(25, 29));
    await click(button('Cancel'));
    expect(ghost()).toBeNull();
    expect(store()).toMatchObject({ moving: false, placements: [sofa] });
  });

  it('selects with a tap, also a little next to something small, and lets go on the floor', async () => {
    const stool = await place(STOOL, 20, 24);
    const middle = at(20.5, 24.5);
    await pointer('down', { x: middle.x + 14, y: middle.y - 20 });
    await pointer('up', { x: middle.x + 14, y: middle.y - 20 });
    expect(store()).toMatchObject({ selectedKey: furnitureKey(stool.id), moving: false });
    await pointer('down', at(26, 28));
    await pointer('up', at(26, 28));
    expect(store().selectedKey).toBeNull();
  });

  it('aims a new item with taps, and never saves one by itself', async () => {
    await hold(SOFA, 20, 24);
    await pointer('down', at(24, 28));
    await pointer('up', at(24, 28));
    expect(store()).toMatchObject({ aim: { x: 22, y: 27 }, placements: [], undoStack: [] });
  });

  it('cancels a drag for a second finger, and places nothing', async () => {
    const sofa = await place(SOFA, 20, 24);
    vi.useFakeTimers();
    await pointer('down', at(22, 25), { target: placedTarget(sofa.id) });
    await longPress();
    await pointer('move', at(25, 29));
    await pointer('down', at(18, 20), { id: 2 });
    expect(ghost()).toBeNull();
    await pointer('move', at(26, 30));
    await pointer('up', at(26, 30));
    await pointer('up', at(18, 20), { id: 2 });
    await longPress();
    expect(store()).toMatchObject({ moving: false, dragging: false, placements: [sofa], undoStack: { length: 1 } });
  });

  it('returns a new item to where it was held when a pinch interrupts the drag', async () => {
    await hold(SOFA, 20, 24);
    await pointer('down', at(22, 25));
    await pointer('move', at(25, 29));
    expect(store().aim).not.toEqual({ x: 20, y: 24 });
    await pointer('down', at(18, 20), { id: 2, target: byLabel('Furniture palette')! });
    await pointer('up', at(25, 29));
    expect(store()).toMatchObject({ aim: { x: 20, y: 24 }, dragging: false, placements: [] });
  });

  it('says why it cannot stay, and does not offer to confirm that', async () => {
    await hold(SOFA, 20, 10);
    expect(ghost()!.dataset.ok).toBe('false');
    expect(ghost()!.textContent).toBe('Blocked tile');
    expect(document.querySelector('[data-build-card] [role="status"]')!.textContent).toBe('Blocked tile');
    expect(button('Confirm')!.disabled).toBe(true);
    await key('Enter');
    expect(store().placements).toEqual([]);

    await act(async () => { store().aimAt(20, 24, 'pointer'); });
    expect(ghost()!.dataset.ok).toBe('true');
    expect(page.container.querySelector('canvas[data-held-canvas]')).not.toBeNull();
    expect(button('Confirm')!.disabled).toBe(false);
  });
});

describe('with the mouse', () => {
  const mouse = { kind: 'mouse', id: 9 };

  it('saves a drag as soon as it is dropped', async () => {
    const sofa = await place(SOFA, 20, 24);
    await pointer('down', at(22, 25), { ...mouse, target: placedTarget(sofa.id) });
    await pointer('move', at(23, 26), mouse);
    await pointer('move', at(24, 28), mouse);
    await pointer('up', at(24, 28), mouse);
    expect(store()).toMatchObject({ moving: false, undoStack: { length: 2 } });
    expect(store().placements[0]).toMatchObject({ tile_x: 22, tile_y: 27 });
  });

  it('keeps an item in hand that was dropped where it does not fit', async () => {
    const sofa = await place(SOFA, 20, 24);
    await pointer('down', at(22, 25), { ...mouse, target: placedTarget(sofa.id) });
    await pointer('move', at(22, 11), mouse);
    await pointer('up', at(22, 11), mouse);
    expect(store()).toMatchObject({ moving: true, placements: [sofa], undoStack: { length: 1 } });
    expect(button('Confirm')!.disabled).toBe(true);
    // It waits there, instead of following the mouse to the buttons.
    const { aim } = store();
    await pointer('move', at(26, 28), mouse);
    expect(store().aim).toEqual(aim);
  });

  it('shows a new item under the mouse, and places it with a click', async () => {
    await act(async () => { store().selectCatalogItem(SOFA); });
    await pointer('move', at(22, 25), mouse);
    expect(store()).toMatchObject({ aim: { x: 20, y: 24 }, aimSource: 'hover' });
    await pointer('down', at(22, 25), mouse);
    await pointer('up', at(22, 25), mouse);
    expect(store().placements[0]).toMatchObject({ tile_x: 20, tile_y: 24 });
  });

  it('moves the map from the floor', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    await pointer('down', at(26, 28), mouse);
    await pointer('move', { x: at(26, 28).x + 40, y: at(26, 28).y }, mouse);
    await act(async () => { vi.advanceTimersByTime(20); });
    expect(setZoom).toHaveBeenCalledTimes(1);
    const [zoom, pivot] = setZoom.mock.calls[0]! as [number, ScreenPoint];
    expect(pivot.x * (1 - zoom)).toBeCloseTo(40, 3);
  });
});

describe('an object of the original map', () => {
  const mouse = { kind: 'mouse', id: 9 };
  const SOFA_KEY = objectKey('sofa');
  const placedAt = () => store().layout.objects.find(({ object_id }) => object_id === 'sofa');

  it('is selected with a click or a tap, by its name', async () => {
    expect(targetOf(SOFA_KEY)!.getAttribute('aria-label')).toMatch(/^Select /);
    const somewhere = at(20, 24);
    await pointer('down', somewhere, { ...mouse, target: objectTarget('sofa') });
    await pointer('up', somewhere, mouse);
    expect(store().selectedKey).toBe(SOFA_KEY);
    expect(targetOf(SOFA_KEY)!.getAttribute('aria-pressed')).toBe('true');
    const names = [...document.querySelectorAll('[data-build-card] [role="toolbar"] button')].map((one) => one.textContent);
    expect(names).toEqual(['Store', 'Rotate', 'Move', 'More']);
  });

  it('is dragged with the mouse, and saved where it is dropped', async () => {
    await act(async () => { store().select(SOFA_KEY); store().moveSelectedTo(20, 24, 'ground'); store().select(null); });
    await pointer('down', at(22, 25), { ...mouse, target: objectTarget('sofa') });
    await pointer('move', at(23, 26), mouse);
    await pointer('move', at(24, 28), mouse);
    expect(ghost()!.dataset.ok).toBe('true');
    await pointer('up', at(24, 28), mouse);
    expect(store()).toMatchObject({ moving: false, undoStack: { length: 2 } });
    expect(placedAt()).toMatchObject({ state: 'placed', pos_x: 22, pos_y: 27, level_id: 'ground' });
  });

  it('is picked up with a long press', async () => {
    vi.useFakeTimers();
    await pointer('down', at(22, 25), { target: objectTarget('sofa') });
    await longPress();
    expect(store()).toMatchObject({ moving: true, dragging: true, selectedKey: SOFA_KEY });
    await pointer('up', at(22, 25));
    await click(button('Cancel'));
    expect(store()).toMatchObject({ moving: false, undoStack: [] });
  });

  it('goes to the Stored tab with the Delete key, and from there back onto the map', async () => {
    await act(async () => { store().select(SOFA_KEY); });
    await key('Delete');
    expect(targetOf(SOFA_KEY)).toBeNull();
    await click(button('Stored'));
    const entry = byLabel('Stored things')!.querySelector('button')!;
    await click(entry);
    // On the map at once, and still in storage.
    expect(ghost()).not.toBeNull();
    expect(entry.getAttribute('aria-pressed')).toBe('true');
    expect(placedAt()).toMatchObject({ state: 'stored' });
    await act(async () => { store().aimAt(20, 24, 'pointer', 'ground'); });
    await click(button('Confirm'));
    expect(placedAt()).toMatchObject({ state: 'placed', pos_x: 20, pos_y: 24 });
    expect(document.body.textContent).toContain('Nothing stored yet');
    expect(targetOf(SOFA_KEY)).not.toBeNull();
  });
});

describe('a drag to the edge of the screen', () => {
  const fakeFrames = () => vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
  const frames = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
  /** Which way the map went, from the pivots that `panBy` zooms around. */
  const shiftOf = (call: unknown[]) => {
    const [zoom, pivot] = call as [number, ScreenPoint];
    return { x: pivot.x * (1 - zoom), y: pivot.y * (1 - zoom) };
  };

  it.each(['mouse', 'touch'])('moves the map along until it is over (%s)', async (kind) => {
    const sofa = await place(SOFA, 20, 24);
    fakeFrames();
    const finger = { kind, id: 1 };
    await pointer('down', at(22, 25), { ...finger, target: placedTarget(sofa.id) });
    if (kind === 'touch') await longPress();
    const middle = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    await pointer('move', middle, finger);
    setZoom.mockClear();
    await frames(100);
    expect(setZoom).not.toHaveBeenCalled();

    await pointer('move', { x: 4, y: middle.y }, finger);
    // Held still there, it goes on.
    await frames(200);
    const { length } = setZoom.mock.calls;
    expect(length).toBeGreaterThan(5);
    for (const call of setZoom.mock.calls.slice(1)) {
      expect(shiftOf(call).x).toBeGreaterThan(1);
      expect(shiftOf(call).y).toBeCloseTo(0, 6);
    }

    await pointer('move', middle, finger);
    await frames(50);
    setZoom.mockClear();
    await frames(100);
    expect(setZoom).not.toHaveBeenCalled();

    await pointer('move', { x: 4, y: middle.y }, finger);
    await frames(50);
    await pointer(kind === 'mouse' ? 'up' : 'cancel', { x: 4, y: middle.y }, finger);
    setZoom.mockClear();
    await frames(100);
    // The camera may still follow the item, but no longer the edge.
    expect(store().dragging).toBe(false);
    expect(setZoom).not.toHaveBeenCalled();
  });
});

describe('with the keyboard', () => {
  it('does everything: choose, nudge, turn, confirm, move again, cancel and remove', async () => {
    await click(button('Linen sofa'));
    // It is on the map at once, and Enter belongs to it instead of to the palette.
    expect(previewOf(store())!.ok).toBe(true);
    expect(document.activeElement).toBe(surface());

    await act(async () => { store().aimAt(20, 24, 'pointer', 'ground'); });
    await key('ArrowRight');
    await key('ArrowRight');
    await key('ArrowLeft');
    await key('ArrowDown');
    await key('ArrowUp');
    expect((await key('ArrowDown')).defaultPrevented).toBe(true);
    expect(store().aim).toEqual({ x: 21, y: 25 });
    await key('r');
    expect(store()).toMatchObject({ rotation: 1, aim: { x: 22, y: 24 } });
    await key('R');
    await key('Enter');
    const sofa = store().placements[0]!;
    expect(sofa).toMatchObject({ tile_x: 21, tile_y: 25, rotation: 0 });

    // The selected item goes in hand with the first arrow.
    await key('ArrowDown');
    expect(store()).toMatchObject({ moving: true, aim: { x: 21, y: 26 } });
    await key('Escape');
    expect(store()).toMatchObject({ moving: false, placements: [sofa], selectedKey: furnitureKey(sofa.id) });
    await key('Delete');
    expect(store().placements).toEqual([]);

    await key('z', { ctrlKey: true });
    expect(store().placements).toHaveLength(1);
    await key('Z', { metaKey: true, shiftKey: true });
    expect(store().placements).toHaveLength(0);
    await key('z', { metaKey: true });
    await key('y', { ctrlKey: true });
    expect(store().placements).toHaveLength(0);
  });

  it('leaves one step at a time, and build mode last', async () => {
    await place(SOFA, 20, 24);
    await act(async () => { store().select(furnitureKey(store().placements[0]!.id)); });
    await key('ArrowDown');
    await key('Escape');
    await key('Escape');
    expect(store().selectedKey).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await key('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves the keys to a text field, to a focused button and to a dialog on top', async () => {
    await place(SOFA, 20, 24);
    await act(async () => { store().select(furnitureKey(store().placements[0]!.id)); });
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    for (const [name, init] of [['r'], ['ArrowDown'], ['Backspace'], ['z', { ctrlKey: true }]] as [string, object?][]) {
      expect((await key(name, init, search)).defaultPrevented).toBe(false);
    }
    expect(store()).toMatchObject({ moving: false, placements: { length: 1 }, undoStack: { length: 1 } });

    await key('ArrowDown');
    expect((await key('Enter', {}, button('Cancel')!)).defaultPrevented).toBe(false);
    expect(store().moving).toBe(true);

    const dialog = document.body.appendChild(document.createElement('dialog'));
    await key('Escape', {}, dialog);
    expect(store().moving).toBe(true);
  });
});

describe('the toolbar and the palette', () => {
  it('undo and redo are off when there is nothing to do', async () => {
    const undo = byLabel('Undo') as HTMLButtonElement;
    const redo = byLabel('Redo') as HTMLButtonElement;
    expect([undo.disabled, redo.disabled]).toEqual([true, true]);
    await place(SOFA, 20, 24);
    expect([undo.disabled, redo.disabled]).toEqual([false, true]);
    await click(undo);
    expect([undo.disabled, redo.disabled]).toEqual([true, false]);
    await click(redo);
    expect(store().placements).toHaveLength(1);
    await click(button('Done'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('takes the focus in, and gives it back to the button that opened it', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    const drawer = await mount(createElement(BuildModeDrawer, { openerRef: { current: opener }, onClose }));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Build');
    await drawer.unmount();
    expect(document.activeElement).toBe(opener);
  });

  it('switches the floor, brings it into view and shows its tiles', async () => {
    expect(page.container.querySelector('[data-tile-grid="ground"]')).not.toBeNull();
    setZoom.mockClear();
    await click(button('Loft'));
    expect(button('Loft')!.getAttribute('aria-pressed')).toBe('true');
    expect(button('Ground')!.getAttribute('aria-pressed')).toBe('false');
    expect(setZoom).toHaveBeenCalledTimes(1);
    const tiles = page.container.querySelector('[data-tile-grid="mezzanine"]')!;
    for (const kind of ['open', 'blocked', 'stairs', 'landing']) {
      expect(tiles.querySelector(`[data-tile="${kind}"]`)!.getAttribute('d')).toMatch(/^M/);
    }
  });

  it('filters and searches the catalog', async () => {
    const shown = () => [...byLabel('Furniture')!.querySelectorAll('button')].map((entry) => entry.textContent);
    expect(shown()).toHaveLength(CATALOG.length);
    await click(button('Seating'));
    expect(shown()).toEqual(CATALOG.filter(({ category }) => category === 'seating').map(({ label }) => label));
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    async function type(text: string) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, text);
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await type('LAMP');
    expect(shown()).toEqual(CATALOG.filter(({ label }) => /lamp/i.test(label)).map(({ label }) => label));
    await type('zzz');
    expect(shown()).toEqual([]);
    expect(document.body.textContent).toContain('Nothing by that name.');
  });

  it('has an empty Stored tab, and no way to delete furniture for good, which is in the catalog again', async () => {
    await place(SOFA, 20, 24);
    await act(async () => { store().select(furnitureKey(store().placements[0]!.id)); });
    expect(document.body.textContent).not.toMatch(/delete|forever/i);
    await click(button('Stored'));
    expect(button('Stored')!.getAttribute('aria-selected')).toBe('true');
    expect(document.body.textContent).toContain('Nothing stored yet');
    expect(byLabel('Furniture')).toBeNull();
    expect(document.body.textContent).not.toMatch(/delete|forever/i);
  });

  it('hides Store and Delete on non-deletable routes while exposing Raise/Lower lounge tools', async () => {
    await act(async () => { store().select(objectKey('main_staircase')); });
    expect(button('Move')).not.toBeNull();
    expect(button('Rotate')).not.toBeNull();
    expect(button('Store')).toBeNull();
    expect(button('More')).toBeNull();

    await act(async () => { store().select(objectKey('lounge_steps')); });
    expect(button('Move')).not.toBeNull();
    expect(button('Store')).toBeNull();
    expect(button('More')).toBeNull();

    await act(async () => { store().select(objectKey('column_0')); });
    expect(button('Store')).not.toBeNull();
    expect(button('More')).not.toBeNull();

    await click(button('Floors'));
    await click(button('Raise lounge'));
    expect(page.container.querySelector('[data-platform-overlay="platform-raise"]')).not.toBeNull();
    await click(button('Lower lounge'));
    expect(page.container.querySelector('[data-platform-overlay="platform-lower"]')).not.toBeNull();
  });
});

it('keeps the player still in build mode', () => {
  const stage = readFileSync(path.resolve('src/components/WorldStage.tsx'), 'utf8');
  expect(stage).toContain('if (!aside && renderer.roomReady && !kiss.isMovementLocked() && !useBuildStore.getState().buildModeActive) {');
});
