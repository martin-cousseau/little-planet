import { describe, expect, it } from 'vitest';
import { toEngineFurniture } from '@/features/build/nb3Furniture';
import { PreparedDepthGraph, sortRenderables } from '../depthSort';
import { buildFurnitureDrawable, type FurnitureTintEntry } from '../furnitureArt';
import { footprintToAABB, projectAABBToScreenBounds } from '../isoMath';
import type { SpriteImage } from '../paperDoll';
import { logical } from '../pixelBlock';
import {
  affectedChunkKeys, createStillRoom, diffStillRoomFurniture, swappedAreas, type MapDrawable,
} from '../stillRoom';
import type { FurniturePlacement, RenderableItem, ScreenBounds } from '../types';
import { createPixelCanvas, pixelImage } from './pixelCanvas';
import { wallInFront } from './tileRoom';

const sprite = pixelImage('furn.png', 256, 256, () => [200, 150, 100, 255]) as SpriteImage;

function makeFurniture(
  id: string,
  catalogId: string,
  x: number,
  y: number,
  overrides: Partial<FurniturePlacement> = {},
) {
  const [base] = toEngineFurniture([{
    id, catalog_item_id: catalogId, tile_x: x, tile_y: y, elevation: overrides.z ?? 0, rotation: 0, variant: overrides.variant ?? null,
  }]);
  const entity: FurniturePlacement = { ...base!, ...overrides };
  return buildFurnitureDrawable(entity, () => sprite, new Map<string, FurnitureTintEntry>(), createPixelCanvas);
}

function makeRawFurniture(
  id: string,
  x: number,
  y: number,
  bounds: ScreenBounds,
  overrides: Partial<FurniturePlacement> = {},
) {
  const entity: FurniturePlacement = {
    id, catalogId: 'raw', x, y, z: 0, width: 1, depth: 1, height: 1, rotation: 0, ...overrides,
  };
  const d = buildFurnitureDrawable(entity, () => null, new Map<string, FurnitureTintEntry>(), createPixelCanvas);
  return { ...d, screenBounds: bounds, paintBounds: bounds };
}

function makeMapWall(id: string, x: number, y: number, rank: number): MapDrawable {
  const placement = {
    ...wallInFront(),
    id,
    aabb: footprintToAABB(x, y, 0, { width: 2, depth: 2, height: 6 }),
  };
  placement.screenBounds = projectAABBToScreenBounds(placement.aabb, logical);
  return {
    kind: 'map_object',
    id,
    aabb: placement.aabb,
    screenBounds: placement.screenBounds,
    rank,
    placement,
  };
}

describe('affectedChunkKeys', () => {
  it('handles negative coordinates, exact chunk edges, guard-only hits, and differing scales', () => {
    // Exact boundary: left=514 at scale=1 with margin=2 -> devLeft=512 -> colStart=1 (chunk 0 untouched!)
    expect([...affectedChunkKeys([{ left: 514, right: 520, top: 10, bottom: 20 }], 1, 512, 2)]).toEqual(['1,0']);

    // Guard-only hit: left=513.9 -> floor(513.9)-2 = 511 < 512 -> touches both chunk 0 and chunk 1
    expect([...affectedChunkKeys([{ left: 513.9, right: 520, top: 10, bottom: 20 }], 1, 512, 2)].sort()).toEqual([
      '0,0', '1,0',
    ]);

    // Negative coordinates cleanly isolated from chunk 0
    expect([...affectedChunkKeys([{ left: -20, right: -5, top: -30, bottom: -5 }], 1, 512, 2)]).toEqual(['-1,-1']);

    // Negative right edge within 2px guard of 0 spills into chunk 0
    expect([...affectedChunkKeys([{ left: -20, right: -1, top: 10, bottom: 20 }], 1, 512, 2)].sort()).toEqual([
      '-1,0', '0,0',
    ]);

    // Fractional scale (1.5x): world 340..344 -> dev 510..516 -> with margin 2 -> 508..518 -> crosses 512 boundary
    expect([...affectedChunkKeys([{ left: 340, right: 344, top: 10, bottom: 20 }], 1.5, 512, 2)].sort()).toEqual([
      '0,0', '1,0',
    ]);
  });
});

