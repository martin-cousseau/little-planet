import { afterEach, describe, expect, it, vi } from 'vitest';
import { IsoRenderer, MAX_RENDER_DPR } from '../renderer';
import { fitZoom, footprintToAABB, MAX_ZOOM, MIN_ZOOM, projectAABBToScreenBounds, tileToWorldCenter, worldToScreen } from '../isoMath';
import { CHUNK_SIZE, ModularHubArt } from '../modularHubArt';
import { NB3_CELL_HEIGHT, NB3_CELL_WIDTH, NB3_SHEET_COLS, NB3_SHEET_ROWS, type ImageLoader, type SpriteImage } from '../paperDoll';
import { OFFLINE_PARTNER_SPEED_TILES_PER_SEC } from '../offlinePartnerAi';
import { PLAYER_WALK_SPEED_TILES_PER_SEC, WALK_STRIDE_TILES_PER_FRAME } from '../pathfinding';
import { logical } from '../pixelBlock';
import type { RoomAnimationConfig } from '../roomAnimation';
import type { HeldItem, MapObjectPlacement, WorldSceneState } from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';
import { arrive, loadPixelImage, makePet, roomScene, tileRoom, wallInFront } from './tileRoom';

function fixture() {
  const scene: WorldSceneState = {
    hubId: 'grid', gridWidth: 3, gridHeight: 3,
    floorHeightmap: [[0], [0], [0, 0, 2]], stairs: [], furniture: [], pets: [],
    players: [{
      id: 'local', displayName: '', isLocal: true, position: tileToWorldCenter(2, 2, 2),
      velocity: { vx: 0, vy: 0 }, action: 'idle', facing: 'S', animPhaseOffset: 0,
      outfit: { body: 'base', skin: 'base', pants: 'base', shoes: 'base', top: 'base', hair: null },
      speechBubble: { text: 'Hi!', expiresAt: Date.now() + 5000 }, emote: { icon: '*', expiresAt: 0 },
    }],
  };
  const ctx = {
    imageSmoothingEnabled: true, setTransform: vi.fn(), translate: vi.fn(), scale: vi.fn(),
    drawImage: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(),
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), ellipse: vi.fn(), arc: vi.fn(), fill: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    strokeText: vi.fn<(text: string) => void>(), fillText: vi.fn(),
    fillStyle: '',
  };
  const canvas = {
    clientWidth: 400, clientHeight: 300, getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  } as unknown as HTMLCanvasElement;
  return { canvas, ctx, scene };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('IsoRenderer', () => {
  it('picks the stair plane away from the tile midpoint', () => {
    const { canvas, scene } = fixture();
    scene.stairs.push({ tileX: 1, tileY: 1, axis: 'y', zStart: 2, zEnd: 0 });
    const renderer = new IsoRenderer(canvas, scene);
    const p = worldToScreen({ x: 1.75, y: 1.25, z: 1.5 }, renderer.camera);
    expect(renderer.pickTile(p)).toEqual({ x: 1, y: 1, z: 1.5 });
    renderer.destroy();
  });

  it('keeps projected anchors and picking in CSS pixels with continuous linear zoom and crisp pixel rendering', () => {
    const { canvas, ctx, scene } = fixture();
    const onSpeechAnchors = vi.fn();
    const renderer = new IsoRenderer(canvas, scene, { onSpeechAnchors });
    renderer.resize(400, 300, 1.8);
    expect([canvas.width, canvas.height]).toEqual([720, 540]);
    ctx.imageSmoothingEnabled = true;
    renderer.setZoom(3.9);
    for (let t = 0; t <= 1200; t += 16) renderer.renderFrame(t);
    expect(ctx.imageSmoothingEnabled).toBe(false);
    expect(renderer.camera.zoom).toBeCloseTo(MAX_ZOOM, 2);
    const anchor = renderer.getSpeechAnchors()[0]!;
    expect(anchor).toMatchObject({ text: 'Hi!', emote: undefined, isLocal: true });
    expect(onSpeechAnchors).toHaveBeenCalledWith(renderer.getSpeechAnchors());
    const localScreen = worldToScreen(tileToWorldCenter(2, 2, 2), renderer.camera);
    expect(renderer.pickTile(localScreen)).toEqual({ x: 2, y: 2, z: 2 });
    const back = renderer.screenToWorld(localScreen, 2);
    expect(back.x).toBeCloseTo(2.5, 5);
    expect(back.y).toBeCloseTo(2.5, 5);
    expect(back.z).toBe(2);
    renderer.destroy();
  });

  it('tints the world last, and reports the anchors back to front', () => {
    const { canvas, ctx, scene } = fixture();
    scene.players.push({ ...scene.players[0]!, id: 'remote', isLocal: false, position: tileToWorldCenter(0, 0) });
    const renderer = new IsoRenderer(canvas, { ...scene, timeOfDayTint: '#1244' });
    renderer.renderFrame(16);
    expect(ctx.fillRect).toHaveBeenLastCalledWith(0, 0, 400, 300);
    expect(ctx.fillStyle).toBe('#1244');
    expect(renderer.getSpeechAnchors().map(a => a.entityId)).toEqual(['remote', 'local']);
    renderer.destroy();
  });

  it('floats letters over whoever sleeps', () => {
    const { canvas, ctx, scene } = fixture();
    scene.players[0]!.action = 'sleep';
    const renderer = new IsoRenderer(canvas, scene);
    renderer.renderFrame(500);
    expect(ctx.strokeText.mock.calls.some(([text]) => /^z$/i.test(text))).toBe(true);
    renderer.destroy();
  });

  it('owns exactly one animation frame loop, zooms smoothly on wheel/pinch, and releases listeners', () => {
    const { canvas, scene } = fixture();
    const request = vi.fn(() => 123);
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', request);
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const renderer = new IsoRenderer(canvas, scene);
    const listeners = new Map(vi.mocked(canvas.addEventListener).mock.calls.map(([name, fn]) => [name, fn]));
    const wheel = listeners.get('wheel') as (e: Partial<WheelEvent>) => void;
    const beforeWheel = renderer.camera.zoom;
    wheel({ deltaY: -120, preventDefault: vi.fn(), clientX: 210, clientY: 170 });
    // Advance several frames so smooth lerp approaches target zoom
    for (let t = 16; t <= 400; t += 16) renderer.renderFrame(t);
    expect(renderer.camera.zoom).toBeGreaterThan(beforeWheel);
    expect(renderer.camera.zoom).toBeLessThanOrEqual(MAX_ZOOM);

    const pinch = listeners.get('touchmove') as EventListener;
    const beforePinch = renderer.camera.zoom;
    for (const distance of [120, 60]) {
      pinch(Object.assign(new Event('touchmove'), { touches: [{ clientX: 0, clientY: 0 }, { clientX: distance, clientY: 0 }] }));
    }
    for (let t = 416; t <= 800; t += 16) renderer.renderFrame(t);
    expect(renderer.camera.zoom).toBeLessThan(beforePinch);
    expect(renderer.camera.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);

    renderer.start();
    renderer.start();
    expect(request).toHaveBeenCalledTimes(1);
    renderer.stop();
    renderer.start();
    renderer.destroy();
    renderer.start();
    expect(request).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(2);
    for (const [type, fn] of listeners) expect(canvas.removeEventListener).toHaveBeenCalledWith(type, fn);
  });

  it('steps every actor by the ground they cover, and stands them on the idle frame when they stop', async () => {
    const { canvas, ctx, scene } = fixture();
    const sheet = { width: NB3_CELL_WIDTH * NB3_SHEET_COLS, height: NB3_CELL_HEIGHT * NB3_SHEET_ROWS };
    const local = { ...scene.players[0]!, position: { x: 0, y: 0, z: 0 } };
    const partner = { ...local, id: 'partner', isLocal: false, animPhaseOffset: 1.7, position: { x: 0, y: 2, z: 0 } };
    const renderer = new IsoRenderer(canvas, scene, { imageLoader: async () => sheet as HTMLImageElement });
    renderer.renderFrame(0);
    await Promise.resolve();

    /** The sheet columns drawn for the partner and the player, who is sorted last. */
    function draw(seconds: number, action: 'walk' | 'idle') {
      ctx.drawImage.mockClear();
      const at = (actor: typeof local, speed: number) =>
        ({ ...actor, action, position: { ...actor.position, x: seconds * speed } });
      renderer.setScene({
        ...scene, players: [at(local, PLAYER_WALK_SPEED_TILES_PER_SEC), at(partner, OFFLINE_PARTNER_SPEED_TILES_PER_SEC)],
      });
      renderer.renderFrame(seconds * 1000);
      const drawn = new Map(renderer.getSpeechAnchors().map(({ entityId }, i) =>
        [entityId, ctx.drawImage.mock.calls.filter(([image]) => image === sheet)[i]![1] / NB3_CELL_WIDTH]));
      return { local: drawn.get('local'), partner: drawn.get('partner') };
    }

    const seconds = 2;
    const changes = { local: 0, partner: 0 };
    const columns: number[] = [];
    let before = draw(0, 'walk');
    for (let i = 1; i <= seconds * 60; i++) {
      const now = draw(i / 60, 'walk');
      if (now.local !== before.local) {
        changes.local++;
        columns.push(now.local!);
      }
      if (now.partner !== before.partner) changes.partner++;
      before = now;
    }
    expect(columns.slice(0, 6)).toEqual([1, 0, 2, 0, 1, 0]);
    expect(changes.local).toBe(Math.floor(seconds * PLAYER_WALK_SPEED_TILES_PER_SEC / WALK_STRIDE_TILES_PER_FRAME));
    expect(changes.partner).toBe(Math.floor(seconds * OFFLINE_PARTNER_SPEED_TILES_PER_SEC / WALK_STRIDE_TILES_PER_FRAME));
    expect(draw(seconds + 1 / 60, 'idle')).toEqual({ local: 0, partner: 0 });
    renderer.destroy();
  });

  it.each([
    [1, 1],
    [1.8, 1.8],
    [2, 2],
    [2.625, 2],
    [3, 2],
  ])('caps default DPR %s to %s and rounds backing store sizes', (deviceDpr, expectedDpr) => {
    expect(MAX_RENDER_DPR).toBe(2);
    vi.stubGlobal('devicePixelRatio', deviceDpr);
    const { canvas, scene } = fixture();
    Object.assign(canvas, { clientWidth: 412, clientHeight: 915 });

    const renderer = new IsoRenderer(canvas, scene);
    expect([canvas.width, canvas.height]).toEqual([
      Math.round(412 * expectedDpr),
      Math.round(915 * expectedDpr),
    ]);

    // Fractional CSS dimensions round cleanly against the capped DPR.
    renderer.resize(390.4, 844.6);
    expect([canvas.width, canvas.height]).toEqual([
      Math.round(390.4 * expectedDpr),
      Math.round(844.6 * expectedDpr),
    ]);
    renderer.destroy();
  });

  it('falls back to DPR 1 when devicePixelRatio is missing or zero, and respects explicit dpr overrides', () => {
    vi.stubGlobal('devicePixelRatio', 0);
    const { canvas, scene } = fixture();
    const renderer = new IsoRenderer(canvas, scene);
    expect([canvas.width, canvas.height]).toEqual([400, 300]);

    // Explicit dpr above MAX_RENDER_DPR is respected unchanged (including fractional rounding).
    vi.stubGlobal('devicePixelRatio', 3);
    renderer.resize(412, 915, 2.625);
    expect([canvas.width, canvas.height]).toEqual([Math.round(412 * 2.625), Math.round(915 * 2.625)]);

    renderer.resize(400, 300, 3);
    expect([canvas.width, canvas.height]).toEqual([1200, 900]);

    // Omitting dpr returns to the capped default (2 when devicePixelRatio is 3).
    renderer.resize(400, 300);
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
    renderer.destroy();
  });

  it('applies the opening-zoom crisp snap threshold, hub swap, and zoom pivot using the effective DPR', () => {
    vi.stubGlobal('devicePixelRatio', 3);
    const { canvas, scene } = fixture();
    const renderer = new IsoRenderer(canvas, scene);

    // At 292x1000, zoom = fitZoom * 0.92 ≈ 1.399:
    // - Capped default DPR 2: floor(zoom * 2) / 2 = 1.0 <= zoom * 0.87 (stays unsnapped).
    // - Explicit DPR 3: floor(zoom * 3) / 3 = 4/3 > zoom * 0.87 (snaps to 4/3).
    const roomBounds = projectAABBToScreenBounds(
      { xMin: 0, xMax: 3, yMin: 0, yMax: 3, zMin: 0, zMax: 4 },
      logical,
    );
    const unsnappedZoom = fitZoom(roomBounds, 292, 1000) * 0.92;
    expect(Math.floor(unsnappedZoom * 2) / 2).toBeLessThanOrEqual(unsnappedZoom * 0.87);
    expect(Math.floor(unsnappedZoom * 3) / 3).toBeGreaterThan(unsnappedZoom * 0.87);

    renderer.resize(292, 1000);
    expect([canvas.width, canvas.height]).toEqual([584, 2000]);
    expect(renderer.camera.zoom).toBeCloseTo(unsnappedZoom, 6);

    // Hub swap preserves the capped effective DPR (2) and backing size.
    renderer.setScene({ ...scene, hubId: 'other-hub' });
    expect([canvas.width, canvas.height]).toEqual([584, 2000]);
    expect(renderer.camera.zoom).toBeCloseTo(unsnappedZoom, 6);

    // Explicit DPR 3 uses the DPR 3 snap grid and survives a hub swap.
    renderer.resize(292, 1000, 3);
    expect([canvas.width, canvas.height]).toEqual([876, 3000]);
    expect(renderer.camera.zoom).toBeCloseTo(Math.floor(unsnappedZoom * 3) / 3, 6);
    renderer.setScene({ ...scene, hubId: 'third-hub' });
    expect([canvas.width, canvas.height]).toEqual([876, 3000]);
    expect(renderer.camera.zoom).toBeCloseTo(Math.floor(unsnappedZoom * 3) / 3, 6);

    // Zoom pivot remains stable in CSS pixels under capped default DPR 2.
    renderer.resize(400, 300);
    const pivot = { x: 260, y: 175 };
    const worldUnderPivot = renderer.screenToWorld(pivot, 0);
    renderer.setZoom(2.2, pivot);
    for (let t = 16; t <= 1200; t += 16) renderer.renderFrame(t);
    const projectedAfterZoom = worldToScreen(worldUnderPivot, renderer.camera);
    expect(Math.abs(projectedAfterZoom.x - pivot.x)).toBeLessThanOrEqual(1 / MAX_RENDER_DPR + 1e-6);
    expect(Math.abs(projectedAfterZoom.y - pivot.y)).toBeLessThanOrEqual(1 / MAX_RENDER_DPR + 1e-6);
    renderer.destroy();
  });
});

