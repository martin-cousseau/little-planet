import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { floorCells, floorKey } from '@/engine/layout/surfaces';
import { resolveSunlitHub } from '@/engine/sunlitHubLevel';
import { useBuildStore } from '../buildStore';
import { extendStroke } from '../SurfaceOverlay';
import { FakeDatabase, LIVE_SCOPE, mockLayoutBackend } from './layoutBackend';

vi.mock('server-only', () => ({}));

const store = useBuildStore.getState;
const room = () => resolveSunlitHub(store().edits!);
let database: FakeDatabase;

beforeEach(async () => {
  store().reset();
  ({ database } = mockLayoutBackend());
  database.deleteObject('floor_lamp');
  await store().hydrate(LIVE_SCOPE);
  store().enter('ground');
});

afterEach(() => {
  store().reset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('paints 200 cells through the route in one commit and one undo, without touching deletions', async () => {
  const keys = [...floorCells.keys()].filter(key => key.startsWith('f:ground:')).slice(0, 200);
  store().paint([...keys, keys[0]!, floorKey('mezzanine', 2, 2)], 'ceramic');
  await store().refresh();
  expect(database.commits).toHaveLength(1);
  expect(Object.keys(database.surfaces)).toHaveLength(200);
  expect(store().undoStack).toHaveLength(1);
  expect(Object.values(room().layout.paint!)).toHaveLength(200);
  expect(Object.values(room().layout.paint!).every(cell => cell.levelId === 'ground' && cell.span === 6)).toBe(true);
  store().undo();
  await store().refresh();
  expect(database.commits).toHaveLength(2);
  expect(Object.values(database.surfaces).every(cell => cell.value === null)).toBe(true);
  expect(store().layout.deletedObjectIds).toContain('floor_lamp');
  store().redo();
  await store().refresh();
  expect(Object.keys(room().layout.paint!)).toHaveLength(200);
});

it.each([['mezzanine', 'railing_east_1'], ['ground', 'wall_front_left_1']])(
  'hides and restores a %s segment without opening the boundary', async (level, id) => {
    store().setLevel(level);
    const before = room();
    store().toggleEdge(id);
    await store().refresh();
    expect(room().layout.objects.some(item => item.id === id)).toBe(false);
    expect(room().grid).toEqual(before.grid);
    store().undo();
    await store().refresh();
    expect(room().layout.objects.some(item => item.id === id)).toBe(true);
  },
);

it('rejects the whole stroke on overlap and keeps unrelated undo history', async () => {
  const keys = ['f:ground:2:2', 'f:ground:3:2'];
  store().toggleEdge('wall_front_left_0');
  await store().refresh();
  database.surfaces[keys[0]!] = { value: 'oak', revision: ++database.revision };
  store().paint(keys, 'stone');
  await store().refresh();
  expect(store().layout.surfaces?.[keys[0]!]?.value).toBe('oak');
  expect(database.surfaces[keys[1]!]).toBeUndefined();
  expect(store().undoStack).toHaveLength(1);
});

it('fills fast swipes and deduplicates backtracking', () => {
  const stroke = { id: 1, cells: new Set<string>(), last: { x: 2, y: 2 } };
  extendStroke(stroke, { x: 10, y: 2 }, 'ground');
  extendStroke(stroke, { x: 2, y: 2 }, 'ground');
  expect(stroke.cells.size).toBe(9);
});

it('keeps a deleted railing and its perch gone through painting and owner reset', async () => {
  const before = room();
  store().toggleEdge('railing_east_1');
  await store().refresh();
  expect(store().askToDelete('a:railing_east_1')).toBe(true);
  await vi.waitFor(() => expect(store().deletion?.status).toBe('ready'));
  expect(await store().confirmDeletion()).toBe(true);
  store().paint(['f:ground:2:2'], 'plank');
  await store().refresh();
  store().askToReset();
  expect(await store().confirmReset()).toBe(true);
  expect(store().undoStack).toHaveLength(0);
  expect(store().layout.surfaces).toEqual({});
  expect(room().layout.objects.some(item => item.id === 'railing_east_1')).toBe(false);
  expect(room().petAnchors.some(anchor => anchor.id === 'perch_mezz_rail_e')).toBe(false);
  expect(room().grid).toEqual(before.grid);
});

it('rejects a stale stroke even on unpainted tiles after a partner reset', async () => {
  database.call('reset_world_layout', { p_mutation_id: crypto.randomUUID() });
  store().paint(['f:ground:2:2'], 'oak');
  await store().refresh();
  expect(database.commits).toHaveLength(0);
  expect(store().undoStack).toHaveLength(0);
  store().paint(['f:ground:2:2'], 'oak');
  await store().refresh();
  expect(database.commits).toHaveLength(1);
});
