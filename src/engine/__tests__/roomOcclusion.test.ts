import { afterEach, describe, expect, it, vi } from 'vitest';
import { toEngineFurniture } from '@/features/build/nb3Furniture';
import { footprintToAABB, projectAABBToScreenBounds, worldToScreen, type WorldPoint } from '../isoMath';
import { logical } from '../pixelBlock';
import type { IsoRenderer } from '../renderer';
import type { MapObjectPlacement, WorldSceneState } from '../types';
import type { PixelCanvas } from './pixelCanvas';
import {
  FURNITURE_COLORS, HALF_WALL_URL, HIDDEN_TILE, makePet, makePlayer, PET_COLOR, renderRoom, roomScene, WALL_COLOR, wallInFront,
} from './tileRoom';

afterEach(() => vi.unstubAllGlobals());

type Actors = Parameters<typeof roomScene>[1];

/** The point on the screen this many world pixels above a point in the room. */
function above(renderer: IsoRenderer, point: WorldPoint, up: number, right = 0) {
  const { x, y } = worldToScreen(point, renderer.camera);
  return { x: x + right * renderer.camera.zoom, y: y - up * renderer.camera.zoom };
}

/** The color on the screen at the middle of whoever is on the hidden tile. */
function colorAt(renderer: IsoRenderer, screen: PixelCanvas, right = 0) {
  const { x, y } = above(renderer, HIDDEN_TILE, 24, right);
  return screen.at(x, y);
}

/** How many pixels differ. Comparing the arrays themselves would print all of them. */
function differences(a: PixelCanvas, b: PixelCanvas) {
  let count = 0;
  for (let i = 0; i < a.pixels.length; i += 4) {
    if ([0, 1, 2, 3].some(channel => a.pixels[i + channel] !== b.pixels[i + channel])) count++;
  }
  return count;
}

const table = toEngineFurniture([{
  id: 'table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 2, tile_y: 2, elevation: 0, rotation: 0, variant: 'oak',
}]);
const rug = toEngineFurniture([{
  id: 'rug', catalog_item_id: 'lp2_round_rug', tile_x: 1, tile_y: 1, elevation: 0, rotation: 0, variant: 'oat',
}]);

