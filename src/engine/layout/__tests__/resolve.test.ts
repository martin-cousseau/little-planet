import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import levelJson from '@/data/sunlitHubLevel.json';
import { ModularHubArt } from '../../modularHubArt';
import { tileAt, type WalkGrid } from '../../pathfinding';
import {
  arrangeLevel, loadSunlitHub, resolveSunlitHub, resolveWalkGrid, sunlitHubLevelSchema, type ModularHub,
} from '../../sunlitHubLevel';
import type { MapObjectPlacement } from '../../types';
import { assembliesSchema, findAssembly, SUNLIT_LAYOUT } from '../definitions';
import { takenBy, tileBlock, tilesIn, type TileRect } from '../occupancy';
import type { ObjectOverride } from '../ops';
import { measureFloor } from '../reachability';
import { editsKey, NO_EDITS, resolveLevel, type LayoutEdits } from '../resolve';

const hub = loadSunlitHub();

function placed(object_id: string, pos_x: number, pos_y: number, rest: Partial<ObjectOverride> = {}): ObjectOverride {
  const level_id = arrangeLevel(NO_EDITS).props.find(({ id }) => id === findAssembly(object_id)!.members[0])!.levelId;
  return { object_id, state: 'placed', revision: 1, pos_x, pos_y, level_id, host_key: null, rotation: 0, ...rest } as ObjectOverride;
}
const stored = (object_id: string): ObjectOverride => ({ object_id, state: 'stored', revision: 1 });
const edits = (...objects: ObjectOverride[]): LayoutEdits => ({ objects, deletedObjectIds: [] });
const without = (...deletedObjectIds: string[]): LayoutEdits => ({ objects: [], deletedObjectIds });

const ids = ({ layout }: ModularHub) => new Set(layout.objects.map(({ id }) => id));
const objectOf = ({ layout }: ModularHub, id: string) => layout.objects.find((object) => object.id === id)!;
/** The tiles that every solid part of an assembly takes, or that a rug lies on. */
function rectsOf(where: LayoutEdits, id: string): TileRect[] {
  const { segments, props } = arrangeLevel(where);
  const parts = [...segments, ...props].filter((object) => findAssembly(id)!.members.includes(object.id));
  const solid = parts.filter((part) => part.solid);
  return (solid.length > 0 ? solid : parts).map((part) =>
    takenBy(part) ?? tileBlock([{ tileX: part.tileX, tileY: part.tileY, ...part.footprint }]));
}
/** What the position of an assembly refers to. */
function cornerOf(where: LayoutEdits, id: string) {
  const rects = rectsOf(where, id);
  return { x: Math.min(...rects.map(({ x }) => x)), y: Math.min(...rects.map(({ y }) => y)) };
}
const isOpen = (grid: WalkGrid, x: number, y: number, z: number) => tileAt(grid, x, y, z)?.walkable ?? false;

/** Everything on the floor that players can move. */
const MOVABLE = SUNLIT_LAYOUT.assemblies.filter(({ placement, movable }) => placement === 'floor' && movable).map(({ id }) => id);