describe('IsoRenderer live room animations', () => {
  const ANIM_A_URL = 'anim-a.webp';
  const ANIM_B_URL = 'anim-b.webp';
  const FRONT_URL = 'front-occluder.webp';

  const loadAnimImage: ImageLoader = async (src): Promise<SpriteImage> => {
    if (src === ANIM_A_URL) return pixelImage(src, 64, 64, (x, y) => (y > 28 ? [90, 50, 35, 255] : [40, 140, 60, 255]));
    if (src === ANIM_B_URL) return pixelImage(src, 64, 64, () => [70, 55, 45, 255]);
    if (src === FRONT_URL) return pixelImage(src, 64, 64, () => [20, 30, 190, 255]);
    return loadPixelImage(src);
  };

  function makeAnimatedProp(
    id: string,
    x: number,
    y: number,
    animation: RoomAnimationConfig,
    spriteUrl = ANIM_A_URL,
  ): MapObjectPlacement {
    const aabb = footprintToAABB(x, y, 0, { width: 1.5, depth: 1.5, height: 2.5 });
    const screenBounds = projectAABBToScreenBounds(aabb, logical);
    return {
      id,
      assetId: id,
      spriteUrl,
      levelId: 'ground',
      layer: 'world',
      anchor: 'bottom_center',
      flipX: false,
      solid: true,
      shadow: 'box',
      aabb,
      pitch: 0,
      screenBounds,
      sprite: {
        left: screenBounds.left,
        top: screenBounds.top,
        width: screenBounds.right - screenBounds.left,
        height: screenBounds.bottom - screenBounds.top,
      },
      animation,
    };
  }

  function diffPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) n++;
    }
    return n;
  }

  it('animates actor-free frames, matches direct fallback, avoids double draws on overlapping clips, and occludes behind foreground objects', async () => {
    vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches: false }) });
    const fire = makeAnimatedProp('hearth', 3, 3, { kind: 'flicker', points: [[0.5, 0.6]], radius: 0.35, periodMs: 900 }, ANIM_B_URL);
    const tea = makeAnimatedProp('tea', 3.4, 3.2, { kind: 'steam', points: [[0.5, 0.2]], rise: 0.45, periodMs: 2400 }, ANIM_A_URL);
    const front = {
      ...wallInFront(FRONT_URL),
      id: 'occluder',
      aabb: footprintToAABB(4.4, 3.0, 0, { width: 1.4, depth: 1.4, height: 3.2 }),
    };
    front.screenBounds = projectAABBToScreenBounds(front.aabb, logical);
    front.sprite = {
      left: front.screenBounds.left,
      top: front.screenBounds.top,
      width: front.screenBounds.right - front.screenBounds.left,
      height: front.screenBounds.bottom - front.screenBounds.top,
    };

    const scene = roomScene([fire, tea, front]);

    // Compare cached vs direct painting on an actor-free frame.
    const cachedScreen = new PixelCanvas(320, 260);
    const drawObjectSpy = vi.spyOn(ModularHubArt.prototype, 'drawObject');
    const cachedRenderer = new IsoRenderer(cachedScreen.asCanvas(), scene, {
      imageLoader: loadAnimImage,
      canvasFactory: createPixelCanvas,
    });
    cachedRenderer.resize(320, 260, 1);
    await arrive();
    for (let i = 0; i < 8; i++) cachedRenderer.renderFrame(i * 16);

    drawObjectSpy.mockClear();
    cachedRenderer.renderFrame(450);
    const snapA = new Uint8ClampedArray(cachedScreen.pixels);

    // Overlapping animated clips draw each animated placement at most ONCE (no per-rect double draw).
    const drawnIds = drawObjectSpy.mock.calls.map(([, placement]) => placement.id);
    expect(drawnIds.filter(id => id === 'hearth')).toHaveLength(1);
    expect(drawnIds.filter(id => id === 'tea')).toHaveLength(1);

    // Advance timestamp -> live pixels visibly change even with zero actors.
    cachedRenderer.renderFrame(1150);
    const snapB = new Uint8ClampedArray(cachedScreen.pixels);
    expect(diffPixels(snapA, snapB)).toBeGreaterThan(20);

    // Foreground occluder stays pure foreground blue in front of overlapping animation.
    const frontCenter = worldToScreen({ x: 5.1, y: 3.7, z: 1.5 }, cachedRenderer.camera);
    expect(cachedScreen.at(frontCenter.x, frontCenter.y)).toEqual([20, 30, 190, 255]);

    // Direct fallback matches cached pixels at the exact same timestamp.
    drawObjectSpy.mockRestore();
    const directSpy = vi.spyOn(ModularHubArt.prototype, 'drawStill').mockReturnValue(false);
    const directScreen = new PixelCanvas(320, 260);
    const directRenderer = new IsoRenderer(directScreen.asCanvas(), scene, {
      imageLoader: loadAnimImage,
      canvasFactory: createPixelCanvas,
    });
    directRenderer.resize(320, 260, 1);
    await arrive();
    directRenderer.renderFrame(1150);
    expect(diffPixels(snapB, directScreen.pixels)).toBe(0);

    directSpy.mockRestore();
    cachedRenderer.destroy();
    directRenderer.destroy();
  });

  it('draws rising steam peeking into the viewport even when the emitter sprite body is clipped off-screen', async () => {
    vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches: false }) });
    const steamProp = makeAnimatedProp(
      'edge_tea',
      4,
      4,
      { kind: 'steam', points: [[0.5, 0.05]], rise: 0.55, periodMs: 2000 },
      ANIM_B_URL,
    );
    // Position the prop right below the bottom edge of a small viewport so only its rising steam enters.
    const scene = roomScene([steamProp]);
    const screen = new PixelCanvas(220, 140);
    const renderer = new IsoRenderer(screen.asCanvas(), scene, {
      imageLoader: loadAnimImage,
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(220, 140, 1);
    await arrive();
    // Zoom in so camera moves above the emitter and only steam tip overlaps the viewport.
    const tipWorld = { x: steamProp.sprite.left + steamProp.sprite.width * 0.5, y: steamProp.sprite.top - 12 };
    const layout = tileRoom([steamProp]);
    layout.bounds = {
      left: tipWorld.x - 80,
      right: tipWorld.x + 80,
      top: tipWorld.y - 80,
      bottom: steamProp.sprite.top - 2,
    };
    renderer.setScene({ ...scene, modularLayout: layout });
    renderer.resize(220, 140, 1);
    for (let i = 0; i < 6; i++) renderer.renderFrame(i * 16);

    // Sample several phases across the steam cycle; visible pixels inside the viewport must change as steam rises.
    renderer.renderFrame(200);
    const p1 = new Uint8ClampedArray(screen.pixels);
    renderer.renderFrame(700);
    const p2 = new Uint8ClampedArray(screen.pixels);
    renderer.renderFrame(1200);
    const p3 = new Uint8ClampedArray(screen.pixels);
    expect(diffPixels(p1, p2) + diffPixels(p2, p3)).toBeGreaterThan(5);
    renderer.destroy();
  });

  it('keeps picking geometry stable (steam and glow never block pet taps) and renders held previews stationary', async () => {
    vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches: false }) });
    const fire = makeAnimatedProp('lamp_fire', 4, 4, { kind: 'flicker', points: [[0.5, 0.1]], radius: 0.45, periodMs: 900 }, ANIM_B_URL);
    // Place pet just behind/above the sprite top where the glow halo reaches, outside the solid sprite itself.
    const pet = makePet('cat', { id: 'peek-cat', position: { x: 2.0, y: 2.0, z: 0 }, groundZ: 0 });
    const scene = roomScene([fire], { pets: [pet] });

    const screen = new PixelCanvas(320, 260);
    const renderer = new IsoRenderer(screen.asCanvas(), scene, {
      imageLoader: loadAnimImage,
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(320, 260, 1);
    await arrive();
    for (let i = 0; i < 6; i++) renderer.renderFrame(i * 16);

    const petPt = worldToScreen(pet.position, renderer.camera);
    expect(renderer.pickPet({ x: petPt.x, y: petPt.y - 16 * renderer.camera.zoom })).toBe('peek-cat');

    // Held preview uses drawObject without livePose (ordinary stationary sprite).
    const heldCanvas = new PixelCanvas(320, 260).asCanvas();
    const held: HeldItem = {
      at: { x: 2, y: 2, z: 0 },
      ok: true,
      footprint: { width: 1, depth: 1 },
      cells: [{ x: 2, y: 2, width: 1, depth: 1, ok: true }],
      objects: [fire],
      furniture: [],
      lift: 8,
    };
    const drawObjectSpy = vi.spyOn(ModularHubArt.prototype, 'drawObject');
    renderer.drawHeld(heldCanvas, held, 500);
    expect(drawObjectSpy).toHaveBeenCalledWith(expect.anything(), fire, expect.anything());
    expect(drawObjectSpy.mock.calls[0]!.length).toBe(3);

    drawObjectSpy.mockRestore();
    renderer.destroy();
  });

  it('stays pixel-identical across distant timestamps under prefers-reduced-motion', async () => {
    vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches: true }) });
    const fire = makeAnimatedProp('f', 2, 2, { kind: 'flicker', points: [[0.5, 0.5]], radius: 0.3, periodMs: 900 }, ANIM_B_URL);
    const steam = makeAnimatedProp('s', 4, 2, { kind: 'steam', points: [[0.5, 0.3]], rise: 0.4, periodMs: 2400 }, ANIM_A_URL);
    const leaf = makeAnimatedProp('l', 2, 4, { kind: 'foliage', pivot: [0.5, 0.5], amplitude: 0.03, periodMs: 5000 }, ANIM_A_URL);
    const lamp = makeAnimatedProp('p', 4, 4, { kind: 'pendant', pivot: [0.5, 0], amplitude: 0.03, periodMs: 4000, radius: 0.3 }, ANIM_B_URL);

    const screen = new PixelCanvas(320, 260);
    const renderer = new IsoRenderer(screen.asCanvas(), roomScene([fire, steam, leaf, lamp]), {
      imageLoader: loadAnimImage,
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(320, 260, 1);
    await arrive();
    for (let i = 0; i < 8; i++) renderer.renderFrame(i * 16);

    renderer.renderFrame(1000);
    const a = new Uint8ClampedArray(screen.pixels);
    renderer.renderFrame(12_345);
    const b = new Uint8ClampedArray(screen.pixels);
    renderer.renderFrame(987_654);
    const c = new Uint8ClampedArray(screen.pixels);
    expect(diffPixels(a, b)).toBe(0);
    expect(diffPixels(b, c)).toBe(0);
    renderer.destroy();
  });

  it('runs 120 warm frames with live motion and changing timeOfDayTint with ZERO chunk paints, overview builds, repairs, or cache resets, and cleans up after terraforming edits', async () => {
    vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches: false }) });
    const fire = makeAnimatedProp('hearth', 2, 2, { kind: 'flicker', points: [[0.5, 0.6]], radius: 0.35, periodMs: 900 }, ANIM_B_URL);
    const leaf = makeAnimatedProp('plant', 4, 3, { kind: 'foliage', pivot: [0.5, 0.45], amplitude: 0.03, periodMs: 4000 }, ANIM_A_URL);
    const tea = makeAnimatedProp('tea', 3, 5, { kind: 'steam', points: [[0.5, 0.25]], rise: 0.4, periodMs: 2500 }, ANIM_A_URL);
    const baseScene = roomScene([fire, leaf, tea]);

    const trackedCanvases: { width: number; height: number; clips: number; draws: number }[] = [];
    const trackedFactory = (width: number, height: number) => {
      const canvas = new PixelCanvas(width, height);
      const entry = { width, height, clips: 0, draws: 0 };
      const ctx = canvas.getContext();
      const origClip = ctx.clip.bind(ctx);
      const origDraw = ctx.drawImage.bind(ctx);
      ctx.clip = () => {
        entry.clips++;
        origClip();
      };
      ctx.drawImage = (...args: Parameters<typeof origDraw>) => {
        entry.draws++;
        return origDraw(...args);
      };
      trackedCanvases.push(entry);
      return canvas.asCanvas();
    };

    const screen = new PixelCanvas(320, 260);
    const renderer = new IsoRenderer(screen.asCanvas(), baseScene, {
      imageLoader: loadAnimImage,
      canvasFactory: trackedFactory,
    });
    renderer.resize(320, 260, 1);
    await arrive();

    // Warm up all visible chunks, overview, floor tiles, and glow sprite.
    for (let i = 0; i < 16; i++) renderer.renderFrame(i * 16);
    const canvasesBefore = trackedCanvases.length;
    expect(trackedCanvases.some(c => c.width === CHUNK_SIZE && c.height === CHUNK_SIZE)).toBe(true);
    for (const c of trackedCanvases) {
      c.clips = 0;
      c.draws = 0;
    }

    // Advance 120 frames with advancing live animation AND changing time-of-day tint.
    let changedFrameCount = 0;
    let prev = new Uint8ClampedArray(screen.pixels);
    for (let f = 1; f <= 120; f++) {
      const tint = f % 20 < 10 ? `rgba(255, 147, 79, ${(0.02 + (f % 10) * 0.01).toFixed(3)})` : undefined;
      renderer.setScene({ ...baseScene, timeOfDayTint: tint });
      renderer.renderFrame(500 + f * 33);
      // Compare only consecutive untinted frames to isolate object motion.
      if (f % 20 > 10 && diffPixels(prev, screen.pixels) > 0) changedFrameCount++;
      prev = new Uint8ClampedArray(screen.pixels);
    }

    expect(changedFrameCount).toBeGreaterThan(20);
    // ZERO new canvases (chunks, overviews, or scratch), ZERO chunk clips/repaints, ZERO cache draws!
    expect(trackedCanvases.length).toBe(canvasesBefore);
    expect(trackedCanvases.every(c => c.clips === 0 && c.draws === 0)).toBe(true);

    // Legitimate terraforming edit: move `hearth` far away -> old spot has zero stale pixels or glow!
    const movedFire = makeAnimatedProp('hearth', 6, 5, fire.animation!, ANIM_B_URL);
    renderer.setScene(roomScene([movedFire, leaf, tea]));
    renderer.renderFrame(6000);
    const movedSnap = new Uint8ClampedArray(screen.pixels);

    // Compare against a fresh renderer where `hearth` was always at (6, 5) — must match pixel-for-pixel!
    const freshScreen = new PixelCanvas(320, 260);
    const freshRenderer = new IsoRenderer(freshScreen.asCanvas(), roomScene([movedFire, leaf, tea]), {
      imageLoader: loadAnimImage,
      canvasFactory: createPixelCanvas,
    });
    freshRenderer.resize(320, 260, 1);
    await arrive();
    for (let i = 0; i < 12; i++) freshRenderer.renderFrame(i * 16);
    freshRenderer.renderFrame(6000);
    expect(diffPixels(movedSnap, freshScreen.pixels)).toBe(0);

    // Delete `hearth` completely -> matches a fresh room without `hearth` with 0 stale pixels!
    renderer.setScene(roomScene([leaf, tea]));
    renderer.renderFrame(6500);
    freshRenderer.setScene(roomScene([leaf, tea]));
    freshRenderer.renderFrame(6500);
    expect(diffPixels(screen.pixels, freshScreen.pixels)).toBe(0);

    renderer.destroy();
    freshRenderer.destroy();
  }, 20_000);
});
