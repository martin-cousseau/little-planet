import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import assetsJson from '@/data/sunlitHubAssets.json';
import levelJson from '@/data/sunlitHubLevel.json';
import {
  ATRIUM_PLATE, ATRIUM_PLATE_URL, ATRIUM_SPAWNS, ATRIUM_STATIONS, createAtriumWorld,
  MODULAR_SUNLIT_HUB_DEFAULT, resolveModularHub,
} from '../atriumWorld';
import { sortRenderables } from '../depthSort';
import {
  footprintToAABB, plateToTile, plateToWorld, screenToWorld, tileToWorld, uniformSpriteLayout,
  worldToPlate, worldToScreen, type WorldPoint,
} from '../isoMath';
import { ModularHubArt } from '../modularHubArt';
import { canMoveBetween, findPath, getElevationAt, isWalkable, tileAt } from '../pathfinding';
import { IsoRenderer } from '../renderer';
import {
  buildModularHub, deckId, loadSunlitHub, stairUnder, sunlitHubAssetsSchema, sunlitHubLevelSchema,
} from '../sunlitHubLevel';
import type { PlayerEntity, RenderableItem, WorldSceneState } from '../types';

const LOUNGE = 0.686;
const MEZZANINE = 4.899;
const TERRACE = -0.367;

const { grid, layout, stations } = loadSunlitHub();
const [spawn] = ATRIUM_SPAWNS;

/** A spot on every level, away from furniture. */
const SPOTS = {
  terrace: { x: 24.5, y: 35.5, z: TERRACE },
  ground: { x: 20.5, y: 26.5, z: 0 },
  lounge: { x: 12.5, y: 30.5, z: LOUNGE },
  mezzanine: { x: 12.5, y: 13.5, z: MEZZANINE },
} satisfies Record<string, WorldPoint>;

function editLevel(edit: (level: typeof levelJson) => void) {
  const level = structuredClone(levelJson);
  edit(level);
  return level;
}

function object(id: string) {
  const found = layout.objects.find(o => o.id === id);
  if (!found) throw new Error(`No object "${id}"`);
  return found;
}

/** Sorted like the renderer does it: the room first, then the actor into it. */
function drawOrder(position: WorldPoint) {
  const { x, y, z } = position;
  const { items } = new ModularHubArt(layout, () => undefined, () => null);
  const actor: RenderableItem = {
    id: 'actor', kind: 'player', parentId: stairUnder(layout, x, y, z, 0.2),
    aabb: footprintToAABB(x - 0.2, y - 0.2, z, { width: 0.4, depth: 0.4, height: 1.8 }),
  };
  return sortRenderables<RenderableItem>([...items, actor]).map(item => item.id);
}