describe('a space without edits', () => {
  /** Taken from the map as it was before layouts could change it (LIT-155). Change them only along with the map. */
  const BASELINE = {
    objects: 'd5b6ed28c78f7bc4',
    slabs: '656d2c75e295ed92',
    bounds: 'ce34d593b40e3db9',
    order: 'd79aa16ec2776cb0',
    grid: '8ff00a54b5a22eed',
    stations: 'ffd14b59b090cd94',
    petAnchors: '812b12f783970d7c',
    floorHeightmap: '34ffe6066d9e60d2',
    underHeightmap: 'b059cc4cc67d0cd8',
  };

  function digest({ layout, grid, stations, petAnchors, floorHeightmap }: ModularHub): typeof BASELINE {
    const hash = (part: unknown) => createHash('sha256').update(JSON.stringify(part, (_key, value: unknown) =>
      (typeof value === 'number' ? Math.round(value * 1e6) / 1e6 : value))).digest('hex').slice(0, 16);
    const art = new ModularHubArt(layout, () => undefined, () => null);
    return {
      objects: hash(layout.objects), slabs: hash(layout.slabs), bounds: hash(layout.bounds),
      order: hash([art.decals.map(({ id }) => id), art.items.map(({ id }) => id)]),
      grid: hash({ ...grid }), stations: hash(stations), petAnchors: hash(petAnchors),
      floorHeightmap: hash(floorHeightmap), underHeightmap: hash(layout.underHeightmap),
    };
  }

  it('has the positions, drawing order, floor, stations and perches of the default map', () => {
    expect(digest(hub)).toEqual(BASELINE);
    expect(measureFloor(hub.grid)).toEqual({ regions: 1, open: 1406 });
  });

  it('gets the default map itself, also after everything was put back', () => {
    expect(resolveSunlitHub()).toBe(hub);
    expect(resolveSunlitHub(edits({ object_id: 'sofa', state: 'default', revision: 7 }))).toBe(hub);
    expect(resolveWalkGrid()).toBe(hub.grid);
  });

  it('looks the same if every object is put exactly where it was', () => {
    const home = resolveSunlitHub(edits(...MOVABLE.map((id) => {
      const { x, y } = cornerOf(NO_EDITS, id);
      return placed(id, x, y);
    })));
    expect(home).not.toBe(hub);
    expect(digest(home)).toEqual(BASELINE);
  });
});

