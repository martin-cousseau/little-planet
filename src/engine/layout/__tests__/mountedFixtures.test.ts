import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFurnitureDrawable } from '@/engine/furnitureArt';
import { worldToScreen } from '@/engine/isoMath';
import { planLayoutOps } from '@/features/build/layoutCommit';
import { ModularHubArt } from '@/engine/modularHubArt';
import { arrangeLevel, loadSunlitHub, resolveSunlitHub } from '@/engine/sunlitHubLevel';
import { createMockCanvas } from '@/engine/__tests__/mockCanvas';
import { mockLayoutBackend, LIVE_SCOPE, placed, testId, type FakeDatabase } from '@/features/build/__tests__/layoutBackend';
import { carriedBy, isArrangeable, levelOf, storedThings } from '@/features/build/arrange';
import { aimAtPoint, nearestFit, previewPlacement } from '@/features/build/buildGrid';
import { mapItem } from '@/features/build/buildItem';
import { useBuildStore } from '@/features/build/buildStore';
import { layoutEdits, layoutRoom } from '@/features/build/layoutWorld';
import { toEngineFurniture } from '@/features/build/nb3Furniture';
import { SUNLIT_LAYOUT } from '../definitions';
import { mountHostsOf, mountKindOf } from '../mounts';
import { objectKey, type ObjectOverride, type ObjectPosition } from '../ops';
import { NO_EDITS, type LayoutEdits } from '../resolve';
import { checkObject, checkObjectSpot, homePosition } from '../validate';

vi.mock('server-only', () => ({}));

const MOUNTED = SUNLIT_LAYOUT.assemblies.filter((a) => a.placement === 'mounted');
const store = useBuildStore.getState;
const at = (pos_x: number, pos_y: number, rest: Partial<ObjectPosition> = {}): ObjectPosition =>
  ({ level_id: 'ground', pos_x, pos_y, rotation: 0, host_key: null, ...rest });

