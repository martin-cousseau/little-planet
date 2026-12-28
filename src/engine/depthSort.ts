import { MinHeap } from './minHeap';
import type { AABB3D, RenderableItem } from './types';

const EPS = 1e-6;

function behind(a: AABB3D, b: AABB3D) {
  return a.xMax <= b.xMin + EPS || a.yMax <= b.yMin + EPS || a.zMax <= b.zMin + EPS;
}

function separation(a: RenderableItem, b: RenderableItem) {
  const x = a.screenBounds;
  const y = b.screenBounds;
  if (x && y && (x.right <= y.left || y.right <= x.left || x.bottom <= y.top || y.bottom <= x.top)) return 0;
  const layer = (a.layerOrder ?? 0) - (b.layerOrder ?? 0);
  if (layer) return layer;
  // Opposite separations on different axes give no unique ordering.
  return Number(behind(b.aabb, a.aabb)) - Number(behind(a.aabb, b.aabb));
}

export function sortRenderables<T extends RenderableItem>(items: readonly T[]): T[] {
  const nodes = items.map(item => ({
    item, depth: item.aabb.xMax + item.aabb.yMax,
    edges: [] as number[], incoming: 0, drawn: false,
  }));
  type Node = (typeof nodes)[number];
  const compare = (a: Node, b: Node) =>
    (a.item.layerOrder ?? 0) - (b.item.layerOrder ?? 0) ||
    a.depth - b.depth || a.item.aabb.zMin - b.item.aabb.zMin ||
    (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0);

  const ready = new MinHeap(compare);
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]!;
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]!;
      const order = separation(a.item, b.item);
      if (!order) continue;
      (order < 0 ? a : b).edges.push(order < 0 ? j : i);
      (order < 0 ? b : a).incoming++;
    }
    if (!a.incoming) ready.push(a);
  }

  const result: T[] = [];
  while (result.length < nodes.length) {
    let next = ready.pop();
    if (!next) {
      // A three-way occlusion can cycle. Break only when Kahn's frontier is empty.
      for (const n of nodes) {
        if (!n.drawn && (!next || compare(n, next) < 0)) next = n;
      }
    }
    if (!next) break;
    result.push(next.item);
    next.drawn = true;
    for (const index of next.edges) {
      const child = nodes[index]!;
      if (!child.drawn && --child.incoming === 0) ready.push(child);
    }
  }
  return result;
}