describe('moving an object', () => {
  it.each(MOVABLE)('keeps the sprite, the box and the blocked tiles of %s together', (id) => {
    const from = cornerOf(NO_EDITS, id);
    const [dx, dy] = [from.x > 20 ? -3 : 3, from.y > 20 ? -2 : 2];
    const there = edits(placed(id, from.x + dx, from.y + dy));
    const room = resolveSunlitHub(there);
    expect(rectsOf(there, id)).toEqual(rectsOf(NO_EDITS, id).map((rect) => ({ ...rect, x: rect.x + dx, y: rect.y + dy })));
    for (const member of findAssembly(id)!.members) {
      const [before, after] = [objectOf(hub, member), objectOf(room, member)];
      expect(after.aabb.xMin - before.aabb.xMin).toBeCloseTo(dx, 9);
      expect(after.aabb.yMin - before.aabb.yMin).toBeCloseTo(dy, 9);
      expect(after.aabb.zMin).toBeCloseTo(before.aabb.zMin, 9);
      // Along one tile, the picture moves half of its width across and half of its height down.
      expect(after.sprite.left - before.sprite.left).toBeCloseTo((dx - dy) * 32, 6);
      expect(after.sprite.top - before.sprite.top).toBeCloseTo((dx + dy) * 16, 6);
      expect(after).toMatchObject({ flipX: before.flipX, clip: before.clip });
    }
  });

  it('turns an object into its mirror image on the transposed tiles', () => {
    const [{ width, depth }] = rectsOf(NO_EDITS, 'sofa') as [TileRect];
    const turned = edits(placed('sofa', 20, 24, { rotation: 1, level_id: 'ground' } as never));
    const room = resolveSunlitHub(turned);
    expect(rectsOf(turned, 'sofa')).toEqual([{ x: 20, y: 24, width: depth, depth: width }]);
    const [before, after] = [objectOf(hub, 'sofa'), objectOf(room, 'sofa')];
    expect(after.flipX).toBe(!before.flipX);
    expect(after.sprite.width).toBeCloseTo(before.sprite.width, 6);
    // The sprite stays over the middle of its box.
    const middle = ({ aabb, sprite }: MapObjectPlacement) =>
      sprite.left + sprite.width / 2 - (aabb.xMin + aabb.xMax - aabb.yMin - aabb.yMax) * 16;
    expect(middle(after)).toBeCloseTo(-middle(before), 6);
  });

  it('closes the tiles where it is and opens those where it was, at the height of the new floor', () => {
    const there = edits(placed('sofa', 20, 24, { level_id: 'ground' } as never));
    const room = resolveSunlitHub(there);
    expect(objectOf(room, 'sofa')).toMatchObject({ levelId: 'ground', aabb: { zMin: 0 } });
    for (const { x, y } of rectsOf(there, 'sofa').flatMap(tilesIn)) expect(isOpen(room.grid, x, y, 0)).toBe(false);
    for (const { x, y } of rectsOf(NO_EDITS, 'sofa').flatMap(tilesIn)) {
      expect(isOpen(hub.grid, x, y, 0.686)).toBe(false);
      expect(isOpen(room.grid, x, y, 0.686)).toBe(true);
    }
  });

  it('takes along what stands on it, its station, its perches and the spots that pets like', () => {
    const from = cornerOf(NO_EDITS, 'atrium_planter');
    const room = resolveSunlitHub(edits(placed('atrium_planter', from.x + 1, from.y + 3)));
    const shift = <T extends { id: string; x: number; y: number }>(list: (from: ModularHub) => readonly T[], id: string) => {
      const [a, b] = [hub, room].map((one) => list(one).find((item) => item.id === id)!) as [T, T];
      return [b.x - a.x, b.y - a.y].map((value) => Math.round(value * 1e6) / 1e6);
    };
    expect(shift(({ stations }) => stations, 'botanical_pet_corner')).toEqual([1, 3]);
    for (const perch of ['perch_olive_bough_w', 'perch_olive_bough_e', 'perch_olive_rim', 'botanical_south']) {
      expect(shift(({ petAnchors }) => petAnchors, perch)).toEqual([1, 3]);
    }
    expect(shift(({ stations }) => stations, 'espresso_bar')).toEqual([0, 0]);

    const hearth = cornerOf(NO_EDITS, 'fireplace');
    const warm = resolveSunlitHub(edits(placed('fireplace', hearth.x + 1, hearth.y)));
    expect(objectOf(warm, 'mantel_clock').aabb.xMin - objectOf(hub, 'mantel_clock').aabb.xMin).toBeCloseTo(1, 9);
    expect(objectOf(warm, 'mantel_clock').parentId).toBe('fireplace');
  });

  it('does nothing for a place that the map does not have, or for what holds the floors together', () => {
    for (const one of [
      placed('sofa', 20, 24, { level_id: 'attic' } as never), placed('sofa', 400, 24),
      { ...placed('sofa', 5, 5), object_id: 'main_staircase' }, { ...placed('sofa', 5, 5), object_id: 'unheard_of' },
    ]) expect(resolveSunlitHub(edits(one))).toBe(hub);
    expect(resolveSunlitHub(without('main_staircase', 'shell_walls', 'lounge_platform'))).toBe(hub);
  });

  it('lets people through what would lock part of the room, the same way for both players', () => {
    // Right in front of the way up. No rule allows it, but the database cannot know that.
    const blocking = [placed('bookshelf_left', 11, 23, { level_id: 'ground', rotation: 1 } as never), placed('sofa', 9, 23, { level_id: 'ground' } as never)];
    const room = resolveSunlitHub(edits(...blocking));
    expect(measureFloor(room.grid).open).toBeGreaterThan(1300);
    expect(ids(room).has('sofa')).toBe(true);
    expect(resolveWalkGrid(edits(...[...blocking].reverse()))).toEqual(room.grid);
  });

  it('knows edits that give the same map', () => {
    const [sofa, clock] = [placed('sofa', 20, 24), stored('mantel_clock')];
    expect(editsKey(edits(sofa, clock))).toBe(editsKey(edits(clock, { ...sofa, revision: 9 })));
    expect(editsKey(edits(sofa))).not.toBe(editsKey(edits({ ...sofa, pos_x: 21 } as ObjectOverride)));
    expect(editsKey(edits({ object_id: 'sofa', state: 'default', revision: 3 }))).toBe(editsKey(NO_EDITS));
  });
});