describe('mounted fixtures: data-driven mounts and validation', () => {
  it('classifies all 36 mounted assemblies and accepts every default position', () => {
    expect(MOUNTED).toHaveLength(36);
    for (const assembly of MOUNTED) {
      expect(isArrangeable(assembly)).toBe(true);
      expect(mountKindOf(assembly.id)).not.toBeNull();
      expect(mapItem(assembly.id)?.mounted).toBe(true);
      expect(checkObject(NO_EDITS, assembly.id), assembly.id).toBeNull();
      const home = homePosition(assembly.id);
      if (home) {
        expect(checkObjectSpot(NO_EDITS, assembly.id, home)).toBeNull();
      }
    }
  });

  it('validates legal vs illegal wall bay mounts for windows and enforces wall height & non-overlap', () => {
    // Move mezzanine window along back wall and rotate onto left loft wall.
    expect(checkObjectSpot(NO_EDITS, 'window_mezz_0', at(1, 1, { level_id: 'mezzanine' }))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'window_mezz_0', at(1, 5, { level_id: 'mezzanine', rotation: 1 }))).toBeNull();
    // Move ground coffee window along ground back wall and onto tall lounge left wall.
    expect(checkObjectSpot(NO_EDITS, 'window_coffee', at(28, 1))?.problem).toBe('occupied');
    expect(checkObjectSpot(NO_EDITS, 'window_coffee', at(30, 1))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'window_coffee', at(1, 20, { level_id: 'lounge', rotation: 1 }))).toBeNull();

    // Tall ground windows do not fit on the shorter mezzanine wall.
    expect(checkObjectSpot(NO_EDITS, 'window_gallery', at(2, 1, { level_id: 'mezzanine' }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'window_coffee', at(2, 1, { level_id: 'mezzanine' }))?.problem).toBe('mount');

    // Wrong orientation on back wall, open floor, or overlapping another window are refused.
    expect(checkObjectSpot(NO_EDITS, 'window_mezz_0', at(3, 1, { level_id: 'mezzanine', rotation: 1 }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'window_mezz_0', at(6, 6, { level_id: 'mezzanine' }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'window_mezz_0', at(10, 1, { level_id: 'mezzanine' }))?.problem).toBe('occupied');
  });

  it('validates trailing ivy along east and south loft overhang edges and refuses off-edge spots', () => {
    expect(checkObjectSpot(NO_EDITS, 'ivy_east_0', at(16, 7, { level_id: 'mezzanine', rotation: 0 }))).toBeNull();
    // Rotate east ivy onto the south loft edge.
    expect(checkObjectSpot(NO_EDITS, 'ivy_east_0', at(11, 17, { level_id: 'mezzanine', rotation: 1 }))).toBeNull();
    // Rotate south ivy onto the east loft edge.
    expect(checkObjectSpot(NO_EDITS, 'ivy_south_0', at(16, 7, { level_id: 'mezzanine', rotation: 1 }))).toBeNull();

    // Refused on wrong axis, middle of loft, ground floor, or overlapping another ivy.
    expect(checkObjectSpot(NO_EDITS, 'ivy_east_0', at(11, 17, { level_id: 'mezzanine', rotation: 0 }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'ivy_east_0', at(8, 8, { level_id: 'mezzanine' }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'ivy_east_0', at(16, 7, { level_id: 'ground' }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'ivy_east_0', at(16, 11, { level_id: 'mezzanine' }))?.problem).toBe('occupied');
  });

  it('validates mantel_art on fireplace host AND on interior walls, refusing open floor', () => {
    // On fireplace host (default and shifted along mantel).
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(2, 3, { level_id: 'lounge', host_key: 'a:fireplace' }))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(2, 12, { level_id: 'lounge', host_key: 'a:fireplace' }))?.problem).toBe('mount');
    // On the same wall, windows and art compete for space.
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(24, 1, { rotation: 1 }))?.problem).toBe('occupied');
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(6, 1, { level_id: 'mezzanine', rotation: 1 }))?.problem).toBe('occupied');
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(2, 8, { level_id: 'lounge', host_key: 'a:fireplace' }))?.problem).toBe('mount');
    // On bare walls across levels.
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(1, 20, { level_id: 'lounge', rotation: 0 }))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(30, 1, { level_id: 'ground', rotation: 1 }))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(8, 1, { level_id: 'mezzanine', rotation: 1 }))).toBeNull();

    // Adapts zOffset cleanly when hung on the shorter mezzanine wall.
    const onMezz = resolveSunlitHub({
      objects: [{ object_id: 'mantel_art', revision: 1, state: 'placed', level_id: 'mezzanine', pos_x: 8, pos_y: 1, rotation: 1, host_key: null }],
      deletedObjectIds: [],
    });
    const art = onMezz.layout.objects.find((o) => o.id === 'mantel_art')!;
    expect(art.levelId).toBe('mezzanine');
    expect(art.aabb.zMin).toBeCloseTo(4.899 + 3.2, 2);

    // Refused on open floor or wrong host.
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(22, 22, { level_id: 'ground' }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'mantel_art', at(2, 3, { level_id: 'ground', host_key: 'a:bar_frame' }))?.problem).toBe('mount');
  });

  it('validates pendants on bar_frame host and mezzanine underside ceiling beams', () => {
    // Move along bar_frame beam rail.
    expect(checkObjectSpot(NO_EDITS, 'pendant_0', at(1, 6, { level_id: 'ground', host_key: 'a:bar_frame' }))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'pendant_0', at(1, 36, { host_key: 'a:bar_frame', rotation: 1 }))?.problem).toBe('mount');
    // Overlapping pendant_1 at (1, 21) on bar_frame is refused.
    expect(checkObjectSpot(NO_EDITS, 'pendant_0', at(1, 21, { level_id: 'ground', host_key: 'a:bar_frame' }))?.problem).toBe('occupied');
    // Unhosted on mezzanine underside ceiling beam (even if bar_frame is stored).
    const noBar: LayoutEdits = {
      objects: [{ object_id: 'bar_frame', revision: 1, state: 'stored' }],
      deletedObjectIds: [],
    };
    expect(checkObjectSpot(noBar, 'pendant_0', at(1, 6, { level_id: 'ground', host_key: 'a:bar_frame' }))?.problem).toBe('mount');
    expect(checkObjectSpot(noBar, 'pendant_0', at(15, 8, { level_id: 'ground' }))).toBeNull();
    expect(checkObjectSpot(noBar, 'pendant_0', at(8, 16, { level_id: 'ground' }))).toBeNull();
    expect(checkObjectSpot(noBar, 'pendant_0', at(25, 25, { level_id: 'ground' }))?.problem).toBe('mount');

    // Hanging on mezzanine underside adapts height cleanly below the loft deck.
    const underLoft = resolveSunlitHub({
      objects: [{ object_id: 'pendant_0', revision: 1, state: 'placed', level_id: 'ground', pos_x: 15, pos_y: 8, rotation: 0, host_key: null }],
      deletedObjectIds: [],
    });
    const p0 = underLoft.layout.objects.find((o) => o.id === 'pendant_0')!;
    expect(p0.aabb.zMin).toBeCloseTo(3.2, 2);
  });

  it.each([0, 1] as const)('rejects a carried picture crossing a window at rotation %i', (rotation) => {
    // A previous map version left a window off today's tracks. Only the
    // fireplace is edited, but its picture must still respect that window.
    const host = { kind: 'object.set' as const, objectId: 'fireplace', baseRevision: 0, position: { ...at(20, 24, { rotation }), host_key: null } };
    for (const explicit of [true, false]) {
      const objects: ObjectOverride[] = [];
      if (explicit) objects.push({
        object_id: 'mantel_art', revision: 1, state: 'placed', ...at(2, 3, { level_id: 'lounge', host_key: 'a:fireplace' }),
      });
      const layout = { objects, furniture: [], deletedObjectIds: [] };
      expect(planLayoutOps(layout, [host]).ok).toBe(true);
      objects.push({
        object_id: 'window_coffee', revision: 1, state: 'placed',
        ...at(21, 25, { rotation: rotation ? 0 : 1 }),
      });
      expect(planLayoutOps(layout, [host])).toMatchObject({ ok: false, key: 'a:mantel_art', reason: 'occupied' });
    }
  });

  it('validates bar_frame bounds, floor collision, and single facing', () => {
    expect(checkObjectSpot(NO_EDITS, 'bar_frame', at(30, 3, { level_id: 'ground' }))).toBeNull();
    // Out of high-ceiling bounds (under mezzanine or off-level) refused.
    expect(checkObjectSpot(NO_EDITS, 'bar_frame', at(10, 3, { level_id: 'ground' }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'bar_frame', at(30, 3, { level_id: 'mezzanine' }))?.problem).toBe('mount');
    // Rotation 1 is not legal for bar_frame.
    expect(checkObjectSpot(NO_EDITS, 'bar_frame', at(33, 3, { level_id: 'ground', rotation: 1 }))?.problem).toBe('unknown');
  });

  it('validates cornices and decorative wall/corner posts along legal rails and refuses open floor', () => {
    // Cornice moved between mezzanine (6.1) and ground back wall (9.16) adapts zOffset.
    const freeBack: LayoutEdits = {
      objects: [{ object_id: 'cornice_back_0', revision: 1, state: 'stored' }],
      deletedObjectIds: [],
    };
    expect(checkObjectSpot(freeBack, 'cornice_back_upper_0', at(17, 0, { level_id: 'ground' }))).toBeNull();
    expect(checkObjectSpot(freeBack, 'cornice_back_upper_0', at(20, 20, { level_id: 'ground' }))?.problem).toBe('mount');
    const raised = resolveSunlitHub({
      objects: [
        { object_id: 'cornice_back_0', revision: 1, state: 'stored' },
        { object_id: 'cornice_back_upper_0', revision: 1, state: 'placed', level_id: 'ground', pos_x: 17, pos_y: 0, rotation: 0, host_key: null },
      ],
      deletedObjectIds: [],
    });
    expect(raised.layout.objects.find((o) => o.id === 'cornice_back_upper_0')!.aabb.zMin).toBeCloseTo(9.16, 2);

    // Posts along wall tracks & front corner track.
    expect(checkObjectSpot(NO_EDITS, 'post_gallery', at(30, 1, { level_id: 'ground' }))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'post_gallery', at(22, 22, { level_id: 'ground' }))?.problem).toBe('mount');
    expect(checkObjectSpot(NO_EDITS, 'post_left_corner', at(5, 34, { level_id: 'ground' }))).toBeNull();
    expect(checkObjectSpot(NO_EDITS, 'post_left_corner', at(20, 20, { level_id: 'ground' }))?.problem).toBe('mount');
  });

  it('snaps dragged mounted fixtures onto legal tracks and finds nearest fit when taking from Stored', () => {
    const room = layoutRoom(NO_EDITS);
    const ivy = mapItem('ivy_east_0')!;
    const spot = nearestFit(room, [], ivy, 0, { x: 15, y: 8 }, 'mezzanine');
    expect(spot).not.toBeNull();
    expect(spot!.x).toBe(16);
    expect(previewPlacement(room, [], ivy, spot!, 0, 'mezzanine').ok).toBe(true);

    // Snapping via aimAtPoint near a wall bay snaps window_mezz_0 to y = 1.
    const win = mapItem('window_mezz_0')!;
    const camera = { originX: 0, originY: 0, zoom: 1 };
    const aimed = aimAtPoint(
      worldToScreen({ x: 8 + win.footprint.width / 2, y: 1.5, z: 4.899 + 0.75 }, camera),
      { camera, pickTile: () => ({ x: 5, y: 2, z: 4.899 }) },
      room, [], win, 0, 'mezzanine',
    );
    expect(aimed).toEqual({ level: 'mezzanine', origin: { x: 6, y: 1 } });
    expect(previewPlacement(room, [], win, aimed.origin, 0, aimed.level).ok).toBe(true);

    const pendant = mapItem('pendant_0')!;
    const beam = aimAtPoint(
      worldToScreen({ x: 33.5 + pendant.footprint.width / 2, y: 13.5 + pendant.footprint.depth / 2, z: 5.9 }, camera),
      { camera, pickTile: () => null }, room, [], pendant, 0, 'ground',
    );
    expect(beam.origin).toEqual({ x: 33.5, y: 12.5 });
    expect(previewPlacement(room, [], pendant, beam.origin, 0, beam.level)).toMatchObject({
      ok: true, position: { host_key: 'a:bar_frame', pos_x: 1, pos_y: 19 },
    });
  });
});

