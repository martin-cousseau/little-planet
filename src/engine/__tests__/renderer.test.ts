import { afterEach, describe, expect, it, vi } from 'vitest';
import { IsoRenderer } from '../renderer';
import { tileToWorldCenter, worldToScreen } from '../isoMath';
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

  it('keeps projected anchors and picking in CSS pixels at rounded DPR and integer zoom', () => {
    const { canvas, ctx, scene } = fixture();
    const onSpeechAnchors = vi.fn();
    const renderer = new IsoRenderer(canvas, scene, { onSpeechAnchors });
    renderer.resize(400, 300, 1.8);
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
    expect(ctx.imageSmoothingEnabled).toBe(false);
    ctx.imageSmoothingEnabled = true;
    renderer.setZoom(3.9);
    renderer.renderFrame(0);
    expect(ctx.imageSmoothingEnabled).toBe(false);
    expect(ctx.scale).toHaveBeenCalledWith(4, 4);
    expect(renderer.getSpeechAnchors()[0]).toMatchObject({
      screenX: 200, screenY: 150 - 64 * 4, text: 'Hi!', emote: undefined, isLocal: true,
    });
    expect(onSpeechAnchors).toHaveBeenCalledWith(renderer.getSpeechAnchors());
    expect(renderer.pickTile({ x: 200, y: 150 })).toEqual({ x: 2, y: 2, z: 2 });
    expect(renderer.screenToWorld({ x: 200, y: 150 }, 2)).toEqual(tileToWorldCenter(2, 2, 2));
    const local = scene.players[0]!;
    local.position = tileToWorldCenter(1, 2);
    renderer.renderFrame(16);
    const x = worldToScreen(local.position, renderer.camera).x;
    expect(x).toBeGreaterThan(200 - 64);
    expect(x).toBeLessThan(200);
    renderer.destroy();
  });

  it('draws both shell passes with low and high actors on either side of the overlay, then tint', async () => {
    const { canvas, ctx, scene } = fixture();
    const imageLoader = vi.fn(async (src: string) => ({ src, width: 128, height: 128 }) as HTMLImageElement);
    scene.players.push({ ...scene.players[0]!, id: 'remote', isLocal: false, position: tileToWorldCenter(0, 0) });
    const renderer = new IsoRenderer(canvas, {
      ...scene, renderMode: 'shell_hybrid', cleanPlateUrl: 'plate.png', topOverlayUrl: 'overlay.png',
      topOverlayElevationBand: 2, timeOfDayTint: '#1244',
    }, { imageLoader });
    renderer.renderFrame(0);
    await Promise.resolve();
    ctx.fillRect.mockClear();
    renderer.renderFrame(16);
    expect(imageLoader).toHaveBeenCalledTimes(2);
    expect(ctx.drawImage.mock.calls.map(([image]) => image.src)).toEqual(['plate.png', 'overlay.png']);
    const [plate, overlay] = ctx.drawImage.mock.invocationCallOrder;
    const rects = ctx.fillRect.mock.invocationCallOrder;
    expect(rects[0]).toBeGreaterThan(plate!);
    expect(rects[0]).toBeLessThan(overlay!);
    expect(rects.at(-2)).toBeGreaterThan(overlay!);
    expect(ctx.fillRect).toHaveBeenLastCalledWith(0, 0, 400, 300);
    expect(renderer.getSpeechAnchors().map(a => a.entityId)).toEqual(['remote', 'local']);
    renderer.destroy();
  });

  it('owns exactly one animation frame loop and releases wheel and pinch listeners', () => {
    const { canvas, scene } = fixture();
    const request = vi.fn(() => 123);
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', request);
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const renderer = new IsoRenderer(canvas, scene);
    const listeners = new Map(vi.mocked(canvas.addEventListener).mock.calls.map(([name, fn]) => [name, fn]));
    const wheel = listeners.get('wheel') as (e: Partial<WheelEvent>) => void;
    wheel({ deltaY: -1, preventDefault: vi.fn(), clientX: 210, clientY: 170 });
    expect(renderer.camera.zoom).toBe(3);
    const pinch = listeners.get('touchmove') as EventListener;
    for (const distance of [120, 40]) {
      pinch(Object.assign(new Event('touchmove'), { touches: [{ clientX: 0, clientY: 0 }, { clientX: distance, clientY: 0 }] }));
    }
    expect(renderer.camera.zoom).toBe(1);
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
});