describe.each([
  ['deleted forever', without],
  ['stored', (...gone: string[]) => edits(...gone.map(stored))],
])('an object that is %s', (_name, remove) => {
  it('leaves no sprite, no collision, no station and no perch', () => {
    const gone = ['atrium_planter', 'bookshelf_right'];
    const room = resolveSunlitHub(remove(...gone));
    for (const id of gone) {
      const { members, station, perches, spots } = findAssembly(id)!;
      for (const member of members) expect(ids(room).has(member)).toBe(false);
      expect(room.stations.map((one) => one.id)).not.toContain(station);
      for (const anchor of [...perches, ...spots]) expect(room.petAnchors.map((one) => one.id)).not.toContain(anchor);
      const z = id === 'atrium_planter' ? 0 : 0.686;
      const covered = rectsOf(NO_EDITS, id).flatMap(tilesIn);
      expect(covered.some(({ x, y }) => isOpen(hub.grid, x, y, z))).toBe(false);
      // The fireplace reaches into the last tile of the bookshelf next to it.
      const shared = rectsOf(NO_EDITS, 'fireplace').flatMap(tilesIn);
      const freed = covered.filter((tile) => !shared.some(({ x, y }) => x === tile.x && y === tile.y));
      expect(freed.filter(({ x, y }) => !isOpen(room.grid, x, y, z))).toEqual([]);
      expect(freed.length).toBeGreaterThan(3);
    }
    expect(room.stations).toHaveLength(hub.stations.length - 2);
    const left = hub.layout.objects.filter((object) => !gone.some((id) => findAssembly(id)!.members.includes(object.id)));
    expect(room.layout.objects.map(({ id }) => id)).toEqual(left.map(({ id }) => id));
    // Without the images of what is gone, nobody waits for them either.
    expect(room.layout.requiredUrls).not.toContain(objectOf(hub, 'atrium_tree').spriteUrl);
  });

  it('takes away what stands on it, unless that was moved somewhere else', () => {
    const room = resolveSunlitHub(remove('fireplace'));
    for (const id of ['fireplace', 'mantel_clock', 'mantel_candles', 'mantel_art']) expect(ids(room).has(id)).toBe(false);
    const { objects, deletedObjectIds } = remove('fireplace');
    const kept = resolveSunlitHub({ deletedObjectIds, objects: [...objects, placed('mantel_clock', 20, 24, { level_id: 'ground' } as never)] });
    expect(ids(kept).has('mantel_candles')).toBe(false);
    expect(objectOf(kept, 'mantel_clock')).toMatchObject({ levelId: 'ground', parentId: undefined });
    expect(objectOf(kept, 'mantel_clock').aabb.zMin).toBeCloseTo(0, 6);
  });
});

describe('an object of a newer map', () => {
  const definitions = assembliesSchema.parse({
    ...SUNLIT_LAYOUT,
    retired: [...SUNLIT_LAYOUT.retired, 'old_sofa'],
    assemblies: SUNLIT_LAYOUT.assemblies.map((one) => (one.id === 'sofa' ? { ...one, replaces: 'old_sofa' } : one)),
  });
  const level = sunlitHubLevelSchema.parse(levelJson);
  const has = (one: LayoutEdits) => resolveLevel(level, definitions, one).level.props.some(({ id }) => id === 'sofa');

  it('stays away if what it replaces was deleted forever', () => {
    expect(has(NO_EDITS)).toBe(true);
    expect(has(without('old_sofa'))).toBe(false);
    expect(has({ objects: [placed('sofa', 20, 24)], deletedObjectIds: ['old_sofa'] })).toBe(false);
  });

  it('leaves no shortcut and nothing on it either, however often it was redesigned', () => {
    const redesigned = assembliesSchema.parse({
      ...SUNLIT_LAYOUT,
      retired: [...SUNLIT_LAYOUT.retired, 'desk_v1', 'desk_v2'],
      assemblies: SUNLIT_LAYOUT.assemblies.map((one) => (one.id === 'study_desk' ? { ...one, replaces: 'desk_v2' } : one)),
    });
    const { station, members } = findAssembly('study_desk')!;
    const parts = [...members, ...['desk_lamp', 'desk_papers'].flatMap((id) => findAssembly(id)!.members)];
    const shown = (one: LayoutEdits) => {
      const { level: room } = resolveLevel(level, redesigned, one);
      return { parts: room.props.filter(({ id }) => parts.includes(id)).length, station: room.stations.some(({ id }) => id === station) };
    };
    expect(shown(NO_EDITS)).toEqual({ parts: parts.length, station: true });
    expect(shown(without('desk_v2'))).toEqual({ parts: 0, station: false });
  });
});

