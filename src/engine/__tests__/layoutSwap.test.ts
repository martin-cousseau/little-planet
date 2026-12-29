import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ObjectOverride } from '../layout/ops';
import { NO_EDITS, type LayoutEdits } from '../layout/resolve';
import { ModularHubArt, type DeviceView } from '../modularHubArt';
import type { ImageLoader, PixelContext, SpriteImage } from '../paperDoll';
import { IsoRenderer } from '../renderer';
import { resolveSunlitHub } from '../sunlitHubLevel';
import type { MapObjectPlacement, ModularWorldLayout, ScreenBounds } from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';
import {
  arrive, FLOOR_COLOR, HALF_WALL_URL, loadPixelImage, makePlayer, renderRoom, roomScene, WALL_COLOR,
  wallInFront,
} from './tileRoom';

afterEach(() => { vi.unstubAllGlobals(); });

const moved = (object_id: string, pos_x: number, pos_y: number): ObjectOverride => ({
  object_id, state: 'placed', revision: 1, pos_x, pos_y, level_id: 'ground', host_key: null, rotation: 0,
});

/** A color of its own for every image, transparent around the edge. */
function images() {
  const known = new Map<string, SpriteImage>();
  return (url: string) => {
    let image = known.get(url);
    if (!image) {
      const hash = [...url].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
      const edge = /floor_tile|_tile|inset/.test(url) ? -1 : 3;
      image = pixelImage(url, 64, 64, (x, y) => (x < edge || y < edge || x > 63 - edge || y > 63 - edge
        ? null : [hash & 255, hash >> 8 & 255, x * 2 + y, 255]));
      known.set(url, image);
    }
    return image;
  };
}

/** Around the planter in the middle of the room. All of the map would take these canvases minutes. */
const WINDOW: ScreenBounds = { left: 240, right: 440, top: 510, bottom: 660 };
const VIEW: DeviceView = {
  scale: 0.5, originX: -WINDOW.left * 0.5, originY: -WINDOW.top * 0.5, width: 100, height: 75,
};

/** Frames until nothing is left to paint. */
function show(art: ModularHubArt, view = VIEW, frames = 4) {
  const canvas = new PixelCanvas(view.width, view.height);
  const ctx = canvas.getContext() as unknown as PixelContext;
  for (let i = 0; i < frames; i++) art.drawStill(ctx, view, true);
  return canvas;
}

function differences(a: PixelCanvas, b: PixelCanvas) {
  let count = 0;
  for (let i = 0; i < a.pixels.length; i += 4) {
    if ([0, 1, 2].some(channel => a.pixels[i + channel] !== b.pixels[i + channel])) count++;
  }
  return count;
}

const art = (layout: ModularWorldLayout, image: (url: string) => SpriteImage | undefined = images()) =>
  new ModularHubArt(layout, image, createPixelCanvas);

describe('Swapping the layout of the real room', () => {
  const plants: LayoutEdits = { objects: [moved('blue_planter', 24, 17), moved('lounge_rug', 20, 10)], deletedObjectIds: [] };
  const painted: LayoutEdits = {
    ...NO_EDITS,
    surfaces: Object.fromEntries(Array.from({ length: 36 }, (_, i) =>
      [`f:ground:${18 + i % 6}:${10 + Math.floor(i / 6)}`, { value: 'stone', revision: 1 }])),
  };
  const gone: LayoutEdits = { objects: [], deletedObjectIds: ['atrium_planter', 'bar_stool_2'] };

  it.each([
    ['floor stroke', NO_EDITS, painted], ['erase floor', painted, NO_EDITS],
    ['moves', NO_EDITS, plants], ['removals', NO_EDITS, gone], ['moves and a return', gone, plants],
  ])('leaves the same pixels as a room that was painted from scratch (%s)', (_name, before, after) => {
    const [from, to] = [before, after].map(edits => ({ ...resolveSunlitHub(edits).layout, bounds: WINDOW })) as
      [ModularWorldLayout, ModularWorldLayout];
    if (before === painted || after === painted) {
      // The synthetic opaque sprites cover the floor in this window.
      from.objects = [];
      to.objects = [];
      from.slabs = [];
      to.slabs = [];
    }
    const swapped = art(from);
    const old = show(swapped);
    swapped.updateLayout(to);
    const updated = show(swapped, VIEW, 1);
    const fresh = show(art(to));
    expect(differences(old, fresh)).toBeGreaterThan(100);
    expect(differences(updated, fresh)).toBe(0);
    // These canvases paint pixel by pixel, which takes a busy machine a while.
  }, 20_000);
});

