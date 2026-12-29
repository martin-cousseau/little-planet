// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATRIUM_HUB_ID, createAtriumWorld } from '@/engine/atriumWorld';
import { isReachable } from '@/engine/layout/reachability';
import { PetSimulationController } from '@/engine/petSimController';
import { IsoRenderer } from '@/engine/renderer';
import { loadSunlitHub } from '@/engine/sunlitHubLevel';
import type { WorldSceneState } from '@/engine/types';
import { useBuildStore } from '@/features/build/buildStore';
import { useLifeStore } from '@/features/life/lifeStore';
import { button, click, mockFrames, mount } from '@/features/shared/__tests__/dom';
import { mockProxy } from '@/features/shared/__tests__/server';
import { DEFAULT_OUTFIT, useWorldStore } from '@/store/worldStore';
import { LittlePlanetWorld } from '../LittlePlanetWorld';
import { WorldStage } from '../WorldStage';

/** Images load when the test says so. */
let online: boolean;
let requests: string[];
let frame: (ms: number) => Promise<void>;
let view: Awaited<ReturnType<typeof mount>>;

class FakeImage {
  width = 64;
  height = 64;
  onload?: () => void;
  onerror?: () => void;
  decode = async () => {};
  set src(url: string) {
    requests.push(url);
    const works = online;
    queueMicrotask(() => (works ? this.onload : this.onerror)?.());
  }
}

/** Takes any call and draws nothing. */
function blankContext() {
  const gradient = { addColorStop() {} };
  const answers: Record<string, unknown> = {
    createRadialGradient: () => gradient, createLinearGradient: () => gradient, measureText: () => ({ width: 0 }),
    getImageData: (_x: number, _y: number, width: number, height: number) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
  };
  return new Proxy(answers, {
    has: () => true,
    get: (target, key: string) => target[key] ??= () => undefined,
  });
}

const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const text = (role: string) => view.container.querySelector(`.z-\\[2\\] [role="${role}"]`)?.textContent;
const position = () => {
  const { x, y } = useWorldStore.getState().localPlayer;
  return { x, y };
};
async function holdArrow(frames: number) {
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown' })); });
  for (let i = 0; i < frames; i++) await frame(50);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowDown' })); });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  online = false;
  requests = [];
  frame = mockFrames();
  mockProxy(() => { throw { status: 503, code: 'SUPABASE_NOT_CONFIGURED' }; });
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('OffscreenCanvas', undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(blankContext as never);
  useWorldStore.getState().resetStore();
  view = await mount(createElement(LittlePlanetWorld));
  await settle(200);
  await frame(16);
});

afterEach(async () => {
  await view.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Opening the room', () => {
  it('lets nobody walk until the room can be seen, and opens it when the connection is back', async () => {
    const start = position();
    expect(text('status')).toBe('Opening Little Planet…');
    await holdArrow(5);
    expect(position()).toEqual(start);

    await settle(3000);
    await frame(16);
    expect(text('alert')).toContain('couldn’t load the room');
    await holdArrow(5);
    expect(position()).toEqual(start);

    online = true;
    requests.length = 0;
    await click(button('Try again'));
    await frame(16);
    // The renderer may ask again for clothes at any time, but not for a part of the room.
    const parts = requests.filter(url => url.startsWith('/assets/hubs/')).sort();
    expect(parts).toEqual([...loadSunlitHub().layout.requiredUrls].sort());
    expect(view.container.querySelector('.z-\\[2\\]')).toBeNull();
    await holdArrow(5);
    expect(position()).not.toEqual(start);
  });
});

