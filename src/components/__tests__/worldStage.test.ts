// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSunlitHub } from '@/engine/sunlitHubLevel';
import { button, click, mockFrames, mount } from '@/features/shared/__tests__/dom';
import { mockProxy } from '@/features/shared/__tests__/server';
import { useWorldStore } from '@/store/worldStore';
import { LittlePlanetWorld } from '../LittlePlanetWorld';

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
