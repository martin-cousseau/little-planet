import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETRY_DELAYS_MS } from '../imageRetry';
import { worldToScreen } from '../isoMath';
import type { ImageLoader } from '../paperDoll';
import { IsoRenderer } from '../renderer';
import type { SpeechAnchor } from '../types';
import { createPixelCanvas, PixelCanvas } from './pixelCanvas';
import { FLOOR_URL, HIDDEN_TILE, loadPixelImage, makePet, makePlayer, roomScene, WALL_URL, wallInFront } from './tileRoom';

const RETRIES_MS = RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A room whose wall fails to load a number of times. */
function setup(failures: number) {
  let left = failures;
  const imageLoader = vi.fn<ImageLoader>(async (src) => {
    if (src === WALL_URL && left-- > 0) throw new Error('No wall');
    return loadPixelImage(src);
  });
  const onRoomStatus = vi.fn();
  const onSpeechAnchors = vi.fn<(anchors: SpeechAnchor[]) => void>();
  const scene = roomScene([wallInFront()], { players: [makePlayer(true)], pets: [makePet('cat')] });
  const canvas = new PixelCanvas(160, 120);
  const renderer = new IsoRenderer(canvas.asCanvas(), scene, {
    imageLoader, canvasFactory: createPixelCanvas, onRoomStatus, onSpeechAnchors,
  });
  renderer.resize(160, 120, 1);
  let now = 0;
  const frame = () => renderer.renderFrame(now += 16);
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    frame();
  };
  const requests = (url: string) => imageLoader.mock.calls.filter(([src]) => src === url).length;
  const statuses = () => onRoomStatus.mock.calls.map(([status]) => status);
  return { renderer, canvas, scene, frame, wait, requests, statuses, onSpeechAnchors };
}

describe('Opening the room', () => {
  it('opens on the third attempt without telling anybody about the first two', async () => {
    const { renderer, frame, wait, requests, statuses } = setup(2);
    frame();
    await wait(RETRIES_MS - 1);
    expect(statuses()).toEqual(['loading']);
    expect(renderer.roomReady).toBe(false);
    await wait(1);
    expect(statuses()).toEqual(['loading', 'ready']);
    expect(renderer.roomReady).toBe(true);
    expect([requests(FLOOR_URL), requests(WALL_URL)]).toEqual([1, 3]);
    renderer.destroy();
  });

  it('reports a failure once, and asks only for what is missing when it is told to retry', async () => {
    const { renderer, wait, requests, statuses } = setup(3);
    await wait(0);
    for (let i = 0; i < 5; i++) await wait(RETRIES_MS);
    expect(statuses()).toEqual(['loading', 'failed']);
    renderer.retryRoom();
    expect(statuses()).toEqual(['loading', 'failed', 'loading']);
    await wait(0);
    expect(statuses()).toEqual(['loading', 'failed', 'loading', 'ready']);
    expect([requests(FLOOR_URL), requests(WALL_URL)]).toEqual([1, 4]);
    renderer.destroy();
  });

  it('shows nobody, and lets nobody tap anything, before the room is there', async () => {
    const { renderer, canvas, frame, wait, onSpeechAnchors } = setup(1);
    const colors = () => new Set(Array.from({ length: canvas.pixels.length / 4 }, (_, i) =>
      canvas.pixels.subarray(i * 4, i * 4 + 4).join()));
    const taps = () => {
      const { x, y } = worldToScreen(HIDDEN_TILE, renderer.camera);
      return [renderer.pickTile({ x, y }), renderer.pickPet({ x, y: y - 20 })];
    };
    frame();
    await wait(0);
    expect(colors().size).toBe(1);
    expect(taps()).toEqual([null, null]);
    expect(renderer.getPetAnchors()).toEqual([]);
    expect(onSpeechAnchors).toHaveBeenLastCalledWith([]);

    await wait(RETRY_DELAYS_MS[0]);
    expect(colors().size).toBeGreaterThan(1);
    expect(taps()[0]).not.toBeNull();
    expect(renderer.getPetAnchors()).toHaveLength(1);
    renderer.destroy();
  });

  it('stops trying once it is destroyed', async () => {
    const { renderer, frame, requests } = setup(3);
    frame();
    await vi.advanceTimersByTimeAsync(0);
    renderer.destroy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests(WALL_URL)).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('draws a scene without a room as a plain grid, right away and with no images', async () => {
    const { renderer, canvas, scene, frame, statuses } = setup(3);
    renderer.setScene({ ...scene, modularLayout: undefined });
    frame();
    expect(renderer.roomReady).toBe(true);
    const { x, y } = worldToScreen(HIDDEN_TILE, renderer.camera);
    expect(renderer.pickTile({ x, y })).toEqual({ x: 2, y: 2, z: 0 });
    expect(new Set(canvas.pixels).size).toBeGreaterThan(4);
    expect(statuses()).toEqual([]);
    renderer.destroy();
  });
});