describe('mounted fixtures: host-child moves, store, delete, and chunk cache invalidation', () => {
  let database: FakeDatabase;
  const saved = () => store().refresh();

  beforeEach(async () => {
    ({ database } = mockLayoutBackend());
    store().reset();
    await store().hydrate(LIVE_SCOPE);
    store().enter();
  });
  afterEach(() => {
    store().reset();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('moves bar_frame along with its mounted pendant_0..2 children and keeps them parented', async () => {
    const before = arrangeLevel(NO_EDITS);
    const p0Before = before.props.find((p) => p.id === 'pendant_0')!;

    store().select(objectKey('bar_frame'));
    expect(store().moveSelectedTo(30, 3, 'ground')).toBe(true);
    await saved();

    const after = arrangeLevel(layoutEdits(store().layout));
    const p0After = after.props.find((p) => p.id === 'pendant_0')!;
    expect(p0After.tileX - p0Before.tileX).toBeCloseTo(-3, 5);
    expect(p0After.tileY - p0Before.tileY).toBeCloseTo(0, 5);
    expect(p0After.zOffset).toBeCloseTo(5.9, 5);
    expect(p0After.parentId).toBe('bar_frame_beams');
    expect(mountHostsOf(layoutEdits(store().layout)).find((h) => h.objectId === 'bar_frame')?.corner).toEqual({ x: 30, y: 3 });
  });

  it.each([false, true])('moves fireplace with clock and art (explicit attachment %s)', async (explicit) => {
    if (explicit) {
      database.objects = [{
        object_id: 'mantel_art', revision: ++database.revision, state: 'placed',
        ...at(2, 3, { level_id: 'lounge', host_key: 'a:fireplace' }),
      }];
      await saved();
    }
    const before = arrangeLevel(NO_EDITS);
    const artBefore = before.props.find((p) => p.id === 'mantel_art')!;

    store().select(objectKey('fireplace'));
    expect(store().moveSelectedTo(20, 24, 'ground')).toBe(true);
    await saved();

    const after = arrangeLevel(layoutEdits(store().layout));
    const artAfter = after.props.find((p) => p.id === 'mantel_art')!;
    expect(artAfter.tileX).toBeCloseTo(21);
    expect(artAfter.tileY).toBeCloseTo(explicit ? 25.5 : 26.3);
    const clock = after.props.find((p) => p.id === 'mantel_clock')!;
    expect(clock.tileX).toBeCloseTo(20.75);
    expect(clock.tileY).toBeCloseTo(26.4);
    expect(artAfter.levelId).toBe('ground');
    expect(artAfter.zOffset).toBeCloseTo(artBefore.zOffset, 5);
    expect(artAfter.parentId).toBe('fireplace');
    expect(carriedBy(store().layout, objectKey('fireplace')).objects).toContain('mantel_art');
  });

  it('stores bar_frame and atomically moves pendant_0..2 to Stored, and undo restores all four', async () => {
    store().select(objectKey('bar_frame'));
    expect(store().storeSelected()).toBe(true);
    await saved();

    expect(storedThings(store().layout)).toEqual(
      expect.arrayContaining([
        objectKey('bar_frame'),
        objectKey('pendant_0'),
        objectKey('pendant_1'),
        objectKey('pendant_2'),
      ]),
    );
    expect(levelOf(store().layout, objectKey('pendant_0'))).toBeNull();

    // Undo brings bar_frame and all three pendants back in one step.
    expect(store().undo()).toBe(true);
    await saved();
    expect(levelOf(store().layout, objectKey('bar_frame'))).toBe('ground');
    expect(levelOf(store().layout, objectKey('pendant_0'))).toBe('ground');
    expect(levelOf(store().layout, objectKey('pendant_2'))).toBe('ground');
  });

  it('stores fireplace and atomically moves mantel_art to Stored, where mantel_art can be hung on a wall', async () => {
    store().select(objectKey('fireplace'));
    expect(store().storeSelected()).toBe(true);
    await saved();

    expect(storedThings(store().layout)).toEqual(
      expect.arrayContaining([objectKey('fireplace'), objectKey('mantel_art')]),
    );

    // Take mantel_art from Stored and hang it on the ground back wall (rotation 1).
    store().takeStored(objectKey('mantel_art'));
    expect(store().rotate()).toBe(true);
    store().aimAt(30, 1, 'pointer', 'ground');
    expect(store().confirm()).toBe(true);
    await saved();

    expect(levelOf(store().layout, objectKey('mantel_art'))).toBe('ground');
    expect(database.objects.find((o) => o.object_id === 'mantel_art')).toMatchObject({
      state: 'placed', level_id: 'ground', pos_x: 30, pos_y: 1, rotation: 1, host_key: null,
    });
  });

  it('permanently deletes mounted fixtures and moves mounted children to Stored when deleting their host', async () => {
    // Delete a mounted fixture directly.
    expect(store().askToDelete(objectKey('ivy_east_0'))).toBe(true);
    await saved();
    expect(await store().confirmDeletion()).toBe(true);
    expect(store().layout.deletedObjectIds).toContain('ivy_east_0');
    expect(levelOf(store().layout, objectKey('ivy_east_0'))).toBeNull();

    // Delete bar_frame permanently -> pendants move to Stored atomically.
    expect(store().askToDelete(objectKey('bar_frame'))).toBe(true);
    await saved();
    expect(await store().confirmDeletion()).toBe(true);
    expect(store().layout.deletedObjectIds).toEqual(expect.arrayContaining(['bar_frame', 'ivy_east_0']));
    expect(storedThings(store().layout)).toEqual(
      expect.arrayContaining([objectKey('pendant_0'), objectKey('pendant_1'), objectKey('pendant_2')]),
    );
  });

  it('invalidates ModularHubArt chunks surgically when mounted fixtures move, rotate, store, or delete', () => {
    const hub = loadSunlitHub();
    const { factory, clips } = createMockCanvas();
    const sprite = factory(64, 64)!;
    const art = new ModularHubArt(hub.layout, () => sprite, factory);
    const sofa = toEngineFurniture([placed({ id: testId(1), tile_x: 20, tile_y: 26, level_id: 'ground' })])[0]!;
    const tints = new Map();
    const furnitureDrawable = buildFurnitureDrawable(sofa, () => sprite, tints, factory);
    art.setFurniture([furnitureDrawable]);
    art.prepare();

    const screen = factory(512, 512)!.getContext('2d')!;
    const view = { scale: 1, originX: 512, originY: 512, width: 1536, height: 1536 };
    for (let frame = 0; frame < 6; frame++) expect(art.drawStill(screen, view, true)).toBe(true);
    const copies = vi.spyOn(screen, 'drawImage');
    function visibleChunks() {
      copies.mockClear();
      expect(art.drawStill(screen, view, true)).toBe(true);
      return copies.mock.calls.map(([sheet]) => sheet as HTMLCanvasElement);
    }
    const chunks = visibleChunks();
    expect(chunks).toHaveLength(9);
    const before = chunks.map((chunk) => clips.get(chunk)!);

    // Move & rotate window_mezz_0 onto the left loft wall.
    const movedEdits: LayoutEdits = {
      objects: [{
        object_id: 'window_mezz_0', revision: 1, state: 'placed',
        level_id: 'mezzanine', pos_x: 1, pos_y: 5, rotation: 1, host_key: null,
      } satisfies ObjectOverride],
      deletedObjectIds: [],
    };
    art.updateLayout(resolveSunlitHub(movedEdits).layout);
    const repainted = chunks.filter((chunk, index) => clips.get(chunk)! > before[index]!);
    expect(repainted.length).toBeGreaterThan(0);
    expect(repainted.length).toBeLessThan(chunks.length);
    expect(repainted).toContain(chunks[1]);
    expect(repainted).not.toContain(chunks[8]);
    visibleChunks().forEach((chunk, index) => expect(chunk).toBe(chunks[index]));
    expect(art.stillRoom.furniture).toHaveLength(1);
    expect(art.stillRoom.world.some((i) => i.id === 'window_mezz_0')).toBe(true);

    // Store window_mezz_0 -> removed from stillRoom, cached furniture intact.
    art.updateLayout(resolveSunlitHub({
      objects: [{ object_id: 'window_mezz_0', revision: 2, state: 'stored' }],
      deletedObjectIds: [],
    }).layout);
    expect(art.stillRoom.furniture).toHaveLength(1);
    expect(art.stillRoom.world.some((i) => i.id === 'window_mezz_0')).toBe(false);

    // Permanently delete ivy_east_0 -> removed from stillRoom, cached furniture intact.
    art.updateLayout(resolveSunlitHub({ objects: [], deletedObjectIds: ['ivy_east_0'] }).layout);
    expect(art.stillRoom.furniture).toHaveLength(1);
    expect(art.stillRoom.world.some((i) => i.id === 'ivy_east_0')).toBe(false);
    expect(art.drawStill(screen, view, true)).toBe(true);
  });
});
