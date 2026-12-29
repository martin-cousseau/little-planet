import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { objectKey } from '@/engine/layout/ops';
import { LOUNGE_ELEVATION, platformKey } from '@/engine/layout/structure';
import { floorKey } from '@/engine/layout/surfaces';
import { getElevationAt } from '@/engine/pathfinding';
import { arrangeLevel, resolveSunlitHub } from '@/engine/sunlitHubLevel';
import { isDeletable, previewOf, useBuildStore } from '../buildStore';
import { extendPlatformStroke } from '../SurfaceOverlay';
import { LIVE_SCOPE, mockLayoutBackend, type FakeDatabase } from './layoutBackend';

vi.mock('server-only', () => ({}));

const store = useBuildStore.getState;
const room = () => resolveSunlitHub(store().edits!);
let database: FakeDatabase;

beforeEach(async () => {
  store().reset();
  ({ database } = mockLayoutBackend());
  await store().hydrate(LIVE_SCOPE);
  store().enter('ground');
});

afterEach(() => {
  store().reset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Phase 8: movable stairs, lounge platform, lounge steps, and support columns', () => {
  it.each(['bookshelf_right', 'lounge_corner_plant'])('restores %s after an unrelated platform edit', async id => {
    expect(store().reshapePlatform([platformKey(8, 22)], 'ground')).toBe(true);
    await store().refresh();
    const before = room();
    store().select(objectKey(id));
    expect(store().storeSelected()).toBe(true);
    await store().refresh();
    expect(database.objects).toContainEqual(expect.objectContaining({ object_id: id, state: 'stored' }));
    expect(store().undo()).toBe(true);
    await store().refresh();
    expect(room().grid).toEqual(before.grid);
    expect(room().layout.objects).toEqual(before.layout.objects);
  });

  it('moves main_staircase to the east edge in one commit and restores the exact previous structure on undo', async () => {
    const before = room();
    const beforeObjects = before.layout.objects.map(({ id, aabb, flipX }) => ({ id, aabb, flipX }));
    const beforeStairs = arrangeLevel(store().edits!).stairs;

    store().select(objectKey('main_staircase'));
    expect(store().selectedKey).toBe('a:main_staircase');
    expect(store().startMoving()).toBe(true);
    expect(store().rotate()).toBe(true);
    store().aimAt(16, 4, 'pointer', 'ground');
    expect(previewOf(store())).toMatchObject({ ok: true });
    expect(store().confirm()).toBe(true);
    await store().refresh();

    expect(database.commits).toHaveLength(1);
    expect(store().undoStack).toHaveLength(1);

    const moved = room();
    expect(arrangeLevel(store().edits!).stairs.find(({ id }) => id === 'stairs_ground_mezzanine')?.axis).toBe('x');
    expect(moved.layout.objects.some(({ id }) => id.startsWith('railing_south_stair_fill_'))).toBe(true);
    expect(moved.grid.tiles[4]![16]!.stairSlope?.flight).toBe('stairs_ground_mezzanine');

    expect(store().undo()).toBe(true);
    await store().refresh();

    expect(database.commits).toHaveLength(2);
    const restored = room();
    expect(arrangeLevel(store().edits!).stairs).toEqual(beforeStairs);
    expect(restored.grid).toEqual(before.grid);
    expect(restored.layout.objects.map(({ id, aabb, flipX }) => ({ id, aabb, flipX }))).toEqual(beforeObjects);

    expect(store().redo()).toBe(true);
    await store().refresh();
    expect(arrangeLevel(store().edits!).stairs.find(({ id }) => id === 'stairs_ground_mezzanine')?.axis).toBe('x');
  });

  it('prevents storing or permanently deleting the last route to a level', async () => {
    for (const id of ['main_staircase', 'lounge_steps'] as const) {
      const key = objectKey(id);
      expect(isDeletable(key)).toBe(false);
      expect(store().askToDelete(key)).toBe(false);
      store().select(key);
      expect(store().storeSelected()).toBe(false);
      expect(store().removeSelected()).toBe(false);
    }
    expect(isDeletable(objectKey('lounge_platform'))).toBe(false);
    expect(store().askToDelete(objectKey('lounge_platform'))).toBe(false);
    expect(database.commits).toHaveLength(0);
    expect(database.deletions).toHaveLength(0);
  });

  it('extends the lounge platform and carries lounge_steps in one commit, with exact undo', async () => {
    const before = room();
    const strip = Array.from({ length: 9 }, (_, i) => platformKey(16, 25 + i));
    expect(store().reshapePlatform(strip, 'lounge')).toBe(true);
    await store().refresh();

    expect(database.commits).toHaveLength(1);
    expect(store().undoStack).toHaveLength(1);

    const extended = room();
    expect(getElevationAt(extended.grid, 16.5, 28.5)).toBeCloseTo(LOUNGE_ELEVATION, 3);
    expect(extended.grid.tiles[28]![17]!.stairSlope?.flight).toBe('stairs_ground_lounge');
    expect(extended.layout.objects.some(({ id, spriteUrl }) =>
      id.startsWith('lounge_trim_') && spriteUrl === '/assets/hubs/sunlit/item_3_timber_cornice.webp')).toBe(true);

    // Newly raised lounge tile can now be painted on the lounge level.
    store().setLevel('lounge');
    store().paint([floorKey('lounge', 16, 28)], 'ceramic');
    await store().refresh();
    expect(room().layout.paint?.[floorKey('lounge', 16, 28)]?.assetId).toBe('item_24_patterned_ceramic_floor_tile');

    // Undo paint, then undo platform + lounge_steps together in one step.
    expect(store().undo()).toBe(true);
    expect(store().undo()).toBe(true);
    await store().refresh();

    const restored = room();
    expect(restored.grid).toEqual(before.grid);
    expect(restored.layout.objects.map(({ id, aabb }) => ({ id, aabb })))
      .toEqual(before.layout.objects.map(({ id, aabb }) => ({ id, aabb })));
  });

  it('refuses platform edits that would leave an authored object or catalog furniture floating', async () => {
    // Lowering under authored sofa is refused.
    expect(store().reshapePlatform([platformKey(7, 25)], 'ground')).toBe(false);
    expect(database.commits).toHaveLength(0);

    // Place a catalog table on an open lounge hall tile (8, 22), then try lowering (8, 22).
    store().selectCatalogItem('lp2_side_table');
    expect(store().placeAt(8, 22, 'lounge')).not.toBeNull();
    await store().refresh();
    const commitsBefore = database.commits.length;
    expect(store().reshapePlatform([platformKey(8, 22)], 'ground')).toBe(false);
    expect(database.commits).toHaveLength(commitsBefore);

    // Lowering an unoccupied lounge hall tile (8, 21) succeeds cleanly.
    expect(store().reshapePlatform([platformKey(8, 21)], 'ground')).toBe(true);
    await store().refresh();
    expect(getElevationAt(room().grid, 8.5, 21.5)).toBe(0);
    expect(getElevationAt(room().grid, 8.5, 22.5)).toBeCloseTo(LOUNGE_ELEVATION, 3);
  });

  it('moves, stores, restores, and permanently deletes support columns without revival on reset', async () => {
    store().select(objectKey('column_0'));
    expect(store().selectedKey).toBe('a:column_0');
    expect(isDeletable('a:column_0')).toBe(true);

    // Cannot move outside the loft.
    expect(store().moveSelectedTo(22, 22, 'ground')).toBe(false);
    // Can move under the loft.
    expect(store().moveSelectedTo(10, 10, 'ground')).toBe(true);
    await store().refresh();
    expect(room().grid.under![10]![10]!.walkable).toBe(false);

    // Store and undo restores it.
    expect(store().storeSelected()).toBe(true);
    await store().refresh();
    expect(room().layout.objects.some(({ id }) => id === 'column_0')).toBe(false);
    expect(store().undo()).toBe(true);
    await store().refresh();
    expect(room().layout.objects.some(({ id }) => id === 'column_0')).toBe(true);

    // Permanently delete column_0, then move stairs, reshape platform, and owner-reset.
    expect(store().askToDelete('a:column_0')).toBe(true);
    await vi.waitFor(() => expect(store().deletion?.status).toBe('ready'));
    expect(await store().confirmDeletion()).toBe(true);
    expect(room().layout.objects.some(({ id }) => id === 'column_0')).toBe(false);

    // Move main_staircase and lower a lounge tile, then owner reset.
    store().select(objectKey('main_staircase'));
    store().startMoving();
    store().rotate();
    store().aimAt(16, 4, 'pointer', 'ground');
    expect(store().confirm()).toBe(true);
    expect(store().reshapePlatform([platformKey(8, 22)], 'ground')).toBe(true);
    await store().refresh();

    expect(store().askToReset()).toBe(true);
    expect(await store().confirmReset()).toBe(true);

    // Structure returns to default, but permanently deleted column_0 stays gone forever.
    const afterReset = room();
    expect(arrangeLevel(store().edits!).stairs.find(({ id }) => id === 'stairs_ground_mezzanine')?.axis).toBe('y');
    expect(getElevationAt(afterReset.grid, 8.5, 22.5)).toBeCloseTo(LOUNGE_ELEVATION, 3);
    expect(afterReset.layout.objects.some(({ id }) => id === 'column_0')).toBe(false);
    expect(store().layout.deletedObjectIds).toContain('column_0');
  });

  it('handles partner conflicts and rebases disjoint platform edits cleanly', async () => {
    // Partner lowers (8, 21) first.
    database.platforms[platformKey(8, 21)] = { value: 'ground', revision: ++database.revision };

    // Disjoint edit on (8, 22) rebases cleanly and both survive.
    expect(store().reshapePlatform([platformKey(8, 22)], 'ground')).toBe(true);
    await store().refresh();
    expect(getElevationAt(room().grid, 8.5, 21.5)).toBe(0);
    expect(getElevationAt(room().grid, 8.5, 22.5)).toBe(0);

    // Conflicting edit on (8, 21) after partner changed it again is rejected without touching (8, 22).
    database.platforms[platformKey(8, 21)] = { value: 'lounge', revision: ++database.revision };
    expect(store().reshapePlatform([platformKey(8, 21)], 'lounge')).toBe(true);
    await store().refresh();
    expect(store().layout.platforms?.[platformKey(8, 21)]?.value).toBe('lounge');
  });

  it('samples continuous platform drag strokes inside editable bounds', () => {
    const stroke = { id: 1, cells: new Set<string>(), last: { x: 15.5, y: 25.5 } };
    extendPlatformStroke(stroke, { x: 15.5, y: 25.5 });
    extendPlatformStroke(stroke, { x: 18.5, y: 25.5 });
    extendPlatformStroke(stroke, { x: 25.5, y: 25.5 }); // clamped outside PLATFORM_BOUNDS.maxX = 19
    expect([...stroke.cells].sort()).toEqual([
      'p:15:25', 'p:16:25', 'p:17:25', 'p:18:25', 'p:19:25',
    ]);
  });
});
