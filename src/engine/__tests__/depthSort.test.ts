import { describe, expect, it } from 'vitest';
import { sortRenderables } from '../depthSort';
import { footprintToAABB } from '../isoMath';
import type { RenderableItem } from '../types';

function item(id: string, x = 0, y = 0, z = 0, width = 1, depth = 1, height = 1): RenderableItem {
  return { id, kind: 'furniture', aabb: footprintToAABB(x, y, z, { width, depth, height }) };
}
const ids = (items: RenderableItem[]) => sortRenderables(items).map(n => n.id);

describe('AABB painter order', () => {
  const table = item('table', 0, 1, 0, 3);

  it('places an avatar behind or in front across the full width of a 3x1 table', () => {
    const avatar = { ...item('actor', 0, 2), kind: 'player' as const };
    expect(ids([avatar, table])).toEqual(['table', 'actor']);
    expect(ids([table, { ...avatar, aabb: item('', 2, 0).aabb }])).toEqual(['actor', 'table']);
  });

  it('uses vertical contact before depth keys, including epsilon noise', () => {
    for (const z of [1, 1 - 1e-8, 2]) {
      const cup = item('cup', 0, 1, z, 0.3, 0.3, 0.3);
      expect(ids([cup, table])).toEqual(['table', 'cup']);
    }
  });

  it('prioritizes explicit floor and overlay layers even with identical footprints', () => {
    const floor = { ...table, id: 'rug', layerOrder: -1 };
    const overlay = { ...table, id: 'arch', layerOrder: 1 };
    expect(ids([overlay, table, floor])).toEqual(['rug', 'table', 'arch']);
  });

  it('prunes disjoint screen rectangles and keeps overlaps', () => {
    const bounds = { left: 0, right: 10, top: 0, bottom: 10 };
    const mug = { ...item('mug', 0, 1, 1), screenBounds: bounds };
    const desk = { ...table, screenBounds: { ...bounds, top: 10, bottom: 20 } };
    expect(ids([mug, desk])).toEqual(['mug', 'table']);
    expect(ids([mug, { ...desk, screenBounds: bounds }])).toEqual(['table', 'mug']);
  });

  it('uses depth, elevation and stable IDs on overlaps without mutating input', () => {
    const input = [item('z'), item('a', 0, 0, 0.1), item('b'), item('c', 0.1)];
    const original = input.slice();
    expect(ids(input)).toEqual(['b', 'z', 'a', 'c']);
    expect(input).toEqual(original);
    expect(ids(input.reverse())).toEqual(['b', 'z', 'a', 'c']);
  });

  it('breaks a three-axis cycle consistently across permutations', () => {
    const a = item('a', 0, 0, 1, 1, 2, 1);
    const b = item('b', 1, 0, 0, 1, 1, 2);
    const c = item('c', 0, 1, 0, 2, 1, 1);
    for (const order of [[a, b, c], [c, b, a], [b, a, c]]) {
      expect(ids(order)).toEqual(['b', 'c', 'a']);
    }
  });
});