describe('What a wall covers', () => {
  it('lets only the local player shine through', async () => {
    const { renderer, screen } = await renderRoom(roomScene([wallInFront()], { players: [makePlayer(true)] }));
    const [red, green, blue] = colorAt(renderer, screen);
    expect([red, green, blue, 255]).not.toEqual([...WALL_COLOR]);
    // The wall still makes up most of the color.
    expect(Math.abs(red! - WALL_COLOR[0])).toBeLessThanOrEqual(0.36 * 255);
    renderer.destroy();
  });

  it.each<[string, Actors]>([
    ['the partner', { players: [makePlayer(false)] }],
    ['a pet', { pets: [makePet('cat')] }],
    ['a pet that claims to be the local player', { pets: [Object.assign(makePet('dog'), { isLocal: true })] }],
    ['furniture', { furniture: table }],
    ['the mood of the partner', {
      players: [makePlayer(false, { ephemeralMood: { emoji: '☕', source: 'manual', kissStreak: 0, isSpicy: false } })],
    }],
  ])('leaves no trace of %s, shadow included', async (_, actors) => {
    const empty = await renderRoom(roomScene([wallInFront()]));
    const { renderer, screen } = await renderRoom(roomScene([wallInFront()], actors));
    expect(renderer.camera).toEqual(empty.renderer.camera);
    expect(differences(screen, empty.screen)).toBe(0);
    empty.renderer.destroy();
    renderer.destroy();
  });

  it.each<[string, Actors]>([
    ['a pet', { pets: [makePet('cat')] }], ['a table', { furniture: table }], ['a rug', { furniture: rug }],
  ])('cuts %s off where the wall ends, and keeps the rest opaque', async (_, actors) => {
    const open = await renderRoom(roomScene([], actors));
    const { renderer, screen } = await renderRoom(roomScene([wallInFront(HALF_WALL_URL)], actors));
    expect(colorAt(renderer, screen, -6)).toEqual([...WALL_COLOR]);
    expect(colorAt(renderer, screen, 6)).toEqual(colorAt(open.renderer, open.screen, 6));
    open.renderer.destroy();
    renderer.destroy();
  });

  it('mirrors a turned item, and tints it like its variant', async () => {
    const turned = await renderRoom(roomScene([], { furniture: [{ ...table[0]!, rotation: 90 }] }));
    expect(colorAt(turned.renderer, turned.screen, -6)).toEqual([...FURNITURE_COLORS.right]);
    expect(colorAt(turned.renderer, turned.screen, 6)).toEqual([...FURNITURE_COLORS.left]);
    turned.renderer.destroy();

    const tinted = await renderRoom(roomScene([], { furniture: [{ ...table[0]!, variant: 'walnut' }] }));
    const color = colorAt(tinted.renderer, tinted.screen, -6);
    expect(color).not.toEqual([...FURNITURE_COLORS.left]);
    expect(color[3]).toBe(255);
    tinted.renderer.destroy();
  });

  it('draws a bird on a railing over it, and hides the bird behind a wall in front of both', async () => {
    const perch = { x: 2.5, y: 2.5, z: 2 };
    const railing: MapObjectPlacement = (() => {
      const aabb = footprintToAABB(1, 2.4, 0, { width: 3, depth: 0.2, height: 2 });
      const screenBounds = projectAABBToScreenBounds(aabb, logical);
      const { left, top, right, bottom } = screenBounds;
      return {
        ...wallInFront(), id: 'railing', aabb, screenBounds,
        sprite: { left, top, width: right - left, height: bottom - top },
      };
    })();
    const owl = makePet('owl', { position: perch, isPerched: true, routineState: 'perch' });
    const open = await renderRoom(roomScene([railing], { pets: [owl] }));
    const body = above(open.renderer, perch, 24);
    expect(open.screen.at(body.x, body.y)).toEqual([...PET_COLOR]);
    expect(open.renderer.pickPet(body)).toBe('owl');
    open.renderer.destroy();

    const closed = await renderRoom(roomScene([railing, wallInFront()], { pets: [owl] }));
    expect(closed.screen.at(body.x, body.y)).toEqual([...WALL_COLOR]);
    expect(closed.renderer.pickPet(body)).toBeNull();
    closed.renderer.destroy();
  });
});

describe('Tapping a pet behind something', () => {
  const pets = [makePet('cat')];

  it('works through the transparent part of a sprite only', async () => {
    const { renderer } = await renderRoom(roomScene([wallInFront(HALF_WALL_URL)], { pets }));
    expect(renderer.pickPet(above(renderer, HIDDEN_TILE, 24, 6))).toBe('cat');
    expect(renderer.pickPet(above(renderer, HIDDEN_TILE, 24, -6))).toBeNull();
    renderer.destroy();
  });

  it('does not work through a wall, not even next to the pet', async () => {
    const { renderer } = await renderRoom(roomScene([wallInFront()], { pets }));
    for (const right of [-21, 0, 21]) {
      expect(renderer.pickPet(above(renderer, HIDDEN_TILE, 24, right / renderer.camera.zoom))).toBeNull();
    }
    renderer.destroy();
  });

  it('does not work through furniture', async () => {
    const inFront = toEngineFurniture([{
      id: 'table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 3, tile_y: 3, elevation: 0, rotation: 0, variant: 'oak',
    }]);
    const pick = async (scene: WorldSceneState) => {
      const { renderer } = await renderRoom(scene);
      const hit = renderer.pickPet(above(renderer, HIDDEN_TILE, 6));
      renderer.destroy();
      return hit;
    };
    expect(await pick(roomScene([], { pets }))).toBe('cat');
    expect(await pick(roomScene([], { pets, furniture: inFront }))).toBeNull();
  });

  it('reads no pixels unless somebody taps', async () => {
    const { renderer, screen } = await renderRoom(roomScene([wallInFront()], { pets }));
    const readScreen = vi.spyOn(screen.getContext(), 'getImageData');
    const readAny = vi.spyOn(Uint8ClampedArray.prototype, 'subarray');
    renderer.renderFrame(400);
    expect(readScreen).not.toHaveBeenCalled();
    expect(readAny).not.toHaveBeenCalled();
    readAny.mockRestore();
    renderer.destroy();
  });
});
