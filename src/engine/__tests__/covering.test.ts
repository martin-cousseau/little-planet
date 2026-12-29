import { afterEach, describe, expect, it, vi } from 'vitest';
import { COVER_ALPHA, coveringIds, type Coverer } from '../covering';
import { footprintToAABB, projectAABBToScreenBounds, worldToScreen, type ScreenPoint, type WorldPoint } from '../isoMath';
import { ModularHubArt } from '../modularHubArt';
import type { PixelContext } from '../paperDoll';
import { logical } from '../pixelBlock';
import type { HeldItem, ScreenBounds, WorldSceneState } from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';
import { FLOOR_COLOR, renderRoom, roomScene, tileRoom, WALL_COLOR, wallInFront } from './tileRoom';

afterEach(() => { vi.unstubAllGlobals(); });

const box = (id: string, x: number, y: number, z: number, width: number, depth: number, height: number): Coverer => {
  const aabb = footprintToAABB(x, y, z, { width, depth, height });
  return { id, aabb, screenBounds: projectAABBToScreenBounds(aabb, logical) };
};
/** Two by two tiles of the floor. */
const PLACE = footprintToAABB(10, 10, 0, { width: 2, depth: 2, height: 0.1 });

describe('what hides a place', () => {
  it.each([
    ['a wall in front of it', box('it', 12, 10, 0, 1, 2, 3), true],
    ['a tall shelf further to the front', box('it', 13, 13, 0, 2, 2, 5), true],
    ['a floor above it', box('it', 4, 4, 4.9, 16, 16, 0.2), true],
    ['something behind it', box('it', 7, 10, 0, 2, 2, 5), false],
    ['a low stool a few tiles in front of it', box('it', 15, 15, 0, 1, 1, 0.5), false],
    ['something tall next to it on the screen', box('it', 18, 4, 0, 2, 2, 5), false],
    ['the floor that it is on', box('it', 0, 0, -0.2, 40, 40, 0.2), false],
    ['a table that it stands on', box('it', 9, 9, -1, 4, 4, 1), false],
  ])('%s', (_name, coverer, hides) => {
    expect(coveringIds(PLACE, [coverer])).toEqual(hides ? ['it'] : []);
  });
});

const pixelAt = (screen: PixelCanvas, { x, y }: ScreenPoint) => {
  const from = (Math.floor(y) * screen.width + Math.floor(x)) * 4;
  return [...screen.pixels.slice(from, from + 4)];
};
const isColor = (color: readonly number[]) => color.map((value) => expect.closeTo(value, -0.5));

describe('a see-through wall', () => {
  const WINDOW: ScreenBounds = { left: -200, right: 200, top: -150, bottom: 260 };
  const VIEW = { scale: 1, originX: -WINDOW.left, originY: -WINDOW.top, width: 400, height: 410 };
  const paint = (art: ModularHubArt) => {
    const canvas = new PixelCanvas(VIEW.width, VIEW.height);
    for (let i = 0; i < 4; i++) art.drawStill(canvas.getContext() as unknown as PixelContext, VIEW, true);
    return canvas;
  };
  const images = new Map([
    ['floor.webp', pixelImage('floor.webp', 64, 32, () => FLOOR_COLOR)],
    ['wall.webp', pixelImage('wall.webp', 64, 64, () => WALL_COLOR)],
  ]);
  const createArt = () => new ModularHubArt(tileRoom([wallInFront()]), (url) => images.get(url), createPixelCanvas);
  const hidden = worldToScreen({ x: 2.5, y: 2.5, z: 0 }, { originX: VIEW.originX, originY: VIEW.originY, zoom: 1 });

  it('lets the floor behind it shine through, and is solid again afterwards without a trace', () => {
    const art = createArt();
    const solid = paint(art);
    expect(pixelAt(solid, hidden)).toEqual([...WALL_COLOR]);

    art.setFaded(new Set(['wall']));
    const faded = paint(art);
    expect(pixelAt(faded, hidden)).toEqual(isColor(
      [0, 1, 2, 3].map((i) => WALL_COLOR[i]! * COVER_ALPHA + FLOOR_COLOR[i]! * (1 - COVER_ALPHA))));
    const fresh = createArt();
    fresh.setFaded(new Set(['wall']));
    expect(paint(fresh).pixels).toEqual(faded.pixels);

    art.setFaded();
    expect(paint(art).pixels).toEqual(solid.pixels);
  });

  it('is shown by the renderer as soon as the scene says so', async () => {
    const scene: WorldSceneState = roomScene([wallInFront()]);
    const { renderer, screen } = await renderRoom(scene);
    const at = worldToScreen({ x: 2.5, y: 2.5, z: 0 }, renderer.camera);
    expect(pixelAt(screen, at)).toEqual([...WALL_COLOR]);
    renderer.setScene({ ...scene, faded: new Set(['wall']) });
    renderer.renderFrame(200);
    expect(pixelAt(screen, at)[2]).toBeGreaterThan(WALL_COLOR[2] + 20);
    renderer.setScene(scene);
    renderer.renderFrame(216);
    expect(pixelAt(screen, at)).toEqual([...WALL_COLOR]);
    renderer.destroy();
  });
});