describe('animated props through layout resolution', () => {
  it('rebinds live records to mounted fixtures as they move, disappear and return', () => {
    const art = new ModularHubArt(hub.layout, () => undefined);
    const live = (id: string) => [...art.animatedEntries()].find(r => r.placement.id === id);
    const moved = resolveSunlitHub(edits(
      placed('ivy_east_0', 11, 17, { rotation: 1 }),
      placed('pendant_0', 1, 6, { host_key: 'a:bar_frame' }),
    ));
    const fixtures = ['ivy_east_0', 'pendant_0'];
    const original = fixtures.map(id => live(id)!);
    art.updateLayout(moved.layout);
    fixtures.forEach((id, index) => {
      const record = live(id)!;
      expect(record.placement).toBe(objectOf(moved, id));
      expect(record.envelope).not.toEqual(original[index]!.envelope);
      expect(record.phase).toBe(original[index]!.phase);
      expect(record.config).toEqual(original[index]!.config);
    });
    expect(live('ivy_east_0')!.placement.flipX).not.toBe(original[0]!.placement.flipX);
    art.updateLayout(resolveSunlitHub(edits(...fixtures.map(stored))).layout);
    for (const id of fixtures) expect(live(id)).toBeUndefined();
    art.updateLayout(hub.layout);
    expect(fixtures.map(live)).toEqual(original);
    art.updateLayout(resolveSunlitHub(without(...fixtures)).layout);
    for (const id of fixtures) expect(live(id)).toBeUndefined();
  });

  it('carries animation through move, rotation, and support changes onto the mezzanine loft', () => {
    const hearth = cornerOf(NO_EDITS, 'fireplace');
    const movedFire = resolveSunlitHub(edits(placed('fireplace', hearth.x + 2, hearth.y, { rotation: 1 })));
    const fireBefore = objectOf(hub, 'fireplace');
    const fireAfter = objectOf(movedFire, 'fireplace');
    expect(fireAfter.animation).toEqual(fireBefore.animation);
    expect(fireAfter.flipX).toBe(!fireBefore.flipX);
    expect(objectOf(movedFire, 'mantel_candles').animation).toEqual(objectOf(hub, 'mantel_candles').animation);
    expect(objectOf(movedFire, 'mantel_candles').parentId).toBe('fireplace');

    // Move a supported animated prop onto the mezzanine loft (study_desk host).
    const teaOnLoft = resolveSunlitHub(edits(
      placed('coffee_table_tea', 0, 0, { level_id: 'mezzanine', host_key: 'a:study_desk' }),
    ));
    const tea = objectOf(teaOnLoft, 'coffee_table_tea');
    expect(tea.levelId).toBe('mezzanine');
    expect(tea.parentId).toBe('study_desk');
    expect(tea.animation).toEqual(objectOf(hub, 'coffee_table_tea').animation);
  });

  it('drops animation when stored or permanently deleted and restores it when placed back', () => {
    const storedRoom = resolveSunlitHub(edits(stored('fireplace'), stored('espresso_machine')));
    expect(ids(storedRoom).has('fireplace')).toBe(false);
    expect(ids(storedRoom).has('mantel_candles')).toBe(false);
    expect(ids(storedRoom).has('espresso_machine')).toBe(false);

    const restoredRoom = resolveSunlitHub(edits(
      { object_id: 'fireplace', state: 'default', revision: 2 },
      { object_id: 'espresso_machine', state: 'default', revision: 2 },
    ));
    expect(objectOf(restoredRoom, 'fireplace').animation).toEqual(objectOf(hub, 'fireplace').animation);
    expect(objectOf(restoredRoom, 'mantel_candles').animation).toEqual(objectOf(hub, 'mantel_candles').animation);
    expect(objectOf(restoredRoom, 'espresso_machine').animation).toEqual(objectOf(hub, 'espresso_machine').animation);

    const deletedRoom = resolveSunlitHub(without('fireplace', 'atrium_planter'));
    expect(deletedRoom.layout.objects.some((o) => o.id === 'fireplace' || o.id === 'mantel_candles' || o.id === 'atrium_tree')).toBe(false);
  });
});
