import { afterEach, describe, expect, it, vi } from 'vitest';
import { FURNITURE_SPRITE_SPECS, toEngineFurniture } from '@/features/build/nb3Furniture';
import { worldToScreen, type WorldPoint } from '../isoMath';
import {
  loadImage, NB3_FEMALE_SHEET_URL, NB3_MALE_SHEET_URL,
  type ImageLoader, type ImageLoadInit, type SpriteImage,
} from '../paperDoll';
import * as paperDoll from '../paperDoll';
import { PET_SPRITE_MANIFEST } from '../petSprites';
import { IsoRenderer } from '../renderer';
import type { FurniturePlacement, HeldItem, WorldSceneState } from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';
import {
  arrive, FLOOR_COLOR, FLOOR_URL, FURNITURE_COLORS, HIDDEN_TILE, loadPixelImage, makePet,
  PET_COLOR, renderRoom, roomScene,
} from './tileRoom';

const ALL_EXPECTED_WARMUP_URLS = Array.from(
  new Set([
    ...Object.values(PET_SPRITE_MANIFEST).flatMap((spec) => [
      ...(spec.defaultSheetUrl ? [spec.defaultSheetUrl] : []),
      ...Object.values(spec.sheets).filter((url): url is string => Boolean(url)),
    ]),
    ...Object.values(FURNITURE_SPRITE_SPECS).flatMap(spec => spec.rearSrc ? [spec.src, spec.rearSrc] : [spec.src]),
  ]),
).sort();

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function makeIdleStub() {
  let nextId = 1;
  const pending = new Map<number, IdleRequestCallback>();
  const requestIdleCallback = vi.fn<(cb: IdleRequestCallback, options?: IdleRequestOptions) => number>((cb) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  });
  const cancelIdleCallback = vi.fn((id: number) => {
    pending.delete(id);
  });
  const runNext = () => {
    const first = pending.entries().next();
    if (first.done) return false;
    const [id, cb] = first.value;
    pending.delete(id);
    cb({ didTimeout: false, timeRemaining: () => 50 });
    return true;
  };
  const drain = async () => {
    let steps = 0;
    while (runNext()) {
      steps++;
      await flushMicrotasks();
      if (steps > 200) throw new Error('Warm-up idle loop exceeded 200 steps');
    }
    return steps;
  };
  return { requestIdleCallback, cancelIdleCallback, pending, runNext, drain };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function above(renderer: IsoRenderer, point: WorldPoint, up: number, right = 0) {
  const { x, y } = worldToScreen(point, renderer.camera);
  return { x: x + right * renderer.camera.zoom, y: y - up * renderer.camera.zoom };
}

