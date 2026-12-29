import { afterEach, describe, expect, it, vi } from 'vitest';
import { toEngineFurniture } from '@/features/build/nb3Furniture';
import { mapScene } from '@/features/build/mapScene';
import { useBuildStore } from '@/features/build/buildStore';
import { createAtriumWorld } from '../atriumWorld';
import { COVER_ALPHA } from '../covering';
import {
  footprintToAABB, projectAABBToScreenBounds, tileToWorldCenter, worldToScreen, type WorldPoint,
} from '../isoMath';
import {
  composeDeckAlpha, DECK_FADE_DURATION_MS, deckAlphaFromProgress, deckLevelIdSet,
  isActorOnDeck, isDeckMapObject, isDeckSlab, isFurnitureOnDeck, isPositionUnderDeck,
  partitionStillRoomForDecks, stepDeckFade, UNDER_DECK_ALPHA, underDeckLevelIds,
} from '../mezzanineFade';
import { CHUNK_SIZE, ModularHubArt } from '../modularHubArt';
import type { ImageLoader, SpriteImage } from '../paperDoll';
import { logical } from '../pixelBlock';
import { IsoRenderer } from '../renderer';
import { deckId, resolveSunlitHub } from '../sunlitHubLevel';
import type {
  FurniturePlacement, MapObjectPlacement, ModularWorldLayout, WorldSceneState,
} from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';
import {
  arrive, FLOOR_URL, loadPixelImage, makePet, makePlayer, PET_COLOR, WALL_URL,
} from './tileRoom';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useBuildStore.getState().reset();
});

const DECK_FLOOR_URL = 'deck-floor.webp';
const DECK_PROP_URL = 'deck-prop.webp';
const DECK_FLOOR_COLOR = [190, 140, 70, 255] as const;
const DECK_PROP_COLOR = [120, 60, 170, 255] as const;
const GROUND_PILLAR_COLOR = [70, 80, 90, 255] as const;
const GROUND_PILLAR_URL = 'pillar.webp';

function pixelDiffs(a: PixelCanvas, b: PixelCanvas): number {
  let count = 0;
  for (let i = 0; i < a.pixels.length; i += 4) {
    if (
      a.pixels[i] !== b.pixels[i] ||
      a.pixels[i + 1] !== b.pixels[i + 1] ||
      a.pixels[i + 2] !== b.pixels[i + 2] ||
      a.pixels[i + 3] !== b.pixels[i + 3]
    ) {
      count++;
    }
  }
  return count;
}

function mockReducedMotion(matches: boolean) {
  vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches }) });
}

function above(renderer: IsoRenderer, point: WorldPoint, up: number, right = 0) {
  const { x, y } = worldToScreen(point, renderer.camera);
  return { x: x + right * renderer.camera.zoom, y: y - up * renderer.camera.zoom };
}

/**
 * Compact synthetic 10x10 room with a 5x5 mezzanine deck over tiles [1..6) x [1..6) at z = 4,
 * a deck prop on the mezzanine, and optional extra map objects / stairs.
 */
function loftTestLayout(options: {
  extraObjects?: MapObjectPlacement[];
  underStairs?: boolean;
} = {}): ModularWorldLayout {
  const SIZE = 10;
  const DECK_Z = 4;
  const deckAabb = footprintToAABB(1, 1, DECK_Z - 0.6, { width: 5, depth: 5, height: 0.3 });
  const deckBounds = projectAABBToScreenBounds(
    footprintToAABB(1, 1, DECK_Z, { width: 5, depth: 5, height: 0 }),
    logical,
  );
  const deckPropAabb = footprintToAABB(3, 3, DECK_Z, { width: 2, depth: 2, height: 2 });
  const deckPropBounds = projectAABBToScreenBounds(deckPropAabb, logical);
  const deckProp: MapObjectPlacement = {
    id: 'loft_desk',
    assetId: 'loft_desk',
    spriteUrl: DECK_PROP_URL,
    levelId: 'mezzanine',
    layer: 'world',
    anchor: 'bottom_center',
    flipX: false,
    solid: true,
    shadow: 'box',
    aabb: deckPropAabb,
    pitch: 0,
    screenBounds: deckPropBounds,
    sprite: {
      left: deckPropBounds.left,
      top: deckPropBounds.top,
      width: deckPropBounds.right - deckPropBounds.left,
      height: deckPropBounds.bottom - deckPropBounds.top,
    },
  };
  const objects = [deckProp, ...(options.extraObjects ?? [])];
  const underHeightmap = Array.from({ length: SIZE }, (_, y) =>
    Array.from({ length: SIZE }, (_, x) => (x >= 1 && x < 6 && y >= 1 && y < 6 ? 0 : NaN)),
  );
  const stairs = options.underStairs
    ? [{
        id: 'under_stairs',
        fromLevel: 'ground',
        toLevel: 'mezzanine',
        axis: 'y' as const,
        tiles: [
          { tileX: 2, tileY: 4, zStart: 4, zEnd: 2 },
          { tileX: 2, tileY: 5, zStart: 2, zEnd: 0 },
        ],
      }]
    : [];
  if (options.underStairs) {
    underHeightmap[4]![2] = 3;
    underHeightmap[5]![2] = 1;
  }

  return {
    levels: [
      {
        id: 'ground',
        name: 'Ground',
        elevationM: 0,
        elevationSteps: 0,
        floorRenderLayer: 'base',
        shadeBelow: 0.2,
        tileRegions: [{ assetId: 'floor', spriteUrl: FLOOR_URL, x: 0, y: 0, width: SIZE, depth: SIZE, span: 4 }],
        inlays: [],
        platformFaces: [],
      },
      {
        id: 'mezzanine',
        name: 'Loft',
        elevationM: 1.63,
        elevationSteps: DECK_Z,
        floorRenderLayer: 'mezzanine',
        shadeBelow: 0.2,
        tileRegions: [{ assetId: 'deck-floor', spriteUrl: DECK_FLOOR_URL, x: 1, y: 1, width: 5, depth: 5, span: 4 }],
        inlays: [],
        platformFaces: [],
      },
    ],
    stairs,
    slabs: [{
      id: deckId('mezzanine'),
      levelId: 'mezzanine',
      x: 1,
      y: 1,
      width: 5,
      depth: 5,
      aabb: deckAabb,
      screenBounds: deckBounds,
    }],
    objects,
    backdropColor: '#121614',
    bounds: { left: -SIZE * 32 - 8, right: SIZE * 32 + 8, top: -260, bottom: SIZE * 32 + 16 },
    requiredUrls: [FLOOR_URL, DECK_FLOOR_URL, ...new Set(objects.map((o) => o.spriteUrl))],
    underHeightmap,
  };
}

function loftScene(
  layout: ModularWorldLayout,
  extra: Partial<Pick<WorldSceneState, 'players' | 'pets' | 'furniture' | 'faded'>> = {},
): WorldSceneState {
  const SIZE = 10;
  return {
    hubId: 'loft-test',
    gridWidth: SIZE,
    gridHeight: SIZE,
    modularLayout: layout,
    floorHeightmap: Array.from({ length: SIZE }, (_, y) =>
      Array.from({ length: SIZE }, (_, x) => (x >= 1 && x < 6 && y >= 1 && y < 6 ? 4 : 0)),
    ),
    stairs: [],
    furniture: [],
    players: [],
    pets: [],
    ...extra,
  };
}

async function loadLoftImage(src: string): Promise<SpriteImage> {
  if (src === DECK_FLOOR_URL) return pixelImage(src, 64, 32, () => DECK_FLOOR_COLOR);
  if (src === DECK_PROP_URL) return pixelImage(src, 64, 64, () => DECK_PROP_COLOR);
  if (src === GROUND_PILLAR_URL) return pixelImage(src, 64, 64, () => GROUND_PILLAR_COLOR);
  return loadPixelImage(src);
}

