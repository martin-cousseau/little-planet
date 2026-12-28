import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEPTH_FOOT_BIAS, isDepthOccluded, IsoRenderer } from '../renderer';
import { MAX_ZOOM, MIN_ZOOM, tileToWorldCenter, worldToScreen } from '../isoMath';
import { NB3_CELL_HEIGHT, NB3_CELL_WIDTH, NB3_SHEET_COLS, NB3_SHEET_ROWS } from '../paperDoll';
import { OFFLINE_PARTNER_SPEED_TILES_PER_SEC } from '../offlinePartnerAi';
import { PLAYER_WALK_SPEED_TILES_PER_SEC, WALK_STRIDE_TILES_PER_FRAME } from '../pathfinding';
import type { WorldSceneState } from '../types';

function fixture() {
  const scene: WorldSceneState = {
    hubId: 'grid', renderMode: 'modular_grid', gridWidth: 3, gridHeight: 3,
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
    fillStyle: '',
  };
  const canvas = {
    clientWidth: 400, clientHeight: 300, getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  } as unknown as HTMLCanvasElement;
  return { canvas, ctx, scene };
}

afterEach(() => vi.unstubAllGlobals());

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

  it('draws both shell passes with low and high actors on either side of the overlay, then tint', async () => {
    const { canvas, ctx, scene } = fixture();
    const imageLoader = vi.fn(async (src: string) => ({ src, width: 128, height: 128 }) as HTMLImageElement);
    scene.players.push({ ...scene.players[0]!, id: 'remote', isLocal: false, position: tileToWorldCenter(0, 0) });
    const renderer = new IsoRenderer(canvas, {
      ...scene, renderMode: 'shell_hybrid', cleanPlateUrl: 'plate.png', topOverlayUrl: 'overlay.png', plate: { width: 128, height: 128, originX: 64, originY: 64, scale: 1, building: { left: 0, top: 0, right: 128, bottom: 128 } },
      topOverlayElevationBand: 2, timeOfDayTint: '#1244',
    }, { imageLoader });
    renderer.renderFrame(0);
    await Promise.resolve();
    ctx.fillRect.mockClear();
    renderer.renderFrame(16);
    expect(ctx.drawImage.mock.calls.some(([image]) => image.src === 'plate.png')).toBe(true);
    expect(ctx.drawImage.mock.calls.some(([image]) => image.src === 'overlay.png')).toBe(true);
    expect(ctx.fillRect).toHaveBeenLastCalledWith(0, 0, 400, 300);
    expect(renderer.getSpeechAnchors().map(a => a.entityId)).toEqual(['remote', 'local']);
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

  it('evaluates 16-bit foot-row depth occlusion with foot bias and overhead beams', () => {
    // Non-occluding floor/background (D === 0)
    expect(isDepthOccluded(0, false, 350, 0)).toBe(false);
    // Wall/tree base in front of avatar (D > avatarFootRow + DEPTH_FOOT_BIAS)
    expect(isDepthOccluded(410, false, 350, 0)).toBe(true);
    // Curb right next to feet within foot bias does not z-fight
    expect(isDepthOccluded(350 + DEPTH_FOOT_BIAS, false, 350, 0)).toBe(false);
    // Wall behind avatar (D < avatarFootRow)
    expect(isDepthOccluded(280, false, 350, 0)).toBe(false);
    // Overhead beam occludes ground actor, not mezzanine actor
    expect(isDepthOccluded(220, true, 350, 0)).toBe(true);
    expect(isDepthOccluded(220, true, 230, 4.9)).toBe(false);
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
});
