import { describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { UnifiedMovementController } from '@/engine/input/stickController';
import type { WorldPoint } from '@/engine/isoMath';
import { partitionStillRoomForDecks, underDeckLevelIds } from '@/engine/mezzanineFade';
import { CHUNK_SIZE, ModularHubArt } from '@/engine/modularHubArt';
import { OfflinePartnerAi } from '@/engine/offlinePartnerAi';
import { findPath, getElevationAt, isWalkable, slideMove, tileAt } from '@/engine/pathfinding';
import { createPetAiState, stepPetAi } from '@/engine/petAi';
import { arrangeLevel, loadSunlitHub, resolveSunlitHub, stairUnder } from '@/engine/sunlitHubLevel';
import { createPixelCanvas, pixelImage } from '@/engine/__tests__/pixelCanvas';
import type { SpriteImage } from '@/engine/paperDoll';
import type { ObjectOverride, ObjectPosition } from '../ops';
import { allLevelsReachable, isReachable, measureFloor } from '../reachability';
import { NO_EDITS, type LayoutEdits } from '../resolve';
import {
  LOUNGE_ELEVATION, loungeStepsPlacement, MEZZANINE_ELEVATION, platformKey, resolvedLoungeCells,
  type Platforms,
} from '../structure';
import { floorCellsOf, floorKey } from '../surfaces';
import { checkObjectSpot, checkPlatformLayout, isStairLanding } from '../validate';

const defaultHub = loadSunlitHub();

const stairOverride = (pos_x: number, pos_y: number, rotation: 0 | 1): ObjectOverride => ({
  object_id: 'main_staircase', state: 'placed', revision: 1,
  level_id: 'ground', pos_x, pos_y, rotation, host_key: null,
});

const stepsOverride = (pos_x: number, pos_y: number, rotation: 0 | 1): ObjectOverride => ({
  object_id: 'lounge_steps', state: 'placed', revision: 1,
  level_id: 'lounge', pos_x, pos_y, rotation, host_key: null,
});

const columnOverride = (id: string, pos_x: number, pos_y: number, rotation: 0 | 1 = 0): ObjectOverride => ({
  object_id: id, state: 'placed', revision: 1,
  level_id: 'ground', pos_x, pos_y, rotation, host_key: null,
});

function platformsFor(entries: [number, number, 'lounge' | 'ground' | null][]): Platforms {
  return Object.fromEntries(entries.map(([x, y, value]) => [platformKey(x, y), { value, revision: 1 }]));
}

describe('Movable main staircase (LIT-164 + LIT-173)', () => {
  it('moves art, handrails, collision, stair flight id, railings and landings to the east edge', () => {
    const edits: LayoutEdits = {
      objects: [stairOverride(16, 4, 1)],
      deletedObjectIds: [],
    };
    const hub = resolveSunlitHub(edits);
    const level = arrangeLevel(edits);

    // Stair flight id and axis updated consistently for LIT-173.
    const stairLink = level.stairs.find(({ id }) => id === 'stairs_ground_mezzanine')!;
    expect(stairLink.axis).toBe('x');
    expect(stairLink.segmentId).toBe('stair_main');
    expect(stairLink.tiles).toHaveLength(30);
    expect(stairLink.tiles[0]).toEqual({ tileX: 16, tileY: 4, zStart: 4.899, zEnd: 4.083 });
    expect(stairLink.tiles.at(-1)).toEqual({ tileX: 21, tileY: 8, zStart: 0.817, zEnd: 0 });
    expect(hub.grid.tiles[4]![16]!.stairSlope).toMatchObject({
      flight: 'stairs_ground_mezzanine', axis: 'x', zStart: 4.899, zEnd: 4.083,
    });
    expect(hub.grid.tiles[18]![11]!.stairSlope).toBeUndefined();

    // Staircase sprite and all 6 handrails moved & mirrored cleanly, with head posts kept on mezzanine.
    const stairObj = hub.layout.objects.find(({ id }) => id === 'stair_main')!;
    expect(stairObj.flipX).toBe(true);
    expect(stairObj.aabb).toMatchObject({ xMin: 16, xMax: 22, yMin: 4, yMax: 9, zMin: 0 });

    const nearRun = hub.layout.objects.find(({ id }) => id === 'rail_near_run')!;
    const nearFoot = hub.layout.objects.find(({ id }) => id === 'rail_near_foot')!;
    const nearHead = hub.layout.objects.find(({ id }) => id === 'rail_near_head')!;
    expect(nearRun.flipX).toBe(true);
    expect(nearRun.pitch).toBeCloseTo(0.414, 6);
    expect(nearHead.levelId).toBe('mezzanine');
    const defRun = defaultHub.layout.objects.find(({ id }) => id === 'rail_near_run')!;
    const defFoot = defaultHub.layout.objects.find(({ id }) => id === 'rail_near_foot')!;
    const defHead = defaultHub.layout.objects.find(({ id }) => id === 'rail_near_head')!;
    // Mirrored screenBounds match unflipped handrail height relative to head & foot.
    expect(nearRun.screenBounds.bottom - nearFoot.screenBounds.bottom)
      .toBeCloseTo(defRun.screenBounds.bottom - defFoot.screenBounds.bottom, 0);
    expect(nearRun.screenBounds.top - nearHead.screenBounds.top)
      .toBeCloseTo(defRun.screenBounds.top - defHead.screenBounds.top, 0);

    // Railings adapted: east edge opened for y in [4..9], old south opening closed with NB3 balcony railing.
    const eastRailings = hub.layout.objects.filter(({ id }) => id.startsWith('railing_east_'));
    for (const seg of eastRailings) {
      expect(seg.spriteUrl).toContain('item_13_balcony_railing.webp');
      // No east railing overlaps the stair head interior [4.1, 8.9].
      expect(seg.aabb.yMax <= 4.0 || seg.aabb.yMin >= 9.0).toBe(true);
    }
    const southFill = hub.layout.objects.filter(({ id }) => id.startsWith('railing_south_stair_fill_'));
    expect(southFill.length).toBeGreaterThan(0);
    for (const seg of southFill) {
      expect(seg.spriteUrl).toContain('item_13_balcony_railing.webp');
      expect(seg.levelId).toBe('mezzanine');
    }

    // Perch on east railing inside [4..9] is removed so pets never perch in mid-air across the stair opening.
    expect(hub.petAnchors.some(({ id }) => id === 'perch_mezz_rail_e')).toBe(false);

    // Landings moved from old south opening to new east opening.
    expect(isStairLanding(hub.grid, tileAt(hub.grid, 12, 23, 0)!)).toBe(false);
    expect(isStairLanding(hub.grid, tileAt(hub.grid, 12, 16, MEZZANINE_ELEVATION)!)).toBe(false);
    expect(isStairLanding(hub.grid, tileAt(hub.grid, 22, 6, 0)!)).toBe(true);
    expect(isStairLanding(hub.grid, tileAt(hub.grid, 15, 6, MEZZANINE_ELEVATION)!)).toBe(true);

    // stairUnder matches moved stairs.
    expect(stairUnder(hub.layout, 18.5, 6.5, getElevationAt(hub.grid, 18.5, 6.5), 0.2)).toBe('stair_main');
    expect(stairUnder(hub.layout, 12.5, 19.5, 0, 0.2)).toBeUndefined();
  });

  it('never revives permanently deleted or stored railings when moving stairs', () => {
    const edits: LayoutEdits = {
      objects: [
        stairOverride(16, 4, 1),
        { object_id: 'railing_south_1', state: 'stored', revision: 1 },
      ],
      deletedObjectIds: ['railing_east_0', 'railing_east_1'],
    };
    const hub = resolveSunlitHub(edits);
    const ids = new Set(hub.layout.objects.map(({ id }) => id));
    expect(ids.has('railing_east_0')).toBe(false);
    expect(ids.has('railing_east_1')).toBe(false);
    expect(ids.has('railing_south_1')).toBe(false);
    // Unrelated east railing 2 and the vacated stair gap fill stay present.
    expect(ids.has('railing_east_2')).toBe(true);
    expect(hub.layout.objects.some(({ id }) => id.startsWith('railing_south_stair_fill_'))).toBe(true);
  });

  it('keeps full LIT-173 navigation invariants on moved east-edge and south-shifted stairs', () => {
    for (const moved of [stairOverride(11, 17, 0), stairOverride(16, 4, 1)]) {
      const world = createAtriumWorld({ objects: [moved], deletedObjectIds: [] });
      const { grid } = world;
      expect(measureFloor(grid).regions).toBe(1);
      expect(allLevelsReachable(grid, [-0.367, 0, LOUNGE_ELEVATION, MEZZANINE_ELEVATION])).toBe(true);

      // Walk between ground, mezzanine, lounge, terrace and floor under mezzanine frame by frame.
      const spots: WorldPoint[] = [
        { x: 24.5, y: 35.5, z: -0.367 },
        { x: 24.5, y: 20.5, z: 0 },
        { x: 12.5, y: 30.5, z: LOUNGE_ELEVATION },
        { x: 12.5, y: 13.5, z: MEZZANINE_ELEVATION },
        { x: 12.5, y: 13.5, z: 0 },
      ];
      for (const from of spots) {
        for (const to of spots) {
          if (from === to) continue;
          const path = findPath(grid, from, to);
          expect(path.length).toBeGreaterThan(0);
          const ctrl = new UnifiedMovementController();
          ctrl.setPath(path);
          let pos = from;
          for (let f = 0; f < 60 * 60 && ctrl.hasPath; f++) {
            const next = ctrl.step(pos, 1 / 60, grid).position;
            expect(isWalkable(grid, Math.floor(next.x), Math.floor(next.y), next.z)).toBe(true);
            expect(Math.abs(next.z - pos.z)).toBeLessThan(0.2);
            pos = next;
          }
          expect(Math.hypot(pos.x - to.x, pos.y - to.y)).toBeLessThan(0.05);
          expect(pos.z).toBeCloseTo(to.z, 2);
        }
      }

      if (moved.state === 'placed' && moved.rotation === 1) {
        // East-edge moved stairs: lane-to-lane seams open, low side open, high side blocked, under-deck separate.
        const laneA: WorldPoint = { x: 18.5, y: 4.5, z: getElevationAt(grid, 18.5, 4.5) };
        const laneB: WorldPoint = { x: 18.5, y: 8.5, z: getElevationAt(grid, 18.5, 8.5) };
        expect(findPath(grid, laneA, laneB)).toHaveLength(4);

        // Low side beside the foot (x = 21.85, y = 3.5 -> onto y = 4.5) works.
        const besideFoot: WorldPoint = { x: 21.85, y: 3.6, z: 0 };
        const entered = slideMove(besideFoot, 0, 5, 0.3, grid);
        expect(entered.position.y).toBeGreaterThan(4);

        // High side beside the head (x = 16.5, y = 3.5 -> toward y = 4.5) is blocked.
        const besideHigh: WorldPoint = { x: 16.5, y: 3.5, z: 0 };
        const blocked = slideMove(besideHigh, 0, 5, 0.4, grid);
        expect(blocked.position.y).toBeLessThan(4);
        expect(blocked.position.z).toBe(0);

        // Floor below mezzanine (x = 15.5, y = 6.5, z = 0) stays separate from moved stair head (x = 16.5, z = 4.5).
        const under = slideMove({ x: 15.5, y: 6.5, z: 0 }, 5, 0, 0.4, grid);
        expect(under.position.z).toBe(0);
        expect(under.position.x).toBeLessThan(16);

        // Mezzanine fade still detects standing underneath the loft.
        expect(underDeckLevelIds(world.scene.modularLayout!, { x: 12.5, y: 12.5, z: 0 }).has('mezzanine')).toBe(true);
        expect(underDeckLevelIds(world.scene.modularLayout!, { x: 12.5, y: 12.5, z: MEZZANINE_ELEVATION }).size).toBe(0);
      }
    }
  });

  it('refuses invalid stair spots (off-edge, blocked by planter or mezzanine plant, uneven lounge)', () => {
    const pos = (pos_x: number, pos_y: number, rotation: 0 | 1): ObjectPosition =>
      ({ level_id: 'ground', pos_x, pos_y, rotation, host_key: null });
    expect(checkObjectSpot(NO_EDITS, 'main_staircase', pos(20, 24, 0))?.problem).toBe('unknown');
    expect(checkObjectSpot(NO_EDITS, 'main_staircase', pos(16, 6, 1))?.problem).toBe('blocked'); // hits planter_bench
    expect(checkObjectSpot(NO_EDITS, 'main_staircase', pos(16, 1, 1))?.problem).toBe('blocked'); // hits window_trough / mezz_plant_right
    expect(checkObjectSpot(NO_EDITS, 'main_staircase', pos(5, 17, 0))?.problem).toBe('uneven'); // hits lounge hall
    expect(checkObjectSpot(NO_EDITS, 'main_staircase', pos(16, 4, 1))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'main_staircase', pos(11, 17, 0))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'main_staircase', pos(9, 17, 0))).toBeNull();
  });

  it('rejects an authored rug and a flight occupying the same floor in either order', () => {
    const rug: ObjectPosition = { level_id: 'ground', pos_x: 16, pos_y: 3, rotation: 0, host_key: null };
    const stairs: ObjectPosition = { ...rug, pos_y: 4, rotation: 1 };
    expect(checkObjectSpot(NO_EDITS, 'lounge_rug', rug)).toBeNull();
    const withRug: LayoutEdits = {
      ...NO_EDITS, objects: [{ object_id: 'lounge_rug', state: 'placed', revision: 1, ...rug }],
    };
    expect(checkObjectSpot(withRug, 'main_staircase', stairs)?.problem).toBe('occupied');
    const withStairs = { ...NO_EDITS, objects: [stairOverride(16, 4, 1)] };
    expect(checkObjectSpot(withStairs, 'lounge_rug', rug)?.problem).toBe('stairs');

    const besideSteps = { ...rug, pos_x: 17, pos_y: 25 };
    expect(checkObjectSpot(NO_EDITS, 'lounge_rug', besideSteps)).toBeNull();
    const before: LayoutEdits = {
      ...NO_EDITS, objects: [{ object_id: 'lounge_rug', state: 'placed', revision: 1, ...besideSteps }],
    };
    const carried = {
      ...before, objects: [...before.objects, stepsOverride(17, 25, 0)],
      platforms: platformsFor(Array.from({ length: 9 }, (_, i) => [16, 25 + i, 'lounge'])),
    };
    expect(checkPlatformLayout(before, carried)).toMatchObject({ problem: 'occupied', tiles: expect.arrayContaining([{ x: 17, y: 25 }]) });
  });

  it('keeps rugs off moved stair slopes, including steps carried by a platform stroke', () => {
    const rug = { x: 18, y: 5, width: 1, depth: 1, floor: 0, solid: false };
    const position: ObjectPosition = { level_id: 'ground', pos_x: 16, pos_y: 4, rotation: 1, host_key: null };
    expect(checkObjectSpot(NO_EDITS, 'main_staircase', position, { rugs: [rug] })?.problem).toBe('occupied');

    const extended = {
      ...NO_EDITS, objects: [stepsOverride(17, 25, 0)],
      platforms: platformsFor(Array.from({ length: 9 }, (_, i) => [16, 25 + i, 'lounge'])),
    };
    const rugs = [{ ...rug, x: 17, y: 28 }];
    expect(checkPlatformLayout(NO_EDITS, extended, { rugs })?.problem).toBe('occupied');
  });

  it('cannot be stored or deleted even if forced in raw edits', () => {
    const storedEdits: LayoutEdits = {
      objects: [{ object_id: 'main_staircase', state: 'stored', revision: 1 }],
      deletedObjectIds: ['main_staircase'],
    };
    expect(resolveSunlitHub(storedEdits)).toBe(defaultHub);
  });
});