describe('Sunlit hub data', () => {
  it('passes the schemas', () => {
    expect(sunlitHubAssetsSchema.safeParse(assetsJson).error).toBeUndefined();
    expect(sunlitHubLevelSchema.safeParse(levelJson).error).toBeUndefined();
    expect(levelJson.grid).toEqual({
      cols: 44, rows: 36, tileWidth: 64, tileHeight: 32, elevationPerMetre: 2.4494897427831783,
    });
  });

  it.each([['assets', assetsJson], ['level', levelJson]])('keeps paths and links of the art pipeline out of the %s', (_, data) => {
    const text = JSON.stringify(data);
    expect(text).not.toMatch(/gemini|https?:|file:|\/workspace|\/home\/|\/Users\/|\/tmp\/|[a-z]:\\\\|@[a-z0-9-]+\.[a-z]/i);
  });

  it('exports every sprite without stretching or enlarging it', () => {
    expect(assetsJson.assets).toHaveLength(68);
    expect(new Set(assetsJson.assets.map(a => a.id)).size).toBe(68);
    for (const asset of assetsJson.assets) {
      expect(existsSync(join(process.cwd(), 'public', asset.url)), asset.url).toBe(true);
      expect(asset.exportedWidth).toBeLessThanOrEqual(asset.cleanWidth);
      const drift = (asset.exportedWidth / asset.exportedHeight) / (asset.cleanWidth / asset.cleanHeight) - 1;
      expect(Math.abs(drift), asset.id).toBeLessThan(0.01);
    }
  });

  it('refers only to assets, parents and levels that exist', () => {
    const assets = new Set(assetsJson.assets.map(a => a.id));
    const { levels, segments, props } = sunlitHubLevelSchema.parse(levelJson);
    const placed = [...segments, ...props];
    const edges = levels.flatMap(l => l.platformEdges);
    const objects = new Set([...placed, ...edges].map(o => o.id));
    for (const region of levels.flatMap(l => l.tileRegions)) expect(assets).toContain(region.assetId);
    for (const item of placed) {
      expect(assets).toContain(item.assetId);
      expect(levels.map(l => l.id)).toContain(item.levelId);
      if (item.parentId) expect(objects).toContain(item.parentId);
    }
    for (const edge of edges) if (edge.kind === 'asset') expect(assets).toContain(edge.assetId);
  });

  it('rejects unknown parents, unknown assets, duplicate ids, foreign urls and stretched sprites', () => {
    const build = (level: unknown, assets: unknown = assetsJson) => () => buildModularHub(level, assets);
    expect(build(levelJson)).not.toThrow();
    expect(build(editLevel((l) => { l.props[0]!.parentId = 'nobody'; }))).toThrow(/unknown parent/);
    expect(build(editLevel((l) => { l.props[0]!.assetId = 'nothing'; }))).toThrow(/unknown asset/);
    expect(build(editLevel((l) => { l.props[1]!.id = l.props[0]!.id; }))).toThrow(/Duplicate object/);
    expect(build(editLevel((l) => { Object.assign(l.props[0]!, { scaleX: 2 }); }))).toThrow(/scaleX/);
    const assets = structuredClone(assetsJson);
    assets.assets[0]!.url = 'https://example.com/a.webp';
    expect(build(levelJson, assets)).toThrow();
  });

  it('leaves every station where the painted hub has it', () => {
    expect(stations.map(({ id, x, y }) => ({ id, x, y })))
      .toEqual(ATRIUM_STATIONS.map(({ id, x, y }) => ({ id, x, y })));
  });
});

describe('Sunlit hub floors', () => {
  it('has four levels at their own heights', () => {
    expect(layout.levels.map(l => [l.id, l.elevationM])).toEqual([
      ['terrace', -0.15], ['ground', 0], ['lounge', 0.28], ['mezzanine', 2],
    ]);
  });

  it.each(Object.entries(SPOTS))('can be walked on the %s', (id, { x, y, z }) => {
    expect(isWalkable(grid, Math.floor(x), Math.floor(y), z)).toBe(true);
    expect(getElevationAt(grid, x, y, z)).toBeCloseTo(layout.levels.find(l => l.id === id)!.elevationSteps, 3);
  });

  it('blocks what stands on the floor', () => {
    for (const id of ['sofa', 'coffee_table', 'fireplace', 'study_desk', 'planter_bench', 'counter_long', 'round_table']) {
      const { aabb } = object(id);
      const x = Math.floor((aabb.xMin + aabb.xMax) / 2);
      const y = Math.floor((aabb.yMin + aabb.yMax) / 2);
      expect(isWalkable(grid, x, y, aabb.zMin), id).toBe(false);
    }
  });

  it('blocks walls, and everything outside of the room', () => {
    // The last column belongs to the terrace, which goes around the corner.
    for (let i = 0; i < 43; i++) expect(isWalkable(grid, i, 0), `back wall ${i}`).toBe(false);
    for (let i = 0; i < 34; i++) expect(isWalkable(grid, 0, i), `left wall ${i}`).toBe(false);
    expect(isWalkable(grid, -1, 5)).toBe(false);
    expect(isWalkable(grid, 5, 36)).toBe(false);
    // Railings run along edges, so they do not take up tiles. The drop behind them is what stops people.
    expect(canMoveBetween(grid, 15, 10, 16, 10, MEZZANINE)).toBe(false);
  });

  it('has a floor below the mezzanine that is separate from the one above', () => {
    const above = tileAt(grid, 12, 13, MEZZANINE)!;
    const below = tileAt(grid, 12, 13, 0)!;
    expect(above).toMatchObject({ walkable: true, elevation: expect.closeTo(MEZZANINE, 3) });
    expect(below).toMatchObject({ walkable: true, elevation: 0 });
    expect(tileAt(grid, 12, 13)).toBe(above);
  });
});