function makeGroundPillar(id: string, tileX: number, tileY: number): MapObjectPlacement {
  const aabb = footprintToAABB(tileX, tileY, 0, { width: 1, depth: 1, height: 3.5 });
  const screenBounds = projectAABBToScreenBounds(aabb, logical);
  return {
    id,
    assetId: id,
    spriteUrl: GROUND_PILLAR_URL,
    levelId: 'ground',
    layer: 'world',
    anchor: 'bottom_center',
    flipX: false,
    solid: true,
    shadow: 'none',
    aabb,
    pitch: 0,
    screenBounds,
    sprite: {
      left: screenBounds.left,
      top: screenBounds.top,
      width: screenBounds.right - screenBounds.left,
      height: screenBounds.bottom - screenBounds.top,
    },
  };
}

describe('Under-deck detection', () => {
  const hub = resolveSunlitHub();
  const { layout, grid } = hub;
  const mezzZ = layout.levels.find((l) => l.id === 'mezzanine')!.elevationSteps;

  it('detects every walkable tile under the Sunlit Hub mezzanine (233 tiles) and excludes standing on the deck', () => {
    let underWalkableCount = 0;
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) {
        const underTile = grid.under?.[y]?.[x];
        if (!underTile?.walkable) continue;
        underWalkableCount++;
        const belowPos = tileToWorldCenter(x, y, underTile.elevation);
        expect(underDeckLevelIds(layout, belowPos)).toEqual(new Set(['mezzanine']));
        expect(isPositionUnderDeck(layout, belowPos)).toBe(true);

        // Standing directly above on the mezzanine is never considered under the deck.
        const onDeckPos = tileToWorldCenter(x, y, mezzZ);
        expect(underDeckLevelIds(layout, onDeckPos).size).toBe(0);
        expect(isPositionUnderDeck(layout, onDeckPos)).toBe(false);
      }
    }
    expect(underWalkableCount).toBe(233);
  });

  it('returns empty elsewhere in the room (atrium, lounge, terrace, out of bounds) and on the main stairs', () => {
    const outsideSpots: WorldPoint[] = [
      { x: 20.5, y: 22.5, z: 0 }, // atrium
      { x: 8.5, y: 30.5, z: 0.686 }, // lounge
      { x: 23.5, y: 35.5, z: -0.367 }, // terrace
      { x: 16.5, y: 12.5, z: 0 }, // just east of mezzanine
      { x: 8.5, y: 17.5, z: 0.686 }, // just south of mezzanine
      { x: -1, y: -1, z: 0 }, // out of bounds
      { x: 99, y: 99, z: 0 }, // out of bounds
      { x: NaN, y: 10, z: 0 }, // invalid
    ];
    for (const spot of outsideSpots) {
      expect(isPositionUnderDeck(layout, spot)).toBe(false);
    }

    // Main stairs leading up to the mezzanine (y = 17..22) never trigger under-deck fade at any step.
    const mainStairs = layout.stairs.find((s) => s.toLevel === 'mezzanine')!;
    for (const tile of mainStairs.tiles) {
      for (const frac of [0.1, 0.5, 0.9]) {
        const z = tile.zStart + (tile.zEnd - tile.zStart) * frac;
        expect(isPositionUnderDeck(layout, { x: tile.tileX + 0.5, y: tile.tileY + frac, z })).toBe(false);
      }
    }
  });

  it('handles stairs tucked directly underneath a mezzanine monotonically without flicker', () => {
    const layoutWithUnderStairs = loftTestLayout({ underStairs: true });
    // Lower half of the under-deck flight (z < 2) is under the deck; upper half (z >= 2) emerges onto it.
    expect(isPositionUnderDeck(layoutWithUnderStairs, { x: 2.5, y: 5.8, z: 0.4 })).toBe(true);
    expect(isPositionUnderDeck(layoutWithUnderStairs, { x: 2.5, y: 5.2, z: 1.6 })).toBe(true);
    expect(isPositionUnderDeck(layoutWithUnderStairs, { x: 2.5, y: 4.9, z: 2.2 })).toBe(false);
    expect(isPositionUnderDeck(layoutWithUnderStairs, { x: 2.5, y: 4.2, z: 3.6 })).toBe(false);
    expect(isPositionUnderDeck(layoutWithUnderStairs, { x: 2.5, y: 3.5, z: 4.0 })).toBe(false);
  });
});

describe('Tween progression and prefers-reduced-motion', () => {
  it('progresses smoothly and frame-rate independently, supports mid-tween reversal, and snaps for reduced motion', () => {
    // 60 fps (~16.67ms) vs 20 fps (50ms) reach identical progress at 100ms and 250ms.
    let p60 = 0;
    for (let i = 0; i < 6; i++) p60 = stepDeckFade(p60, true, 100 / 6, false);
    let p20 = 0;
    for (let i = 0; i < 2; i++) p20 = stepDeckFade(p20, true, 50, false);
    expect(p60).toBeCloseTo(p20, 6);
    expect(p60).toBeCloseTo(100 / DECK_FADE_DURATION_MS, 6);

    const midAlpha = deckAlphaFromProgress(p60);
    expect(midAlpha).toBeLessThan(1);
    expect(midAlpha).toBeGreaterThan(UNDER_DECK_ALPHA);

    // Complete fade-in at 250ms.
    const doneIn = stepDeckFade(p60, true, DECK_FADE_DURATION_MS - 100, false);
    expect(doneIn).toBe(1);
    expect(deckAlphaFromProgress(doneIn)).toBeCloseTo(UNDER_DECK_ALPHA, 6);

    // Mid-tween reversal retreats smoothly back to 0.
    const partial = stepDeckFade(0, true, 125, false);
    expect(partial).toBeCloseTo(0.5, 6);
    const reversed = stepDeckFade(partial, false, 62.5, false);
    expect(reversed).toBeCloseTo(0.25, 6);
    const restored = stepDeckFade(reversed, false, 100, false);
    expect(restored).toBe(0);
    expect(deckAlphaFromProgress(restored)).toBe(1);

    // prefers-reduced-motion switches instantly with zero tweening.
    expect(stepDeckFade(0, true, 0, true)).toBe(1);
    expect(stepDeckFade(0, true, 16, true)).toBe(1);
    expect(stepDeckFade(1, false, 0, true)).toBe(0);
    expect(stepDeckFade(0.4, false, 1, true)).toBe(0);
  });

  it('composes build-mode and under-deck alphas by taking the more transparent value', () => {
    expect(composeDeckAlpha(1, false)).toBe(1);
    expect(composeDeckAlpha(1, true)).toBe(COVER_ALPHA);
    expect(composeDeckAlpha(0.7, true)).toBe(COVER_ALPHA);
    expect(composeDeckAlpha(UNDER_DECK_ALPHA, true)).toBe(Math.min(COVER_ALPHA, UNDER_DECK_ALPHA));
    expect(composeDeckAlpha(UNDER_DECK_ALPHA, false)).toBe(UNDER_DECK_ALPHA);
  });

  it('tweens smoothly in IsoRenderer when walking under and out, and snaps immediately under prefers-reduced-motion', async () => {
    const layout = loftTestLayout();
    const outside = makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } });
    const under = makePlayer(true, { position: { x: 3.5, y: 3.5, z: 0 } });

    // 1. Standard motion: smooth 250ms tween.
    mockReducedMotion(false);
    const screen = new PixelCanvas(280, 220);
    const renderer = new IsoRenderer(screen.asCanvas(), loftScene(layout, { players: [outside] }), {
      imageLoader: loadLoftImage,
      canvasFactory: createPixelCanvas,
    });
    renderer.resize(280, 220, 1);
    await arrive();
    renderer.renderFrame(0);
    expect(renderer.deckAlpha).toBe(1);

    // Walk under the deck -> mid-tween alpha is strictly between UNDER_DECK_ALPHA and 1.
    renderer.setScene(loftScene(layout, { players: [under] }));
    renderer.renderFrame(100);
    expect(renderer.deckAlpha).toBeLessThan(1);
    expect(renderer.deckAlpha).toBeGreaterThan(UNDER_DECK_ALPHA);

    // Finish fade-in after >= 250ms total.
    renderer.renderFrame(300);
    expect(renderer.deckAlpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);

    // Walk out -> mid-tween restores smoothly, then completes at 1.
    renderer.setScene(loftScene(layout, { players: [outside] }));
    renderer.renderFrame(425);
    expect(renderer.deckAlpha).toBeGreaterThan(UNDER_DECK_ALPHA);
    expect(renderer.deckAlpha).toBeLessThan(1);
    renderer.renderFrame(600);
    expect(renderer.deckAlpha).toBe(1);
    renderer.destroy();

    // 2. Reduced motion: instant switch on the very next frame.
    mockReducedMotion(true);
    const screenRM = new PixelCanvas(280, 220);
    const rendererRM = new IsoRenderer(screenRM.asCanvas(), loftScene(layout, { players: [outside] }), {
      imageLoader: loadLoftImage,
      canvasFactory: createPixelCanvas,
    });
    rendererRM.resize(280, 220, 1);
    await arrive();
    rendererRM.renderFrame(0);
    expect(rendererRM.deckAlpha).toBe(1);

    rendererRM.setScene(loftScene(layout, { players: [under] }));
    rendererRM.renderFrame(16);
    expect(rendererRM.deckAlpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);

    rendererRM.setScene(loftScene(layout, { players: [outside] }));
    rendererRM.renderFrame(32);
    expect(rendererRM.deckAlpha).toBe(1);
    rendererRM.destroy();
  });

  it('fades only for the local player and never for a partner standing under the deck', async () => {
    const layout = loftTestLayout();
    const localOutside = makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } });
    const partnerUnder = makePlayer(false, { position: { x: 3.5, y: 3.5, z: 0 } });

    mockReducedMotion(true);
    const screen = new PixelCanvas(280, 220);
    const renderer = new IsoRenderer(
      screen.asCanvas(),
      loftScene(layout, { players: [localOutside, partnerUnder] }),
      { imageLoader: loadLoftImage, canvasFactory: createPixelCanvas },
    );
    renderer.resize(280, 220, 1);
    await arrive();
    renderer.renderFrame(0);
    renderer.renderFrame(100);
    expect(renderer.deckAlpha).toBe(1);
    renderer.destroy();
  });
});