describe('Lounge platform, lounge steps, and NB3 edges', () => {
  it('uses NB3 timber along the exposed base of the left wall', () => {
    const edits: LayoutEdits = {
      ...NO_EDITS, objects: [{ object_id: 'bookshelf_right', state: 'stored', revision: 1 }],
      platforms: platformsFor([[1, 22, 'ground']]),
    };
    expect(checkPlatformLayout(NO_EDITS, edits)).toBeNull();
    const hub = resolveSunlitHub(edits);
    expect(hub.layout.objects.find(item => item.id === 'lounge_wall_skirt_22')?.spriteUrl)
      .toBe('/assets/hubs/sunlit/item_3_timber_cornice.webp');
  });

  it('reshapes the lounge platform, adds NB3 timber edges and corners, and shifts lounge steps', () => {
    // Extend atrium edge 1 tile east (x = 16, y = 25..33) and shift lounge_steps to x = 17.
    const platforms = platformsFor(
      Array.from({ length: 9 }, (_, i) => [16, 25 + i, 'lounge'] as [number, number, 'lounge']),
    );
    const edits: LayoutEdits = {
      objects: [stepsOverride(17, 25, 0)],
      deletedObjectIds: [],
      platforms,
    };
    expect(checkPlatformLayout(NO_EDITS, edits)).toBeNull();
    const hub = resolveSunlitHub(edits);
    const level = arrangeLevel(edits);

    // Tile (16, 28) is now lounge elevation; tile (17, 28) is lounge_steps; tile (18, 28) is ground.
    expect(getElevationAt(hub.grid, 16.5, 28.5)).toBeCloseTo(LOUNGE_ELEVATION, 3);
    expect(hub.grid.tiles[28]![17]!.stairSlope).toMatchObject({
      flight: 'stairs_ground_lounge', axis: 'x', zStart: LOUNGE_ELEVATION, zEnd: 0,
    });
    expect(getElevationAt(hub.grid, 18.5, 28.5)).toBe(0);

    // Exposed non-step edges use existing NB3 assets (`item_3_timber_cornice`).
    const edgeAssets = hub.layout.objects.filter(({ id }) => id.startsWith('lounge_trim_'));
    expect(edgeAssets.length).toBeGreaterThan(0);
    for (const edge of edgeAssets) {
      expect(edge.spriteUrl).toBe('/assets/hubs/sunlit/item_3_timber_cornice.webp');
      expect(hub.layout.requiredUrls).toContain(edge.spriteUrl);
    }

    // Dynamic floorCellsOf allows painting newly raised lounge tile (16, 28) and removes ground (16, 28).
    const cells = floorCellsOf(level);
    expect(cells.has(floorKey('lounge', 16, 28))).toBe(true);
    expect(cells.has(floorKey('ground', 16, 28))).toBe(false);
    expect(allLevelsReachable(hub.grid, [-0.367, 0, LOUNGE_ELEVATION, MEZZANINE_ELEVATION])).toBe(true);
  });

  it('supports moving lounge steps onto a south-facing edge with outer NB3 corners', () => {
    // Store floor_lamp and lounge_corner_plant, retract bottom 3 rows (y = 31..33) to ground,
    // and move lounge_steps to south edge (x = 4, y = 31, rot = 1).
    const lowerRows: [number, number, 'ground'][] = [];
    for (let y = 31; y <= 33; y++) {
      for (let x = 2; x <= 15; x++) lowerRows.push([x, y, 'ground']);
    }
    const baseWithoutProps: LayoutEdits = {
      objects: [
        { object_id: 'floor_lamp', state: 'stored', revision: 1 },
        { object_id: 'lounge_corner_plant', state: 'stored', revision: 1 },
        { object_id: 'lounge_rug', state: 'stored', revision: 1 },
      ],
      deletedObjectIds: [],
    };
    const next: LayoutEdits = {
      ...baseWithoutProps,
      objects: [...baseWithoutProps.objects, stepsOverride(4, 31, 1)],
      platforms: platformsFor(lowerRows),
    };
    expect(checkPlatformLayout(baseWithoutProps, next)).toBeNull();

    const hub = resolveSunlitHub(next);
    const link = arrangeLevel(next).stairs.find(({ id }) => id === 'stairs_ground_lounge')!;
    expect(link.axis).toBe('y');
    expect(link.tiles).toHaveLength(9);
    expect(link.tiles[0]).toEqual({ tileX: 4, tileY: 31, zStart: LOUNGE_ELEVATION, zEnd: 0 });
    expect(hub.layout.objects.find(({ id }) => id === 'lounge_steps')!.flipX).toBe(true);

    // Outer corner at (15, 30) gets an NB3 corner cap (`item_2_timber_wall_post`) and NB3 trim.
    expect(hub.layout.objects.some(({ id, spriteUrl }) =>
      id === 'lounge_corner_15_30' && spriteUrl === '/assets/hubs/sunlit/item_2_timber_wall_post.webp')).toBe(true);
    expect(hub.layout.objects.some(({ id, spriteUrl }) =>
      id.startsWith('lounge_trim_s_') && spriteUrl === '/assets/hubs/sunlit/item_3_timber_cornice.webp')).toBe(true);

    // Pathfinding climbs the rotated south-facing lounge steps cleanly.
    const path = findPath(hub.grid, { x: 8.5, y: 32.5, z: 0 }, { x: 6.5, y: 30.5, z: LOUNGE_ELEVATION });
    expect(path.length).toBeGreaterThan(0);
    expect(path.at(-1)!.z).toBeCloseTo(LOUNGE_ELEVATION, 2);
  });

  it('refuses platform edits that would float an object, float furniture, disconnect lounge, or invade stairs', () => {
    // Floating authored object (`sofa` stands on lounge around x = 6..11, y = 25..27).
    const underSofa: LayoutEdits = {
      ...NO_EDITS,
      platforms: platformsFor([[7, 25, 'ground']]),
    };
    expect(checkPlatformLayout(NO_EDITS, underSofa)?.problem).toBe('occupied');

    // Floating rug (`lounge_rug` covers x = 5..13, y = 26..32).
    const underRug: LayoutEdits = {
      ...NO_EDITS,
      platforms: platformsFor([[11, 31, 'ground']]),
    };
    expect(checkPlatformLayout(NO_EDITS, underRug)?.problem).toBe('occupied');

    // Floating catalog furniture on lounge.
    const clearTile: LayoutEdits = {
      ...NO_EDITS,
      platforms: platformsFor([[8, 22, 'ground']]),
    };
    expect(checkPlatformLayout(NO_EDITS, clearTile)).toBeNull();
    expect(checkPlatformLayout(NO_EDITS, clearTile, {}, [{ levelId: 'lounge', tiles: [{ x: 8, y: 22 }] }])?.problem)
      .toBe('occupied');

    // Raising ground into main_staircase footprint (x = 10, y = 20).
    const intoStairs: LayoutEdits = {
      ...NO_EDITS,
      platforms: platformsFor([[10, 20, 'lounge']]),
    };
    expect(checkPlatformLayout(NO_EDITS, intoStairs)).not.toBeNull();

    // Disconnecting lounge platform into two islands.
    const splitLounge: LayoutEdits = {
      objects: [
        { object_id: 'bookshelf_right', state: 'stored', revision: 1 },
        { object_id: 'lounge_plant', state: 'stored', revision: 1 },
        { object_id: 'post_lounge_back', state: 'stored', revision: 1 },
      ],
      deletedObjectIds: [],
      platforms: platformsFor(Array.from({ length: 8 }, (_, i) => [1 + i, 24, 'ground'] as [number, number, 'ground'])),
    };
    expect(checkPlatformLayout(NO_EDITS, splitLounge)?.problem).toBe('cutoff');
  });

  it('computes dynamic span 3..9 for lounge_steps', () => {
    const cells = resolvedLoungeCells();
    expect(loungeStepsPlacement(cells, { level_id: 'lounge', pos_x: 16, pos_y: 25, rotation: 0, host_key: null })?.span).toBe(9);
    expect(loungeStepsPlacement(cells, { level_id: 'lounge', pos_x: 16, pos_y: 27, rotation: 0, host_key: null })?.span).toBe(7);
    expect(loungeStepsPlacement(cells, { level_id: 'lounge', pos_x: 9, pos_y: 17, rotation: 0, host_key: null })?.span).toBe(8);
    expect(loungeStepsPlacement(cells, { level_id: 'lounge', pos_x: 16, pos_y: 32, rotation: 0, host_key: null })).toBeNull();
  });
});