describe('Sunlit hub stairs', () => {
  it('meets the floor of both levels', () => {
    const height = new Map(layout.levels.map(l => [l.id, l.elevationSteps]));
    expect(layout.stairs.map(s => [s.fromLevel, s.toLevel])).toEqual([
      ['terrace', 'ground'], ['ground', 'lounge'], ['ground', 'mezzanine'],
    ]);
    for (const { tiles, fromLevel, toLevel } of layout.stairs) {
      const ends = tiles.flatMap(t => [t.zStart, t.zEnd]);
      expect(Math.min(...ends)).toBeCloseTo(height.get(fromLevel)!, 3);
      expect(Math.max(...ends)).toBeCloseTo(height.get(toLevel)!, 3);
    }
  });

  const names = Object.keys(SPOTS) as (keyof typeof SPOTS)[];
  const pairs = names.flatMap(a => names.filter(b => b !== a).map(b => [a, b] as const));
  it.each(pairs)('leads from the %s to the %s without a jump', (a, b) => {
    const path = findPath(grid, SPOTS[a], SPOTS[b]);
    expect(path.at(-1)).toMatchObject({ x: SPOTS[b].x, y: SPOTS[b].y, z: expect.closeTo(SPOTS[b].z, 3) });
    let last: WorldPoint = SPOTS[a];
    for (const point of path) {
      // The flight to the mezzanine is the steepest, at 0.82 steps per tile.
      expect(Math.abs(point.z - last.z)).toBeLessThan(0.85);
      last = point;
    }
  });

  it('takes the stairs to the spot right above', () => {
    const path = findPath(grid, { x: 12.5, y: 13.5, z: 0 }, SPOTS.mezzanine);
    const flight = layout.stairs.find(s => s.toLevel === 'mezzanine')!;
    expect(path.length).toBeGreaterThan(10);
    expect(path.some(p => flight.tiles.some(t => t.tileX === Math.floor(p.x) && t.tileY === Math.floor(p.y)))).toBe(true);
  });

  it('reaches every station from the entrance', () => {
    for (const station of stations) {
      expect(findPath(grid, spawn, station).length, station.id).toBeGreaterThan(0);
    }
  });
});