function makePlainScene(patch: Partial<WorldSceneState> = {}): WorldSceneState {
  return {
    hubId: 'plain-lazy',
    gridWidth: 8,
    gridHeight: 8,
    floorHeightmap: Array.from({ length: 8 }, () => Array(8).fill(0)),
    stairs: [],
    furniture: [],
    players: [],
    pets: [],
    ...patch,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('on-demand pet and furniture sprite loading', () => {
  it('requests no pet or furniture sprites when the scene has neither', () => {
    vi.stubGlobal('matchMedia', undefined);
    const requested: string[] = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string) => {
      requested.push(url);
      return loadPixelImage(url).catch(() => pixelImage(url, 32, 32, () => [100, 100, 100, 255]));
    });

    const screen = new PixelCanvas(320, 240);
    const renderer = new IsoRenderer(screen.asCanvas(), roomScene([]), {
      imageLoader,
      canvasFactory: createPixelCanvas,
    });

    expect(requested.filter((u) => u.startsWith('/assets/pets/') || u.startsWith('/assets/furniture/'))).toEqual([]);
    expect(requested).toContain(NB3_MALE_SHEET_URL);
    expect(requested).toContain(NB3_FEMALE_SHEET_URL);
    expect(requested).toContain(FLOOR_URL);
    renderer.destroy();
  });

  it('requests only distinct used pet and furniture URLs initially, including catalog-resolved and custom URLs', () => {
    vi.stubGlobal('matchMedia', undefined);
    const requested: string[] = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string) => {
      requested.push(url);
      return pixelImage(url, 512, 512, () => [100, 100, 100, 255]);
    });

    const [sofaWithUrl] = toEngineFurniture([
      { id: 'sofa-1', catalog_item_id: 'lp2_linen_sofa', tile_x: 1, tile_y: 1, elevation: 0, rotation: 0, variant: 'oat' },
    ]);
    // Catalog placement without an explicit spriteUrl must still resolve via the shared furniture resolver.
    const sofaWithoutUrl: FurniturePlacement = { ...sofaWithUrl!, id: 'sofa-2', x: 3, spriteUrl: undefined };
    const customItem: FurniturePlacement = {
      id: 'custom-1',
      catalogId: 'custom_prop',
      x: 4,
      y: 4,
      z: 0,
      width: 1,
      depth: 1,
      height: 1,
      rotation: 0,
      spriteUrl: '/assets/custom/prop.png',
      layer: 'world',
    };

    const scene = makePlainScene({
      pets: [
        makePet('cat', { id: 'cat-1', variant: 'ginger-marmalade' }),
        makePet('cat', { id: 'cat-2', variant: 'tuxedo-ink' }),
      ],
      furniture: [sofaWithUrl!, sofaWithoutUrl, customItem],
    });

    const screen = new PixelCanvas(320, 240);
    const renderer = new IsoRenderer(screen.asCanvas(), scene, {
      imageLoader,
      canvasFactory: createPixelCanvas,
    });

    expect(requested.filter((u) => u.startsWith('/assets/pets/'))).toEqual(['/assets/pets/cat_nb3_4x4.png']);
    expect(requested.filter((u) => u.startsWith('/assets/furniture/') || u.startsWith('/assets/custom/')).sort()).toEqual([
      '/assets/custom/prop.png',
      '/assets/furniture/lp2_linen_sofa.png',
    ]);
    renderer.destroy();
  });

  it('starts loading late-arriving pets and furniture before roomReady so the first ready frame draws them without fallback', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const floorGate = deferred<SpriteImage>();
    const requested: string[] = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string) => {
      requested.push(url);
      if (url === FLOOR_URL) return floorGate.promise;
      return loadPixelImage(url);
    });

    const procedural = vi.spyOn(paperDoll, 'drawProceduralPet');
    // Construct empty (as WorldStage does before pet simulation and sync supply occupants).
    const screen = new PixelCanvas(360, 320);
    const renderer = new IsoRenderer(screen.asCanvas(), roomScene([]), {
      imageLoader,
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(360, 320, 1);
    expect(renderer.roomReady).toBe(false);
    expect(requested.filter((u) => u.startsWith('/assets/pets/') || u.startsWith('/assets/furniture/'))).toEqual([]);

    const fox = makePet('fox', { position: HIDDEN_TILE });
    const table = toEngineFurniture([
      { id: 't-1', catalog_item_id: 'lp2_round_coffee_table', tile_x: 4, tile_y: 4, elevation: 0, rotation: 0, variant: 'oak' },
    ]);
    const sceneWithOccupants = roomScene([], { pets: [fox], furniture: table });
    renderer.setScene(sceneWithOccupants);
    renderer.renderFrame(16);

    // Mutating scene.pets in place before roomReady must also start loading on renderFrame.
    sceneWithOccupants.pets.push(makePet('bunny', { id: 'late-bunny', position: { x: 1.5, y: 1.5, z: 0 } }));
    renderer.renderFrame(32);

    expect(renderer.roomReady).toBe(false);
    expect(requested).toContain('/assets/pets/fox_nb3_4x4.png');
    expect(requested).toContain('/assets/pets/bunny_nb3_4x4.png');
    expect(requested).toContain('/assets/furniture/lp2_round_coffee_table.png');

    // Let occupant sprites arrive before the room finishes loading, then release the room floor.
    await arrive();
    renderer.renderFrame(40);
    expect(renderer.getPetAnchors()).toEqual([]);
    expect(procedural).not.toHaveBeenCalled();
    floorGate.resolve(pixelImage(FLOOR_URL, 64, 32, () => FLOOR_COLOR));
    await arrive();
    renderer.renderFrame(48);
    expect(renderer.roomReady).toBe(true);

    expect(procedural).not.toHaveBeenCalled();
    expect(renderer.getPetAnchors()).toHaveLength(2);
    // First ready frame already draws the NB3 fox and table sprite directly.
    const foxPt = above(renderer, HIDDEN_TILE, 24);
    expect(screen.at(foxPt.x, foxPt.y)).toEqual([...PET_COLOR]);
    const tablePt = above(renderer, { x: 4.5, y: 4.5, z: 0 }, 16, -6);
    expect(screen.at(tablePt.x, tablePt.y)).toEqual([...FURNITURE_COLORS.left]);
    renderer.destroy();
  });

  it('opens the room before a slow initial pet without showing any of its pixels or hit targets', async () => {
    const procedural = vi.spyOn(paperDoll, 'drawProceduralPet');
    const gate = deferred<SpriteImage>();
    const cat = makePet('cat', { action: 'sleep', heartBurstAtMs: 0 });
    const url = PET_SPRITE_MANIFEST.cat.defaultSheetUrl!;
    const empty = await renderRoom(roomScene([]));
    const { renderer, screen } = await renderRoom(roomScene([], { pets: [cat] }), {
      imageLoader: src => src === url ? gate.promise : loadPixelImage(src),
    });
    const tap = above(renderer, HIDDEN_TILE, 24);
    expect(renderer.roomReady).toBe(true);
    expect(procedural).not.toHaveBeenCalled();
    expect(renderer.getPetAnchors()).toEqual([]);
    expect(renderer.pickPet(tap)).toBeNull();
    // Includes the ground shadow and heart burst, even outside the sprite rectangle.
    expect(screen.pixels.every((value, i) => value === empty.screen.pixels[i])).toBe(true);
    empty.renderer.destroy();

    gate.resolve(await loadPixelImage(url));
    await arrive();
    renderer.renderFrame(160);
    expect(screen.at(tap.x, tap.y)).toEqual([...PET_COLOR]);
    expect(renderer.pickPet(tap)).toBe(cat.id);
    expect(renderer.getPetAnchors()[0]?.petId).toBe(cat.id);
    expect(procedural).not.toHaveBeenCalled();
    renderer.destroy();
  });

  it('presents a late adoption for the first time with its recolored sheet', async () => {
    const procedural = vi.spyOn(paperDoll, 'drawProceduralPet');
    const gate = deferred<SpriteImage>();
    const url = PET_SPRITE_MANIFEST.cat.defaultSheetUrl!;
    const imageLoader = vi.fn<ImageLoader>(src => src === url ? gate.promise : loadPixelImage(src));
    const { renderer, screen } = await renderRoom(makePlainScene(), { imageLoader });
    const draw = vi.spyOn(screen.getContext(), 'drawImage');
    const petDraws = () => draw.mock.calls.filter(([img]) => img.width === 512 && img.height === 512);
    expect(imageLoader).not.toHaveBeenCalledWith(url);
    const cat = makePet('cat', { variant: 'tuxedo-ink' });
    renderer.setScene(makePlainScene({ pets: [cat] }));
    expect(imageLoader).toHaveBeenCalledWith(url);
    renderer.renderFrame(160);
    expect(petDraws()).toHaveLength(0);
    expect(procedural).not.toHaveBeenCalled();
    expect(renderer.getPetAnchors()).toEqual([]);
    expect(renderer.pickPet(above(renderer, HIDDEN_TILE, 24))).toBeNull();

    const baseSheet = pixelImage(url, 512, 512, () => [210, 140, 80, 255]);
    gate.resolve(baseSheet);
    await arrive();
    renderer.renderFrame(176);
    expect(petDraws()).toHaveLength(1);
    expect(petDraws()[0]![0]).not.toBe(baseSheet);
    expect(procedural).not.toHaveBeenCalled();
    expect(renderer.pickPet(above(renderer, HIDDEN_TILE, 24))).toBe(cat.id);
    expect(imageLoader.mock.calls.filter(([src]) => src === url)).toHaveLength(1);
    renderer.destroy();
  });

  it('blocks taps across the transition from pending furniture to tinted pixels', async () => {
    const tableUrl = '/assets/furniture/lp2_round_coffee_table.png';
    const tableGate = deferred<SpriteImage>();
    const requested: string[] = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string) => {
      requested.push(url);
      if (url === tableUrl) return tableGate.promise;
      return loadPixelImage(url);
    });

    const pets = [makePet('cat')];
    const { renderer, screen } = await renderRoom(roomScene([], { pets }), { imageLoader });
    expect(requested).not.toContain(tableUrl);

    const tap = above(renderer, HIDDEN_TILE, 6);
    expect(renderer.pickPet(tap)).toBe('cat');

    // Place walnut-tinted coffee table in front of the cat after roomReady.
    const walnutTable = toEngineFurniture([
      { id: 'table-walnut', catalog_item_id: 'lp2_round_coffee_table', tile_x: 3, tile_y: 3, elevation: 0, rotation: 0, variant: 'walnut' },
    ]);
    renderer.setScene(roomScene([], { pets, furniture: walnutTable }));
    renderer.renderFrame(200);

    // The pending table protects the pet without blocking room readiness.
    expect(renderer.roomReady).toBe(true);
    expect(requested.filter((u) => u === tableUrl)).toHaveLength(1);
    expect(renderer.pickPet(tap)).toBeNull();
    const samplePt = above(renderer, { x: 3.5, y: 3.5, z: 0 }, 24, -6);
    const beforeColor = screen.at(samplePt.x, samplePt.y);

    // Walnut tint paints into the cache and exact pixel probing takes over.
    tableGate.resolve(await loadPixelImage(tableUrl));
    await arrive();
    renderer.renderFrame(216);

    const afterColor = screen.at(samplePt.x, samplePt.y);
    expect(afterColor[3]).toBe(255);
    expect(afterColor).not.toEqual(beforeColor);
    expect(afterColor).not.toEqual([...FURNITURE_COLORS.left]);
    expect(renderer.pickPet(tap)).toBeNull();
    renderer.destroy();
  });

  it.each(['transparent', 'failed'])('releases the pending tap guard for %s modular furniture', async outcome => {
    const pets = [makePet('cat')];
    const gate = deferred<SpriteImage>();
    const furniture = toEngineFurniture([{
      id: 'table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 3, tile_y: 3, elevation: 0, rotation: 0, variant: 'oak',
    }]);
    const url = furniture[0]!.spriteUrl!;
    const { renderer } = await renderRoom(roomScene([], { pets }), {
      imageLoader: src => src === url ? gate.promise : loadPixelImage(src),
    });
    const tap = above(renderer, HIDDEN_TILE, 6);
    renderer.setScene(roomScene([], { pets, furniture }));
    renderer.renderFrame(160);
    expect(renderer.pickPet(tap)).toBeNull();
    renderer.setScene(roomScene([], { pets }));
    renderer.renderFrame(176);
    expect(renderer.pickPet(tap)).toBe('cat');
    renderer.setScene(roomScene([], { pets, furniture }));
    renderer.renderFrame(192);
    expect(renderer.pickPet(tap)).toBeNull();

    if (outcome === 'failed') gate.reject(new Error('missing table'));
    else gate.resolve(pixelImage(url, 256, 256, () => null));
    await arrive();
    renderer.renderFrame(208);
    expect(renderer.pickPet(tap)).toBe('cat');
    renderer.destroy();
  });

  it.each(['loaded', 'failed'])('paints no placeholder on the grid or in hand before custom art has %s', async outcome => {
    const gate = deferred<SpriteImage>();
    const prop: FurniturePlacement = {
      id: 'box', catalogId: 'custom', spriteUrl: 'box.png', color: '#aa6633',
      x: 3, y: 3, z: 0, width: 1, depth: 1, height: 1, rotation: 0,
    };
    const imageLoader = vi.fn<ImageLoader>(src => src === prop.spriteUrl ? gate.promise : loadPixelImage(src));
    const { renderer, screen } = await renderRoom(makePlainScene(), { imageLoader });
    const heldCanvas = new PixelCanvas(360, 320);
    const held: HeldItem = {
      at: prop, ok: true, lift: 0, footprint: prop, cells: [{ ...prop, ok: true }],
      objects: [], furniture: [{ ...prop, x: 0, y: 0 }],
    };
    const draw = (time: number) => {
      renderer.renderFrame(time);
      renderer.drawHeld(heldCanvas.asCanvas(), held, time);
    };
    const sample = above(renderer, { x: 3.5, y: 3.5, z: 0 }, 32);
    const pixel = (canvas: PixelCanvas) => canvas.at(sample.x, sample.y);
    const grid = screen.pixels.slice();
    renderer.drawHeld(heldCanvas.asCanvas(), { ...held, furniture: [] }, 144);
    const footprint = heldCanvas.pixels.slice();
    renderer.setScene(makePlainScene({ furniture: [prop] }));
    draw(160);
    expect(screen.pixels.every((v, i) => v === grid[i])).toBe(true);
    expect(heldCanvas.pixels.every((v, i) => v === footprint[i])).toBe(true);
    expect(pixel(heldCanvas)).toEqual([0, 0, 0, 0]);

    const art = [70, 190, 210, 255] as const;
    if (outcome === 'loaded') gate.resolve(pixelImage('box.png', 64, 64, () => art));
    else gate.reject(new Error('missing custom art'));
    await arrive();
    draw(176);
    const expected = outcome === 'loaded' ? art : [170, 102, 51, 255];
    expect(pixel(screen)).toEqual(expected);
    expect(pixel(heldCanvas)).toEqual(expected);
    expect(imageLoader.mock.calls.filter(([src]) => src === prop.spriteUrl)).toHaveLength(1);
    renderer.destroy();
  });

  it('does not request held-only furniture until drawHeld and paints it once the deferred sprite arrives', async () => {
    const chairUrl = '/assets/furniture/lp2_reading_armchair.png';
    const chairGate = deferred<SpriteImage>();
    const requested: string[] = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string) => {
      requested.push(url);
      if (url === chairUrl) return chairGate.promise;
      return loadPixelImage(url);
    });

    const { renderer } = await renderRoom(roomScene([]), { imageLoader });
    expect(requested).not.toContain(chairUrl);

    const [chair] = toEngineFurniture([
      { id: 'held-chair', catalog_item_id: 'lp2_reading_armchair', tile_x: 0, tile_y: 0, elevation: 0, rotation: 0, variant: 'oat' },
    ]);
    const held: HeldItem = {
      at: { x: 3, y: 3, z: 0 },
      ok: true,
      footprint: { width: chair!.width, depth: chair!.depth },
      cells: [{ x: 3, y: 3, width: chair!.width, depth: chair!.depth, ok: true }],
      objects: [],
      furniture: [chair!],
      lift: 0,
    };

    const heldCanvas = new PixelCanvas(360, 320);
    renderer.drawHeld(heldCanvas.asCanvas(), held, 200);
    expect(requested.filter((u) => u === chairUrl)).toHaveLength(1);
    const beforePixels = new Uint8ClampedArray(heldCanvas.pixels);

    chairGate.resolve(await loadPixelImage(chairUrl));
    await arrive();
    renderer.drawHeld(heldCanvas.asCanvas(), held, 216);

    let changed = 0;
    for (let i = 0; i < heldCanvas.pixels.length; i += 4) {
      if (
        heldCanvas.pixels[i] !== beforePixels[i] ||
        heldCanvas.pixels[i + 1] !== beforePixels[i + 1] ||
        heldCanvas.pixels[i + 2] !== beforePixels[i + 2] ||
        heldCanvas.pixels[i + 3] !== beforePixels[i + 3]
      ) {
        changed++;
      }
    }
    expect(changed).toBeGreaterThan(20);
    expect(requested.filter((u) => u === chairUrl)).toHaveLength(1);
    renderer.destroy();
  });

  it('handles rejected pet and furniture loads without throwing and caches failures without retrying', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const procedural = vi.spyOn(paperDoll, 'drawProceduralPet');
    const requested: string[] = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string) => {
      requested.push(url);
      if (url === FLOOR_URL) return loadPixelImage(url);
      throw new Error(`network failure for ${url}`);
    });

    const [lamp] = toEngineFurniture([
      { id: 'lamp-1', catalog_item_id: 'lp2_side_table', tile_x: 2, tile_y: 2, elevation: 0, rotation: 0, variant: 'oak' },
    ]);
    const rawBlock: FurniturePlacement = {
      id: 'raw-block',
      catalogId: 'custom_block',
      x: 4,
      y: 4,
      z: 0,
      width: 1,
      depth: 1,
      height: 1,
      rotation: 0,
      spriteUrl: '/assets/custom/missing.png',
      color: '#aa6633',
      layer: 'world',
    };

    const screen = new PixelCanvas(320, 240);
    const renderer = new IsoRenderer(
      screen.asCanvas(),
      makePlainScene({ pets: [makePet('owl')], furniture: [lamp!, rawBlock] }),
      { imageLoader, canvasFactory: createPixelCanvas },
    );
    renderer.resize(320, 240, 1);

    await arrive();
    expect(() => {
      renderer.renderFrame(16);
      renderer.renderFrame(32);
      renderer.renderFrame(48);
    }).not.toThrow();

    expect(procedural).toHaveBeenCalledTimes(3);
    expect(renderer.getPetAnchors()[0]?.petId).toBe('owl');
    expect(requested.filter((u) => u === '/assets/pets/owl_nb3_4x4.png')).toHaveLength(1);
    expect(requested.filter((u) => u === '/assets/furniture/lp2_side_table.png')).toHaveLength(1);
    expect(requested.filter((u) => u === '/assets/custom/missing.png')).toHaveLength(1);
    renderer.destroy();
  });

  it('ignores stale sprite completions from a previous hub after hub change', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const idle = makeIdleStub();
    vi.stubGlobal('requestIdleCallback', idle.requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', idle.cancelIdleCallback);
    const sofaUrl = '/assets/furniture/lp2_linen_sofa.png';
    const catUrl = '/assets/pets/cat_nb3_4x4.png';
    const sofaGates: Array<Deferred<SpriteImage>> = [];
    const catGates: Array<Deferred<SpriteImage>> = [];

    const imageLoader: ImageLoader = vi.fn((url: string) => {
      if (url === sofaUrl) {
        const g = deferred<SpriteImage>();
        sofaGates.push(g);
        return g.promise;
      }
      if (url === catUrl) {
        const g = deferred<SpriteImage>();
        catGates.push(g);
        return g.promise;
      }
      return loadPixelImage(url);
    });

    const [sofa] = toEngineFurniture([
      { id: 'sofa-1', catalog_item_id: 'lp2_linen_sofa', tile_x: 2, tile_y: 2, elevation: 0, rotation: 0, variant: 'oat' },
    ]);

    const screen = new PixelCanvas(360, 320);
    const hubA = { ...roomScene([], { pets: [makePet('cat')], furniture: [sofa!] }), hubId: 'hub-a' };
    const renderer = new IsoRenderer(screen.asCanvas(), hubA, {
      imageLoader,
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(360, 320, 1);
    expect(sofaGates).toHaveLength(1);
    expect(catGates).toHaveLength(1);

    // Switch to Hub B which also has the sofa (starts a new generation-1 request) but no cat.
    const hubB = { ...roomScene([], { pets: [], furniture: [sofa!] }), hubId: 'hub-b' };
    renderer.setScene(hubB);
    await arrive();
    for (let f = 0; f < 6; f++) renderer.renderFrame(f * 16);
    expect(renderer.roomReady).toBe(true);
    expect(sofaGates).toHaveLength(2);
    expect(catGates).toHaveLength(1);

    const samplePt = above(renderer, { x: 2.5, y: 2.5, z: 0 }, 24);
    const beforeHubBSofa = screen.at(samplePt.x, samplePt.y);

    // Stale Hub A images resolve -> MUST be ignored in Hub B!
    const staleRed = [220, 30, 30, 255] as const;
    const freshBlue = [30, 80, 220, 255] as const;
    sofaGates[0]!.resolve(pixelImage(sofaUrl, 256, 256, () => staleRed));
    catGates[0]!.resolve(pixelImage(catUrl, 512, 512, () => PET_COLOR));
    await arrive();
    renderer.renderFrame(120);
    expect(screen.at(samplePt.x, samplePt.y)).toEqual(beforeHubBSofa);
    expect(idle.pending.size).toBe(0);

    // Adding a cat to Hub B must issue a fresh request (stale Hub A cat did not pollute Hub B).
    renderer.setScene({ ...hubB, pets: [makePet('cat')] });
    expect(catGates).toHaveLength(2);

    // Resolving Hub B's generation-1 sofa paints freshBlue.
    sofaGates[1]!.resolve(pixelImage(sofaUrl, 256, 256, () => freshBlue));
    await arrive();
    renderer.renderFrame(140);
    expect(screen.at(samplePt.x, samplePt.y)).toEqual([...freshBlue]);
    expect(idle.pending.size).toBe(0);
    catGates[1]!.resolve(await loadPixelImage(catUrl));
    await arrive();
    expect(idle.pending.size).toBe(1);
    renderer.destroy();
  });

  it('sets fetchPriority on HTMLImageElement before src when loadImage receives an init', async () => {
    const events: Array<string> = [];
    class FakeImage {
      private _fetchPriority?: string;
      private _src = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;

      get fetchPriority(): string | undefined {
        return this._fetchPriority;
      }
      set fetchPriority(value: string | undefined) {
        this._fetchPriority = value;
        events.push(`priority:${value}`);
      }
      get src(): string {
        return this._src;
      }
      set src(value: string) {
        this._src = value;
        events.push(`src:${value}`);
        queueMicrotask(() => this.onload?.());
      }
      decode() {
        return Promise.resolve();
      }
    }
    vi.stubGlobal('Image', FakeImage);

    await loadImage('/assets/pets/fox_nb3_4x4.png', { fetchPriority: 'low' });
    expect(events).toEqual(['priority:low', 'src:/assets/pets/fox_nb3_4x4.png']);

    events.length = 0;
    await loadImage('/assets/pets/cat_nb3_4x4.png');
    expect(events).toEqual(['src:/assets/pets/cat_nb3_4x4.png']);
  });

  it('warms remaining pet and furniture sprites via requestIdleCallback in low-priority batches only after roomReady', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const idle = makeIdleStub();
    vi.stubGlobal('requestIdleCallback', idle.requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', idle.cancelIdleCallback);

    const floorGate = deferred<SpriteImage>();
    const calls: Array<{ url: string; init?: ImageLoadInit }> = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string, init?: ImageLoadInit) => {
      calls.push({ url, init });
      if (url === FLOOR_URL) return floorGate.promise;
      return loadPixelImage(url);
    });

    const initialCat = makePet('cat', { position: HIDDEN_TILE });
    const [initialSofa] = toEngineFurniture([
      { id: 'sofa-1', catalog_item_id: 'lp2_linen_sofa', tile_x: 0, tile_y: 0, elevation: 0, rotation: 0, variant: 'oat' },
    ]);
    const scene = roomScene([], { pets: [initialCat], furniture: [initialSofa!] });
    const screen = new PixelCanvas(360, 320);
    const renderer = new IsoRenderer(screen.asCanvas(), scene, {
      imageLoader,
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(360, 320, 1);

    // Before roomReady: only active occupants are requested, and idle warm-up is not scheduled.
    renderer.renderFrame(16);
    renderer.renderFrame(32);
    expect(renderer.roomReady).toBe(false);
    expect(idle.requestIdleCallback).not.toHaveBeenCalled();
    const optionalBeforeReady = calls
      .map((c) => c.url)
      .filter((u) => u.startsWith('/assets/pets/') || u.startsWith('/assets/furniture/'))
      .sort();
    expect(optionalBeforeReady).toEqual([
      '/assets/furniture/lp2_linen_sofa.png',
      '/assets/pets/cat_nb3_4x4.png',
    ]);
    // Initial active loads do not pass low priority.
    expect(calls.find((c) => c.url === '/assets/pets/cat_nb3_4x4.png')?.init).toBeUndefined();

    // Release room floor -> first ready frame shows room and schedules idle warm-up with a timeout.
    floorGate.resolve(pixelImage(FLOOR_URL, 64, 32, () => FLOOR_COLOR));
    await flushMicrotasks();
    renderer.renderFrame(48);
    expect(renderer.roomReady).toBe(true);
    expect(idle.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(idle.requestIdleCallback.mock.calls[0]?.[1]?.timeout).toBeGreaterThan(0);

    // Still nothing extra requested synchronously before the idle callback fires.
    const optionalBeforeIdle = calls
      .map((c) => c.url)
      .filter((u) => u.startsWith('/assets/pets/') || u.startsWith('/assets/furniture/'));
    expect(optionalBeforeIdle).toHaveLength(2);

    // One idle slice loads only a small batch (not all remaining URLs at once) at low priority.
    expect(idle.runNext()).toBe(true);
    const afterFirstSlice = calls.filter(
      (c) => c.url.startsWith('/assets/pets/') || c.url.startsWith('/assets/furniture/'),
    );
    expect(afterFirstSlice.length).toBeGreaterThan(2);
    expect(afterFirstSlice.length).toBeLessThan(ALL_EXPECTED_WARMUP_URLS.length);
    for (const entry of afterFirstSlice.slice(2)) {
      expect(entry.init).toEqual({ fetchPriority: 'low' });
    }

    // Drain remaining idle slices -> every pet sheet and furniture sprite is requested once.
    await flushMicrotasks();
    await idle.drain();
    const optionalAll = calls.filter(
      (c) => c.url.startsWith('/assets/pets/') || c.url.startsWith('/assets/furniture/'),
    );
    expect(optionalAll.map((c) => c.url).sort()).toEqual(ALL_EXPECTED_WARMUP_URLS);
    expect(new Set(optionalAll.map((c) => c.url)).size).toBe(ALL_EXPECTED_WARMUP_URLS.length);
    for (const entry of optionalAll.slice(2)) {
      expect(entry.init).toEqual({ fetchPriority: 'low' });
    }

    // Payoff: after warm-up, adopting a new pet species, placing cold furniture, and holding
    // a never-before-used item all paint/occlude immediately on the very first frame.
    const tap = above(renderer, HIDDEN_TILE, 6);
    expect(renderer.pickPet(tap)).toBe('cat');

    const tableInFront = toEngineFurniture([
      { id: 't-warm', catalog_item_id: 'lp2_round_coffee_table', tile_x: 3, tile_y: 3, elevation: 0, rotation: 0, variant: 'oak' },
    ]);
    const adoptedFox = makePet('fox', { id: 'fox-new', variant: 'arctic-frost', position: { x: 1.5, y: 1.5, z: 0 } });
    renderer.setScene(roomScene([], { pets: [initialCat, adoptedFox], furniture: [initialSofa!, ...tableInFront] }));
    renderer.renderFrame(64);

    // Table occludes the cat immediately on frame 1 (no extra async wait).
    expect(renderer.pickPet(tap)).toBeNull();
    // Adopted fox renders its NB3 sheet pixels immediately on frame 1.
    const foxPt = above(renderer, { x: 1.5, y: 1.5, z: 0 }, 24);
    expect(screen.at(foxPt.x, foxPt.y)[3]).toBe(255);
    expect(screen.at(foxPt.x, foxPt.y)).not.toEqual([...FLOOR_COLOR]);

    // Held-only armchair paints on the very first drawHeld call without waiting.
    const [armchair] = toEngineFurniture([
      { id: 'held-warm', catalog_item_id: 'lp2_reading_armchair', tile_x: 0, tile_y: 0, elevation: 0, rotation: 0, variant: 'oat' },
    ]);
    const held: HeldItem = {
      at: { x: 3, y: 3, z: 0 },
      ok: true,
      footprint: { width: armchair!.width, depth: armchair!.depth },
      cells: [{ x: 3, y: 3, width: armchair!.width, depth: armchair!.depth, ok: true }],
      objects: [],
      furniture: [armchair!],
      lift: 0,
    };
    const heldCanvas = new PixelCanvas(360, 320);
    renderer.drawHeld(heldCanvas.asCanvas(), held, 80);
    let furniturePixels = 0;
    for (let i = 0; i < heldCanvas.pixels.length; i += 4) {
      if (
        heldCanvas.pixels[i] === FURNITURE_COLORS.left[0] &&
        heldCanvas.pixels[i + 1] === FURNITURE_COLORS.left[1] &&
        heldCanvas.pixels[i + 2] === FURNITURE_COLORS.left[2] &&
        heldCanvas.pixels[i + 3] === 255
      ) {
        furniturePixels++;
      }
    }
    expect(furniturePixels).toBeGreaterThan(20);
    renderer.destroy();
  });

  it('yields to initial and newly requested art, waits for each batch and stops after the last URL', async () => {
    const idle = makeIdleStub();
    vi.stubGlobal('requestIdleCallback', idle.requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', idle.cancelIdleCallback);
    const cat = deferred<SpriteImage>();
    const chair = deferred<SpriteImage>();
    const firstBatch: Deferred<SpriteImage>[] = [];
    const warmed: string[] = [];
    const imageLoader: ImageLoader = (url, init) => {
      if (url === PET_SPRITE_MANIFEST.cat.defaultSheetUrl) return cat.promise;
      if (url === 'chair.png') return chair.promise;
      if (init?.fetchPriority === 'low') {
        warmed.push(url);
        if (firstBatch.length < 2) {
          const gate = deferred<SpriteImage>();
          firstBatch.push(gate);
          return gate.promise;
        }
      }
      return loadPixelImage(url);
    };
    const scene = roomScene([], { pets: [makePet('cat')] });
    const { renderer } = await renderRoom(scene, { imageLoader });
    expect(renderer.roomReady).toBe(true);
    expect(idle.pending.size).toBe(0);
    expect(warmed).toEqual([]);

    cat.resolve(await loadPixelImage(PET_SPRITE_MANIFEST.cat.defaultSheetUrl!));
    await arrive();
    expect(idle.pending.size).toBe(1);
    // Adoption or placement can race an already scheduled idle callback.
    renderer.setScene({ ...scene, furniture: [{
      id: 'chair', catalogId: 'custom', spriteUrl: 'chair.png',
      x: 1, y: 1, z: 0, width: 1, depth: 1, height: 1, rotation: 0,
    }] });
    expect(idle.runNext()).toBe(true);
    expect(warmed).toEqual([]);
    chair.reject(new Error('missing chair'));
    await arrive();
    expect(idle.runNext()).toBe(true);
    expect(warmed).toHaveLength(2);
    firstBatch[0]!.reject(new Error('missing sheet'));
    await arrive();
    expect(idle.pending.size).toBe(0);
    firstBatch[1]!.resolve(await loadPixelImage(warmed[1]!));
    await arrive();
    await idle.drain();
    expect(warmed.sort()).toEqual(ALL_EXPECTED_WARMUP_URLS.filter(url => url !== PET_SPRITE_MANIFEST.cat.defaultSheetUrl));
    renderer.renderFrame(176);
    expect(idle.pending.size).toBe(0);
    renderer.destroy();
  });

  it('falls back to setTimeout warm-up for plain-grid rooms and cancels pending warm-up on destroy', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', undefined);
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.stubGlobal('cancelIdleCallback', undefined);

    const calls: Array<{ url: string; init?: ImageLoadInit }> = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string, init?: ImageLoadInit) => {
      calls.push({ url, init });
      return loadPixelImage(url).catch(() => pixelImage(url, 32, 32, () => [80, 80, 80, 255]));
    });

    // 1. Plain-grid room: nothing extra before first renderFrame; warms all remaining URLs after timers run.
    const screenA = new PixelCanvas(320, 240);
    const rendererA = new IsoRenderer(screenA.asCanvas(), makePlainScene(), {
      imageLoader,
      canvasFactory: createPixelCanvas,
    });
    expect(calls.filter((c) => c.url.startsWith('/assets/pets/') || c.url.startsWith('/assets/furniture/'))).toEqual([]);

    rendererA.renderFrame(16);
    expect(calls.filter((c) => c.url.startsWith('/assets/pets/') || c.url.startsWith('/assets/furniture/'))).toEqual([]);

    await vi.runAllTimersAsync();
    const warmedA = calls.filter(
      (c) => c.url.startsWith('/assets/pets/') || c.url.startsWith('/assets/furniture/'),
    );
    expect(warmedA.map((c) => c.url).sort()).toEqual(ALL_EXPECTED_WARMUP_URLS);
    expect(warmedA.every((c) => c.init?.fetchPriority === 'low')).toBe(true);
    rendererA.destroy();

    // 2. Cancelling on destroy leaves zero pending timers and issues zero further requests.
    calls.length = 0;
    const screenB = new PixelCanvas(320, 240);
    const rendererB = new IsoRenderer(screenB.asCanvas(), makePlainScene(), {
      imageLoader,
      canvasFactory: createPixelCanvas,
    });
    await flushMicrotasks();
    rendererB.renderFrame(16);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    rendererB.destroy();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.filter((c) => c.url.startsWith('/assets/pets/') || c.url.startsWith('/assets/furniture/'))).toEqual([]);
  });

  it('cancels active idle warm-up on destroy (including mid-batch in-flight loads) and restarts cleanly after a hub change', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const idle = makeIdleStub();
    vi.stubGlobal('requestIdleCallback', idle.requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', idle.cancelIdleCallback);

    // Part A: destroy mid-batch while first batch is still pending.
    const inFlight: Array<Deferred<SpriteImage>> = [];
    const requestedA: string[] = [];
    const loaderA: ImageLoader = vi.fn((url: string) => {
      requestedA.push(url);
      if (!url.startsWith('/assets/pets/')) return loadPixelImage(url);
      const gate = deferred<SpriteImage>();
      inFlight.push(gate);
      return gate.promise;
    });

    const screenA = new PixelCanvas(360, 320);
    const rendererA = new IsoRenderer(screenA.asCanvas(), roomScene([]), {
      imageLoader: loaderA,
      canvasFactory: createPixelCanvas,
    });
    rendererA.resize(360, 320, 1);
    await flushMicrotasks();
    rendererA.renderFrame(16);
    expect(rendererA.roomReady).toBe(true);

    // Start batch 1, then destroy before batch 1 resolves.
    expect(idle.runNext()).toBe(true);
    expect(inFlight).toHaveLength(2);
    const countAfterBatch1 = requestedA.length;
    rendererA.destroy();

    // Resolving in-flight promises after destroy must not schedule another idle callback or load more sprites.
    for (const gate of inFlight) gate.resolve(pixelImage('x', 512, 512, () => [10, 20, 30, 255]));
    await flushMicrotasks();
    expect(idle.pending.size).toBe(0);
    expect(requestedA).toHaveLength(countAfterBatch1);

    // Part B: hub change cancels Hub A's warm-up, waits until Hub B is ready, then warms Hub B.
    idle.requestIdleCallback.mockClear();
    idle.cancelIdleCallback.mockClear();
    let hubBFloorGate: Deferred<SpriteImage> | null = null;
    const requestedB: string[] = [];
    const loaderB: ImageLoader = vi.fn((url: string) => {
      requestedB.push(url);
      if (url === FLOOR_URL && hubBFloorGate) return hubBFloorGate.promise;
      return loadPixelImage(url);
    });

    const screenB = new PixelCanvas(360, 320);
    const hubA = { ...roomScene([]), hubId: 'hub-warmup-a' };
    const rendererB = new IsoRenderer(screenB.asCanvas(), hubA, {
      imageLoader: loaderB,
      canvasFactory: createPixelCanvas,
    });
    rendererB.resize(360, 320, 1);
    await flushMicrotasks();
    rendererB.renderFrame(16);
    expect(rendererB.roomReady).toBe(true);
    expect(idle.pending.size).toBe(1);

    // Run only 1 warm-up slice in Hub A, leaving the next slice queued.
    expect(idle.runNext()).toBe(true);
    await flushMicrotasks();
    expect(idle.pending.size).toBe(1);

    // Switch to Hub B while Hub B's floor is gated -> Hub A's queued idle callback is cancelled.
    requestedB.length = 0;
    hubBFloorGate = deferred<SpriteImage>();
    const hubB = { ...roomScene([]), hubId: 'hub-warmup-b' };
    rendererB.setScene(hubB);
    expect(idle.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(idle.pending.size).toBe(0);

    rendererB.renderFrame(32);
    expect(rendererB.roomReady).toBe(false);
    expect(
      requestedB.filter((u) => u.startsWith('/assets/pets/') || u.startsWith('/assets/furniture/')),
    ).toEqual([]);

    // Release Hub B's floor -> Hub B becomes ready and warms all sprites fresh.
    hubBFloorGate.resolve(pixelImage(FLOOR_URL, 64, 32, () => FLOOR_COLOR));
    await flushMicrotasks();
    rendererB.renderFrame(48);
    expect(rendererB.roomReady).toBe(true);
    expect(idle.pending.size).toBe(1);

    await idle.drain();
    const warmedInHubB = requestedB.filter(
      (u) => u.startsWith('/assets/pets/') || u.startsWith('/assets/furniture/'),
    );
    expect(warmedInHubB.sort()).toEqual(ALL_EXPECTED_WARMUP_URLS);
    rendererB.destroy();
  });

  it('clears heldFrame on hub change so a completed held-only preview requests and paints fresh art in an equal-sized hub', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const idle = makeIdleStub();
    vi.stubGlobal('requestIdleCallback', idle.requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', idle.cancelIdleCallback);

    const chairUrl = '/assets/furniture/lp2_reading_armchair.png';
    const hubAColor = [220, 40, 40, 255] as const;
    const hubBColor = [40, 80, 220, 255] as const;
    let chairRequests = 0;
    const imageLoader: ImageLoader = vi.fn(async (url: string) => {
      if (url === chairUrl) {
        chairRequests++;
        const color = chairRequests === 1 ? hubAColor : hubBColor;
        return pixelImage(url, 256, 256, () => color);
      }
      return loadPixelImage(url);
    });

    const hubA = { ...roomScene([]), hubId: 'held-hub-a' };
    const hubB = { ...roomScene([]), hubId: 'held-hub-b' };
    const screen = new PixelCanvas(360, 320);
    const renderer = new IsoRenderer(screen.asCanvas(), hubA, {
      imageLoader,
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(360, 320, 1);
    await arrive();
    for (let f = 0; f < 4; f++) renderer.renderFrame(f * 16);
    expect(renderer.roomReady).toBe(true);

    const [chair] = toEngineFurniture([
      { id: 'held-chair', catalog_item_id: 'lp2_reading_armchair', tile_x: 0, tile_y: 0, elevation: 0, rotation: 0, variant: 'oat' },
    ]);
    const held: HeldItem = {
      at: { x: 3, y: 3, z: 0 },
      ok: true,
      footprint: { width: chair!.width, depth: chair!.depth },
      cells: [{ x: 3, y: 3, width: chair!.width, depth: chair!.depth, ok: true }],
      objects: [],
      furniture: [chair!],
      lift: 0,
    };

    const countColor = (canvas: PixelCanvas, rgba: readonly [number, number, number, number]) => {
      let count = 0;
      for (let i = 0; i < canvas.pixels.length; i += 4) {
        if (
          canvas.pixels[i] === rgba[0] &&
          canvas.pixels[i + 1] === rgba[1] &&
          canvas.pixels[i + 2] === rgba[2] &&
          canvas.pixels[i + 3] === rgba[3]
        ) {
          count++;
        }
      }
      return count;
    };

    // Complete held-only preview in Hub A.
    const heldCanvas = new PixelCanvas(360, 320);
    renderer.drawHeld(heldCanvas.asCanvas(), held, 200);
    expect(chairRequests).toBe(1);
    await arrive();
    renderer.drawHeld(heldCanvas.asCanvas(), held, 216);
    expect(countColor(heldCanvas, hubAColor)).toBeGreaterThan(20);
    expect(countColor(heldCanvas, hubBColor)).toBe(0);

    // Switch to equal-sized Hub B (same room geometry, same canvas, same held object reference).
    renderer.setScene(hubB);
    await arrive();
    for (let f = 0; f < 4; f++) renderer.renderFrame(240 + f * 16);
    expect(renderer.roomReady).toBe(true);

    // drawHeld in Hub B must NOT return early on stale heldFrame: it issues a fresh request.
    renderer.drawHeld(heldCanvas.asCanvas(), held, 320);
    expect(chairRequests).toBe(2);

    await arrive();
    renderer.drawHeld(heldCanvas.asCanvas(), held, 336);
    expect(countColor(heldCanvas, hubBColor)).toBeGreaterThan(20);
    expect(countColor(heldCanvas, hubAColor)).toBe(0);
    renderer.destroy();
  });

  it('avoids redundant furniture and pet scans on steady per-frame setScene calls while keeping pre-ready in-place mutation requests', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const idle = makeIdleStub();
    vi.stubGlobal('requestIdleCallback', idle.requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', idle.cancelIdleCallback);

    const floorGate = deferred<SpriteImage>();
    const requested: string[] = [];
    const imageLoader: ImageLoader = vi.fn(async (url: string) => {
      requested.push(url);
      if (url === FLOOR_URL) return floorGate.promise;
      return loadPixelImage(url);
    });

    const [sofa] = toEngineFurniture([
      { id: 'sofa-1', catalog_item_id: 'lp2_linen_sofa', tile_x: 1, tile_y: 1, elevation: 0, rotation: 0, variant: 'oat' },
    ]);
    const rawFurniture: FurniturePlacement[] = [sofa!];
    let furnitureReads = 0;
    const trackedFurniture = new Proxy(rawFurniture, {
      get(target, prop, receiver) {
        if (prop === 'length' || prop === Symbol.iterator || typeof prop === 'string' && /^\d+$/.test(prop)) {
          furnitureReads++;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const originalSheets = PET_SPRITE_MANIFEST.cat.sheets;
    let catSheetLookups = 0;
    Object.defineProperty(PET_SPRITE_MANIFEST.cat, 'sheets', {
      configurable: true,
      enumerable: true,
      get() {
        catSheetLookups++;
        return originalSheets;
      },
    });

    try {
      const screen = new PixelCanvas(360, 320);
      const initialScene = roomScene([], { pets: [makePet('cat')], furniture: trackedFurniture });
      const renderer = new IsoRenderer(screen.asCanvas(), initialScene, {
        imageLoader,
        canvasFactory: createPixelCanvas,
      });
      renderer.resize(360, 320, 1);

      // Steady pre-ready setScene with unchanged furniture reference & unchanged pet species/variant:
      // zero furniture array reads and zero pet sheet URL resolutions in setScene.
      furnitureReads = 0;
      catSheetLookups = 0;
      for (let i = 0; i < 5; i++) {
        renderer.setScene({ ...initialScene, pets: [makePet('cat')] });
      }
      expect(furnitureReads).toBe(0);
      expect(catSheetLookups).toBe(0);

      // Adding the dog requests its sheet immediately without resolving the unchanged cat again.
      catSheetLookups = 0;
      const preReadyWithDog = { ...initialScene, pets: [makePet('cat'), makePet('dog')] };
      renderer.setScene(preReadyWithDog);
      expect(catSheetLookups).toBe(0);
      expect(requested).toContain('/assets/pets/dog_nb3_4x4.png');
      preReadyWithDog.pets[1] = makePet('fox');
      renderer.renderFrame(16);
      expect(catSheetLookups).toBe(0);
      expect(requested).toContain('/assets/pets/fox_nb3_4x4.png');
      preReadyWithDog.pets[1] = makePet('dog');

      // In-place mutations to both pets and furniture before roomReady are still caught on renderFrame.
      const [chair] = toEngineFurniture([
        { id: 'chair-inplace', catalog_item_id: 'lp2_reading_armchair', tile_x: 3, tile_y: 3, elevation: 0, rotation: 0, variant: 'oat' },
      ]);
      rawFurniture.push(chair!);
      preReadyWithDog.pets.push(makePet('owl', { id: 'owl-inplace' }));
      renderer.renderFrame(32);
      expect(requested).toContain('/assets/furniture/lp2_reading_armchair.png');
      expect(requested).toContain('/assets/pets/owl_nb3_4x4.png');

      // New furniture array reference in setScene triggers immediate furniture request.
      const [lamp] = toEngineFurniture([
        { id: 'lamp-new', catalog_item_id: 'lp2_table_lamp', tile_x: 4, tile_y: 4, elevation: 0, rotation: 0, variant: 'oat' },
      ]);
      const nextScene = { ...preReadyWithDog, furniture: [...rawFurniture, lamp!] };
      renderer.setScene(nextScene);
      expect(requested).toContain('/assets/furniture/lp2_table_lamp.png');

      // Once roomReady, steady WorldStage-style per-frame setScene + renderFrame resolves cat URL
      // only once per frame (during actor preparation), with zero extra scans in setScene or pre-draw.
      floorGate.resolve(pixelImage(FLOOR_URL, 64, 32, () => FLOOR_COLOR));
      await flushMicrotasks();
      renderer.renderFrame(48);
      expect(renderer.roomReady).toBe(true);

      const steadyFurniture = nextScene.furniture;
      let steadyFurnitureReads = 0;
      const steadyProxy = new Proxy(steadyFurniture, {
        get(target, prop, receiver) {
          if (prop === 'length' || prop === Symbol.iterator || typeof prop === 'string' && /^\d+$/.test(prop)) {
            steadyFurnitureReads++;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const readyScene = { ...nextScene, furniture: steadyProxy };
      renderer.setScene(readyScene);
      renderer.renderFrame(64);

      steadyFurnitureReads = 0;
      catSheetLookups = 0;
      renderer.setScene({
        ...readyScene,
        pets: [makePet('cat'), makePet('dog'), makePet('owl', { id: 'owl-inplace' })],
      });
      expect(steadyFurnitureReads).toBe(0);
      expect(catSheetLookups).toBe(0);
      renderer.renderFrame(80);
      expect(catSheetLookups).toBe(1);

      renderer.destroy();
    } finally {
      Object.defineProperty(PET_SPRITE_MANIFEST.cat, 'sheets', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: originalSheets,
      });
    }
  });
});