describe('A shared room', () => {
  const [SPACE, WORLD, ME] = [1, 2, 3].map(n => `10000000-0000-4000-8000-00000000000${n}`) as [string, string, string];
  const shownAt = (id: string) => scenes.at(-1)!.modularLayout!.objects.find(object => object.id === id);
  let layout: { revision: number; objects: object[]; deletedObjectIds: string[] } | null;
  let scenes: WorldSceneState[];
  let rooms: number;

  /** Nobody has checked in today. Everything else is out of reach. */
  const answerOther = (init?: RequestInit) => String(init?.body).includes('"daily_checkins"')
    ? Response.json([])
    : Response.json({ error: { message: 'no' } }, { status: 500 });
  /** Longer than the retries of the layout and of the images. */
  const load = async () => {
    await settle(4000);
    await frame(16);
  };
  const rearrange = async (change: Partial<NonNullable<typeof layout>>) => {
    layout = { ...layout!, ...change, revision: layout!.revision + 1 };
    await act(async () => { useBuildStore.getState().catchUp(WORLD, layout!.revision); });
    await settle(0);
  };
  const sofaAt = (pos_x: number, pos_y: number) => ({
    object_id: 'sofa', state: 'placed', revision: 1, pos_x, pos_y, level_id: 'ground', host_key: null, rotation: 0,
  });

  beforeEach(async () => {
    await view.unmount();
    online = true;
    layout = null;
    scenes = [];
    requests = [];
    rooms = 0;
    const setScene = IsoRenderer.prototype.setScene;
    vi.spyOn(IsoRenderer.prototype, 'setScene').mockImplementation(function (this: IsoRenderer, scene) {
      scenes.push(scene);
      setScene.call(this, scene);
    });
    const start = IsoRenderer.prototype.resize;
    const known = new WeakSet<IsoRenderer>();
    vi.spyOn(IsoRenderer.prototype, 'resize').mockImplementation(function (this: IsoRenderer, ...size) {
      if (!known.has(this)) rooms++;
      known.add(this);
      start.apply(this, size);
    });
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path !== '/api/world-layout') return answerOther(init);
      if (!layout) return Response.json({ error: { message: 'no' } }, { status: 503 });
      return Response.json({
        worldId: WORLD, layoutId: ATRIUM_HUB_ID, baseVersion: 1, furniture: [], committedRevision: null, ...layout,
      });
    });
    useWorldStore.getState().hydrateSession({
      spaceId: SPACE, worldId: WORLD, userId: ME, partnerUserId: null, partnerNickname: null, spawnIndex: 0,
      worlds: [], localOutfit: DEFAULT_OUTFIT, partnerOutfit: DEFAULT_OUTFIT, wardrobes: {},
    });
    view = await mount(createElement(WorldStage));
  });

  it('is never replaced by the default one while its layout cannot be loaded', async () => {
    await frame(16);
    expect(text('status')).toBe('Opening Little Planet…');
    await load();
    expect(text('alert')).toContain('couldn’t load your room');
    expect([rooms, scenes, requests.filter(url => url.startsWith('/assets/hubs/'))]).toEqual([0, [], []]);

    layout = { revision: 4, objects: [], deletedObjectIds: ['atrium_planter'] };
    await click(button('Try again'));
    await load();
    await frame(16);
    expect(view.container.querySelector('.z-\\[2\\]')).toBeNull();
    // Not even the first frame shows what this space has deleted.
    expect(scenes.length).toBeGreaterThan(0);
    for (const { modularLayout } of scenes) {
      expect(modularLayout!.objects.some(({ id }) => id === 'atrium_tree')).toBe(false);
    }
  });

  it('asks for the daily check-in only once the room can be seen, not on top of the way to try again', async () => {
    const prompt = () => document.querySelector('[data-testid="daily-checkin-prompt"]');
    await load();
    expect(useLifeStore.getState().checkinsStatus).toBe('ready');
    expect(text('alert')).toContain('couldn’t load your room');
    expect(prompt()).toBeNull();

    layout = { revision: 1, objects: [], deletedObjectIds: [] };
    await click(button('Try again'));
    await load();
    await frame(16);
    expect(view.container.querySelector('.z-\\[2\\]')).toBeNull();
    expect(prompt()).not.toBeNull();
  });

  it('is rearranged while everybody stays in it', async () => {
    layout = { revision: 1, objects: [], deletedObjectIds: [] };
    await load();
    await frame(16);
    expect(view.container.querySelector('.z-\\[2\\]')).toBeNull();
    const canvas = view.container.querySelector('canvas');
    const destroyed = [vi.spyOn(IsoRenderer.prototype, 'destroy'), vi.spyOn(PetSimulationController.prototype, 'destroy')];
    const before = position();
    const home = shownAt('sofa')!;

    // Right on top of the player.
    await rearrange({ objects: [sofaAt(Math.floor(before.x) - 2, Math.floor(before.y) - 1)] });
    for (let i = 0; i < 30; i++) {
      await frame(50);
      expect(view.container.querySelector('.z-\\[2\\]')).toBeNull();
    }
    expect(shownAt('sofa')!.screenBounds).not.toEqual(home.screenBounds);
    const { grid } = createAtriumWorld(useBuildStore.getState().edits!);
    const { localPlayer } = useWorldStore.getState();
    expect(isReachable(grid, { ...before, z: 0 })).toBe(false);
    expect(isReachable(grid, localPlayer)).toBe(true);
    expect(Math.hypot(localPlayer.x - before.x, localPlayer.y - before.y)).toBeLessThan(4);

    await rearrange({ deletedObjectIds: ['fireplace'] });
    await frame(16);
    expect(shownAt('fireplace')).toBeUndefined();
    expect(shownAt('mantel_clock')).toBeUndefined();
    expect(rooms).toBe(1);
    expect(view.container.querySelector('canvas')).toBe(canvas);
    for (const spy of destroyed) expect(spy).not.toHaveBeenCalled();
  });
});

