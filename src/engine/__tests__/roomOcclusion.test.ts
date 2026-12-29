import { afterEach, describe, expect, it, vi } from 'vitest';
import { toEngineFurniture } from '@/features/build/nb3Furniture';
import { createAtriumWorld } from '../atriumWorld';
import { footprintToAABB, projectAABBToScreenBounds, worldToScreen, type WorldPoint } from '../isoMath';
import { ModularHubArt } from '../modularHubArt';
import type { ImageLoader, SpriteImage } from '../paperDoll';
import { logical } from '../pixelBlock';
import { IsoRenderer } from '../renderer';
import type { FurniturePlacement, MapObjectPlacement, WorldSceneState } from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';
import {
  arrive, FURNITURE_COLORS, HALF_WALL_URL, HIDDEN_TILE, loadPixelImage, makePet, makePlayer, PET_COLOR, renderRoom,
  roomScene, WALL_COLOR, wallInFront,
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

  it('updates pet picking immediately after furniture is placed, moved, or removed', async () => {
    const inFront = toEngineFurniture([{
      id: 'table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 3, tile_y: 3, elevation: 0, rotation: 0, variant: 'oak',
    }]);
    const movedAway = toEngineFurniture([{
      id: 'table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 0, tile_y: 0, elevation: 0, rotation: 0, variant: 'oak',
    }]);
    const { renderer } = await renderRoom(roomScene([], { pets }));
    const tap = above(renderer, HIDDEN_TILE, 6);
    expect(renderer.pickPet(tap)).toBe('cat');

    // The projected table blocks taps immediately, then its actual pixels take over.
    renderer.setScene(roomScene([], { pets, furniture: inFront }));
    renderer.renderFrame(200);
    expect(renderer.pickPet(tap)).toBeNull();
    await arrive();
    renderer.renderFrame(216);
    expect(renderer.pickPet(tap)).toBeNull();

    // Move furniture away -> immediately pickable again
    renderer.setScene(roomScene([], { pets, furniture: movedAway }));
    renderer.renderFrame(232);
    expect(renderer.pickPet(tap)).toBe('cat');

    // Place back and remove -> immediately blocks/unblocks with the already-cached sprite
    renderer.setScene(roomScene([], { pets, furniture: inFront }));
    renderer.renderFrame(248);
    expect(renderer.pickPet(tap)).toBeNull();
    renderer.setScene(roomScene([], { pets, furniture: [] }));
    renderer.renderFrame(264);
    expect(renderer.pickPet(tap)).toBe('cat');
    renderer.destroy();
  });
});