describe('Deck membership (objects, furniture, and actors)', () => {
  const hub = resolveSunlitHub();
  const { layout } = hub;
  const deckLevels = deckLevelIdSet(layout);
  const mezzZ = layout.levels.find((l) => l.id === 'mezzanine')!.elevationSteps;

  it('classifies mezzanine slabs, fascia, railings, ivy, and deck props as deck, excluding back shell walls and ground items', () => {
    const slabIds = layout.slabs.filter((s) => isDeckSlab(s, deckLevels)).map((s) => s.id);
    expect(slabIds).toEqual([deckId('mezzanine')]);

    const byId = new Map(layout.objects.map((o) => [o.id, o]));
    const expectedDeck = [
      'fascia_east_0', 'fascia_south_2', 'railing_east_1', 'railing_south_0', 'railing_south_2',
      'rail_near_head', 'rail_far_head', 'ivy_east_0', 'ivy_south_1',
      'study_desk', 'desk_lamp', 'desk_papers', 'desk_chair', 'mezz_bookshelf_0', 'mezz_bookshelf_1',
      'side_table', 'side_chair', 'mezz_plant_right', 'mezz_plant_left',
    ];
    for (const id of expectedDeck) {
      expect(isDeckMapObject(byId.get(id)!, deckLevels), `${id} should be on deck`).toBe(true);
    }

    const expectedNotDeck = [
      'wall_left_upper_0', 'wall_back_upper_1', 'window_mezz_0', 'window_mezz_1',
      'cornice_left_upper_0', 'cornice_back_upper_1', 'post_mezz_corner', 'post_mezz_left', 'post_mezz_right',
      'column_0', 'stair_main', 'rail_near_run', 'sofa', 'atrium_tree', 'counter_long',
    ];
    for (const id of expectedNotDeck) {
      expect(isDeckMapObject(byId.get(id)!, deckLevels), `${id} should not be on deck`).toBe(false);
    }
  });

  it('classifies placed furniture on deck vs below deck and follows parent hosts', () => {
    const onDeckStool = toEngineFurniture([{
      id: 'stool-deck', catalog_item_id: 'lp2_rattan_stool', tile_x: 10, tile_y: 10, elevation: mezzZ, rotation: 0, variant: 'oak',
    }])[0]!;
    const onDeckRug = toEngineFurniture([{
      id: 'rug-deck', catalog_item_id: 'lp2_round_rug', tile_x: 5, tile_y: 5, elevation: mezzZ, rotation: 0, variant: 'oat',
    }])[0]!;
    const lampOnStudyDesk = toEngineFurniture([{
      id: 'lamp-deck', catalog_item_id: 'lp2_table_lamp', tile_x: 9, tile_y: 6, elevation: mezzZ + 2.05, rotation: 0, variant: 'sage', host_key: 'o:study_desk',
    }])[0]!;
    const underDeckTable = toEngineFurniture([{
      id: 'table-under', catalog_item_id: 'lp2_round_coffee_table', tile_x: 8, tile_y: 8, elevation: 0, rotation: 0, variant: 'oak',
    }])[0]!;
    const lampUnderDeck = toEngineFurniture([{
      id: 'lamp-under', catalog_item_id: 'lp2_table_lamp', tile_x: 8, tile_y: 8, elevation: 0.95, rotation: 0, variant: 'sage', host_key: 'u:table-under',
    }])[0]!;
    const loungeHighProp = toEngineFurniture([{
      id: 'lamp-lounge-shelf', catalog_item_id: 'lp2_table_lamp', tile_x: 1, tile_y: 30, elevation: 5.9, rotation: 0, variant: 'sage', host_key: 'o:bookshelf_left',
    }])[0]!;

    const bySpriteId = new Map<string, FurniturePlacement>([
      [`furniture/${underDeckTable.id}`, underDeckTable],
      [`furniture/${onDeckStool.id}`, onDeckStool],
    ]);

    expect(isFurnitureOnDeck(onDeckStool, layout, deckLevels, bySpriteId)).toBe(true);
    expect(isFurnitureOnDeck(onDeckRug, layout, deckLevels, bySpriteId)).toBe(true);
    expect(isFurnitureOnDeck(lampOnStudyDesk, layout, deckLevels, bySpriteId)).toBe(true);
    expect(isFurnitureOnDeck(underDeckTable, layout, deckLevels, bySpriteId)).toBe(false);
    expect(isFurnitureOnDeck(lampUnderDeck, layout, deckLevels, bySpriteId)).toBe(false);
    expect(isFurnitureOnDeck(loungeHighProp, layout, deckLevels, bySpriteId)).toBe(false);
  });

  it('classifies players and pets (including elevated perches) on deck vs below/outside deck', () => {
    const partnerOnDeck = makePlayer(false, { position: { x: 10.5, y: 10.5, z: mezzZ } });
    const partnerUnderDeck = makePlayer(false, { position: { x: 8.5, y: 12.5, z: 0 } });
    const partnerInFront = makePlayer(false, { position: { x: 17.5, y: 12.5, z: 0 } });
    const partnerOnStairs = makePlayer(false, { position: { x: 12.5, y: 17.5, z: 4.5 } });

    expect(isActorOnDeck(partnerOnDeck, layout, deckLevels)).toBe(true);
    expect(isActorOnDeck(partnerUnderDeck, layout, deckLevels)).toBe(false);
    expect(isActorOnDeck(partnerInFront, layout, deckLevels)).toBe(false);
    expect(isActorOnDeck(partnerOnStairs, layout, deckLevels)).toBe(false);

    const catOnDeck = makePet('cat', { position: { x: 7.5, y: 4.5, z: mezzZ }, groundZ: mezzZ });
    const owlOnRail = makePet('owl', {
      position: { x: 15.9, y: 9.0, z: 7.15 }, groundZ: 7.15, isPerched: true, routineState: 'perch',
    });
    const owlOnCornerPost = makePet('owl', {
      position: { x: 15.9, y: 16.9, z: 7.15 }, groundZ: 7.15, isPerched: true, routineState: 'perch',
    });
    const owlOnMezzBookshelf = makePet('owl', {
      position: { x: 1.9, y: 10.8, z: 10.75 }, groundZ: 10.75, isPerched: true, routineState: 'perch',
    });
    const owlOnOliveTree = makePet('owl', {
      position: { x: 23.1, y: 13.1, z: 5.15 }, groundZ: 5.15, isPerched: true, routineState: 'perch',
    });
    const catHoppingUnderDeck = makePet('cat', {
      position: { x: 8.5, y: 10.5, z: 0.4 }, groundZ: 0, arcOffsetZ: 0.4,
    });

    expect(isActorOnDeck(catOnDeck, layout, deckLevels)).toBe(true);
    expect(isActorOnDeck(owlOnRail, layout, deckLevels)).toBe(true);
    expect(isActorOnDeck(owlOnCornerPost, layout, deckLevels)).toBe(true);
    expect(isActorOnDeck(owlOnMezzBookshelf, layout, deckLevels)).toBe(true);
    expect(isActorOnDeck(owlOnOliveTree, layout, deckLevels)).toBe(false);
    expect(isActorOnDeck(catHoppingUnderDeck, layout, deckLevels)).toBe(false);
  });

  it('partitions the Sunlit Hub cleanly into below, deck, above, and minimal tail bands', () => {
    const art = new ModularHubArt(layout, () => undefined, createPixelCanvas);
    const partition = partitionStillRoomForDecks(art.stillRoom, layout, deckLevels);
    expect(partition.deckIds.has(deckId('mezzanine'))).toBe(true);
    expect(partition.deckIds.has('study_desk')).toBe(true);
    expect(partition.deckIds.has('railing_east_1')).toBe(true);
    expect(partition.belowIds.has('column_0')).toBe(true);
    expect(partition.belowIds.has('wall_back_upper_1')).toBe(true);
    expect(partition.aboveIds.has('stair_main')).toBe(true);
    expect(partition.aboveIds.has('atrium_tree')).toBe(true);
    expect(partition.tailIds.has('rail_near_head')).toBe(true);
    expect(partition.tailIds.has('railing_south_2')).toBe(true);
    expect(partition.deckStaticIds.has('rail_near_head')).toBe(true);
    expect(partition.deckStaticIds.has('railing_south_2')).toBe(true);
  });
});