describe('StillRoom and diffStillRoomFurniture', () => {
  it('returns zero damage for equal cloned snapshots and non-visual metadata changes', () => {
    const a1 = makeFurniture('sofa-1', 'lp2_linen_sofa', 4, 4, { walkable: false, stationId: 's1' });
    const a2 = makeFurniture('sofa-1', 'lp2_linen_sofa', 4, 4, { walkable: true, stationId: 's2' });
    const room1 = createStillRoom([], [], [a1]);
    const room2 = createStillRoom([], [], [a2]);
    expect(diffStillRoomFurniture(room1, room2)).toEqual([]);
  });

  it('emits separate old and new paintBounds on distant move (never the corridor between)', () => {
    const atStart = makeFurniture('chair', 'lp2_rattan_stool', 2, 2);
    const atEnd = makeFurniture('chair', 'lp2_rattan_stool', 40, 40);
    const room1 = createStillRoom([], [], [atStart]);
    const room2 = createStillRoom([], [], [atEnd]);

    const damage = diffStillRoomFurniture(room1, room2);
    expect(damage).toEqual([atStart.paintBounds, atEnd.paintBounds]);
    // Verify the middle chunk row between (2,2) (y≈64) and (40,40) (y≈1280) is NOT touched
    const keys = affectedChunkKeys(damage, 1);
    expect(keys.has('0,1')).toBe(false);
    expect(keys.has('-1,1')).toBe(false);
  });

  it('emits damage on shadow-only / variant / rotation / deletion edits', () => {
    const oak = makeFurniture('t', 'lp2_round_coffee_table', 4, 4, { variant: 'oak' });
    const walnut = makeFurniture('t', 'lp2_round_coffee_table', 4, 4, { variant: 'walnut' });
    const turned = makeFurniture('t', 'lp2_round_coffee_table', 4, 4, { rotation: 90, variant: 'oak' });

    const rOak = createStillRoom([], [], [oak]);
    const rWalnut = createStillRoom([], [], [walnut]);
    const rTurned = createStillRoom([], [], [turned]);
    const rEmpty = createStillRoom([], [], []);

    // Variant change keeps identical bounds -> single damage rect
    expect(diffStillRoomFurniture(rOak, rWalnut)).toEqual([oak.paintBounds]);
    // Rotation change emits old and new bounds
    expect(diffStillRoomFurniture(rOak, rTurned).length).toBeGreaterThanOrEqual(1);
    // Deletion emits old paintBounds
    expect(diffStillRoomFurniture(rOak, rEmpty)).toEqual([oak.paintBounds]);
  });

  it('detects overlay order swaps and damages only the overlap intersection', () => {
    const o1 = makeRawFurniture('ov-1', 0, 0, { left: 0, right: 100, top: 0, bottom: 100 }, { layer: 'overlay' });
    const o2 = makeRawFurniture('ov-2', 0, 0, { left: 60, right: 160, top: 40, bottom: 140 }, { layer: 'overlay' });
    const r1 = createStillRoom([], [], [o1, o2]);
    const r2 = createStillRoom([], [], [o2, o1]);

    expect(r1.overlays.map(o => o.id)).toEqual(['furniture/ov-1', 'furniture/ov-2']);
    expect(r2.overlays.map(o => o.id)).toEqual(['furniture/ov-2', 'furniture/ov-1']);
    expect(diffStillRoomFurniture(r1, r2)).toEqual([{ left: 60, right: 100, top: 40, bottom: 100 }]);
  });

  it('detects induced order inversions between surviving overlapping items', () => {
    // 3-item cycle: A < B < C < A (overlapping bounds)
    const box = { left: 0, right: 50, top: 0, bottom: 50 };
    const a = makeRawFurniture('a', 0, 0, box);
    const b = makeRawFurniture('b', 0, 0, { left: 20, right: 70, top: 10, bottom: 60 });
    const areas = swappedAreas([a, b], [b, a]);
    expect(areas).toEqual([{ left: 20, right: 50, top: 10, bottom: 50 }]);
    // Identical order takes O(N) fast path and returns []
    expect(swappedAreas([a, b], [a, b])).toEqual([]);
  });

  it('matches sortRenderables exactly across mixed map objects, rugs, stacked items, and world furniture', () => {
    const walls = [makeMapWall('w1', 2, 2, 0), makeMapWall('w2', 5, 5, 1)];
    const rug = makeFurniture('rug', 'lp2_round_rug', 2, 2);
    const table = makeFurniture('table', 'lp2_round_coffee_table', 3, 3);
    const lamp = makeFurniture('lamp', 'lp2_table_lamp', 3, 3, { z: 0.95, stackable: true });
    const plant = makeFurniture('plant', 'lp2_olive_tree', 6, 6);

    const room = createStillRoom([], walls, [rug, table, lamp, plant]);
    expect(room.decals.map(d => d.id)).toEqual(['furniture/rug']);
    expect(room.world.map(d => d.id)).toEqual(
      sortRenderables([...[table, lamp, plant], ...walls]).map(d => d.id),
    );
  });

  it('preserves identical graph nodes, ranks, and parent ordering when map objects carry live animations', () => {
    const baseWalls = [makeMapWall('w1', 2, 2, 0), makeMapWall('w2', 5, 5, 1)];
    const animatedWalls: MapDrawable[] = baseWalls.map((item, idx) =>
      idx === 0 && item.placement
        ? {
            ...item,
            placement: {
              ...item.placement,
              animation: { kind: 'foliage', pivot: [0.5, 0.5], amplitude: 0.015, periodMs: 6000 },
            },
          }
        : item,
    );
    const table = makeFurniture('table', 'lp2_round_coffee_table', 3, 3);
    const staticRoom = createStillRoom([], baseWalls, [table]);
    const animatedRoom = createStillRoom([], animatedWalls, [table]);
    expect(animatedRoom.world.map(i => i.id)).toEqual(staticRoom.world.map(i => i.id));
    expect(animatedRoom.worldGraph.sortWith([]).items.map(i => i.id)).toEqual(
      staticRoom.worldGraph.sortWith([]).items.map(i => i.id),
    );
  });
});

