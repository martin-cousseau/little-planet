// @vitest-environment happy-dom
import { act, createElement, type RefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { screenToWorld, type CameraState } from '@/engine/isoMath';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import type { WorldView } from '@/features/shared/worldView';
import { BuildModeOverlay } from '../BuildModeOverlay';
import { useBuildStore } from '../buildStore';
import { toEngineFurniture } from '../nb3Furniture';

const { grid } = createAtriumWorld();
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
    store.setGrid(grid);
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

    mounted = await mount(createElement(BuildModeOverlay, { view: makeViewRef(), grid }));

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
    store.selectPlacement(null);

    mounted = await mount(createElement(BuildModeOverlay, { view: makeViewRef(), grid }));

    // Placed items render natively on <canvas>; BuildModeOverlay has ZERO <img> tags!
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);

    // Invisible hit targets still allow selecting placed items.
    const sofaHit = byLabel('Select Linen sofa');
    const rugHit = byLabel('Select Round rug');
    expect(sofaHit).not.toBeNull();
    expect(rugHit).not.toBeNull();

    await click(sofaHit);
    expect(useBuildStore.getState().selectedPlacementId).toBe(sofa.id);
    // Handles toolbar appears for selected item, still zero placed-furniture <img> tags.
    expect(byLabel('Rotate')).not.toBeNull();
    expect(byLabel('Move')).not.toBeNull();
    expect(byLabel('Remove')).not.toBeNull();
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);

    // Start moving and aim with mouse over build surface -> ghost appears, original hidden from engine furniture.
    await click(byLabel('Move'));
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

    const { placements, hiddenPlacementId } = useBuildStore.getState();
    expect(hiddenPlacementId).toBe(sofa.id);
    // Engine furniture list excludes the original while moving (ghost only).
    const engineFurniture = toEngineFurniture(placements, hiddenPlacementId);
    expect(engineFurniture.map((f) => f.id)).not.toContain(sofa.id);
    // Ghost preview renders inside [data-build-ghost] ONLY.
    const ghost = mounted.container.querySelector('[data-build-ghost]');
    expect(ghost).not.toBeNull();
    expect(ghost?.querySelectorAll('img')).toHaveLength(1);
    // Zero non-ghost <img> tags exist anywhere in BuildModeOverlay.
    const nonGhostImgs = [...mounted.container.querySelectorAll('img')].filter(
      (img) => !img.closest('[data-build-ghost]'),
    );
    expect(nonGhostImgs).toHaveLength(0);

    // Leaving the build surface (React maps onPointerLeave from bubbling pointerout) restores the original on canvas.
    await act(async () => {
      surface!.dispatchEvent(
        new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: null }),
      );
    });
    expect(useBuildStore.getState().hiddenPlacementId).toBeNull();
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);

    // Exiting Build Mode removes all BuildModeOverlay DOM nodes.
    await act(async () => {
      useBuildStore.getState().done();
    });
    expect(mounted.container.innerHTML).toBe('');
    expect(mounted.container.querySelectorAll('img')).toHaveLength(0);
  });
});