describe('Pet picking through a faded mezzanine deck', () => {
  it('picks a pet under a faded deck (ignoring deck slab, deck props, and faded deck actors) while solid ground objects still block', async () => {
    mockReducedMotion(true);
    // Cat under the deck at (2.5, 2.5, 0); in isometric projection z=4 shifts by (+4,+4) so
    // deck tiles (1..6, 1..6) and loft_desk at (3..5, 3..5, z=4) sit right over the cat on screen.
    //Wait: (2.5, 2.5, 0) projects to same screen point as (6.5, 6.5, 4); use (1.5, 1.5, 0) which
    // projects directly beneath (5.5, 5.5, 4) and head (z=1) beneath (4.5, 4.5, 4) inside loft_desk!
    const underCatPos = { x: 1.5, y: 1.5, z: 0 };
    const deckPetPos = { x: 2.0, y: 4.5, z: 4 };
    const deckPartnerPos = { x: 5.0, y: 5.0, z: 4 };
    const deckFurn = toEngineFurniture([{
      id: 'deck-table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 4, tile_y: 4, elevation: 4, rotation: 0, variant: 'oak',
    }]);

    const layout = loftTestLayout();
    const catUnder = makePet('cat', { id: 'under-cat', position: underCatPos, groundZ: 0 });
    const dogOnDeck = makePet('dog', { id: 'deck-dog', position: deckPetPos, groundZ: 4 });
    const partnerOnDeck = makePlayer(false, { id: 'deck-partner', position: deckPartnerPos });
    const localOutside = makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } });
    const localUnder = makePlayer(true, { position: { x: 3.5, y: 1.5, z: 0 } });

    const screen = new PixelCanvas(360, 320);
    const renderer = new IsoRenderer(
      screen.asCanvas(),
      loftScene(layout, {
        furniture: deckFurn,
        players: [localOutside, partnerOnDeck],
        pets: [catUnder, dogOnDeck],
      }),
      { imageLoader: loadLoftImage, canvasFactory: createPixelCanvas },
    );
    renderer.resize(360, 320, 1);
    await arrive();
    for (let f = 0; f < 8; f++) renderer.renderFrame(f * 16);

    const catTap = above(renderer, underCatPos, 20);
    const deckDogTap = above(renderer, deckPetPos, 20);

    // 1. Solid deck (local player outside): solid deck blocks under-cat; deck-dog IS pickable.
    expect(renderer.deckAlpha).toBe(1);
    expect(renderer.pickPet(catTap)).not.toBe('under-cat');
    expect(renderer.pickPet(deckDogTap)).toBe('deck-dog');

    // 2. Local player walks under deck -> deck fades -> under-cat is now pickable through the faded deck!
    renderer.setScene(loftScene(layout, {
      furniture: deckFurn,
      players: [localUnder, partnerOnDeck],
      pets: [catUnder, dogOnDeck],
    }));
    renderer.renderFrame(200);
    expect(renderer.deckAlpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);
    expect(renderer.pickPet(catTap)).toBe('under-cat');

    // Faded deck-dog alone (away from under-cat) does not steal taps while deck is faded.
    const dogOnly = loftScene(layout, {
      players: [localUnder],
      pets: [dogOnDeck],
    });
    renderer.setScene(dogOnly);
    renderer.renderFrame(216);
    expect(renderer.pickPet(deckDogTap)).toBeNull();

    // 3. A solid ground-floor pillar directly in front of under-cat STILL blocks picking it even while deck is faded!
    const pillar = makeGroundPillar('ground_pillar', 2, 2);
    const layoutWithPillar = loftTestLayout({ extraObjects: [pillar] });
    renderer.setScene(loftScene(layoutWithPillar, {
      players: [localUnder],
      pets: [catUnder],
    }));
    await arrive();
    renderer.renderFrame(232);
    expect(renderer.pickPet(catTap)).toBeNull();

    // 4. Local player leaves from under deck -> solid deck blocks under-cat again, deck-dog is pickable again.
    renderer.setScene(loftScene(layout, {
      players: [localOutside],
      pets: [catUnder, dogOnDeck],
    }));
    renderer.renderFrame(248);
    expect(renderer.deckAlpha).toBe(1);
    expect(renderer.pickPet(catTap)).not.toBe('under-cat');
    expect(renderer.pickPet(deckDogTap)).toBe('deck-dog');

    renderer.destroy();
  });
});