describe('Support columns (column_0..4)', () => {
  it('allows moving under the loft, storing, and permanently deleting, while refusing spots outside the loft', () => {
    const underLoft: ObjectPosition = { level_id: 'ground', pos_x: 10, pos_y: 10, rotation: 0, host_key: null };
    const outsideLoft: ObjectPosition = { level_id: 'ground', pos_x: 20, pos_y: 20, rotation: 0, host_key: null };
    const onMezzanine: ObjectPosition = { level_id: 'mezzanine', pos_x: 10, pos_y: 10, rotation: 0, host_key: null };

    expect(checkObjectSpot(NO_EDITS, 'column_0', underLoft)).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'column_0', outsideLoft)?.problem).toBe('unknown');
    expect(checkObjectSpot(NO_EDITS, 'column_0', onMezzanine)?.problem).toBe('unknown');

    const moved = resolveSunlitHub({ objects: [columnOverride('column_0', 10, 10)], deletedObjectIds: [] });
    expect(moved.grid.under![10]![10]!.walkable).toBe(false);
    expect(moved.grid.under![16]![15]!.walkable).toBe(true);

    const deleted = resolveSunlitHub({ objects: [], deletedObjectIds: ['column_0'] });
    expect(deleted.layout.objects.some(({ id }) => id === 'column_0')).toBe(false);
    expect(deleted.grid.under![16]![15]!.walkable).toBe(true);
  });
});