describe('the item in hand', () => {
  const at: WorldPoint = { x: 2, y: 2, z: 0 };
  const held = (patch: Partial<HeldItem> = {}): HeldItem => ({
    at, ok: true, footprint: { width: 2, depth: 2 }, lift: 0, furniture: [], objects: [],
    cells: [0, 1].flatMap((x) => [0, 1].map((y) => ({ x: at.x + x, y: at.y + y, width: 1, depth: 1, ok: true }))),
    ...patch,
  });
  const tinted = ([red, green]: number[]) => (green! > red! ? 'green' : 'red');

  it('has green tiles where it fits and red ones where it does not, over whatever is on the map', async () => {
    const { renderer } = await renderRoom(roomScene([wallInFront()]));
    const canvas = new PixelCanvas(0, 0);
    // Close to the back corner of each tile, where no shadow falls.
    const cell = (x: number, y: number) =>
      pixelAt(canvas, worldToScreen({ x: x + 0.12, y: y + 0.12, z: 0 }, renderer.camera));
    renderer.drawHeld(canvas.asCanvas(), held(), 200);
    expect([canvas.width, canvas.height]).toEqual([360, 320]);
    expect(tinted(cell(2, 2))).toBe('green');

    const { cells } = held();
    renderer.drawHeld(canvas.asCanvas(), held({ ok: false, cells: cells.map((one, i) => ({ ...one, ok: i !== 0 })) }), 216);
    expect(tinted(cell(2, 2))).toBe('red');
    // The tile that is in the way stands out from the others.
    expect(cell(2, 2)[3]).toBeGreaterThan(cell(2, 3)[3]!);
    expect(pixelAt(canvas, { x: 2, y: 2 })).toEqual([0, 0, 0, 0]);
    renderer.destroy();
  });

  it('is painted once as long as nothing changes, and rises when it is picked up', async () => {
    const wall = wallInFront();
    const { renderer } = await renderRoom(roomScene([wall]));
    const canvas = new PixelCanvas(360, 320);
    const cleared = vi.spyOn(canvas.getContext() as unknown as PixelContext, 'clearRect');
    const still = held({ objects: [wall] });
    for (const now of [200, 216, 232]) renderer.drawHeld(canvas.asCanvas(), still, now);
    expect(cleared).toHaveBeenCalledTimes(1);
    const dragged = { ...still, lift: 18 };
    for (let now = 248; now < 1400; now += 16) renderer.drawHeld(canvas.asCanvas(), dragged, now);
    const paints = cleared.mock.calls.length;
    expect(paints).toBeGreaterThan(3);
    renderer.drawHeld(canvas.asCanvas(), dragged, 1500);
    expect(cleared).toHaveBeenCalledTimes(paints);
    renderer.destroy();
  });
});