describe('PreparedDepthGraph differential verification against sortRenderables', () => {
  function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('produces identical ordering to sortRenderables across 500 seeded random graphs with parents, ranks, ties, disconnected clusters, and cycles', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const rng = mulberry32(seed);
      const staticCount = 5 + Math.floor(rng() * 24);
      const liveCount = Math.floor(rng() * 6);
      const spread = seed % 2 === 0 ? 18 : 6; // Alternate sparse multi-component and dense cyclic graphs
      const staticItems: RenderableItem[] = [];

      for (let i = 0; i < staticCount; i++) {
        const x = Math.floor(rng() * spread);
        const y = Math.floor(rng() * spread);
        const z = Math.floor(rng() * 3);
        const w = 1 + Math.floor(rng() * 3);
        const d = 1 + Math.floor(rng() * 3);
        const h = 1 + Math.floor(rng() * 3);
        const aabb = footprintToAABB(x, y, z, { width: w, depth: d, height: h });
        const screenBounds = projectAABBToScreenBounds(aabb, logical);
        const isMap = rng() < 0.5;
        const parentId = i > 0 && rng() < 0.2 ? staticItems[Math.floor(rng() * i)]!.id : undefined;
        staticItems.push({
          id: `${isMap ? 'map' : 'furn'}/${i}`,
          kind: isMap ? 'map_object' : 'furniture',
          aabb,
          screenBounds,
          rank: isMap ? i : undefined,
          parentId,
          layerOrder: rng() < 0.15 ? 1 : 0,
        });
      }

      // Deliberately inject occasional parent cycles among static nodes
      if (seed % 7 === 0 && staticItems.length >= 3) {
        staticItems[0]!.parentId = staticItems[2]!.id;
        staticItems[1]!.parentId = staticItems[0]!.id;
        staticItems[2]!.parentId = staticItems[1]!.id;
      }

      const liveItems: RenderableItem[] = [];
      for (let k = 0; k < liveCount; k++) {
        const x = rng() * 6;
        const y = rng() * 6;
        const z = Math.floor(rng() * 3);
        const aabb = footprintToAABB(x, y, z, { width: 0.4, depth: 0.4, height: 1.8 });
        const screenBounds = projectAABBToScreenBounds(aabb, logical);
        const parentId = rng() < 0.35 ? staticItems[Math.floor(rng() * staticItems.length)]!.id : undefined;
        liveItems.push({
          id: `actor/${k}`,
          kind: k % 2 === 0 ? 'player' : 'pet',
          aabb,
          screenBounds,
          parentId,
        });
      }

      const graph = new PreparedDepthGraph(staticItems);
      const expected = sortRenderables([...staticItems, ...liveItems]).map(x => x.id);
      const actual = graph.sortWith(liveItems);
      expect(actual.items.map(x => x.id), `seed=${seed}`).toEqual(expected);

      // Verify staticOrderChanged flag is exact
      const staticSubseq = actual.items.filter(x => !x.id.startsWith('actor/')).map(x => x.id);
      const bakedStatic = graph.staticOrder.map(x => x.id);
      expect(actual.staticOrderChanged, `staticOrderChanged seed=${seed}`).toBe(
        staticSubseq.some((id, idx) => id !== bakedStatic[idx]),
      );
    }
  });
});
