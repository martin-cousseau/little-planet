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

function compareItems(a: RenderableItem, aDepth: number, b: RenderableItem, bDepth: number) {
  return (a.layerOrder ?? 0) - (b.layerOrder ?? 0) ||
    aDepth - bDepth || a.aabb.zMin - b.aabb.zMin ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Breaks parent cycles by clearing the parent pointer of the node with the smallest id in each cycle. */
function breakParentCycles(parents: Int32Array, ids: readonly string[], start = 0, end = parents.length) {
  for (let s = start; s < end; s++) {
    const chain = new Set<number>();
    let idx = s;
    while (idx >= 0 && !chain.has(idx)) {
      chain.add(idx);
      idx = parents[idx]!;
    }
    if (idx < 0) continue;
    let first = idx;
    for (let next = parents[idx]!; next !== idx; next = parents[next]!) {
      if (ids[next]! < ids[first]!) first = next;
    }
    parents[first] = -1;
  }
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
  const compare = (a: Node, b: Node) => compareItems(a.item, a.depth, b.item, b.depth);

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

export interface PreparedSortResult<T extends RenderableItem> {
  items: T[];
  /** True when the relative order of static items differs from `staticOrder`. */
  staticOrderChanged: boolean;
}

/**
 * Reusable precomputed dependency graph for static world items.
 *
 * Static-to-static pair comparisons, parent links, connected components, and static
 * topological order are computed once when the room or furniture changes. Per-frame
 * sorting with live actors only compares static-to-live and live-to-live pairs; when
 * acyclic, only components touched by live actors are re-sorted and merged with the
 * remaining pre-sorted static order, preserving exact `sortRenderables` semantics.
 */
export class PreparedDepthGraph<T extends RenderableItem> {
  readonly staticItems: readonly T[];
  readonly staticOrder: readonly T[];
  private readonly count: number;
  private readonly depths: Float64Array;
  private readonly layerOrders: Float64Array;
  private readonly zMins: Float64Array;
  private readonly sbLeft: Float64Array;
  private readonly sbRight: Float64Array;
  private readonly sbTop: Float64Array;
  private readonly sbBottom: Float64Array;
  private readonly ids: string[];
  private readonly indexById = new Map<string, number>();
  private readonly staticParent: Int32Array;
  private readonly staticEdges: number[][];
  private readonly staticIncoming: Int32Array;
  private readonly staticRankByIndex: Int32Array;
  private readonly staticOrderIndices: Int32Array;
  private readonly compId: Int32Array;
  private readonly compNodes: number[][];
  private readonly staticHadCycle: boolean;
  private readonly unresolvedParentIds = new Set<string>();
  private readonly hasDuplicateStaticId: boolean;

  // Reusable per-frame scratch buffers to avoid allocations during renderFrame.
  private scratchSize = 0;
  private scratchIncoming = new Int32Array(0);
  private scratchDrawn = new Uint8Array(0);
  private scratchParent = new Int32Array(0);
  private readonly scratchActiveStatic: Uint8Array;

  constructor(items: readonly T[]) {
    this.staticItems = [...items];
    const n = items.length;
    this.count = n;
    this.depths = new Float64Array(n);
    this.layerOrders = new Float64Array(n);
    this.zMins = new Float64Array(n);
    this.sbLeft = new Float64Array(n);
    this.sbRight = new Float64Array(n);
    this.sbTop = new Float64Array(n);
    this.sbBottom = new Float64Array(n);
    this.ids = new Array<string>(n);
    this.staticParent = new Int32Array(n).fill(-1);
    this.staticEdges = Array.from({ length: n }, () => []);
    this.staticIncoming = new Int32Array(n);
    this.staticRankByIndex = new Int32Array(n);
    this.staticOrderIndices = new Int32Array(n);
    this.compId = new Int32Array(n).fill(-1);
    this.compNodes = [];
    this.scratchActiveStatic = new Uint8Array(n);

    let duplicateId = false;
    let anyParent = false;
    for (let i = 0; i < n; i++) {
      const item = items[i]!;
      this.depths[i] = item.aabb.xMax + item.aabb.yMax;
      this.layerOrders[i] = item.layerOrder ?? 0;
      this.zMins[i] = item.aabb.zMin;
      const sb = item.screenBounds;
      this.sbLeft[i] = sb ? sb.left : -Infinity;
      this.sbRight[i] = sb ? sb.right : Infinity;
      this.sbTop[i] = sb ? sb.top : -Infinity;
      this.sbBottom[i] = sb ? sb.bottom : Infinity;
      this.ids[i] = item.id;
      if (this.indexById.has(item.id)) duplicateId = true;
      this.indexById.set(item.id, i);
      if (item.parentId !== undefined) anyParent = true;
    }
    this.hasDuplicateStaticId = duplicateId;

    if (anyParent) {
      for (let i = 0; i < n; i++) {
        const pid = items[i]!.parentId;
        if (pid === undefined) continue;
        const pIdx = this.indexById.get(pid);
        if (pIdx !== undefined) {
          if (pIdx !== i) this.staticParent[i] = pIdx;
        } else {
          this.unresolvedParentIds.add(pid);
        }
      }
      breakParentCycles(this.staticParent, this.ids);
    }

    const undirected: number[][] = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
      const a = items[i]!;
      const aParent = this.staticParent[i]!;
      for (let j = i + 1; j < n; j++) {
        const b = items[j]!;
        const order = this.staticParent[j] === i ? -1 : aParent === j ? 1 : separation(a, b);
        if (!order) continue;
        undirected[i]!.push(j);
        undirected[j]!.push(i);
        if (order < 0) {
          this.staticEdges[i]!.push(j);
          this.staticIncoming[j]!++;
        } else {
          this.staticEdges[j]!.push(i);
          this.staticIncoming[i]!++;
        }
      }
    }

    // Partition static graph into undirected connected components for partial re-sorting.
    const queue: number[] = [];
    for (let i = 0; i < n; i++) {
      if (this.compId[i] !== -1) continue;
      const cid = this.compNodes.length;
      const members: number[] = [];
      this.compId[i] = cid;
      queue.length = 0;
      queue.push(i);
      for (let q = 0; q < queue.length; q++) {
        const u = queue[q]!;
        members.push(u);
        for (const v of undirected[u]!) {
          if (this.compId[v] === -1) {
            this.compId[v] = cid;
            queue.push(v);
          }
        }
      }
      this.compNodes.push(members);
    }

    // Run Kahn's algorithm once to establish staticOrder, staticRankByIndex, and cycle presence.
    const incoming = new Int32Array(this.staticIncoming);
    const drawn = new Uint8Array(n);
    const compare = (a: number, b: number) =>
      this.layerOrders[a]! - this.layerOrders[b]! ||
      this.depths[a]! - this.depths[b]! ||
      this.zMins[a]! - this.zMins[b]! ||
      (this.ids[a]! < this.ids[b]! ? -1 : this.ids[a]! > this.ids[b]! ? 1 : 0);

    const ready = new MinHeap<number>(compare);
    for (let i = 0; i < n; i++) {
      if (incoming[i] === 0) ready.push(i);
    }

    const order: T[] = [];
    let hadCycle = false;
    while (order.length < n) {
      let next = ready.pop();
      if (next === undefined) {
        hadCycle = true;
        for (let i = 0; i < n; i++) {
          const p = this.staticParent[i]!;
          if (!drawn[i] && (p < 0 || drawn[p]) && (next === undefined || compare(i, next) < 0)) {
            next = i;
          }
        }
      }
      if (next === undefined) break;
      const pos = order.length;
      this.staticRankByIndex[next] = pos;
      this.staticOrderIndices[pos] = next;
      order.push(items[next]!);
      drawn[next] = 1;
      for (const child of this.staticEdges[next]!) {
        if (!drawn[child] && --incoming[child]! === 0) ready.push(child);
      }
    }
    this.staticOrder = order;
    this.staticHadCycle = hadCycle;
  }

  private ensureScratch(total: number) {
    if (this.scratchSize >= total) return;
    this.scratchSize = total;
    this.scratchIncoming = new Int32Array(total);
    this.scratchDrawn = new Uint8Array(total);
    this.scratchParent = new Int32Array(total);
  }

  sortWith<L extends RenderableItem>(liveItems: readonly L[]): PreparedSortResult<T | L> {
    const m = liveItems.length;
    if (m === 0) {
      return { items: this.staticOrder as (T | L)[], staticOrderChanged: false };
    }
    const n = this.count;
    if (n === 0) {
      return { items: sortRenderables<T | L>(liveItems), staticOrderChanged: false };
    }

    const needsFallback =
      this.hasDuplicateStaticId ||
      liveItems.some(item => this.unresolvedParentIds.has(item.id) || this.indexById.has(item.id));
    if (needsFallback) {
      const items = sortRenderables<T | L>([...this.staticItems, ...liveItems]);
      let staticPos = 0;
      let staticOrderChanged = false;
      for (const item of items) {
        if (staticPos < n && item === this.staticOrder[staticPos]) {
          staticPos++;
        } else if (this.staticItems.includes(item as T)) {
          staticOrderChanged = true;
          break;
        }
      }
      return { items, staticOrderChanged };
    }

    const total = n + m;
    this.ensureScratch(total);
    const incoming = this.scratchIncoming;
    const drawn = this.scratchDrawn;
    const parent = this.scratchParent;
    incoming.set(this.staticIncoming, 0);
    incoming.fill(0, n, total);
    drawn.fill(0, 0, total);
    parent.set(this.staticParent, 0);
    parent.fill(-1, n, total);

    const liveDepths = new Float64Array(m);
    const liveLayerOrders = new Float64Array(m);
    const liveZMins = new Float64Array(m);
    const liveIds = new Array<string>(m);
    let anyLiveParent = false;
    for (let k = 0; k < m; k++) {
      const item = liveItems[k]!;
      liveDepths[k] = item.aabb.xMax + item.aabb.yMax;
      liveLayerOrders[k] = item.layerOrder ?? 0;
      liveZMins[k] = item.aabb.zMin;
      liveIds[k] = item.id;
      if (item.parentId !== undefined) anyLiveParent = true;
    }

    if (anyLiveParent) {
      const liveIndexById = new Map<string, number>();
      for (let k = 0; k < m; k++) liveIndexById.set(liveIds[k]!, n + k);
      let anyLiveToLiveParent = false;
      for (let k = 0; k < m; k++) {
        const pid = liveItems[k]!.parentId;
        if (pid === undefined) continue;
        const pIdx = liveIndexById.get(pid) ?? this.indexById.get(pid);
        if (pIdx !== undefined && pIdx !== n + k) {
          parent[n + k] = pIdx;
          if (pIdx >= n) anyLiveToLiveParent = true;
        }
      }
      if (anyLiveToLiveParent) {
        const allIds = [...this.ids, ...liveIds];
        breakParentCycles(parent, allIds, n, total);
      }
    }

    const extraStaticEdges = new Map<number, number[]>();
    const liveEdges: number[][] = Array.from({ length: m }, () => []);
    const touchedComps = new Set<number>();

    const addStaticToLive = (i: number, j: number) => {
      let list = extraStaticEdges.get(i);
      if (!list) {
        list = [];
        extraStaticEdges.set(i, list);
      }
      list.push(j);
      incoming[j]!++;
      touchedComps.add(this.compId[i]!);
    };

    // Fast static-to-live comparison using packed screenBounds Float64Arrays.
    const { sbLeft, sbRight, sbTop, sbBottom } = this;
    for (let k = 0; k < m; k++) {
      const j = n + k;
      const liveItem = liveItems[k]!;
      const liveParent = parent[j]!;
      if (liveParent >= 0 && liveParent < n) {
        addStaticToLive(liveParent, j);
      }
      const lsb = liveItem.screenBounds;
      if (lsb) {
        const lLeft = lsb.left;
        const lRight = lsb.right;
        const lTop = lsb.top;
        const lBottom = lsb.bottom;
        for (let i = 0; i < n; i++) {
          if (i === liveParent) continue;
          if (sbRight[i]! <= lLeft || lRight <= sbLeft[i]! || sbBottom[i]! <= lTop || lBottom <= sbTop[i]!) {
            continue;
          }
          const order = separation(this.staticItems[i]!, liveItem);
          if (!order) continue;
          if (order < 0) addStaticToLive(i, j);
          else {
            liveEdges[k]!.push(i);
            incoming[i]!++;
            touchedComps.add(this.compId[i]!);
          }
        }
      } else {
        for (let i = 0; i < n; i++) {
          if (i === liveParent) continue;
          const order = separation(this.staticItems[i]!, liveItem);
          if (!order) continue;
          if (order < 0) addStaticToLive(i, j);
          else {
            liveEdges[k]!.push(i);
            incoming[i]!++;
            touchedComps.add(this.compId[i]!);
          }
        }
      }
    }

    // Compare live nodes against each other.
    for (let k1 = 0; k1 < m; k1++) {
      const i = n + k1;
      const a = liveItems[k1]!;
      const aParent = parent[i]!;
      for (let k2 = k1 + 1; k2 < m; k2++) {
        const j = n + k2;
        const b = liveItems[k2]!;
        const order = parent[j] === i ? -1 : aParent === j ? 1 : separation(a, b);
        if (!order) continue;
        if (order < 0) {
          liveEdges[k1]!.push(j);
          incoming[j]!++;
        } else {
          liveEdges[k2]!.push(i);
          incoming[i]!++;
        }
      }
    }

    const layerOf = (idx: number) => (idx < n ? this.layerOrders[idx]! : liveLayerOrders[idx - n]!);
    const depthOf = (idx: number) => (idx < n ? this.depths[idx]! : liveDepths[idx - n]!);
    const zMinOf = (idx: number) => (idx < n ? this.zMins[idx]! : liveZMins[idx - n]!);
    const idOf = (idx: number) => (idx < n ? this.ids[idx]! : liveIds[idx - n]!);

    const compare = (a: number, b: number) =>
      layerOf(a) - layerOf(b) ||
      depthOf(a) - depthOf(b) ||
      zMinOf(a) - zMinOf(b) ||
      (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0);

    // Connected-component fast path: when static graph is acyclic and only a subset of static
    // components touch live nodes, run Kahn's only on active nodes and merge linearly with staticOrder.
    if (!this.staticHadCycle) {
      let activeStaticCount = 0;
      for (const cid of touchedComps) activeStaticCount += this.compNodes[cid]!.length;

      if (activeStaticCount < n) {
        const activeFlag = this.scratchActiveStatic;
        activeFlag.fill(0);
        const activeNodes: number[] = [];
        for (const cid of touchedComps) {
          for (const u of this.compNodes[cid]!) {
            activeFlag[u] = 1;
            activeNodes.push(u);
          }
        }
        for (let k = 0; k < m; k++) activeNodes.push(n + k);

        const ready = new MinHeap<number>(compare);
        for (const u of activeNodes) {
          if (incoming[u] === 0) ready.push(u);
        }

        const activeSorted: number[] = [];
        let activeHadCycle = false;
        while (activeSorted.length < activeNodes.length) {
          const next = ready.pop();
          if (next === undefined) {
            activeHadCycle = true;
            break;
          }
          drawn[next] = 1;
          activeSorted.push(next);
          if (next < n) {
            for (const child of this.staticEdges[next]!) {
              if (!drawn[child] && --incoming[child]! === 0) ready.push(child);
            }
            const extra = extraStaticEdges.get(next);
            if (extra) {
              for (const child of extra) {
                if (!drawn[child] && --incoming[child]! === 0) ready.push(child);
              }
            }
          } else {
            for (const child of liveEdges[next - n]!) {
              if (!drawn[child] && --incoming[child]! === 0) ready.push(child);
            }
          }
        }

        if (!activeHadCycle) {
          const result: (T | L)[] = new Array(total);
          let outIdx = 0;
          let aIdx = 0;
          let sPos = 0;
          let nextStaticRank = 0;
          let staticOrderChanged = false;
          const aLen = activeSorted.length;

          while (sPos < n && activeFlag[this.staticOrderIndices[sPos]!] === 1) sPos++;
          while (aIdx < aLen && sPos < n) {
            const aNode = activeSorted[aIdx]!;
            const sNode = this.staticOrderIndices[sPos]!;
            if (compare(aNode, sNode) < 0) {
              if (aNode < n) {
                if (this.staticRankByIndex[aNode] !== nextStaticRank++) staticOrderChanged = true;
                result[outIdx++] = this.staticItems[aNode]!;
              } else {
                result[outIdx++] = liveItems[aNode - n]!;
              }
              aIdx++;
            } else {
              if (this.staticRankByIndex[sNode] !== nextStaticRank++) staticOrderChanged = true;
              result[outIdx++] = this.staticItems[sNode]!;
              sPos++;
              while (sPos < n && activeFlag[this.staticOrderIndices[sPos]!] === 1) sPos++;
            }
          }
          while (aIdx < aLen) {
            const aNode = activeSorted[aIdx++]!;
            if (aNode < n) {
              if (this.staticRankByIndex[aNode] !== nextStaticRank++) staticOrderChanged = true;
              result[outIdx++] = this.staticItems[aNode]!;
            } else {
              result[outIdx++] = liveItems[aNode - n]!;
            }
          }
          while (sPos < n) {
            const sNode = this.staticOrderIndices[sPos]!;
            if (this.staticRankByIndex[sNode] !== nextStaticRank++) staticOrderChanged = true;
            result[outIdx++] = this.staticItems[sNode]!;
            sPos++;
            while (sPos < n && activeFlag[this.staticOrderIndices[sPos]!] === 1) sPos++;
          }
          return { items: result, staticOrderChanged };
        }

        // Active subgraph cycled with live nodes: reset mutable incoming/drawn and run exact full Kahn pass.
        incoming.set(this.staticIncoming, 0);
        incoming.fill(0, n, total);
        drawn.fill(0, 0, total);
        for (const extra of extraStaticEdges.values()) {
          for (const j of extra) incoming[j]!++;
        }
        for (let k = 0; k < m; k++) {
          for (const child of liveEdges[k]!) incoming[child]!++;
        }
      }
    }

    const ready = new MinHeap<number>(compare);
    for (let i = 0; i < total; i++) {
      if (incoming[i] === 0) ready.push(i);
    }

    const result: (T | L)[] = [];
    let nextStaticRank = 0;
    let staticOrderChanged = false;

    while (result.length < total) {
      let next = ready.pop();
      if (next === undefined) {
        for (let i = 0; i < total; i++) {
          const p = parent[i]!;
          if (!drawn[i] && (p < 0 || drawn[p]) && (next === undefined || compare(i, next) < 0)) {
            next = i;
          }
        }
      }
      if (next === undefined) break;
      drawn[next] = 1;
      if (next < n) {
        if (this.staticRankByIndex[next] !== nextStaticRank++) staticOrderChanged = true;
        result.push(this.staticItems[next]!);
        for (const child of this.staticEdges[next]!) {
          if (!drawn[child] && --incoming[child]! === 0) ready.push(child);
        }
        const extra = extraStaticEdges.get(next);
        if (extra) {
          for (const child of extra) {
            if (!drawn[child] && --incoming[child]! === 0) ready.push(child);
          }
        }
      } else {
        result.push(liveItems[next - n]!);
        for (const child of liveEdges[next - n]!) {
          if (!drawn[child] && --incoming[child]! === 0) ready.push(child);
        }
      }
    }

    return { items: result, staticOrderChanged };
  }
}
