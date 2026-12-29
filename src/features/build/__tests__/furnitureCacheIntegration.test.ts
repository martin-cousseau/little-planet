import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { worldToScreen } from '@/engine/isoMath';
import { ModularHubArt } from '@/engine/modularHubArt';
import type { SpriteImage } from '@/engine/paperDoll';
import { logical } from '@/engine/pixelBlock';
import { IsoRenderer } from '@/engine/renderer';
import { createPixelCanvas, PixelCanvas, pixelImage } from '@/engine/__tests__/pixelCanvas';
import { arrive } from '@/engine/__tests__/tileRoom';
import { useBuildStore } from '../buildStore';
import { mapScene } from '../mapScene';
import { FakeDatabase, LIVE_SCOPE, mockLayoutBackend, placed, testId } from './layoutBackend';

vi.mock('server-only', () => ({}));

const store = useBuildStore.getState;
const furnitureKey = (id: string) => `u:${id}`;
const centerPt = worldToScreen({ x: 21, y: 22, z: 0 }, logical);
/** Focused bounds covering tiles (18..25, 16..27) so software PixelCanvas runs fast. */
const FOCUS_BOUNDS = {
  left: centerPt.x - 240,
  right: centerPt.x + 240,
  top: centerPt.y - 200,
  bottom: centerPt.y + 200,
};

/** Deterministic pixel images for all map & furniture URLs so real pixels can be verified. */
function makeImageLoader() {
  const cache = new Map<string, SpriteImage>();
  return async (url: string): Promise<SpriteImage> => {
    let img = cache.get(url);
    if (!img) {
      const hash = [...url].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 17);
      const isFurn = url.includes('/assets/furniture/');
      img = pixelImage(
        url,
        isFurn ? 64 : 32,
        isFurn ? 64 : 32,
        (x, y) => (isFurn && (x < 4 || y < 4 || x > 59 || y > 59)
          ? null
          : [(hash & 127) + 100, ((hash >> 7) & 127) + 60, ((hash >> 14) & 127) + 50, 255]),
      );
      cache.set(url, img);
    }
    return img;
  };
}

function pixelDiffs(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let diffs = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) diffs++;
  }
  return diffs;
}

