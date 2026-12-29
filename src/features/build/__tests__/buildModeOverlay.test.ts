// @vitest-environment happy-dom
import { act, createElement, type RefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { screenToWorld, type CameraState } from '@/engine/isoMath';
import { furnitureKey } from '@/engine/layout/ops';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import type { WorldView } from '@/features/shared/worldView';
import { BuildModeOverlay } from '../BuildModeOverlay';
import { useBuildStore } from '../buildStore';
import { mapScene } from '../mapScene';

const room = createAtriumWorld().scene.modularLayout;
const CAMERA: CameraState = { originX: 400, originY: 120, zoom: 1 };

function makeViewRef(): RefObject<WorldView | null> {
  return {
    current: {
      screenToWorld: (screen, z = 0) => screenToWorld(screen, CAMERA, z),
      pickTile: () => ({ x: 22, y: 24, z: 0 }),
      pickPet: () => null,
    },
  };
}

describe('BuildModeOverlay (LIT-86: canvas-native furniture, zero placed DOM images)', () => {
  let mounted: Awaited<ReturnType<typeof mount>> | null = null;

  beforeEach(() => {
    const store = useBuildStore.getState();
    store.reset();
  });

  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    useBuildStore.getState().reset();
  });

  it('renders ZERO DOM nodes when Build Mode is closed, even with placed furniture and rugs', async () => {
    const store = useBuildStore.getState();
    store.enter();
    store.selectCatalogItem('lp2_linen_sofa');
    store.placeAt(20, 24);
    store.selectCatalogItem('lp2_round_rug');
    store.placeAt(20, 24);
    store.done();

    expect(useBuildStore.getState().placements).toHaveLength(2);
    expect(useBuildStore.getState().buildModeActive).toBe(false);

    mounted = await mount(createElement(BuildModeOverlay, { view: makeViewRef() }));

    expect(mounted.container.innerHTML).toBe('');
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);
  });

  it('renders NO placed-furniture <img> nodes in Build Mode while keeping invisible hit buttons, selection ring, handles, and move-ghost canvas hiding', async () => {
    const store = useBuildStore.getState();
    store.enter();
    store.selectCatalogItem('lp2_linen_sofa');
    const sofa = store.placeAt(20, 24)!;
    store.selectCatalogItem('lp2_round_rug');
    store.placeAt(20, 24);
    store.select(null);

    mounted = await mount(createElement(BuildModeOverlay, { view: makeViewRef() }));

    // Placed items render natively on <canvas>; BuildModeOverlay has ZERO <img> tags!
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);

    // Invisible hit targets still allow selecting placed items.
    const sofaHit = byLabel('Select Linen sofa');
    const rugHit = byLabel('Select Round rug');
    expect(sofaHit).not.toBeNull();
    expect(rugHit).not.toBeNull();

    await click(sofaHit);
    expect(useBuildStore.getState().selectedKey).toBe(furnitureKey(sofa.id));
    // Only the ring appears around the selected item, still zero placed-furniture <img> tags.
    expect(mounted.container.querySelectorAll('[data-tone="selected"]')).toHaveLength(1);
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);

    // Take it in hand and aim with the mouse -> ghost appears, original hidden from engine furniture.
    await act(async () => { useBuildStore.getState().startMoving(); });
    expect(useBuildStore.getState().moving).toBe(true);

    const surface = mounted.container.querySelector<HTMLElement>('[data-build-surface]');
    expect(surface).not.toBeNull();

    // Dispatch mouse pointermove to aim the move ghost.
    await act(async () => {
      const moveEvent = new PointerEvent('pointermove', {
        bubbles: true,
        clientX: 400,
        clientY: 200,
        pointerType: 'mouse',
      });
      surface!.dispatchEvent(moveEvent);
    });

    // The engine shows the map without it for as long as it is in hand.
    const shown = () => mapScene(useBuildStore.getState(), room).furniture.map(({ id }) => id);
    expect(shown()).not.toContain(sofa.id);
    // The item in hand is on a canvas too. The overlay only has what takes the pointer.
    const ghost = mounted.container.querySelector('[data-build-ghost]');
    expect(ghost?.querySelector('[data-ghost-hit]')).not.toBeNull();
    expect(mounted.container.querySelector('canvas[data-held-canvas]')).not.toBeNull();
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);

    // Cancelling restores the original on canvas.
    await act(async () => { useBuildStore.getState().stepBack(); });
    expect(shown()).toContain(sofa.id);
    expect(mounted.container.querySelector('canvas')).toBeNull();

    // Exiting Build Mode removes all BuildModeOverlay DOM nodes.
    await act(async () => {
      useBuildStore.getState().done();
    });
    expect(mounted.container.innerHTML).toBe('');
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);
  });
});