describe('Swapping the layout of a room on screen', () => {
  const at = (object: MapObjectPlacement, id: string, dx: number): MapObjectPlacement => {
    const shift = <T extends { left: number }>(box: T): T => ({ ...box, left: box.left + dx });
    return { ...object, id, sprite: shift(object.sprite), screenBounds: { ...shift(object.screenBounds), right: object.screenBounds.right + dx } };
  };
  const count = (screen: PixelCanvas, color: readonly number[]) => {
    let pixels = 0;
    for (let i = 0; i < screen.pixels.length; i += 4) {
      if (color.every((value, channel) => screen.pixels[i + channel] === value)) pixels++;
    }
    return pixels;
  };

  it('never shows a frame without the room, and asks for no image twice', async () => {
    const imageLoader = vi.fn<ImageLoader>(loadPixelImage);
    const onRoomStatus = vi.fn();
    const scene = roomScene([wallInFront()], { players: [makePlayer(true)] });
    const { renderer, screen } = await renderRoom(scene, { imageLoader, onRoomStatus });
    const walls = count(screen, WALL_COLOR);
    const floor = count(screen, FLOOR_COLOR);
    const { camera } = renderer;
    const requests = imageLoader.mock.calls.length;
    expect(walls).toBeGreaterThan(1000);

    renderer.setScene({ ...scene, modularLayout: roomScene([at(wallInFront(), 'wall', 40)]).modularLayout });
    expect(renderer.roomReady).toBe(true);
    renderer.renderFrame(200);
    expect(count(screen, WALL_COLOR)).toBeGreaterThan(walls * 0.7);
    expect(count(screen, FLOOR_COLOR)).toBeGreaterThan(floor * 0.7);

    renderer.setScene({ ...scene, modularLayout: roomScene([]).modularLayout });
    renderer.renderFrame(216);
    expect(count(screen, WALL_COLOR)).toBe(0);
    expect(count(screen, FLOOR_COLOR)).toBeGreaterThan(floor);
    expect(renderer.camera).toEqual(camera);
    expect(imageLoader).toHaveBeenCalledTimes(requests);
    expect(onRoomStatus.mock.calls.map(([status]) => status)).toEqual(['ready']);
    renderer.destroy();
  });

  it('adds a sprite that was not needed before as soon as it has loaded', async () => {
    let deliver = () => {};
    const late = new Promise<void>(resolve => { deliver = resolve; });
    const imageLoader = vi.fn<ImageLoader>(async (src) => {
      if (src === HALF_WALL_URL) await late;
      return loadPixelImage(src);
    });
    const scene = roomScene([]);
    const { renderer, screen } = await renderRoom(scene, { imageLoader });
    expect(imageLoader).not.toHaveBeenCalledWith(HALF_WALL_URL);
    const floor = count(screen, FLOOR_COLOR);

    renderer.setScene({ ...scene, modularLayout: roomScene([wallInFront(HALF_WALL_URL)]).modularLayout });
    renderer.renderFrame(200);
    expect(renderer.roomReady).toBe(true);
    expect([count(screen, WALL_COLOR), count(screen, FLOOR_COLOR)]).toEqual([0, floor]);
    deliver();
    await arrive();
    renderer.renderFrame(216);
    expect(count(screen, WALL_COLOR)).toBeGreaterThan(500);
    renderer.destroy();
  });

  it('opens with the newest layout if it changes while the first one is loading', async () => {
    const screen = new PixelCanvas(360, 320);
    const scene = roomScene([wallInFront()]);
    const renderer = new IsoRenderer(screen.asCanvas(), scene, {
      imageLoader: loadPixelImage, canvasFactory: createPixelCanvas,
    });
    renderer.resize(360, 320, 1);
    renderer.setScene(roomScene([]));
    expect(renderer.roomReady).toBe(false);
    await arrive();
    renderer.renderFrame(16);
    expect(renderer.roomReady).toBe(true);
    expect(count(screen, WALL_COLOR)).toBe(0);
    expect(count(screen, FLOOR_COLOR)).toBeGreaterThan(1000);
    renderer.destroy();
  });
});