describe('Build Mode + ModularHubArt furniture chunk cache integration', () => {
  let world = createAtriumWorld();
  let database: FakeDatabase;
  let backend: ReturnType<typeof mockLayoutBackend>;

  beforeEach(() => {
    world = createAtriumWorld();
    database = new FakeDatabase();
    backend = mockLayoutBackend(database);
    // Keep ambient room sway stationary across timestamps so exact furniture-cache pixel diffs remain deterministic.
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    store().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function mountRenderer() {
    const screen = new PixelCanvas(240, 180);
    let lastEdits = store().edits;
    let focusedLayout = { ...world.scene.modularLayout!, bounds: FOCUS_BOUNDS };
    const makeScene = () => {
      const state = store();
      if (state.edits && state.edits !== lastEdits) {
        lastEdits = state.edits;
        world = createAtriumWorld(state.edits);
        focusedLayout = { ...world.scene.modularLayout!, bounds: FOCUS_BOUNDS };
      }
      const mapped = mapScene(state, focusedLayout);
      return {
        ...world.scene,
        ...mapped,
        modularLayout: mapped.modularLayout ? { ...mapped.modularLayout, bounds: FOCUS_BOUNDS } : focusedLayout,
        players: [],
        pets: [],
      };
    };

    const renderer = new IsoRenderer(screen.asCanvas(), makeScene(), {
      imageLoader: makeImageLoader(),
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(240, 180, 1);
    await arrive();
    let t = 0;
    const render = (frames = 1) => {
      for (let i = 0; i < frames; i++) {
        t += 16;
        renderer.setScene(makeScene());
        renderer.renderFrame(t);
      }
      return new Uint8ClampedArray(screen.pixels);
    };
    render(8);
    return { renderer, screen, render };
  }

  it('hides picked-up items from the cache immediately, does not dirty chunks during pointer movement, restores on cancel, and bakes on drop/undo/redo', async () => {
    await store().hydrate(LIVE_SCOPE);
    store().enter();
    const { renderer, render } = await mountRenderer();

    const emptyPixels = render(2);
    const setFurnitureSpy = vi.spyOn(ModularHubArt.prototype, 'setFurniture');

    // 1. Place a sofa on open ground floor -> requests sprite on demand, bakes into cache on arrival.
    // Gate commit acknowledgement separately so image arrival and revision ack are verified independently.
    let releaseCommit = () => {};
    const commitGate = new Promise<void>((resolve) => { releaseCommit = resolve; });
    backend.intercept = async (route) => {
      await commitGate;
      return route();
    };

    store().selectCatalogItem('lp2_linen_sofa');
    const created = store().placeAt(20, 24)!;
    expect(created).toBeTruthy();
    render(1);
    expect(setFurnitureSpy).toHaveBeenCalledTimes(1);

    // Sofa image arrives while commit acknowledgement is still pending -> exactly one visual refresh.
    setFurnitureSpy.mockClear();
    await arrive();
    expect(store().placements.find((p) => p.id === created.id)?.layout_revision).toBe(0);
    const afterPlace = render(1);
    expect(setFurnitureSpy).toHaveBeenCalledTimes(1);
    expect(pixelDiffs(emptyPixels, afterPlace)).toBeGreaterThan(20);

    // Release optimistic commit acknowledgement (revision changes, visual fields unchanged -> 0 dirties!).
    setFurnitureSpy.mockClear();
    backend.intercept = (route) => route();
    releaseCommit();
    await arrive();
    expect(store().placements.find((p) => p.id === created.id)?.layout_revision).toBe(1);
    render(2);
    expect(setFurnitureSpy).not.toHaveBeenCalled();

    // 2. Pick up the sofa (startMoving hides it from mapScene) -> old spot vanishes from cache immediately!
    expect(store().startMoving()).toBe(true);
    expect(store().moving).toBe(true);
    const afterPickup = render(1);
    expect(setFurnitureSpy).toHaveBeenCalledTimes(1);
    expect(pixelDiffs(afterPickup, emptyPixels)).toBe(0);

    // 3. Pointer drag / hover / level targeting / hand rotation while picked up -> ZERO chunk dirties!
    setFurnitureSpy.mockClear();
    store().setDragging(true);
    store().aimAt(18, 23, 'pointer');
    render(1);
    store().aimAt(22, 25, 'pointer');
    render(1);
    store().rotate();
    render(1);
    store().setLevel('mezzanine');
    render(1);
    store().setLevel('ground');
    render(1);
    expect(setFurnitureSpy).not.toHaveBeenCalled();
    expect(pixelDiffs(render(1), emptyPixels)).toBe(0);

    // 4. Cancel pickup (stepBack) -> original item is baked back in!
    store().setDragging(false);
    expect(store().stepBack()).toBe(true);
    expect(store().moving).toBe(false);
    const afterCancelPickup = render(1);
    expect(setFurnitureSpy).toHaveBeenCalledTimes(1);
    expect(pixelDiffs(afterCancelPickup, afterPlace)).toBe(0);

    // 5. Pick up again and drop at a new position -> baked at new spot!
    expect(store().startMoving()).toBe(true);
    render(1);
    store().aimAt(19, 21, 'pointer');
    setFurnitureSpy.mockClear();
    expect(store().confirm()).toBe(true);
    const afterDrop = render(1);
    expect(setFurnitureSpy).toHaveBeenCalledTimes(1);
    expect(pixelDiffs(afterDrop, afterPlace)).toBeGreaterThan(20);
    expect(pixelDiffs(afterDrop, emptyPixels)).toBeGreaterThan(20);

    // 6. Variant change -> updates cached pixels
    store().select(furnitureKey(created.id));
    setFurnitureSpy.mockClear();
    store().setVariant('clay');
    const afterVariant = render(1);
    expect(setFurnitureSpy).toHaveBeenCalledTimes(1);
    expect(pixelDiffs(afterVariant, afterDrop)).toBeGreaterThan(10);

    // 7. Undo variant + undo move -> returns to original placed pixels; redo restores moved spot
    expect(store().undo()).toBe(true);
    const afterUndoVariant = render(1);
    expect(pixelDiffs(afterUndoVariant, afterDrop)).toBe(0);

    expect(store().undo()).toBe(true);
    const afterUndoMove = render(1);
    expect(pixelDiffs(afterUndoMove, afterPlace)).toBe(0);

    expect(store().redo()).toBe(true);
    const afterRedoMove = render(1);
    expect(pixelDiffs(afterRedoMove, afterDrop)).toBe(0);

    // 8. Remove item -> cache returns cleanly to empty floor
    store().select(furnitureKey(created.id));
    expect(store().removeSelected()).toBe(true);
    const afterRemove = render(1);
    expect(pixelDiffs(afterRemove, emptyPixels)).toBe(0);

    renderer.destroy();
  }, 20_000);

  it('reconciles remote partner furniture edits, remote deletions while holding, and LIT-159 map updates', async () => {
    const sofaId = testId(1);
    database.furniture = [placed({ id: sofaId, catalog_item_id: 'lp2_linen_sofa', tile_x: 20, tile_y: 24, variant: 'oat' })];
    database.revision = 1;

    await store().hydrate(LIVE_SCOPE);
    store().enter();
    const { renderer, render } = await mountRenderer();
    const withPartnerSofa = render(1);

    // Pick up the sofa locally while partner deletes it remotely!
    store().select(furnitureKey(sofaId));
    expect(store().startMoving()).toBe(true);
    const whileHeld = render(1);
    expect(pixelDiffs(withPartnerSofa, whileHeld)).toBeGreaterThan(20);

    // Partner deletes the sofa on the server and sends realtime catchUp
    database.change((rows) => rows.filter((r) => r.id !== sofaId));
    await store().refresh();
    expect(store().moving).toBe(false);
    const afterRemoteDelete = render(1);
    expect(pixelDiffs(afterRemoteDelete, whileHeld)).toBe(0);

    // Partner places a new item AND moves a LIT-159 map object simultaneously
    const chairId = testId(2);
    database.change((rows, rev) => [
      ...rows,
      placed({ id: chairId, catalog_item_id: 'lp2_reading_armchair', tile_x: 21, tile_y: 24, layout_revision: rev }),
    ]);
    database.moveObject('blue_planter', 24, 17);
    await store().refresh();
    // Before the cold chair sprite settles, the map planter move already updates pixels.
    const afterPlanterMove = render(1);
    expect(pixelDiffs(afterPlanterMove, afterRemoteDelete)).toBeGreaterThan(20);
    // Once the remote chair sprite arrives, it paints into the room independently of the planter move.
    await arrive();
    const afterCombined = render(2);
    expect(pixelDiffs(afterCombined, afterPlanterMove)).toBeGreaterThan(20);
    expect(pixelDiffs(afterCombined, afterRemoteDelete)).toBeGreaterThan(20);

    renderer.destroy();
  }, 20_000);
});