describe('Projection', () => {
  const cameras = [0.55, 1, 1.7, 3].map(zoom => ({ originX: 321, originY: -45, zoom }));

  it.each(cameras)('maps tiles to the screen and back at zoom $zoom', (camera) => {
    for (const { x, y, z } of [tileToWorld(0, 0), tileToWorld(12, 7), tileToWorld(3, 30, MEZZANINE)]) {
      const screen = worldToScreen({ x, y, z }, camera);
      expect(screen.x).toBeCloseTo(321 + (x - y) * 32 * camera.zoom, 6);
      expect(screen.y).toBeCloseTo(-45 + ((x + y) * 16 - z * 32) * camera.zoom, 6);
      const back = screenToWorld(screen, camera, z);
      expect(back.x).toBeCloseTo(x, 6);
      expect(back.y).toBeCloseTo(y, 6);
    }
  });

  it('maps pixels of the plate to the floor they show, on any level', () => {
    for (const z of [TERRACE, 0, LOUNGE, MEZZANINE]) {
      const point = { x: 12.25, y: 9.75, z };
      const pixel = worldToPlate(point, ATRIUM_PLATE);
      const back = plateToWorld(pixel, ATRIUM_PLATE, z);
      expect(back.x).toBeCloseTo(point.x, 6);
      expect(back.y).toBeCloseTo(point.y, 6);
      expect(back.z).toBe(z);
      expect(plateToTile(pixel, ATRIUM_PLATE, z)).toEqual({ x: 12, y: 9 });
    }
    expect(plateToWorld({ x: ATRIUM_PLATE.originX, y: ATRIUM_PLATE.originY }, ATRIUM_PLATE)).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('stands bottom_center sprites on the front corner of the footprint', () => {
    // 3 + 1 tiles are 128 wide. The front corner is 64 below the back corner.
    const box = uniformSpriteLayout({ width: 3, depth: 1, height: 2 }, { width: 200, height: 300 });
    expect(box).toEqual({ left: -32, top: 64 - 192, width: 128, height: 192 });
  });

  it('puts center sprites around the middle of the box, and hangs top_center sprites from its top', () => {
    const footprint = { width: 2, depth: 2, height: 1 };
    const sprite = { width: 100, height: 50 };
    expect(uniformSpriteLayout(footprint, sprite, 'center')).toEqual({ left: -64, top: 32 - 16 - 32, width: 128, height: 64 });
    expect(uniformSpriteLayout(footprint, sprite, 'top_center')).toEqual({ left: -64, top: 32 - 32 - 32, width: 128, height: 64 });
  });

  it('never changes the proportions of a sprite', () => {
    for (const anchor of ['bottom_center', 'center', 'top_center'] as const) {
      for (const scale of [0.4, 1, 2.3]) {
        const { width, height } = uniformSpriteLayout({ width: 3, depth: 2, height: 1 }, { width: 70, height: 110 }, anchor, scale);
        expect(height / width).toBeCloseTo(110 / 70, 9);
      }
    }
    const assets = new Map(assetsJson.assets.map(a => [a.url, a]));
    for (const { id, sprite, spriteUrl } of layout.objects) {
      const asset = assets.get(spriteUrl)!;
      expect(sprite.width / sprite.height, id).toBeCloseTo(asset.cleanWidth / asset.cleanHeight, 6);
    }
  });
});

describe('Sunlit hub shell', () => {
  const sides = (id: string) => {
    const { left, right } = object(id).screenBounds;
    return { left, right };
  };

  it('closes the corner of the front walls', () => {
    const corner = worldToScreen({ x: 42.73, y: 34.79, z: 0 }, { zoom: 1, originX: 0, originY: 0 }).x;
    for (const x of [sides('wall_front_mid_1').right, sides('wall_front_right_3').left]) {
      expect(Math.abs(x - corner)).toBeLessThan(2);
    }
    expect(sides('wall_front_mid_1').right).toBeGreaterThanOrEqual(sides('wall_front_right_3').left);
  });

  it('leaves no gap between a post and the end of the lower wall', () => {
    expect(sides('post_mezz_left').left).toBeLessThanOrEqual(sides('cornice_left_lounge_0').right);
    expect(sides('post_mezz_left').left).toBeLessThanOrEqual(sides('post_lounge_back').right);
    expect(sides('post_mezz_right').right).toBeGreaterThanOrEqual(sides('cornice_back_0').left);
    expect(sides('post_mezz_right_under').right).toBeGreaterThanOrEqual(sides('post_gallery').left);
  });

  it('shows the plant at the bar down to the floor', () => {
    // The top of the wall hides whatever stands less than two tiles behind it.
    const wall = object('wall_front_right_1').aabb;
    expect(object('bar_plant').aabb.xMax).toBeLessThanOrEqual(wall.xMin - (wall.zMax - wall.zMin));
  });
});

describe('Depth order', () => {
  const item = (id: string, x: number, parentId?: string): RenderableItem => ({
    id, parentId, kind: 'map_object', aabb: footprintToAABB(x, x, 0, { width: 1, depth: 1, height: 1 }),
  });
  const ids = (items: RenderableItem[]) => sortRenderables(items).map(i => i.id);

  it('draws a parent before its child even where the boxes say otherwise', () => {
    expect(ids([item('lamp', 0), item('desk', 5)])).toEqual(['lamp', 'desk']);
    expect(ids([item('lamp', 0, 'desk'), item('desk', 5)])).toEqual(['desk', 'lamp']);
  });

  it('survives parents that go around in a circle or do not exist', () => {
    const items = [item('c', 0, 'b'), item('a', 1, 'c'), item('b', 2, 'a'), item('self', 3, 'self'), item('orphan', 4, 'gone')];
    const order = ids(items);
    expect([...order].sort()).toEqual(['a', 'b', 'c', 'orphan', 'self']);
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('b'));
    expect(order.indexOf('b')).toBeLessThan(order.indexOf('c'));
    expect(ids([...items].reverse())).toEqual(order);
  });

  it('keeps the order of ranked items', () => {
    expect(ids([{ ...item('back', 0), rank: 1 }, { ...item('front', 5), rank: 0 }])).toEqual(['front', 'back']);
  });

  it('draws the whole hub parent first', () => {
    const order = drawOrder(SPOTS.ground);
    expect(new Set(order).size).toBe(order.length);
    const at = new Map(order.map((id, index) => [id, index]));
    for (const { id, parentId, layer } of layout.objects) {
      if (parentId && layer !== 'floor_decal') expect(at.get(parentId), `${parentId} < ${id}`).toBeLessThan(at.get(id)!);
    }
  });

  it('draws actors below the mezzanine under it, and actors on it on top', () => {
    const deck = deckId('mezzanine');
    const below = drawOrder({ x: 12.5, y: 13.5, z: 0 });
    expect(below.indexOf('actor')).toBeLessThan(below.indexOf(deck));
    const above = drawOrder(SPOTS.mezzanine);
    expect(above.indexOf('actor')).toBeGreaterThan(above.indexOf(deck));
  });

  it('draws actors on the stairs after the staircase', () => {
    const position = { x: 12.5, y: 20.5, z: getElevationAt(grid, 12.5, 20.5) };
    expect(stairUnder(layout, position.x, position.y, position.z, 0.2)).toBe('stair_main');
    const order = drawOrder(position);
    expect(order.indexOf('actor')).toBeGreaterThan(order.indexOf('stair_main'));
    expect(stairUnder(layout, position.x, position.y, 0, 0.2)).toBeUndefined();
  });

  it('draws actors in front of and behind the counter', () => {
    const { aabb } = object('counter_long');
    const x = (aabb.xMin + aabb.xMax) / 2;
    const y = (aabb.yMin + aabb.yMax) / 2;
    const isLongX = aabb.xMax - aabb.xMin > aabb.yMax - aabb.yMin;
    const behind = drawOrder(isLongX ? { x, y: aabb.yMin - 0.5, z: 0 } : { x: aabb.xMin - 0.5, y, z: 0 });
    expect(behind.indexOf('actor')).toBeLessThan(behind.indexOf('counter_long'));
    const front = drawOrder(isLongX ? { x, y: aabb.yMax + 0.5, z: 0 } : { x: aabb.xMax + 0.5, y, z: 0 });
    expect(front.indexOf('actor')).toBeGreaterThan(front.indexOf('counter_long'));
  });
});

describe('createAtriumWorld', () => {
  it('keeps the painted world when modular mode is off', () => {
    expect(MODULAR_SUNLIT_HUB_DEFAULT).toBe(true);
    const painted = createAtriumWorld({ modular: false });
    const modular = createAtriumWorld({ modular: true });
    expect(createAtriumWorld()).toEqual(modular);
    expect(createAtriumWorld()).not.toEqual(painted);
    expect(painted.scene.modularEnabled).toBeUndefined();
    expect(painted.scene.modularLayout).toBeUndefined();
    expect(painted.grid.under).toBeUndefined();
    expect(painted.grid.maxStep).toBeUndefined();
  });

  it('swaps the collision with the room, and keeps static objects out of the furniture', () => {
    const { scene, grid: derived } = createAtriumWorld({ modular: true });
    expect(derived).toBe(grid);
    expect(scene).toMatchObject({ modularEnabled: true, renderMode: 'shell_hybrid', cleanPlateUrl: ATRIUM_PLATE_URL, furniture: [] });
    expect(scene.modularLayout).toBe(layout);
  });

  it('lets pets reach every place they like, in both rooms', () => {
    for (const modular of [false, true]) {
      const world = createAtriumWorld({ modular });
      const lounge = world.petAnchors.find(a => a.id === 'lounge_rug_north')!;
      const from = { x: 12.5, y: 30.5, z: LOUNGE };
      expect(findPath(world.grid, from, lounge).length).toBeGreaterThan(0);
      for (const { id, kind, x, y, z } of world.petAnchors) {
        if (kind === 'perch') continue;
        expect(isWalkable(world.grid, Math.floor(x), Math.floor(y), z), id).toBe(true);
        if (id !== lounge.id && modular) expect(findPath(world.grid, lounge, { x, y, z }).length, id).toBeGreaterThan(0);
      }
    }
  });

  it('starts everybody on a floor', () => {
    for (const { x, y, z } of ATRIUM_SPAWNS) expect(isWalkable(grid, Math.floor(x), Math.floor(y), z)).toBe(true);
  });

  it('reads the switch from the address', () => {
    expect(resolveModularHub('?modular=1', false)).toBe(true);
    expect(resolveModularHub('?modular=0', true)).toBe(false);
    expect(resolveModularHub('?a=b', true)).toBe(true);
    expect(resolveModularHub('', false)).toBe(false);
    expect(resolveModularHub('?modular=yes', false)).toBe(false);
  });
});

describe('Modular rendering', () => {
  afterEach(() => vi.restoreAllMocks());

  function context() {
    const gradient = { addColorStop: vi.fn() };
    const names = [
      'setTransform', 'transform', 'translate', 'scale', 'drawImage', 'clearRect', 'fillRect', 'save', 'restore',
      'beginPath', 'closePath', 'moveTo', 'lineTo', 'rect', 'clip', 'ellipse', 'arc', 'fill', 'stroke',
    ] as const;
    const calls = Object.fromEntries(names.map(name => [name, vi.fn()])) as Record<(typeof names)[number], ReturnType<typeof vi.fn>>;
    return {
      ...calls, createRadialGradient: () => gradient, createLinearGradient: () => gradient,
      getImageData: (_x: number, _y: number, width: number, height: number) =>
        ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: vi.fn(), fillStyle: '', imageSmoothingEnabled: true,
    };
  }

  interface Setup { missing?: string; offscreen?: boolean; position?: WorldPoint }

  function setup({ missing, offscreen = true, position = spawn }: Setup = {}) {
    const ctx = context();
    const canvas = {
      clientWidth: 800, clientHeight: 600, getContext: () => ctx, getBoundingClientRect: () => ({ left: 0, top: 0 }),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;
    const player: PlayerEntity = {
      id: 'local', displayName: '', isLocal: true, position: { x: position.x, y: position.y, z: position.z },
      velocity: { vx: 0, vy: 0 }, action: 'idle', facing: 'S', animPhaseOffset: 0,
      outfit: { body: 'base', skin: 'base', pants: 'base', shoes: 'base', top: 'base', hair: null },
    };
    const scene: WorldSceneState = { ...createAtriumWorld({ modular: true }).scene, players: [player] };
    const requested: string[] = [];
    const onModularFailed = vi.fn();
    let canvases = 0;
    const renderer = new IsoRenderer(canvas, scene, {
      onModularFailed,
      imageLoader: async (src) => {
        requested.push(src);
        if (missing && src.endsWith(missing)) throw new Error(`404 ${src}`);
        return { src, width: 512, height: 512 } as HTMLImageElement;
      },
      canvasFactory: (width, height) => {
        canvases++;
        const own = context();
        return offscreen ? { width, height, getContext: () => own } as unknown as HTMLCanvasElement : null;
      },
    });
    renderer.resize(800, 600, 1);
    let now = 0;
    /** Draws a frame and returns the urls of what was drawn directly onto the screen. */
    const frame = () => {
      ctx.drawImage.mockClear();
      renderer.renderFrame(now += 16);
      return ctx.drawImage.mock.calls.map(([image]) => (image as { src?: string }).src);
    };
    const load = () => new Promise(resolve => setTimeout(resolve, 0));
    return { ctx, renderer, frame, load, onModularFailed, requested, canvases: () => canvases };
  }

  it('falls back to the painted plate for good if one sprite cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { renderer, frame, load, onModularFailed } = setup({ missing: layout.requiredUrls.at(-1)!, offscreen: false });
    frame();
    expect(onModularFailed).not.toHaveBeenCalled();
    await load();
    for (let i = 0; i < 3; i++) {
      const drawn = frame();
      expect(drawn).toContain(ATRIUM_PLATE_URL);
      expect(drawn.some(url => url?.includes('/hubs/sunlit/'))).toBe(false);
    }
    expect(onModularFailed).toHaveBeenCalledTimes(1);
    renderer.destroy();
  });

  it('never draws the painting once every sprite is there', async () => {
    const { ctx, renderer, frame, load, requested, onModularFailed } = setup();
    await load();
    for (let i = 0; i < 40; i++) expect(frame().some(url => url?.includes('sunlit-hub'))).toBe(false);
    expect(requested).toEqual(expect.arrayContaining(layout.requiredUrls));
    expect(ctx.fillRect).toHaveBeenCalled();
    expect(onModularFailed).not.toHaveBeenCalled();
    renderer.destroy();
  });

  it('repaints only what is around the actors once the room is cached', async () => {
    const { ctx, renderer, frame, load, canvases } = setup();
    await load();
    for (let i = 0; i < 60; i++) frame();
    const before = canvases();
    const sprites = frame().filter(url => url?.includes('/hubs/sunlit/'));
    expect(canvases()).toBe(before);
    expect(sprites.length).toBeLessThan(layout.objects.length / 3);
    expect(ctx.save.mock.calls.length).toBe(ctx.restore.mock.calls.length);
    renderer.destroy();
  });

  it('draws sprite by sprite where there are no offscreen canvases', async () => {
    const { renderer, frame, load } = setup({ offscreen: false });
    await load();
    const sprites = frame().filter(url => url?.includes('/hubs/sunlit/'));
    expect(sprites.length).toBeGreaterThanOrEqual(layout.objects.length);
    renderer.destroy();
  });

  it('picks the floor that is seen, above and below the mezzanine', () => {
    const { renderer } = setup();
    const pick = (point: WorldPoint) => renderer.pickTile(worldToScreen(point, renderer.camera));
    expect(pick(SPOTS.mezzanine)).toMatchObject({ x: 12, y: 13, z: expect.closeTo(MEZZANINE, 3) });
    expect(pick(SPOTS.ground)).toMatchObject({ x: 20, y: 26, z: 0 });
    expect(pick(SPOTS.terrace)).toMatchObject({ x: 24, y: 35, z: expect.closeTo(TERRACE, 3) });
    // Seen from the front, the floor near the edge of the loft is not hidden by it.
    expect(pick({ x: 15.5, y: 15.5, z: 0 })).toMatchObject({ x: 15, y: 15, z: 0 });
    renderer.destroy();
  });
});
