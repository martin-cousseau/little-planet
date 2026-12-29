import { describe, expect, it, vi } from 'vitest';
import levelJson from '@/data/sunlitHubLevel.json';
import type { Rotation } from '../catalog';
import { CATALOG, findCatalogItem } from '../catalog';
import { planLayoutOps, visibleFurniture } from '../layoutCommit';
import { layoutRequestSchema, toRequestOps, type LayoutRequestOp } from '../layoutContracts';
import { layoutGrid, levelIdAt } from '../layoutWorld';
import { checkPlacement } from '../placement';
import { placed, testId } from './layoutBackend';

vi.mock('server-only', () => ({}));

const TABLE = 'lp2_round_coffee_table';
const LAMP = 'lp2_table_lamp';
const table = placed({ id: testId(1), catalog_item_id: TABLE, variant: 'oak' });
const insert = (id: string, item: string, tile_x: number, tile_y: number, rotation: Rotation = 0): LayoutRequestOp => ({
  kind: 'furniture.insert',
  item: { id, catalog_item_id: item, variant: findCatalogItem(item)?.variants[0].id ?? null, tile_x, tile_y, rotation },
});
const plan = (furniture: Parameters<typeof planLayoutOps>[1], ...ops: LayoutRequestOp[]) =>
  planLayoutOps(layoutGrid(), furniture, ops);

describe('planning an edit', () => {
  it('works out height, floor and host by itself', () => {
    expect(plan([table], insert(testId(2), LAMP, 21, 24))).toMatchObject({
      ok: true,
      ops: [expect.objectContaining({
        op: 'furniture.insert', elevation: 0.95, level_id: 'ground', host_key: `u:${table.id}`, host_x: 2, host_y: 0,
      })],
    });
    expect(plan([], insert(testId(2), LAMP, 8, 5))).toMatchObject({
      ok: true, ops: [{ elevation: 4.9, host_key: null, host_x: null, host_y: null }],
    });
  });

  it('checks each operation on top of the ones before', () => {
    const lamp = insert(testId(2), LAMP, 20, 24);
    const remove = (id: string): LayoutRequestOp => ({ kind: 'furniture.delete', id, baseRevision: 0 });
    expect(plan([], insert(table.id, TABLE, 20, 24), lamp)).toMatchObject({
      ok: true, ops: [{}, { host_key: `u:${table.id}` }],
    });
    expect(plan([table], lamp, remove(table.id))).toEqual({ ok: false, key: `u:${table.id}`, reason: 'carrying' });
    expect(plan([table], lamp, remove(testId(2)), remove(table.id)).ok).toBe(true);
  });

  it.each<[string, LayoutRequestOp, string]>([
    ['a wall', insert(testId(2), TABLE, 0, 0), 'blocked'],
    ['a step', insert(testId(2), 'lp2_rattan_stool', 12, 19), 'uneven'],
    ['another item', insert(testId(2), 'lp2_linen_sofa', 20, 24), 'occupied'],
    ['an item that is not in the catalog', insert(testId(2), 'espresso_counter_oak', 20, 28), 'unknown'],
    ['a color that it does not come in',
      { kind: 'furniture.update', id: table.id, baseRevision: 0, patch: { variant: 'neon' } }, 'unknown'],
    ['something that is not there', { kind: 'furniture.delete', id: testId(9), baseRevision: 0 }, 'unknown'],
  ])('refuses %s', (_name, op, reason) => {
    expect(plan([table], op)).toMatchObject({ ok: false, reason });
  });

  it('recolors furniture that could no longer be put where it is, and leaves it there', () => {
    const inWall = { ...table, tile_x: 0, tile_y: 0 };
    expect(plan([inWall], { kind: 'furniture.update', id: table.id, baseRevision: 0, patch: { variant: 'walnut' } }))
      .toEqual({
        ok: true, ops: [{ op: 'furniture.update', id: table.id, variant: 'walnut' }], geometry: [undefined],
      });
  });

  it('looks past what is stored or was seeded for the old atrium', () => {
    const rows = [
      { ...table, stored: true },
      placed({ id: testId(3), catalog_item_id: 'espresso_counter_oak' }),
    ];
    expect(visibleFurniture(rows)).toEqual([]);
    expect(plan(rows, insert(testId(2), TABLE, 20, 24)).ok).toBe(true);
  });
});

describe('the room', () => {
  it('knows which floor a height belongs to', () => {
    for (const { id, elevationSteps } of levelJson.levels) expect(levelIdAt(elevationSteps)).toBe(id);
  });

  it('has a host for every small thing on a table, because they all cover one tile', () => {
    for (const item of CATALOG.filter(({ stackable }) => stackable)) {
      expect([item.id, item.footprint.width, item.footprint.depth]).toEqual([item.id, 1, 1]);
      expect(item.surface).toBeUndefined();
      expect(checkPlacement(layoutGrid(), [table], item, 20, 24, 0)).toMatchObject({ ok: true, host: { id: table.id } });
    }
  });
});

describe('requests', () => {
  const commit = (ops: unknown[]) => layoutRequestSchema.safeParse({
    action: 'commit', worldId: testId(1), mutationId: testId(2), baseVersion: 1, ops,
  }).success;

  it('never carry a height, a floor or a host', () => {
    const [op] = toRequestOps([{ kind: 'furniture.insert', item: table }]);
    expect(Object.keys((op as Extract<LayoutRequestOp, { kind: 'furniture.insert' }>).item).sort())
      .toEqual(['catalog_item_id', 'id', 'rotation', 'tile_x', 'tile_y', 'variant']);
    expect(commit([op])).toBe(true);
    expect(commit([{ kind: 'furniture.update', id: table.id, baseRevision: 0, patch: { elevation: 3 } }])).toBe(false);
    expect(commit([{ kind: 'furniture.update', id: table.id, baseRevision: 0, patch: { stored: true } }])).toBe(false);
  });

  it('only take furniture for now, and nothing that deletes forever', () => {
    for (const kind of ['object.set', 'object.store', 'object.default', 'object.delete']) {
      expect(commit([{ kind, objectId: 'sofa', baseRevision: 0 }])).toBe(false);
    }
    expect(() => toRequestOps([{ kind: 'object.store', objectId: 'sofa', baseRevision: 0 }])).toThrow('cannot be sent');
  });

  it('are limited in size', () => {
    const op = { kind: 'furniture.delete', id: table.id, baseRevision: 0 };
    expect([commit([]), commit(Array(64).fill(op)), commit(Array(65).fill(op))]).toEqual([false, true, false]);
  });
});