describe('Cached furniture vs forced direct rendering parity', () => {
  async function compareCachedVsDirect(
    scene: WorldSceneState,
    options: { width?: number; height?: number; imageLoader?: ImageLoader; frameMs?: number } = {},
  ) {
    const width = options.width ?? 360;
    const height = options.height ?? 320;
    const imageLoader = options.imageLoader ?? loadPixelImage;
    const frameMs = options.frameMs ?? 160;

    // 1. Settled cached render (all visible chunks built)
    vi.stubGlobal('matchMedia', undefined);
    const cachedScreen = new PixelCanvas(width, height);
    const cachedRenderer = new IsoRenderer(cachedScreen.asCanvas(), scene, {
      imageLoader, canvasFactory: createPixelCanvas,
    });
    cachedRenderer.resize(width, height, 1);
    await arrive();
    for (let f = 0; f < 10; f++) cachedRenderer.renderFrame(f * 16);
    cachedRenderer.renderFrame(frameMs);

    // 2. Forced direct render (drawStill bypassed while keeping identical sprites/tints/floors/silhouette)
    const spy = vi.spyOn(ModularHubArt.prototype, 'drawStill').mockReturnValue(false);
    const directScreen = new PixelCanvas(width, height);
    const directRenderer = new IsoRenderer(directScreen.asCanvas(), scene, {
      imageLoader, canvasFactory: createPixelCanvas,
    });
    directRenderer.resize(width, height, 1);
    await arrive();
    for (let f = 0; f < 10; f++) directRenderer.renderFrame(f * 16);
    directRenderer.renderFrame(frameMs);
    spy.mockRestore();

    const diffCount = differences(cachedScreen, directScreen);
    cachedRenderer.destroy();
    directRenderer.destroy();
    return { diffCount, cachedScreen, directScreen };
  }

  it('produces identical pixels to direct rendering with actors on both sides of furniture, rugs, stacked props, and overlays', async () => {
    const overlaySprite = pixelImage('overlay.png', 48, 48, () => [80, 190, 220, 140]);
    const loader: ImageLoader = async (src) => (src === 'overlay.png' ? overlaySprite : loadPixelImage(src));

    const overlay: FurniturePlacement = {
      id: 'canopy',
      catalogId: 'custom_overlay',
      x: 3,
      y: 3,
      z: 2,
      width: 1,
      depth: 1,
      height: 1,
      rotation: 0,
      spriteUrl: 'overlay.png',
      layer: 'overlay',
    };
    const furniture: FurniturePlacement[] = [
      ...toEngineFurniture([
        { id: 'rug-1', catalog_item_id: 'lp2_round_rug', tile_x: 1, tile_y: 1, elevation: 0, rotation: 0, variant: 'oat' },
        { id: 'table-1', catalog_item_id: 'lp2_round_coffee_table', tile_x: 2, tile_y: 2, elevation: 0, rotation: 0, variant: 'walnut' },
        { id: 'lamp-1', catalog_item_id: 'lp2_table_lamp', tile_x: 2, tile_y: 2, elevation: 0.95, rotation: 0, variant: 'sage' },
        { id: 'stool-front', catalog_item_id: 'lp2_rattan_stool', tile_x: 5, tile_y: 5, elevation: 0, rotation: 1, variant: 'clay' },
      ]),
      overlay,
    ];
    const scene = roomScene([wallInFront(HALF_WALL_URL)], {
      furniture,
      players: [
        makePlayer(true, { position: { x: 1.6, y: 1.6, z: 0 } }),
        makePlayer(false, { position: { x: 4.5, y: 4.5, z: 0 } }),
      ],
      pets: [
        makePet('cat', { position: { x: 3.4, y: 3.4, z: 0 } }),
        makePet('owl', { position: { x: 2.5, y: 2.5, z: 1.5 }, groundZ: 0, arcOffsetZ: 1.5, isPerched: false }),
      ],
    });

    const { diffCount } = await compareCachedVsDirect(scene, { imageLoader: loader });
    expect(diffCount).toBe(0);
  });

  it('never darkens translucent furniture crossing a repaint box edge', async () => {
    const translucentImg = pixelImage('/assets/furniture/lp2_round_coffee_table.png', 256, 256, () => [220, 120, 40, 110]);
    const loader: ImageLoader = async (src) =>
      src === '/assets/furniture/lp2_round_coffee_table.png' ? translucentImg : loadPixelImage(src);

    // Place translucent table so its sprite straddles the edge of the cat's repaint box
    const furniture = toEngineFurniture([
      { id: 'glass-table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 2, tile_y: 2, elevation: 0, rotation: 0, variant: 'oak' },
    ]);
    const scene = roomScene([], {
      furniture,
      pets: [makePet('cat', { position: { x: 4.3, y: 2.1, z: 0 } })],
    });

    const { diffCount } = await compareCachedVsDirect(scene, { imageLoader: loader });
    expect(diffCount).toBe(0);
  });

  it('keeps local silhouette restricted to map walls and never silhouettes behind furniture', async () => {
    const sofa = toEngineFurniture([
      { id: 'sofa', catalog_item_id: 'lp2_linen_sofa', tile_x: 3, tile_y: 3, elevation: 0, rotation: 0, variant: 'oat' },
    ]);
    const withoutPlayer = await renderRoom(roomScene([], { furniture: sofa }));
    const withLocalBehindSofa = await renderRoom(
      roomScene([], { furniture: sofa, players: [makePlayer(true, { position: { x: 2.4, y: 2.4, z: 0 } })] }),
    );
    // Point solidly covered by the sofa shows pure sofa color (no silhouette bleed)
    const onSofa = above(withLocalBehindSofa.renderer, { x: 4.5, y: 4.0, z: 0 }, 24);
    expect(withLocalBehindSofa.screen.at(onSofa.x, onSofa.y)).toEqual(
      withoutPlayer.screen.at(onSofa.x, onSofa.y),
    );
    withoutPlayer.renderer.destroy();
    withLocalBehindSofa.renderer.destroy();
  });

  it('paints a late-arriving furniture sprite into the cached room without full room reload', async () => {
    let deliver = () => {};
    const late = new Promise<void>((resolve) => { deliver = resolve; });
    const tableUrl = '/assets/furniture/lp2_round_coffee_table.png';
    const imageLoader: ImageLoader = async (src) => {
      if (src === tableUrl) await late;
      return loadPixelImage(src);
    };
    const scene = roomScene([], { furniture: table });
    const screen = new PixelCanvas(360, 320);
    const renderer = new IsoRenderer(screen.asCanvas(), scene, {
      imageLoader, canvasFactory: createPixelCanvas,
    });
    renderer.resize(360, 320, 1);
    await arrive();
    for (let f = 0; f < 6; f++) renderer.renderFrame(f * 16);
    expect(renderer.roomReady).toBe(true);
    const beforeColor = colorAt(renderer, screen, -6);
    expect(beforeColor).not.toEqual([...FURNITURE_COLORS.left]);

    deliver();
    await arrive();
    renderer.renderFrame(200);
    const afterColor = colorAt(renderer, screen, -6);
    expect(afterColor).toEqual([...FURNITURE_COLORS.left]);
    renderer.destroy();
  });

  it('matches cached vs direct pixels in the production Sunlit Hub with actors above/below mezzanine and on stairs', async () => {
    const world = createAtriumWorld();
    const images = new Map<string, SpriteImage>();
    const hubLoader: ImageLoader = async (src) => {
      let img = images.get(src);
      if (!img) {
        const hash = [...src].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 13);
        const edge = /floor_tile|_tile|inset/.test(src) ? -1 : 2;
        img = pixelImage(src, 32, 32, (x, y) =>
          x < edge || y < edge || x > 31 - edge || y > 31 - edge
            ? null
            : [(hash & 127) + 90, ((hash >> 7) & 127) + 70, ((hash >> 14) & 127) + 60, 255],
        );
        images.set(src, img);
      }
      return img;
    };

    const stairTile = world.scene.stairs[0]!;
    const mezzSlab = world.scene.modularLayout!.slabs.find((s) => s.id === 'slab/mezzanine')!;
    const stairPt = worldToScreen(
      { x: stairTile.tileX + 0.5, y: stairTile.tileY + 0.5, z: (stairTile.zStart + stairTile.zEnd) / 2 },
      logical,
    );
    // Focus software PixelCanvas on the stairs + mezzanine edge so it runs fast while exercising real hub slabs.
    const focusBounds = {
      left: stairPt.x - 160,
      right: stairPt.x + 160,
      top: stairPt.y - 140,
      bottom: stairPt.y + 120,
    };
    const mezzTileX = Math.floor(mezzSlab.x + mezzSlab.width / 2);
    const mezzTileY = Math.floor(mezzSlab.y + mezzSlab.depth - 2);
    const mezzZ = world.grid.tiles[mezzTileY]![mezzTileX]!.elevation;
    const furniture = toEngineFurniture([
      { id: 'f-ground', catalog_item_id: 'lp2_round_coffee_table', tile_x: stairTile.tileX + 1, tile_y: stairTile.tileY + 2, elevation: 0, rotation: 0, variant: 'oak' },
      { id: 'f-rug', catalog_item_id: 'lp2_round_rug', tile_x: stairTile.tileX, tile_y: stairTile.tileY + 1, elevation: 0, rotation: 0, variant: 'oat' },
      { id: 'f-mezz', catalog_item_id: 'lp2_rattan_stool', tile_x: mezzTileX, tile_y: mezzTileY, elevation: mezzZ, rotation: 1, variant: 'sage' },
    ]);
    const scene: WorldSceneState = {
      ...world.scene,
      modularLayout: { ...world.scene.modularLayout!, bounds: focusBounds },
      furniture,
      players: [
        makePlayer(true, { position: { x: stairTile.tileX + 0.5, y: stairTile.tileY + 0.5, z: (stairTile.zStart + stairTile.zEnd) / 2 } }),
        makePlayer(false, { position: { x: mezzTileX + 0.5, y: mezzTileY + 0.5, z: 0 } }),
      ],
      pets: [
        makePet('cat', { position: { x: mezzTileX + 0.5, y: mezzTileY + 0.5, z: mezzZ }, groundZ: mezzZ }),
      ],
    };

    const { diffCount } = await compareCachedVsDirect(scene, { width: 200, height: 160, imageLoader: hubLoader });
    expect(diffCount).toBe(0);
  }, 20_000);

  it('produces zero visible furniture draws on a warm no-actor frame and matches direct output with kiss effects + overlays', async () => {
    const overlaySprite = pixelImage('overlay-kiss.png', 48, 48, () => [60, 140, 210, 180]);
    const loader: ImageLoader = async (src) => (src === 'overlay-kiss.png' ? overlaySprite : loadPixelImage(src));
    const overlay: FurniturePlacement = {
      id: 'kiss-canopy',
      catalogId: 'custom_overlay',
      x: 2,
      y: 2,
      z: 3,
      width: 1,
      depth: 1,
      height: 1,
      rotation: 0,
      spriteUrl: 'overlay-kiss.png',
      layer: 'overlay',
    };
    const furniture: FurniturePlacement[] = [...table, ...rug, overlay];

    // 1. Warm no-actor frame dispatches zero furniture sprite draws on screen canvas
    const { renderer, screen } = await renderRoom(roomScene([], { furniture }), { imageLoader: loader });
    const drawSpy = vi.spyOn(screen.getContext(), 'drawImage');
    renderer.renderFrame(400);
    const drawnImages = drawSpy.mock.calls.map(([img]) => (img as { src?: string }).src);
    expect(drawnImages.some((src) => src?.includes('/assets/furniture/') || src === 'overlay-kiss.png')).toBe(false);
    renderer.destroy();

    // 2. Active kiss effect + actors + overlay matches forced direct pixels identically
    const kissScene: WorldSceneState = {
      ...roomScene([wallInFront(HALF_WALL_URL)], {
        furniture,
        players: [
          makePlayer(true, { position: { x: 2.0, y: 2.0, z: 0 } }),
          makePlayer(false, { position: { x: 2.8, y: 2.0, z: 0 } }),
        ],
      }),
      kissEffect: {
        id: 'kiss-1',
        midPoint: { x: 2.4, y: 2.0, z: 0 },
        progress: 0.45,
        fromFacing: 'SE',
        toFacing: 'SW',
      },
    };
    const { diffCount } = await compareCachedVsDirect(kissScene, { imageLoader: loader });
    expect(diffCount).toBe(0);
  });
});
