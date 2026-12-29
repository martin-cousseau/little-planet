import { vi } from 'vitest';
import { createAtriumWorld } from '../atriumWorld';
import type { WorldPoint } from '../isoMath';
import { IsoRenderer } from '../renderer';
import type { PlayerEntity, WorldSceneState } from '../types';

/** The heights of the floors in the default room. The loft lies above the ground. */
export const GROUND = 0;
export const LOUNGE = 0.686;
export const LOFT = 4.899;

export function playerAt(position: WorldPoint, isLocal = true): PlayerEntity {
  return {
    id: isLocal ? 'local' : 'partner', displayName: '', isLocal, position,
    velocity: { vx: 0, vy: 0 }, action: 'idle', facing: 'S', animPhaseOffset: 0,
    outfit: { body: 'base', skin: 'base', pants: 'base', shoes: 'base', top: 'base', hair: null },
  };
}

function context() {
  const gradient = { addColorStop: vi.fn() };
  const ignore = () => {};
  const own: Record<string, unknown> = {
    createRadialGradient: () => gradient, createLinearGradient: () => gradient,
    getImageData: (_x: number, _y: number, width: number, height: number) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
  };
  // Where something is painted does not matter here, only what is seen where.
  return new Proxy(own, { get: (target, name: string) => target[name] ?? ignore });
}

/** The real renderer with the default room in it, once it can be seen. Destroy it at the end. */
export async function openHub(players: PlayerEntity[], more: Partial<WorldSceneState> = {}) {
  const ctx = context();
  const canvas = {
    clientWidth: 1600, clientHeight: 1200, getContext: () => ctx, getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  } as unknown as HTMLCanvasElement;
  const scene: WorldSceneState = { ...createAtriumWorld().scene, ...more, players };
  const renderer = new IsoRenderer(canvas, scene, {
    imageLoader: async (src) => ({ src, width: 512, height: 512 }) as HTMLImageElement,
    canvasFactory: (width, height) => {
      const own = context();
      return { width, height, getContext: () => own } as unknown as HTMLCanvasElement;
    },
  });
  renderer.resize(1600, 1200, 1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  renderer.renderFrame(0);
  return { renderer, scene };
}