describe('Local-clock timeOfDayTint wiring', () => {
  it('drives timeOfDayTint from local clock, honors explicit overrides, freezes under reduced motion, and refreshes on resume', async () => {
    await view.unmount();
    online = true;

    let clockMs = new Date(2026, 5, 15, 18, 30, 0).getTime();
    vi.spyOn(Date, 'now').mockImplementation(() => clockMs);

    const listeners = new Set<(e: MediaQueryListEvent) => void>();
    const mediaQuery = {
      matches: false,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: (_type: string, fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
    };
    vi.spyOn(window, 'matchMedia').mockImplementation(() => mediaQuery as unknown as MediaQueryList);

    const scenes: WorldSceneState[] = [];
    const origSetScene = IsoRenderer.prototype.setScene;
    vi.spyOn(IsoRenderer.prototype, 'setScene').mockImplementation(function (this: IsoRenderer, scene) {
      scenes.push(scene);
      origSetScene.call(this, scene);
    });

    await useBuildStore.getState().hydrate({ spaceId: null, userId: null, worldId: null });
    view = await mount(createElement(WorldStage));
    await settle(50);
    await frame(16);

    // 18:30 local -> sunset warm amber tint
    expect(scenes.at(-1)?.timeOfDayTint).toBe('rgba(255, 147, 79, 0.12)');

    // Advance to midday 12:00 -> transparent (undefined, skips fill)
    clockMs = new Date(2026, 5, 15, 12, 0, 0).getTime();
    await frame(16);
    expect(scenes.at(-1)?.timeOfDayTint).toBeUndefined();

    // Advance to night 01:00 -> deep blue tint
    clockMs = new Date(2026, 5, 15, 1, 0, 0).getTime();
    await frame(16);
    expect(scenes.at(-1)?.timeOfDayTint).toBe('rgba(36, 53, 107, 0.2)');

    // Enter prefers-reduced-motion: tint stays frozen at night even as clock jumps to sunset!
    mediaQuery.matches = true;
    for (const fn of listeners) fn({ matches: true } as MediaQueryListEvent);
    clockMs = new Date(2026, 5, 15, 18, 30, 0).getTime();
    await frame(16);
    expect(scenes.at(-1)?.timeOfDayTint).toBe('rgba(36, 53, 107, 0.2)');

    // Exit prefers-reduced-motion: resumes tracking local clock immediately -> sunset!
    mediaQuery.matches = false;
    for (const fn of listeners) fn({ matches: false } as MediaQueryListEvent);
    await frame(16);
    expect(scenes.at(-1)?.timeOfDayTint).toBe('rgba(255, 147, 79, 0.12)');

    // Visibility resume refreshes cleanly on clock change
    clockMs = new Date(2026, 5, 15, 7, 30, 0).getTime();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await frame(16);
    expect(scenes.at(-1)?.timeOfDayTint).toBe('rgba(255, 172, 120, 0.09)');

    // Explicit override prop wins over local clock (and empty string suppresses tint).
    await view.unmount();
    scenes.length = 0;
    view = await mount(createElement(WorldStage, { timeOfDayTint: 'rgba(10, 20, 30, 0.4)' }));
    await settle(50);
    await frame(16);
    expect(scenes.at(-1)?.timeOfDayTint).toBe('rgba(10, 20, 30, 0.4)');

    await view.unmount();
    scenes.length = 0;
    view = await mount(createElement(WorldStage, { timeOfDayTint: '' }));
    await settle(50);
    await frame(16);
    expect(scenes.at(-1)?.timeOfDayTint).toBeUndefined();
  });
});