describe('Cache correctness, zero tween rebuilds, visual visibility, and build-mode composition', () => {
  async function compareCachedVsDirect(
    scene: WorldSceneState,
    options: {
      width?: number;
      height?: number;
      imageLoader?: ImageLoader;
      reducedMotion?: boolean;
      steps?: { scene?: WorldSceneState; nowMs: number }[];
    } = {},
  ) {
    const width = options.width ?? 320;
    const height = options.height ?? 260;
    const imageLoader = options.imageLoader ?? loadLoftImage;
    mockReducedMotion(options.reducedMotion ?? true);

    const run = async (forceDirect: boolean) => {
      const spies = forceDirect
        ? [
            vi.spyOn(ModularHubArt.prototype, 'drawStill').mockReturnValue(false),
            vi.spyOn(ModularHubArt.prototype, 'drawSplitBelow').mockReturnValue(false),
          ]
        : [];
      const screen = new PixelCanvas(width, height);
      const renderer = new IsoRenderer(screen.asCanvas(), scene, {
        imageLoader,
        canvasFactory: createPixelCanvas,
      });
      renderer.resize(width, height, 1);
      await arrive();
      for (let f = 0; f < 10; f++) renderer.renderFrame(f * 16);
      for (const step of options.steps ?? []) {
        if (step.scene) renderer.setScene(step.scene);
        renderer.renderFrame(step.nowMs);
      }
      const alpha = renderer.deckAlpha;
      renderer.destroy();
      for (const spy of spies) spy.mockRestore();
      return { screen, alpha };
    };

    const cached = await run(false);
    const direct = await run(true);
    return {
      diffCount: pixelDiffs(cached.screen, direct.screen),
      cachedScreen: cached.screen,
      directScreen: direct.screen,
      alpha: cached.alpha,
    };
  }

  it('matches direct painting pixel-for-pixel while faded, mid-tween, and after fade-out with actors and furniture on every band', async () => {
    const overlaySprite = pixelImage('loft-overlay.png', 48, 48, () => [80, 170, 210, 140]);
    const loader: ImageLoader = async (src) => (src === 'loft-overlay.png' ? overlaySprite : loadLoftImage(src));

    const layout = loftTestLayout({ extraObjects: [makeGroundPillar('under_pillar', 2, 3)] });
    const furniture: FurniturePlacement[] = [
      ...toEngineFurniture([
        { id: 'f-deck', catalog_item_id: 'lp2_rattan_stool', tile_x: 3, tile_y: 2, elevation: 4, rotation: 0, variant: 'sage' },
        { id: 'f-under', catalog_item_id: 'lp2_round_coffee_table', tile_x: 1, tile_y: 4, elevation: 0, rotation: 0, variant: 'walnut' },
        { id: 'f-front', catalog_item_id: 'lp2_round_coffee_table', tile_x: 7, tile_y: 4, elevation: 0, rotation: 0, variant: 'oak' },
      ]),
      {
        id: 'deck-canopy',
        catalogId: 'custom_overlay',
        x: 3,
        y: 3,
        z: 6,
        width: 1,
        depth: 1,
        height: 1,
        rotation: 0,
        spriteUrl: 'loft-overlay.png',
        layer: 'overlay',
      },
    ];
    const actorsUnder = {
      furniture,
      players: [
        makePlayer(true, { position: { x: 2.0, y: 2.0, z: 0 } }), // under deck
        makePlayer(false, { position: { x: 4.5, y: 4.5, z: 4 } }), // on deck (fades with deck)
      ],
      pets: [
        makePet('cat', { id: 'cat-under', position: { x: 1.5, y: 2.5, z: 0 }, groundZ: 0 }), // under deck
        makePet('owl', { id: 'owl-deck', position: { x: 5.5, y: 3.5, z: 5.2 }, groundZ: 5.2, isPerched: true, routineState: 'perch' }), // on deck
        makePet('dog', { id: 'dog-front', position: { x: 6.8, y: 5.2, z: 0 }, groundZ: 0 }), // in front of deck
      ],
    };
    const actorsOutside = {
      ...actorsUnder,
      players: [
        makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } }),
        makePlayer(false, { position: { x: 4.5, y: 4.5, z: 4 } }),
      ],
    };

    // 1. Settled faded state matches direct painting with 0 pixel diffs.
    const settledFaded = await compareCachedVsDirect(loftScene(layout, actorsUnder), {
      imageLoader: loader,
      reducedMotion: true,
    });
    expect(settledFaded.alpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);
    expect(settledFaded.diffCount).toBe(0);

    // 2. Mid-tween state (start outside, walk under, settle split chunks over 10 frames within 250ms) -> 0 diffs!
    const midTween = await compareCachedVsDirect(loftScene(layout, actorsOutside), {
      imageLoader: loader,
      reducedMotion: false,
      steps: [
        { scene: loftScene(layout, actorsUnder), nowMs: 170 },
        { nowMs: 185 },
        { nowMs: 200 },
        { nowMs: 215 },
        { nowMs: 230 },
        { nowMs: 245 },
        { nowMs: 260 },
        { nowMs: 275 },
      ],
    });
    expect(midTween.alpha).toBeLessThan(1);
    expect(midTween.alpha).toBeGreaterThan(UNDER_DECK_ALPHA);
    expect(midTween.diffCount).toBe(0);

    // 3. Fade in -> fade out leaves zero stale pixels and matches direct painting with 0 pixel diffs.
    const afterFadeOut = await compareCachedVsDirect(loftScene(layout, actorsUnder), {
      imageLoader: loader,
      reducedMotion: true,
      steps: [
        { scene: loftScene(layout, actorsOutside), nowMs: 200 },
        { nowMs: 216 },
      ],
    });
    expect(afterFadeOut.alpha).toBe(1);
    expect(afterFadeOut.diffCount).toBe(0);
  }, 20_000);

  it('does not rebuild or repaint cached chunks during tween frames once split chunks are warm', async () => {
    mockReducedMotion(false);
    const layout = loftTestLayout();
    const outside = loftScene(layout, { players: [makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } })] });
    const under = loftScene(layout, { players: [makePlayer(true, { position: { x: 3.0, y: 3.0, z: 0 } })] });

    const chunks: { clips: number }[] = [];
    const trackedFactory = (width: number, height: number) => {
      const canvas = new PixelCanvas(width, height);
      if (width === CHUNK_SIZE && height === CHUNK_SIZE) {
        const entry = { clips: 0 };
        const ctx = canvas.getContext();
        const origClip = ctx.clip.bind(ctx);
        ctx.clip = () => {
          entry.clips++;
          origClip();
        };
        chunks.push(entry);
      }
      return canvas.asCanvas();
    };

    const screen = new PixelCanvas(280, 220);
    const renderer = new IsoRenderer(screen.asCanvas(), outside, {
      imageLoader: loadLoftImage,
      canvasFactory: trackedFactory,
    });
    renderer.resize(280, 220, 1);
    await arrive();
    for (let f = 0; f < 10; f++) renderer.renderFrame(f * 16);

    // First walk under warms up the split cache chunks.
    renderer.setScene(under);
    for (let t = 180; t <= 480; t += 20) renderer.renderFrame(t);
    expect(renderer.deckAlpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);

    // Snapshot chunk count and reset clip counters, then tween all the way out and back in!
    const chunkCountAfterWarmup = chunks.length;
    for (const c of chunks) c.clips = 0;

    renderer.setScene(outside);
    for (let t = 500; t <= 820; t += 20) renderer.renderFrame(t);
    expect(renderer.deckAlpha).toBe(1);

    renderer.setScene(under);
    for (let t = 840; t <= 1160; t += 20) renderer.renderFrame(t);
    expect(renderer.deckAlpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);

    // ZERO new chunks allocated and ZERO chunk repaints across the entire fade-out + fade-in cycle!
    expect(chunks.length).toBe(chunkCountAfterWarmup);
    expect(chunks.every((c) => c.clips === 0)).toBe(true);
    renderer.destroy();
  });

  it('makes the local player under the deck clearly visible while fading deck actors and keeping foreground ground actors opaque', async () => {
    mockReducedMotion(true);
    const layout = loftTestLayout();
    const underPos = { x: 1.5, y: 1.5, z: 0 };
    const frontPetPos = { x: 6.4, y: 5.4, z: 0 }; // stands in front of the deck edge
    const deckPetPos = { x: 2.0, y: 4.5, z: 4 }; // stands on an open tile on the deck

    // Render without deck (pure local player color reference) and with deck faded vs solid.
    const openLayout: ModularWorldLayout = {
      ...layout,
      levels: [layout.levels[0]!],
      slabs: [],
      objects: [],
      underHeightmap: Array.from({ length: 10 }, () => Array<number>(10).fill(NaN)),
    };
    const renderOne = async (scene: WorldSceneState) => {
      const screen = new PixelCanvas(320, 260);
      const renderer = new IsoRenderer(screen.asCanvas(), scene, {
        imageLoader: loadLoftImage,
        canvasFactory: createPixelCanvas,
      });
      renderer.resize(320, 260, 1);
      await arrive();
      for (let f = 0; f < 10; f++) renderer.renderFrame(f * 16);
      return { screen, renderer };
    };

    const frontPet = makePet('cat', { id: 'front-cat', position: frontPetPos, groundZ: 0 });
    const deckPet = makePet('dog', { id: 'deck-dog', position: deckPetPos, groundZ: 4 });
    const localUnder = makePlayer(true, { position: underPos });
    const localOutside = makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } });

    const open = await renderOne(loftScene(openLayout, { players: [localUnder], pets: [frontPet] }));
    const faded = await renderOne(loftScene(layout, { players: [localUnder], pets: [frontPet, deckPet] }));
    const solid = await renderOne(loftScene(layout, { players: [localOutside], pets: [frontPet, deckPet] }));

    // 1. Foreground ground pet in front of the deck stays 100% opaque PET_COLOR in front of the faded deck.
    const frontPt = above(faded.renderer, frontPetPos, 20);
    expect(faded.screen.at(frontPt.x, frontPt.y)).toEqual([...PET_COLOR]);

    // 2. Pet on the deck fades along with the deck (no longer full-opacity PET_COLOR!).
    const deckPetPt = above(faded.renderer, deckPetPos, 20);
    expect(solid.screen.at(deckPetPt.x, deckPetPt.y)).toEqual([...PET_COLOR]);
    expect(faded.screen.at(deckPetPt.x, deckPetPt.y)).not.toEqual([...PET_COLOR]);

    // 3. Local player under the deck is much closer to their true open colors than the opaque deck.
    const playerPt = above(faded.renderer, underPos, 18);
    const openPx = open.screen.at(playerPt.x, playerPt.y);
    const fadedPx = faded.screen.at(playerPt.x, playerPt.y);
    const solidPx = solid.screen.at(playerPt.x, playerPt.y);
    const dist = (a: number[], b: number[]) =>
      Math.abs(a[0]! - b[0]!) + Math.abs(a[1]! - b[1]!) + Math.abs(a[2]! - b[2]!);
    expect(dist(fadedPx, openPx)).toBeLessThan(dist(solidPx, openPx));

    open.renderer.destroy();
    faded.renderer.destroy();
    solid.renderer.destroy();
  });

  it('matches cached vs direct pixels in the production Sunlit Hub with local player under the loft and actors on deck, stairs, and atrium', async () => {
    const world = createAtriumWorld();
    const images = new Map<string, SpriteImage>();
    const hubLoader: ImageLoader = async (src) => {
      let img = images.get(src);
      if (!img) {
        const hash = [...src].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 19);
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

    const mezzZ = world.scene.modularLayout!.levels.find((l) => l.id === 'mezzanine')!.elevationSteps;
    const focusPt = worldToScreen({ x: 11, y: 14, z: 2 }, logical);
    const focusBounds = {
      left: focusPt.x - 160,
      right: focusPt.x + 160,
      top: focusPt.y - 130,
      bottom: focusPt.y + 130,
    };
    const furniture = toEngineFurniture([
      { id: 'hub-deck-stool', catalog_item_id: 'lp2_rattan_stool', tile_x: 11, tile_y: 12, elevation: mezzZ, rotation: 0, variant: 'sage' },
      { id: 'hub-under-table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 10, tile_y: 13, elevation: 0, rotation: 0, variant: 'oak' },
    ]);
    const scene: WorldSceneState = {
      ...world.scene,
      modularLayout: { ...world.scene.modularLayout!, bounds: focusBounds },
      furniture,
      players: [
        makePlayer(true, { position: { x: 8.5, y: 12.5, z: 0 } }), // local under loft
        makePlayer(false, { position: { x: 10.5, y: 10.5, z: mezzZ } }), // partner on loft
      ],
      pets: [
        makePet('owl', { id: 'hub-owl', position: { x: 15.9, y: 16.9, z: 7.15 }, groundZ: 7.15, isPerched: true, routineState: 'perch' }),
        makePet('cat', { id: 'hub-cat', position: { x: 12.5, y: 18.5, z: 3.6 }, groundZ: 3.6 }), // on stairs in front
      ],
    };

    const { diffCount, alpha } = await compareCachedVsDirect(scene, {
      width: 180,
      height: 150,
      imageLoader: hubLoader,
      reducedMotion: true,
    });
    expect(alpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);
    expect(diffCount).toBe(0);
  }, 20_000);

  it('keeps build-mode loft fade working and composes cleanly without double-fading or stale pixels', async () => {
    mockReducedMotion(true);
    const store = useBuildStore.getState();
    store.reset();
    await store.hydrate({ spaceId: null, userId: null, worldId: null });
    store.enter();
    const room = resolveSunlitHub().layout;

    // 1. Build mode mapScene still fades the loft when arranging ground and clears it on mezzanine.
    const buildGround = mapScene(useBuildStore.getState(), room);
    expect(buildGround.faded.has(deckId('mezzanine'))).toBe(true);
    expect(buildGround.faded.has('study_desk')).toBe(true);
    expect(buildGround.faded.has('railing_east_1')).toBe(true);
    expect(buildGround.faded.has('wall_back_upper_1')).toBe(false);
    useBuildStore.getState().setLevel('mezzanine');
    expect(mapScene(useBuildStore.getState(), room).faded.size).toBe(0);

    // 2. Composing build-mode fade with under-deck fade does not double-fade and leaves zero stale pixels on exit.
    const layout = loftTestLayout();
    const deckFurniture = toEngineFurniture([{
      id: 'b-stool', catalog_item_id: 'lp2_rattan_stool', tile_x: 3, tile_y: 3, elevation: 4, rotation: 0, variant: 'oak',
    }]);
    const deckBuildFaded = new Set([deckId('mezzanine'), 'loft_desk', 'furniture/b-stool']);
    const localUnder = makePlayer(true, { position: { x: 2.0, y: 2.0, z: 0 } });
    const localOutside = makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } });

    // Pure under-deck fade (no build mode) vs under-deck + build-mode whole-deck fade:
    // Since UNDER_DECK_ALPHA (0.25) < COVER_ALPHA (0.35), min(0.35, 0.25) === 0.25 -> pixel-identical (ZERO double-fade!).
    const underOnly = await compareCachedVsDirect(
      loftScene(layout, { furniture: deckFurniture, players: [localUnder] }),
      { reducedMotion: true },
    );
    const underAndBuild = await compareCachedVsDirect(
      loftScene(layout, { furniture: deckFurniture, players: [localUnder], faded: deckBuildFaded }),
      { reducedMotion: true },
    );
    expect(underOnly.diffCount).toBe(0);
    expect(underAndBuild.diffCount).toBe(0);
    expect(pixelDiffs(underOnly.cachedScreen, underAndBuild.cachedScreen)).toBe(0);

    // Start outside (fullLayer warm) -> walk under + enter build mode -> exit build mode -> walk outside:
    // immediately pixel-identical on the first frame back outside with zero stale pixels.
    const transition = await compareCachedVsDirect(
      loftScene(layout, { furniture: deckFurniture, players: [localOutside] }),
      {
        reducedMotion: true,
        steps: [
          { scene: loftScene(layout, { furniture: deckFurniture, players: [localUnder], faded: deckBuildFaded }), nowMs: 200 },
          { nowMs: 216 },
          { nowMs: 232 },
          { scene: loftScene(layout, { furniture: deckFurniture, players: [localUnder] }), nowMs: 248 },
          { scene: loftScene(layout, { furniture: deckFurniture, players: [localOutside] }), nowMs: 264 },
        ],
      },
    );
    expect(transition.alpha).toBe(1);
    expect(transition.diffCount).toBe(0);
  }, 20_000);

  it('fades a ground wall independently of the loft while arranging furniture', async () => {
    const deckBuildFaded = new Set([deckId('mezzanine'), 'loft_desk', 'furniture/b-stool']);
    const localUnder = makePlayer(true, { position: { x: 2.0, y: 2.0, z: 0 } });
    const frontWall: MapObjectPlacement = {
      id: 'front_wall',
      assetId: 'front_wall',
      spriteUrl: WALL_URL,
      levelId: 'ground',
      layer: 'world',
      anchor: 'bottom_center',
      flipX: false,
      solid: true,
      shadow: 'none',
      aabb: footprintToAABB(7, 7, 0, { width: 2, depth: 2, height: 4 }),
      pitch: 0,
      screenBounds: projectAABBToScreenBounds(footprintToAABB(7, 7, 0, { width: 2, depth: 2, height: 4 }), logical),
      sprite: (() => {
        const b = projectAABBToScreenBounds(footprintToAABB(7, 7, 0, { width: 2, depth: 2, height: 4 }), logical);
        return { left: b.left, top: b.top, width: b.right - b.left, height: b.bottom - b.top };
      })(),
    };
    const layoutWithWall = loftTestLayout({ extraObjects: [frontWall] });
    const withWallSolid = await compareCachedVsDirect(
      loftScene(layoutWithWall, { players: [localUnder] }),
      { reducedMotion: true },
    );
    const withWallFaded = await compareCachedVsDirect(
      loftScene(layoutWithWall, { players: [localUnder], faded: new Set([...deckBuildFaded, 'front_wall']) }),
      { reducedMotion: true },
    );
    expect(withWallFaded.diffCount).toBe(0);
    // Front wall visibly changed when faded by build mode while under the deck.
    expect(pixelDiffs(withWallSolid.cachedScreen, withWallFaded.cachedScreen)).toBeGreaterThan(20);
  }, 20_000);

  it('repaints deck and ground furniture edits cleanly while faded with zero stale pixels on fade-out', async () => {
    const layout = loftTestLayout();
    const localUnder = makePlayer(true, { position: { x: 2.0, y: 2.0, z: 0 } });
    const localOutside = makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } });
    const initialFurn = toEngineFurniture([
      { id: 'f1', catalog_item_id: 'lp2_rattan_stool', tile_x: 2, tile_y: 2, elevation: 4, rotation: 0, variant: 'oak' },
    ]);
    const movedFurn = toEngineFurniture([
      { id: 'f1', catalog_item_id: 'lp2_rattan_stool', tile_x: 4, tile_y: 2, elevation: 4, rotation: 1, variant: 'sage' },
      { id: 'f2', catalog_item_id: 'lp2_round_coffee_table', tile_x: 2, tile_y: 4, elevation: 0, rotation: 0, variant: 'walnut' },
    ]);

    // 1. Edit & add furniture while settled in faded mode -> 0 diffs vs direct!
    const editedWhileFaded = await compareCachedVsDirect(
      loftScene(layout, { furniture: initialFurn, players: [localUnder] }),
      {
        reducedMotion: true,
        steps: [
          { scene: loftScene(layout, { furniture: movedFurn, players: [localUnder] }), nowMs: 200 },
          { nowMs: 216 },
        ],
      },
    );
    expect(editedWhileFaded.diffCount).toBe(0);

    // 2. Remove furniture while faded, then step outside -> 0 diffs vs direct!
    const removedThenOut = await compareCachedVsDirect(
      loftScene(layout, { furniture: initialFurn, players: [localOutside] }),
      {
        reducedMotion: true,
        steps: [
          { scene: loftScene(layout, { furniture: initialFurn, players: [localUnder] }), nowMs: 200 },
          { nowMs: 216 },
          { nowMs: 232 },
          { scene: loftScene(layout, { furniture: [], players: [localUnder] }), nowMs: 248 },
          { scene: loftScene(layout, { furniture: [], players: [localOutside] }), nowMs: 264 },
        ],
      },
    );
    expect(removedThenOut.alpha).toBe(1);
    expect(removedThenOut.diffCount).toBe(0);
  }, 20_000);

  function animatedLoft() {
    const makeAnimObj = (
      id: string,
      levelId: string,
      tileX: number,
      tileY: number,
      z: number,
      animation: NonNullable<MapObjectPlacement['animation']>,
      parentId?: string,
      height = 2.2,
    ): MapObjectPlacement => {
      const aabb = footprintToAABB(tileX, tileY, z, { width: 1.4, depth: 1.4, height });
      const screenBounds = projectAABBToScreenBounds(aabb, logical);
      return {
        id,
        assetId: id,
        spriteUrl: levelId === 'mezzanine' ? DECK_PROP_URL : GROUND_PILLAR_URL,
        levelId,
        layer: 'world',
        anchor: 'bottom_center',
        flipX: false,
        parentId,
        solid: false,
        shadow: 'none',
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
    };

    // Animated props across every band:
    // - deck_fire: on mezzanine deck (deck band)
    // - deck_tea: on mezzanine deck with steam
    // - under_fire: on ground floor underneath the loft (below band, must stay full strength!)
    // - above_leaf: tall foreground ground prop overlapping the front of the loft (above band)
    // - tail_leaf: deck prop parented to above_leaf so it lands in the tail band!
    const deckFire = makeAnimObj('deck_fire', 'mezzanine', 2, 2, 4, {
      kind: 'flicker', points: [[0.5, 0.5]], radius: 0.32, periodMs: 900,
    });
    const deckTea = makeAnimObj('deck_tea', 'mezzanine', 4, 2, 4, {
      kind: 'steam', points: [[0.5, 0.2]], rise: 0.4, periodMs: 2400,
    });
    const underFire = makeAnimObj('under_fire', 'ground', 2, 3, 0, {
      kind: 'flicker', points: [[0.5, 0.5]], radius: 0.35, periodMs: 1100,
    });
    const aboveLeaf = makeAnimObj('above_leaf', 'ground', 6.1, 4.5, 0, {
      kind: 'foliage', pivot: [0.5, 0.45], amplitude: 0.03, periodMs: 4200,
    }, undefined, 5.5);
    const tailLeaf = makeAnimObj('tail_leaf', 'mezzanine', 5.2, 4.5, 4, {
      kind: 'foliage', pivot: [0.5, 0.45], amplitude: 0.03, periodMs: 4600,
    }, 'above_leaf');

    const layout = loftTestLayout({ extraObjects: [deckFire, deckTea, underFire, aboveLeaf, tailLeaf] });
    const localOutside = makePlayer(true, { position: { x: 8.5, y: 8.5, z: 0 } });
    const localUnder = makePlayer(true, { position: { x: 2.0, y: 2.0, z: 0 } });
    return { layout, localOutside, localUnder, deckFire, deckTea, aboveLeaf, tailLeaf };
  }

  it('places animated props in their expected deck bands', () => {
    const { layout } = animatedLoft();
    const artCheck = new ModularHubArt(layout, () => undefined, createPixelCanvas);
    const part = partitionStillRoomForDecks(artCheck.stillRoom, layout, new Set(['mezzanine']));
    expect(part.deckIds.has('deck_fire')).toBe(true);
    expect(part.deckIds.has('deck_tea')).toBe(true);
    expect(part.belowIds.has('under_fire')).toBe(true);
    expect(part.aboveIds.has('above_leaf')).toBe(true);
    expect(part.tailIds.has('tail_leaf')).toBe(true);
  });

  // Overlaps under_fire and triggers promotion out of the below band.
  const foregroundPlayer = () => makePlayer(false, { position: { x: 6.2, y: 5.5, z: 0 } });

  it('matches direct drawing with a solid deck and animated props', async () => {
    const { layout, localOutside } = animatedLoft();
    const frontPartner = foregroundPlayer();
    const solid = await compareCachedVsDirect(
      loftScene(layout, { players: [localOutside, frontPartner] }),
      { reducedMotion: false },
    );
    expect(solid.alpha).toBe(1);
    expect(solid.diffCount).toBe(0);
  }, 20_000);

  it('matches direct drawing during the deck fade', async () => {
    const { layout, localOutside, localUnder } = animatedLoft();
    const frontPartner = foregroundPlayer();
    const mid = await compareCachedVsDirect(
      loftScene(layout, { players: [localOutside, frontPartner] }),
      {
        reducedMotion: false,
        steps: [
          { scene: loftScene(layout, { players: [localUnder, frontPartner] }), nowMs: 170 },
          { nowMs: 210 },
          { nowMs: 250 },
          { nowMs: 290 },
        ],
      },
    );
    expect(mid.alpha).toBeLessThan(1);
    expect(mid.alpha).toBeGreaterThan(UNDER_DECK_ALPHA);
    expect(mid.diffCount).toBe(0);
  }, 20_000);

  it('composites animated props once when build and under-deck fades coincide', async () => {
    const { layout, localUnder } = animatedLoft();
    const frontPartner = foregroundPlayer();
    const deckBuildFaded = new Set([deckId('mezzanine'), 'loft_desk', 'deck_fire', 'deck_tea', 'tail_leaf']);
    const fadedPure = await compareCachedVsDirect(
      loftScene(layout, { players: [localUnder, frontPartner] }),
      { reducedMotion: false, steps: [{ nowMs: 500 }, { nowMs: 800 }] },
    );
    const fadedBuild = await compareCachedVsDirect(
      loftScene(layout, { players: [localUnder, frontPartner], faded: deckBuildFaded }),
      { reducedMotion: false, steps: [{ nowMs: 500 }, { nowMs: 800 }] },
    );
    expect(fadedPure.alpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);
    expect(fadedPure.diffCount).toBe(0);
    expect(fadedBuild.diffCount).toBe(0);
    expect(pixelDiffs(fadedPure.cachedScreen, fadedBuild.cachedScreen)).toBe(0);
  }, 20_000);

  it('keeps the ground fire visible beneath the faded loft', async () => {
    const { layout, localUnder, deckFire, deckTea, aboveLeaf, tailLeaf } = animatedLoft();
    const withoutUnderFire = loftTestLayout({ extraObjects: [deckFire, deckTea, aboveLeaf, tailLeaf] });
    const withUnder = await compareCachedVsDirect(loftScene(layout, { players: [localUnder] }), { reducedMotion: true });
    const noUnder = await compareCachedVsDirect(loftScene(withoutUnderFire, { players: [localUnder] }), { reducedMotion: true });
    expect(pixelDiffs(withUnder.cachedScreen, noUnder.cachedScreen)).toBeGreaterThan(50);
  }, 20_000);

  it('switches deck opacity instantly and freezes animated regions under reduced motion', async () => {
    const { layout, localOutside, localUnder, deckFire, deckTea, aboveLeaf, tailLeaf } = animatedLoft();
    mockReducedMotion(true);
    const rmScreen = new PixelCanvas(280, 220);
    const rmRenderer = new IsoRenderer(rmScreen.asCanvas(), loftScene(layout, { players: [localOutside] }), {
      imageLoader: loadLoftImage,
      canvasFactory: createPixelCanvas,
    });
    rmRenderer.resize(280, 220, 1);
    await arrive();
    rmRenderer.renderFrame(0);
    expect(rmRenderer.deckAlpha).toBe(1);
    rmRenderer.setScene(loftScene(layout, { players: [localUnder] }));
    rmRenderer.renderFrame(16);
    expect(rmRenderer.deckAlpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);
    // Warm split chunks, then verify animated prop regions are pixel-identical at distant timestamps.
    for (let i = 1; i <= 8; i++) rmRenderer.renderFrame(16 + i * 16);
    rmRenderer.renderFrame(500);
    const rmSnap1 = new Uint8ClampedArray(rmScreen.pixels);
    rmRenderer.renderFrame(160_500);
    const checkRegionIdentical = (obj: MapObjectPlacement) => {
      const { originX, originY, zoom } = rmRenderer.camera;
      const x0 = Math.max(0, Math.floor(originX + obj.screenBounds.left * zoom) - 4);
      const x1 = Math.min(rmScreen.width, Math.ceil(originX + obj.screenBounds.right * zoom) + 4);
      const y0 = Math.max(0, Math.floor(originY + obj.screenBounds.top * zoom) - 20);
      const y1 = Math.min(rmScreen.height, Math.ceil(originY + obj.screenBounds.bottom * zoom) + 4);
      let diffs = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * rmScreen.width + x) * 4;
          if (
            rmScreen.pixels[idx] !== rmSnap1[idx] ||
            rmScreen.pixels[idx + 1] !== rmSnap1[idx + 1] ||
            rmScreen.pixels[idx + 2] !== rmSnap1[idx + 2] ||
            rmScreen.pixels[idx + 3] !== rmSnap1[idx + 3]
          ) {
            diffs++;
          }
        }
      }
      expect(diffs, `${obj.id} stationary under reduced motion`).toBe(0);
    };
    for (const obj of [deckFire, deckTea, aboveLeaf, tailLeaf]) checkRegionIdentical(obj);
    rmRenderer.setScene(loftScene(layout, { players: [localOutside] }));
    rmRenderer.renderFrame(160_516);
    expect(rmRenderer.deckAlpha).toBe(1);
    rmRenderer.destroy();

  }, 20_000);

  it('animates 60 settled faded frames without allocating or repainting split chunks', async () => {
    const { layout, localUnder } = animatedLoft();
    mockReducedMotion(false);
    const chunkEntries: { clips: number }[] = [];
    const tracked = (width: number, height: number) => {
      const canvas = new PixelCanvas(width, height);
      if (width === CHUNK_SIZE && height === CHUNK_SIZE) {
        const entry = { clips: 0 };
        const c = canvas.getContext();
        const origClip = c.clip.bind(c);
        c.clip = () => {
          entry.clips++;
          origClip();
        };
        chunkEntries.push(entry);
      }
      return canvas.asCanvas();
    };
    const perfScreen = new PixelCanvas(280, 220);
    const perfRenderer = new IsoRenderer(perfScreen.asCanvas(), loftScene(layout, { players: [localUnder] }), {
      imageLoader: loadLoftImage,
      canvasFactory: tracked,
    });
    perfRenderer.resize(280, 220, 1);
    await arrive();
    for (let i = 0; i < 16; i++) perfRenderer.renderFrame(i * 20);
    expect(perfRenderer.deckAlpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);
    const chunkCount = chunkEntries.length;
    expect(chunkCount).toBeGreaterThan(0);
    for (const c of chunkEntries) c.clips = 0;

    let animatedFramesChanged = 0;
    let prev = new Uint8ClampedArray(perfScreen.pixels);
    for (let f = 1; f <= 60; f++) {
      perfRenderer.renderFrame(500 + f * 33);
      if (prev.some((v, idx) => v !== perfScreen.pixels[idx])) animatedFramesChanged++;
      prev = new Uint8ClampedArray(perfScreen.pixels);
    }
    expect(animatedFramesChanged).toBeGreaterThan(40);
    expect(chunkEntries.length).toBe(chunkCount);
    expect(chunkEntries.every(c => c.clips === 0)).toBe(true);
    perfRenderer.destroy();
  }, 20_000);
});