describe('Actor settling & chunk cache preservation across structural edits', () => {
  it('settles offline partner and grounded pets onto the new floor height when a platform tile lowers', () => {
    const lowered = resolveSunlitHub({
      objects: [],
      deletedObjectIds: [],
      platforms: platformsFor([[8, 22, 'ground']]),
    });
    expect(getElevationAt(lowered.grid, 8.5, 22.5)).toBe(0);

    const partner = new OfflinePartnerAi({
      position: { x: 8.5, y: 22.5, z: LOUNGE_ELEVATION },
      stations: defaultHub.stations,
      rng: () => 0.5,
    });
    const pose = partner.step(0.05, lowered.grid);
    expect(pose.position.z).toBe(0);
    expect(isReachable(lowered.grid, pose.position)).toBe(true);

    const pet = createPetAiState({
      id: 'pet-1',
      species: 'cat',
      x: 8.5,
      y: 22.5,
      mood: 'happy',
      energy: 80,
    }, defaultHub.grid, defaultHub.petAnchors);
    expect(pet.groundZ).toBeCloseTo(LOUNGE_ELEVATION, 3);
    const stepped = stepPetAi(pet, 0.05, {
      grid: lowered.grid,
      anchors: lowered.petAnchors,
      players: [],
    });
    expect(stepped.groundZ).toBe(0);
    expect(stepped.position.z).toBe(0);
  });

  it('keeps ModularHubArt chunk cache & mezzanine fade partitions valid across stair and platform swaps', () => {
    const windowBounds = { left: 1100, right: 1300, top: 600, bottom: 750 };
    const cache = new Map<string, SpriteImage>();
    const image = (url: string) => {
      let img = cache.get(url);
      if (!img) {
        img = pixelImage(url, 32, 32, () => [120, 100, 80, 255]);
        cache.set(url, img);
      }
      return img;
    };
    const art = new ModularHubArt({ ...defaultHub.layout, bounds: windowBounds }, image, createPixelCanvas);
    // Warm a settled chunk well east of both flights and the platform.
    const screen = createPixelCanvas(200, 150).getContext('2d')!;
    const draw = vi.spyOn(screen, 'drawImage');
    const visibleChunk = () => {
      draw.mockClear();
      expect(art.drawStill(screen, { scale: 1, originX: -1100, originY: -600, width: 200, height: 150 }, true)).toBe(true);
      return draw.mock.calls.find(([source]) => 'width' in source && source.width === CHUNK_SIZE)?.[0];
    };
    const chunk = visibleChunk();
    expect(chunk).toBeDefined();
    const repaint = vi.spyOn((chunk as HTMLCanvasElement).getContext('2d')!, 'clip');

    const movedStairs = resolveSunlitHub({ objects: [stairOverride(16, 4, 1)], deletedObjectIds: [] });
    art.updateLayout({ ...movedStairs.layout, bounds: windowBounds });
    expect(visibleChunk()).toBe(chunk);
    const partMoved = partitionStillRoomForDecks(art.stillRoom, art.layout, new Set(['mezzanine']));
    expect(partMoved.deckStaticIds.has('slab/mezzanine')).toBe(true);
    expect(partMoved.deckStaticIds.has('stair_main')).toBe(false);

    const reshaped = resolveSunlitHub({
      objects: [stepsOverride(17, 25, 0)],
      deletedObjectIds: [],
      platforms: platformsFor(Array.from({ length: 9 }, (_, i) => [16, 25 + i, 'lounge'] as [number, number, 'lounge'])),
    });
    art.updateLayout({ ...reshaped.layout, bounds: windowBounds });
    expect(visibleChunk()).toBe(chunk);
    expect(repaint).not.toHaveBeenCalled();
    const partReshaped = partitionStillRoomForDecks(art.stillRoom, art.layout, new Set(['mezzanine']));
    expect(partReshaped.deckStaticIds.has('slab/mezzanine')).toBe(true);
    expect(art.layout.objects.some(({ id }) => id.startsWith('lounge_trim_'))).toBe(true);
  });
});
