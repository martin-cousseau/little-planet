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
  if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank;
  const layer = (a.layerOrder ?? 0) - (b.layerOrder ?? 0);
  if (layer) return layer;
  // Opposite separations on different axes give no unique ordering.
  return Number(behind(b.aabb, a.aabb)) - Number(behind(a.aabb, b.aabb));
}

export function sortRenderables<T extends RenderableItem>(items: readonly T[]): T[] {
  const nodes = items.map(item => ({
    item, depth: item.aabb.xMax + item.aabb.yMax,
    edges: [] as number[], incoming: 0, drawn: false, parent: -1,
  }));
  const indexById = new Map<string, number>();
  if (items.some(item => item.parentId !== undefined)) {
    items.forEach((item, index) => indexById.set(item.id, index));
    nodes.forEach((node, index) => {
      const parent = indexById.get(node.item.parentId ?? '');
      if (parent !== undefined && parent !== index) node.parent = parent;
    });
    // A chain of parents that comes back to itself has no first item. Cut it at its smallest id.
    for (const start of nodes) {
      const chain = new Set<(typeof nodes)[number]>();
      let node: (typeof nodes)[number] | undefined = start;
      while (node && !chain.has(node)) {
        chain.add(node);
        node = nodes[node.parent];
      }
      if (!node) continue;
      let first = node;
      for (let next = nodes[node.parent]!; next !== node; next = nodes[next.parent]!) {
        if (next.item.id < first.item.id) first = next;
      }
      first.parent = -1;
    }
  }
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
      // Being on or in something outranks what the two boxes say.
      const order = b.parent === i ? -1 : a.parent === j ? 1 : separation(a.item, b.item);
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
      // A child still waits for its parent. Parents are free of cycles, so somebody is always free.
      for (const n of nodes) {
        if (!n.drawn && (nodes[n.parent]?.drawn ?? true) && (!next || compare(n, next) < 0)) next = n;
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
