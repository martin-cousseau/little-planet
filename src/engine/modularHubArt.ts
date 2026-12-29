import { COVER_ALPHA } from './covering';
import { sortRenderables } from './depthSort';
import { boundsEqual, paintFurniture, unionBounds, type FurnitureDrawable } from './furnitureArt';
import { ELEVATION_STEP_PX, projectAABBToScreenBounds, TILE_HEIGHT, TILE_WIDTH, worldToScreen } from './isoMath';
import {
  deckLevelsKey, partitionStillRoomForDecks, type DeckLayerPartition,
} from './mezzanineFade';
import { createCanvas, getPixelContext, type PixelContext, type Sheet, type SpriteImage } from './paperDoll';
import { logical } from './pixelBlock';
import {
  buildAnimatedRecords, isAnimatedPlacement, sampleRoomAnimation,
  type AnimatedPropRecord, type RoomAnimationFrame, type RoomAnimationSample,
} from './roomAnimation';
import { RoomAnimationPainter } from './roomAnimationPaint';
import {
  affectedChunkKeys, createStillRoom, diffStillRoomFurniture, overlaps, paintBoundsOf, swappedAreas,
  type MapDrawable, type StillDrawable, type StillRoom,
} from './stillRoom';
import type {
  AABB3D, MapObjectPlacement, ModularFloorSlab, ModularLevelDef, ModularTileRegion, ModularWorldLayout, ScreenBounds,
} from './types';

export { overlaps, type MapDrawable, type StillDrawable, type StillRoom };

/** Canvas pixels per world pixel in the cached floors. */
const FLOOR_CACHE_SCALE = 1.5;
/** World pixels that floor tiles overlap, so that no seam shows between them. */
const TILE_OVERLAP = 0.75;
/** The name of the ground floor among the cached floors, next to the ids of the slabs. */
const BASE_FLOOR = 'base';
/** Device pixels along one side of a finished piece of the room. */
export const CHUNK_SIZE = 512;
/** Pieces painted per frame, so that neither zooming nor walking ever costs a frame. */
const CHUNKS_PER_FRAME = 2;
/** The longer side of the small picture of the whole room that shows where a piece is missing. */
const OVERVIEW_SIZE = 2048;
/** Canvas pixels around a changed part that are painted again with it, because sprites are placed on whole ones. */
export const CHANGE_MARGIN = 2;
const SHADOW_COLOR = '#180e0a';
const CONTACT_SHADOW_ALPHA = 0.16;
/** World pixels. */
const SHADOW_OUTLINE = TILE_HEIGHT / 5;
/** Floor tiles that are kept, at up to 1 MB each. More than that only if a single frame shows more. */
export const MAX_FLOOR_TILES = 32;

/** A piece of a cached floor. */
interface FloorTile {
  canvas: SpriteImage;
  /** In world pixels. */
  bounds: ScreenBounds;
  /** The last frame that showed it on screen. */
  shownAt: number;
}

/** Where the canvas has tile (0, 0), in whole device pixels. */
export interface DeviceOrigin {
  /** Device pixels per world pixel. */
  scale: number;
  originX: number;
  originY: number;
}

export interface DeviceView extends DeviceOrigin {
  width: number;
  height: number;
}

/** The room without anybody in it, cut into squares of device pixels at one zoom level. */
interface ChunkSet {
  scale: number;
  chunks: Map<string, Sheet>;
}

interface Cell {
  key: string;
  column: number;
  row: number;
}

interface CutSprite {
  /** The sprite, cut to its clip, at full size and halved again and again. */
  mips: SpriteImage[];
  /** The part of the uncut sprite that is left, as it is drawn, in fractions of its size. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function polygon(ctx: PixelContext, points: readonly (readonly [number, number])[], z: number, append = false) {
  if (!append) ctx.beginPath();
  points.forEach(([x, y], i) => {
    const p = worldToScreen({ x, y, z }, logical);
    if (i) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
  });
  ctx.closePath();
}

function quad(ctx: PixelContext, x: number, y: number, width: number, depth: number, z: number, append = false) {
  polygon(ctx, [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]], z, append);
}

/** Half the width of a round shadow, in world pixels. */
const roundShadowRadius = ({ xMin, xMax, yMin, yMax }: AABB3D) =>
  (xMax - xMin + yMax - yMin) * TILE_WIDTH / 4 * Math.SQRT1_2;

function shadowBounds({ aabb }: MapObjectPlacement): ScreenBounds {
  const { left, right, top, bottom } = projectAABBToScreenBounds({ ...aabb, zMax: aabb.zMin }, logical);
  const radius = roundShadowRadius(aabb);
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  return {
    left: Math.min(left, x - radius) - SHADOW_OUTLINE, right: Math.max(right, x + radius) + SHADOW_OUTLINE,
    top: Math.min(top, y - radius / 2) - SHADOW_OUTLINE, bottom: Math.max(bottom, y + radius / 2) + SHADOW_OUTLINE,
  };
}

const NOTHING: ReadonlySet<string> = new Set();

/** Shared cache-eligibility predicate: animated placements stay out of every static chunk, overview and repair. */
function isCacheableStillItem(item: StillDrawable): boolean {
  return !(item.kind === 'map_object' && isAnimatedPlacement(item.placement));
}

/** An animated map item in sorted world order with the closest world-pixel gap to any cacheable static occluder after it. */
export interface OrderedAnimatedEntry {
  readonly item: MapDrawable;
  readonly record: AnimatedPropRecord;
  /** Chebyshev distance in world pixels to the nearest cacheable static item after `item` (or `Infinity`). */
  readonly staticOccluderGap: number;
}

function boundsGap(a: ScreenBounds, b: ScreenBounds): number {
  const dx = a.right <= b.left ? b.left - a.right : b.right <= a.left ? a.left - b.right : 0;
  const dy = a.bottom <= b.top ? b.top - a.bottom : b.bottom <= a.top ? a.top - b.bottom : 0;
  return Math.max(dx, dy);
}

function buildOrderedAnimatedEntries(
  world: readonly StillDrawable[],
  overlays: readonly FurnitureDrawable[],
  records: ReadonlyMap<MapObjectPlacement, AnimatedPropRecord>,
): readonly OrderedAnimatedEntry[] {
  if (records.size === 0) return [];
  const result: OrderedAnimatedEntry[] = [];
  for (let i = 0; i < world.length; i++) {
    const item = world[i]!;
    if (item.kind !== 'map_object' || !item.placement) continue;
    const record = records.get(item.placement);
    if (!record) continue;
    let gap = Infinity;
    for (let j = i + 1; j < world.length; j++) {
      const other = world[j]!;
      if (!isCacheableStillItem(other)) continue;
      const g = boundsGap(record.envelope, paintBoundsOf(other));
      if (g < gap) {
        gap = g;
        if (gap === 0) break;
      }
    }
    if (gap > 0) {
      for (let j = 0; j < overlays.length; j++) {
        const g = boundsGap(record.envelope, overlays[j]!.paintBounds);
        if (g < gap) {
          gap = g;
          if (gap === 0) break;
        }
      }
    }
    result.push({ item, record, staticOccluderGap: gap });
  }
  return result;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// A reshape can split tile regions and change the depth-sorted back slabs.
// Repaint the old and new extents together, including the vertical risers.
function platformBounds(level: ModularLevelDef): ScreenBounds[] {
  const z = level.elevationSteps;
  return [
    ...level.tileRegions.map(({ x, y, width, depth }) => projectAABBToScreenBounds({
      xMin: x, xMax: x + width, yMin: y, yMax: y + depth, zMin: z, zMax: z,
    }, logical)),
    ...level.platformFaces.map(({ tileX, tileY, axis, length, drop }) => projectAABBToScreenBounds({
      xMin: tileX, xMax: tileX + (axis === 'x' ? length : 0),
      yMin: tileY, yMax: tileY + (axis === 'y' ? length : 0), zMin: z - drop, zMax: z,
    }, logical)),
  ];
}

function boundsUnion(areas: readonly ScreenBounds[]): ScreenBounds {
  let result = areas[0]!;
  for (let i = 1; i < areas.length; i++) result = unionBounds(result, areas[i]!);
  return result;
}

function containsBounds(outer: ScreenBounds, inner: ScreenBounds): boolean {
  return (
    inner.left >= outer.left &&
    inner.right <= outer.right &&
    inner.top >= outer.top &&
    inner.bottom <= outer.bottom
  );
}

/** Everything in a layout that is drawn, back to front. */
function sortLayout({ objects, slabs }: ModularWorldLayout): Record<'decals' | 'items', MapDrawable[]> {
  const decals: MapDrawable[] = [];
  const items: MapDrawable[] = [];
  for (const placement of objects) {
    const { id, parentId, aabb, screenBounds } = placement;
    const item: MapDrawable = { kind: 'map_object', id, parentId, aabb, screenBounds, placement };
    (placement.layer === 'floor_decal' ? decals : items).push(item);
  }
  for (const slab of slabs) {
    const { id, aabb, screenBounds } = slab;
    items.push({ kind: 'map_object', id, aabb, screenBounds, slab });
  }
  const ranked = (list: MapDrawable[]) => sortRenderables(list).map((item, rank) => ({ ...item, rank }));
  return { decals: ranked(decals), items: ranked(items) };
}

/** One cached static layer (chunks at settled zoom + overview fallback). */
interface CachedLayer {
  readonly opaque: boolean;
  shown?: ChunkSet;
  /** The chunks of a new zoom level, until there are enough of them to fill the view. */
  pending?: ChunkSet;
  /** Undefined until it is painted, null where offscreen canvases are not available. */
  overview?: { canvas: Sheet; scale: number; bounds: ScreenBounds } | null;
  /** Supplemental overview tiles at `overview.scale` for furniture overhanging `overview.bounds`. */
  readonly overviewExtras: Map<string, Sheet>;
  overviewExtrasFailed: boolean;
}

function createCachedLayer(opaque: boolean): CachedLayer {
  return { opaque, overviewExtras: new Map(), overviewExtrasFailed: false };
}

function resetCachedLayer(layer: CachedLayer) {
  layer.shown = layer.pending = layer.overview = undefined;
  layer.overviewExtras.clear();
  layer.overviewExtrasFailed = false;
}

type LayerPainter = (
  ctx: PixelContext, origin: DeviceOrigin, areas: readonly ScreenBounds[], hits: (bounds: ScreenBounds) => boolean,
) => void;

interface SplitDeckCache {
  partition: DeckLayerPartition;
  buildFadesWholeDeck: boolean;
  readonly below: CachedLayer;
  readonly deck: CachedLayer;
  readonly above: CachedLayer;
}

function collectBandChanges(
  beforeItems: readonly StillDrawable[],
  beforeIds: ReadonlySet<string>,
  afterItems: readonly StillDrawable[],
  afterIds: ReadonlySet<string>,
): ScreenBounds[] {
  const areas: ScreenBounds[] = [];
  for (const item of beforeItems) {
    if (beforeIds.has(item.id) && !afterIds.has(item.id)) areas.push(paintBoundsOf(item));
  }
  for (const item of afterItems) {
    if (afterIds.has(item.id) && !beforeIds.has(item.id)) areas.push(paintBoundsOf(item));
  }
  return areas;
}

function stillItemsOf(still: StillRoom): StillDrawable[] {
  return [...still.decals, ...still.world, ...still.overlays];
}

/**
 * Paints the static room of a ModularWorldLayout together with its placed furniture.
 *
 * Only actors move, so the static room (map geometry + placed furniture) is sorted once
 * per edit and painted once per zoom level into chunks. A frame copies the chunks and
 * repaints just the small regions around live actors and effects, with actors sorted in
 * between. Layout or furniture edits repaint only the parts of the chunks and overview
 * that changed.
 *
 * When a mezzanine deck fades (local player underneath), a lazy 3-layer split cache
 * (`below`, transparent `deck`, transparent `above`) caches each static band once so
 * deck alpha tweens composite at full frame rate without rebuilding chunks.
 */
export class ModularHubArt {
  private sprites = new WeakMap<MapObjectPlacement, CutSprite>();
  private readonly mips = new Map<string, SpriteImage[]>();
  /** The one that was used last comes last. */
  private readonly floorTiles = new Map<string, FloorTile>();
  private screen?: PixelContext;
  private frame = 0;
  /** The ranked map-only objects of the current layout, back to front. */
  decals: readonly MapDrawable[];
  items: readonly MapDrawable[];
  /** Combined immutable snapshot of map geometry and placed furniture. */
  stillRoom: StillRoom;
  private readonly fullLayer = createCachedLayer(true);
  /** Memoized partition for the latest `(stillRoom, layout, deckKey)` even when offscreen caching is off. */
  private cachedPartition?: {
    stillRoom: StillRoom;
    layout: ModularWorldLayout;
    partition: DeckLayerPartition;
    bandAnimated: {
      readonly below: readonly OrderedAnimatedEntry[];
      readonly deck: readonly OrderedAnimatedEntry[];
      readonly above: readonly OrderedAnimatedEntry[];
    };
  };
  /** Lazy 3-layer static chunk cache used only while a mezzanine deck is fading. */
  private splitCache?: SplitDeckCache;
  /** Images that an updated layout needs and that have not arrived. */
  private missing: string[] = [];
  /** Sprites and slabs that are see-through for now. */
  private faded = NOTHING;
  /** Immutable animation records for animated placements of the current layout, keyed by placement identity. */
  private animatedRecords: ReadonlyMap<MapObjectPlacement, AnimatedPropRecord>;
  /** Animated items in `stillRoom.world` order with precomputed static-occluder gaps. */
  private fullAnimatedOrder: readonly OrderedAnimatedEntry[];
  private readonly animationPainter: RoomAnimationPainter;

  constructor(
    public layout: ModularWorldLayout,
    private readonly image: (url: string) => SpriteImage | undefined,
    private readonly canvasFactory: typeof createCanvas = createCanvas,
  ) {
    ({ decals: this.decals, items: this.items } = sortLayout(layout));
    this.stillRoom = createStillRoom(this.decals, this.items);
    this.animatedRecords = buildAnimatedRecords(layout.objects);
    this.fullAnimatedOrder = buildOrderedAnimatedEntries(this.stillRoom.world, this.stillRoom.overlays, this.animatedRecords);
    this.animationPainter = new RoomAnimationPainter(canvasFactory);
  }

  /** Immutable animation record for a live animated placement, or undefined for static items. */
  animatedRecordOf(item: StillDrawable): AnimatedPropRecord | undefined {
    return item.kind === 'map_object' && item.placement ? this.animatedRecords.get(item.placement) : undefined;
  }

  /** All animated placement records for the current layout. */
  animatedEntries(): Iterable<AnimatedPropRecord> {
    return this.animatedRecords.values();
  }

  /** Animated placements in `stillRoom.world` order with precomputed static-occluder gaps. */
  orderedAnimatedEntries(): readonly OrderedAnimatedEntry[] {
    return this.fullAnimatedOrder;
  }

  /** Animated placements per split band (`below`, `deck`, `above`) in band order with static-occluder gaps. */
  splitBandAnimatedEntries(deckLevelIds: ReadonlySet<string>): {
    readonly below: readonly OrderedAnimatedEntry[];
    readonly deck: readonly OrderedAnimatedEntry[];
    readonly above: readonly OrderedAnimatedEntry[];
  } {
    this.partitionForDecks(deckLevelIds);
    return this.cachedPartition!.bandAnimated;
  }

  /** Conservative world-pixel paint bounds for live replay (expanded envelope for animated props). */
  liveBoundsOf(item: StillDrawable): ScreenBounds {
    return this.animatedRecordOf(item)?.envelope ?? paintBoundsOf(item);
  }

  /**
   * Reconciles placed furniture into the cached room snapshot. Repaints only the areas
   * touched by added, removed, modified or reordered items across shown chunks, pending
   * zoom chunks, and the overview, without evicting cached map floor tiles.
   */
  setFurniture(furniture: readonly FurnitureDrawable[]): readonly ScreenBounds[] {
    if (furniture.length === 0 && this.stillRoom.furniture.length === 0) return [];
    const before = this.stillRoom;
    const after = createStillRoom(this.decals, this.items, furniture);
    const damage = diffStillRoomFurniture(before, after);
    this.stillRoom = after;
    this.fullAnimatedOrder = buildOrderedAnimatedEntries(after.world, after.overlays, this.animatedRecords);
    this.cachedPartition = undefined;
    if (damage.length > 0) {
      this.repaintFull(damage);
      this.syncSplitAfterRoomChange(before, damage, false);
    } else if (this.splitCache) {
      this.splitCache.partition = this.partitionForDecks(this.splitCache.partition.deckLevelIds);
    }
    return damage;
  }

  /**
   * Shows another layout from the next frame on. The finished pieces of the room stay, and
   * only what has changed is painted again, so there is never a frame without the room.
   */
  updateLayout(layout: ModularWorldLayout) {
    const before = { layout: this.layout, stillRoom: this.stillRoom };
    this.layout = layout;
    ({ decals: this.decals, items: this.items } = sortLayout(layout));
    this.stillRoom = createStillRoom(this.decals, this.items, before.stillRoom.furniture);
    this.animatedRecords = buildAnimatedRecords(layout.objects);
    this.fullAnimatedOrder = buildOrderedAnimatedEntries(this.stillRoom.world, this.stillRoom.overlays, this.animatedRecords);
    this.cachedPartition = undefined;
    // Halved and cut images depend on nothing but the image and are still good.
    this.sprites = new WeakMap();
    this.missing = layout.requiredUrls.filter(url => !this.image(url));

    const ground = ({ levels, slabs, backdropColor }: ModularWorldLayout) => [
      levels.map(level => level.id === 'lounge' ? { ...level, tileRegions: [], platformFaces: [] } : level),
      slabs.filter(slab => slab.levelId !== 'lounge'), backdropColor,
    ];
    if (!same(ground(before.layout), ground(layout))) {
      this.forgetRoom();
      return;
    }
    const old = new Map(before.layout.objects.map(object => [object.id, object]));
    const changed: MapObjectPlacement[] = [];
    for (const object of layout.objects) {
      const previous = old.get(object.id);
      old.delete(object.id);
      if (same(previous, object)) continue;
      changed.push(object);
      if (previous) changed.push(previous);
    }
    changed.push(...old.values());
    const shadows = changed.filter(({ shadow }) => shadow !== 'none').map(shadowBounds);

    const previousPaint = before.layout.paint ?? {};
    const paint = layout.paint ?? {};
    const floorDamage: ScreenBounds[] = [];
    const lounge = (room: ModularWorldLayout) => room.levels.find(level => level.id === 'lounge');
    const previousLounge = lounge(before.layout);
    const nextLounge = lounge(layout);
    if (previousLounge && nextLounge && !same(previousLounge, nextLounge)) {
      floorDamage.push(...platformBounds(previousLounge), ...platformBounds(nextLounge));
    }
    const previousSlabs = new Map(before.layout.slabs.map(slab => [slab.id, slab]));
    for (const slab of layout.slabs) {
      const previous = previousSlabs.get(slab.id);
      if (!same(previous, slab)) {
        floorDamage.push(slab.screenBounds);
        if (previous) floorDamage.push(previous.screenBounds);
      }
      previousSlabs.delete(slab.id);
    }
    for (const slab of previousSlabs.values()) floorDamage.push(slab.screenBounds);
    for (const key of new Set([...Object.keys(previousPaint), ...Object.keys(paint)])) {
      if (previousPaint[key]?.assetId !== paint[key]?.assetId) {
        floorDamage.push((paint[key] ?? previousPaint[key])!.bounds);
      }
    }
    const moved = !same(before.layout.bounds, layout.bounds);
    for (const [key, tile] of this.floorTiles) {
      // The ground floor is cut into tiles from the corner of the room.
      const shifted = moved && key.startsWith(`${BASE_FLOOR}|`);
      const touches = (area: ScreenBounds) => overlaps(area, tile.bounds);
      if (shifted || floorDamage.some(touches) || shadows.some(touches)) this.floorTiles.delete(key);
    }
    if (moved) {
      this.fullLayer.overview = undefined;
      this.fullLayer.overviewExtras.clear();
      this.fullLayer.overviewExtrasFailed = false;
    }
    const damage = [
      ...floorDamage, ...changed.map(({ screenBounds }) => screenBounds), ...shadows,
      ...swappedAreas(before.stillRoom.decals, this.stillRoom.decals),
      ...swappedAreas(before.stillRoom.world, this.stillRoom.world),
    ];
    this.repaintFull(damage);
    this.syncSplitAfterRoomChange(before.stillRoom, damage, moved);
  }

  /** Makes some of the room see-through, and everything else solid again. */
  setFaded(faded: ReadonlySet<string> = NOTHING) {
    if (faded === this.faded) return;
    const before = this.faded;
    this.faded = faded;
    const mapChanged = (item: MapDrawable) => isCacheableStillItem(item) && before.has(item.id) !== faded.has(item.id);
    const fullDamage = [...this.decals, ...this.items].filter(mapChanged).map(({ screenBounds }) => screenBounds);
    if (fullDamage.length > 0) {
      this.repaintLayer(this.fullLayer, fullDamage, this.paintFullContent);
      this.syncOverviewExtras(this.fullLayer, this.paintFullContent, fullDamage);
    }
    if (!this.splitCache) return;

    const split = this.splitCache;
    const { partition } = split;
    const wasWhole = split.buildFadesWholeDeck;
    const isWhole = this.buildFadesWholeDeck(partition.deckLevelIds);
    split.buildFadesWholeDeck = isWhole;

    const belowDamage: ScreenBounds[] = [];
    for (const item of [...partition.belowDecals, ...partition.belowWorld]) {
      if (item.kind === 'map_object' && mapChanged(item)) belowDamage.push(item.screenBounds);
    }
    if (belowDamage.length > 0) {
      this.repaintLayer(split.below, belowDamage, this.splitBelowPainter(split));
      this.syncOverviewExtras(split.below, this.splitBelowPainter(split), belowDamage);
    }

    const deckDamage: ScreenBounds[] = [];
    for (const item of [...partition.deckDecals, ...partition.deckWorld, ...partition.deckOverlays]) {
      if (!isCacheableStillItem(item)) continue;
      const wasFaded = item.kind === 'map_object' ? (!wasWhole && before.has(item.id)) : (!wasWhole && Boolean(item.faded));
      const isFaded = item.kind === 'map_object' ? (!isWhole && faded.has(item.id)) : (!isWhole && Boolean(item.faded));
      if (wasFaded !== isFaded) deckDamage.push(paintBoundsOf(item));
    }
    if (deckDamage.length > 0 && partition.deckBounds) {
      this.repaintLayer(split.deck, deckDamage, this.splitDeckPainter(split));
    }

    const aboveDamage: ScreenBounds[] = [];
    for (const item of partition.aboveWorld) {
      if (item.kind === 'map_object' && mapChanged(item)) aboveDamage.push(item.screenBounds);
    }
    if (aboveDamage.length > 0 && partition.aboveBounds) {
      this.repaintLayer(split.above, aboveDamage, this.splitAbovePainter(split));
    }
  }

  /** Whether build mode currently fades a slab belonging to `deckLevelIds`. */
  buildFadesWholeDeck(deckLevelIds: ReadonlySet<string>): boolean {
    if (this.faded.size === 0 || deckLevelIds.size === 0) return false;
    for (const slab of this.layout.slabs) {
      if (deckLevelIds.has(slab.levelId) && this.faded.has(slab.id)) return true;
    }
    return false;
  }

  /** Memoized 4-band static room partition for `deckLevelIds`. */
  partitionForDecks(deckLevelIds: ReadonlySet<string>): DeckLayerPartition {
    const key = deckLevelsKey(deckLevelIds);
    const cached = this.cachedPartition;
    if (cached && cached.stillRoom === this.stillRoom && cached.layout === this.layout && cached.partition.deckKey === key) {
      return cached.partition;
    }
    const partition = partitionStillRoomForDecks(this.stillRoom, this.layout, deckLevelIds);
    const bandAnimated = {
      below: buildOrderedAnimatedEntries(partition.belowWorld, [], this.animatedRecords),
      deck: buildOrderedAnimatedEntries(partition.deckWorld, partition.deckOverlays, this.animatedRecords),
      above: buildOrderedAnimatedEntries(partition.aboveWorld, partition.aboveOverlays, this.animatedRecords),
    };
    this.cachedPartition = { stillRoom: this.stillRoom, layout: this.layout, partition, bandAnimated };
    return partition;
  }

  /** Paints the picture of the whole room. Call it once every image is there. */
  prepare() {
    if (this.fullLayer.overview === undefined) {
      this.fullLayer.overview = this.paintOverview(this.fullLayer, this.layout.bounds, this.paintFullContent);
      this.syncOverviewExtras(this.fullLayer, this.paintFullContent);
    }
  }

  /**
   * Copies the finished room onto an untransformed canvas. While the zoom is still
   * moving, the last chunks are stretched. Returns false if nothing can be cached here
   * and the room has to be painted sprite by sprite.
   */
  drawStill(ctx: PixelContext, view: DeviceView, settled: boolean): boolean {
    this.screen = ctx;
    this.frame++;
    this.showArrivals();
    this.prepare();
    return this.drawLayer(
      this.fullLayer, ctx, view, settled, this.coverageBounds(), this.layout.bounds, this.paintFullContent, true,
    );
  }

  /** Blits the cached `below` static layer (base floor + non-deck items behind the deck). */
  drawSplitBelow(
    ctx: PixelContext, view: DeviceView, settled: boolean, deckLevelIds: ReadonlySet<string>,
  ): boolean {
    this.screen = ctx;
    this.frame++;
    this.showArrivals();
    const split = this.ensureSplitCache(deckLevelIds);
    const painter = this.splitBelowPainter(split);
    if (split.below.overview === undefined) {
      split.below.overview = this.paintOverview(split.below, this.layout.bounds, painter);
      this.syncOverviewExtras(split.below, painter);
    }
    return this.drawLayer(
      split.below, ctx, view, settled, this.coverageBounds(), this.layout.bounds, painter, true,
    );
  }

  /** Blits the cached transparent `deck` static layer (deck slab, edges, railings, deck props/furniture). */
  drawSplitDeck(
    ctx: PixelContext, view: DeviceView, settled: boolean, deckLevelIds: ReadonlySet<string>,
  ): boolean {
    const split = this.ensureSplitCache(deckLevelIds);
    const bounds = split.partition.deckBounds;
    if (!bounds || bounds.right <= bounds.left || bounds.bottom <= bounds.top) return true;
    const painter = this.splitDeckPainter(split);
    if (split.deck.overview === undefined) {
      split.deck.overview = this.paintOverview(split.deck, bounds, painter);
    }
    return this.drawLayer(split.deck, ctx, view, settled, bounds, bounds, painter, false);
  }

  /** Blits the cached transparent `above` static layer (foreground non-deck geometry in front of the deck). */
  drawSplitAbove(
    ctx: PixelContext, view: DeviceView, settled: boolean, deckLevelIds: ReadonlySet<string>,
  ): boolean {
    const split = this.ensureSplitCache(deckLevelIds);
    const bounds = split.partition.aboveBounds;
    if (!bounds || bounds.right <= bounds.left || bounds.bottom <= bounds.top) return true;
    const painter = this.splitAbovePainter(split);
    if (split.above.overview === undefined) {
      split.above.overview = this.paintOverview(split.above, bounds, painter);
    }
    return this.drawLayer(split.above, ctx, view, settled, bounds, bounds, painter, false);
  }

  /** Paints either a map object/slab or a placed furniture record onto a transformed context. */
  drawStillItem(
    ctx: PixelContext, item: StillDrawable, origin: DeviceOrigin, areas?: readonly ScreenBounds[], ignoreFaded = false,
    liveFrame?: RoomAnimationFrame,
  ) {
    if (item.kind === 'map_object') this.draw(ctx, item, origin, areas, ignoreFaded, liveFrame);
    else paintFurniture(ctx, item, false, ignoreFaded);
  }

  /** World-pixel envelope covered by chunks (layout bounds plus any overhanging furniture). */
  private coverageBounds(): ScreenBounds {
    const { furnitureBounds } = this.stillRoom;
    return furnitureBounds ? unionBounds(this.layout.bounds, furnitureBounds) : this.layout.bounds;
  }

  private ensureSplitCache(deckLevelIds: ReadonlySet<string>): SplitDeckCache {
    const partition = this.partitionForDecks(deckLevelIds);
    const buildWhole = this.buildFadesWholeDeck(deckLevelIds);
    if (this.splitCache && this.splitCache.partition.deckKey === partition.deckKey) {
      if (this.splitCache.partition !== partition) {
        this.splitCache.partition = partition;
      }
      this.splitCache.buildFadesWholeDeck = buildWhole;
      return this.splitCache;
    }
    this.splitCache = {
      partition,
      buildFadesWholeDeck: buildWhole,
      below: createCachedLayer(true),
      deck: createCachedLayer(false),
      above: createCachedLayer(false),
    };
    return this.splitCache;
  }

  private readonly paintFullContent: LayerPainter = (ctx, origin, areas, hits) => {
    this.drawBase(ctx, origin, areas);
    for (const item of this.stillRoom.decals) {
      if (isCacheableStillItem(item) && hits(paintBoundsOf(item))) this.drawStillItem(ctx, item, origin, areas);
    }
    for (const item of this.stillRoom.world) {
      if (isCacheableStillItem(item) && hits(paintBoundsOf(item))) this.drawStillItem(ctx, item, origin, areas);
    }
    for (const item of this.stillRoom.overlays) {
      if (hits(item.paintBounds)) paintFurniture(ctx, item, false);
    }
  };

  private splitBelowPainter(split: SplitDeckCache): LayerPainter {
    return (ctx, origin, areas, hits) => {
      const { belowDecals, belowWorld } = split.partition;
      this.drawBase(ctx, origin, areas);
      for (const item of belowDecals) {
        if (isCacheableStillItem(item) && hits(paintBoundsOf(item))) this.drawStillItem(ctx, item, origin, areas);
      }
      for (const item of belowWorld) {
        if (isCacheableStillItem(item) && hits(paintBoundsOf(item))) this.drawStillItem(ctx, item, origin, areas);
      }
    };
  }

  private splitDeckPainter(split: SplitDeckCache): LayerPainter {
    return (ctx, origin, areas, hits) => {
      const { deckDecals, deckWorld, deckOverlays } = split.partition;
      const ignoreFaded = split.buildFadesWholeDeck;
      for (const item of deckDecals) {
        if (isCacheableStillItem(item) && hits(paintBoundsOf(item))) {
          this.drawStillItem(ctx, item, origin, areas, ignoreFaded);
        }
      }
      for (const item of deckWorld) {
        if (isCacheableStillItem(item) && hits(paintBoundsOf(item))) {
          this.drawStillItem(ctx, item, origin, areas, ignoreFaded);
        }
      }
      for (const item of deckOverlays) {
        if (hits(item.paintBounds)) paintFurniture(ctx, item, false, ignoreFaded);
      }
    };
  }

  private splitAbovePainter(split: SplitDeckCache): LayerPainter {
    return (ctx, origin, areas, hits) => {
      const { aboveWorld, aboveOverlays } = split.partition;
      for (const item of aboveWorld) {
        if (isCacheableStillItem(item) && hits(paintBoundsOf(item))) this.drawStillItem(ctx, item, origin, areas);
      }
      for (const item of aboveOverlays) {
        if (hits(item.paintBounds)) paintFurniture(ctx, item, false);
      }
    };
  }

  private repaintFull(damage: readonly ScreenBounds[]) {
    this.repaintLayer(this.fullLayer, damage, this.paintFullContent);
    this.pruneChunksOutsideCoverage(this.fullLayer, this.coverageBounds());
    this.syncOverviewExtras(this.fullLayer, this.paintFullContent, damage);
  }

  private syncSplitAfterRoomChange(
    beforeStill: StillRoom, damage: readonly ScreenBounds[], layoutBoundsMoved: boolean,
  ) {
    const split = this.splitCache;
    if (!split) return;
    const oldPartition = split.partition;
    const newPartition = this.partitionForDecks(oldPartition.deckLevelIds);
    split.partition = newPartition;
    split.buildFadesWholeDeck = this.buildFadesWholeDeck(newPartition.deckLevelIds);

    const beforeItems = stillItemsOf(beforeStill);
    const afterItems = stillItemsOf(this.stillRoom);

    const belowDamage = [...damage, ...collectBandChanges(beforeItems, oldPartition.belowIds, afterItems, newPartition.belowIds)];
    if (layoutBoundsMoved) {
      split.below.overview = undefined;
      split.below.overviewExtras.clear();
      split.below.overviewExtrasFailed = false;
    }
    this.repaintLayer(split.below, belowDamage, this.splitBelowPainter(split));
    this.pruneChunksOutsideCoverage(split.below, this.coverageBounds());
    this.syncOverviewExtras(split.below, this.splitBelowPainter(split), belowDamage);

    const deckDamage = [...damage, ...collectBandChanges(beforeItems, oldPartition.deckIds, afterItems, newPartition.deckIds)];
    this.syncTransparentLayer(split.deck, oldPartition.deckBounds, newPartition.deckBounds, deckDamage, this.splitDeckPainter(split));

    const aboveDamage = [...damage, ...collectBandChanges(beforeItems, oldPartition.aboveIds, afterItems, newPartition.aboveIds)];
    this.syncTransparentLayer(split.above, oldPartition.aboveBounds, newPartition.aboveBounds, aboveDamage, this.splitAbovePainter(split));
  }

  private syncTransparentLayer(
    layer: CachedLayer,
    oldBounds: ScreenBounds | null,
    newBounds: ScreenBounds | null,
    damage: readonly ScreenBounds[],
    painter: LayerPainter,
  ) {
    if (!newBounds || newBounds.right <= newBounds.left || newBounds.bottom <= newBounds.top) {
      resetCachedLayer(layer);
      return;
    }
    if (!oldBounds || !boundsEqual(oldBounds, newBounds)) {
      layer.overview = undefined;
    }
    this.repaintLayer(layer, damage, painter);
    this.pruneChunksOutsideCoverage(layer, newBounds);
  }

  /** Adds the sprites that an updated layout had to leave out. */
  private showArrivals() {
    const arrived = new Set(this.missing.filter(url => this.image(url)));
    if (arrived.size === 0) return;
    this.missing = this.missing.filter(url => !arrived.has(url));
    const { levels, objects } = this.layout;
    if (levels.some(level => level.tileRegions.some(region => arrived.has(region.spriteUrl)))) this.forgetRoom();
    else {
      const floorDamage = Object.values(this.layout.paint ?? {})
        .filter(region => arrived.has(region.spriteUrl)).map(region => region.bounds);
      for (const [key, tile] of this.floorTiles) {
        if (floorDamage.some(area => overlaps(area, tile.bounds))) this.floorTiles.delete(key);
      }
      const damage = objects
        .filter((obj) => !isAnimatedPlacement(obj) && arrived.has(obj.spriteUrl))
        .map(({ screenBounds }) => screenBounds);
      damage.push(...floorDamage);
      this.repaintLayer(this.fullLayer, damage, this.paintFullContent);
      this.syncOverviewExtras(this.fullLayer, this.paintFullContent, damage);
      if (this.splitCache) {
        const split = this.splitCache;
        this.repaintLayer(split.below, damage, this.splitBelowPainter(split));
        this.syncOverviewExtras(split.below, this.splitBelowPainter(split), damage);
        if (split.partition.deckBounds) this.repaintLayer(split.deck, damage, this.splitDeckPainter(split));
        if (split.partition.aboveBounds) this.repaintLayer(split.above, damage, this.splitAbovePainter(split));
      }
    }
  }

  private drawLayer(
    layer: CachedLayer,
    ctx: PixelContext,
    view: DeviceView,
    settled: boolean,
    coverage: ScreenBounds,
    overviewBounds: ScreenBounds,
    painter: LayerPainter,
    useOverviewExtras: boolean,
  ): boolean {
    if (!layer.overview || (useOverviewExtras && layer.overviewExtrasFailed)) return false;
    this.updateChunks(layer, view, settled, coverage, painter);
    const shown = layer.shown;
    const cells = shown ? this.cells(view, shown.scale, coverage) : [];
    const missingCells = shown ? cells.filter(({ key }) => !shown.chunks.has(key)) : [];

    if (!shown) {
      this.drawOverview(layer, ctx, view, overviewBounds, useOverviewExtras);
      return true;
    }

    const size = CHUNK_SIZE * view.scale / shown.scale;
    if (missingCells.length > 0) {
      if (layer.opaque) {
        this.drawOverview(layer, ctx, view, overviewBounds, useOverviewExtras);
      } else if (typeof ctx.clip === 'function') {
        ctx.save();
        ctx.beginPath();
        for (const { column, row } of missingCells) {
          ctx.rect(view.originX + column * size, view.originY + row * size, size, size);
        }
        ctx.clip();
        this.drawOverview(layer, ctx, view, overviewBounds, false);
        ctx.restore();
      } else {
        this.drawOverview(layer, ctx, view, overviewBounds, false);
        return true;
      }
    }
    for (const { key, column, row } of cells) {
      const chunk = shown.chunks.get(key);
      if (chunk) ctx.drawImage(chunk, view.originX + column * size, view.originY + row * size, size, size);
    }
    return true;
  }

  private drawOverview(
    layer: CachedLayer,
    ctx: PixelContext,
    view: DeviceView,
    bounds: ScreenBounds,
    useOverviewExtras: boolean,
  ) {
    const overview = layer.overview;
    if (!overview) return;
    const { canvas, scale } = overview;
    const ratio = view.scale / scale;
    ctx.imageSmoothingEnabled = true;
    if (useOverviewExtras && layer.overviewExtras.size > 0) {
      const extraSize = CHUNK_SIZE * ratio;
      for (const [key, extra] of layer.overviewExtras) {
        const [column, row] = key.split(',').map(Number);
        ctx.drawImage(
          extra, view.originX + column! * extraSize, view.originY + row! * extraSize, extraSize, extraSize,
        );
      }
    }
    ctx.drawImage(
      canvas, view.originX + bounds.left * view.scale, view.originY + bounds.top * view.scale,
      canvas.width * ratio, canvas.height * ratio);
    ctx.imageSmoothingEnabled = false;
  }

  /** Paints some parts of a layer again, in every finished piece that shows them. */
  private repaintLayer(layer: CachedLayer, areas: readonly ScreenBounds[], painter: LayerPainter) {
    if (areas.length === 0) return;
    for (const set of [layer.shown, layer.pending]) {
      if (!set) continue;
      for (const [key, chunk] of set.chunks) {
        const [column, row] = key.split(',').map(Number);
        if (!this.paintAreas(chunk, column! * CHUNK_SIZE, row! * CHUNK_SIZE, set.scale, areas, layer.opaque, painter)) {
          set.chunks.delete(key);
        }
      }
    }
    if (!layer.overview) return;
    const { canvas, scale, bounds } = layer.overview;
    if (!this.paintAreas(canvas, bounds.left * scale, bounds.top * scale, scale, areas, layer.opaque, painter)) {
      layer.overview = undefined;
      layer.overviewExtras.clear();
      layer.overviewExtrasFailed = false;
    }
  }

  /** Removes resident chunks outside the current coverage envelope. */
  private pruneChunksOutsideCoverage(layer: CachedLayer, bounds: ScreenBounds) {
    for (const set of [layer.shown, layer.pending]) {
      if (!set) continue;
      const size = CHUNK_SIZE / set.scale;
      const minCol = Math.floor(bounds.left / size);
      const maxCol = Math.ceil(bounds.right / size);
      const minRow = Math.floor(bounds.top / size);
      const maxRow = Math.ceil(bounds.bottom / size);
      for (const key of set.chunks.keys()) {
        const [col, row] = key.split(',').map(Number);
        if (col! < minCol || col! >= maxCol || row! < minRow || row! >= maxRow) {
          set.chunks.delete(key);
        }
      }
    }
  }

  /** Maintains supplemental overview tiles only where furniture overhangs `layout.bounds`. */
  private syncOverviewExtras(layer: CachedLayer, painter: LayerPainter, damage?: readonly ScreenBounds[]) {
    if (!layer.overview) {
      layer.overviewExtras.clear();
      layer.overviewExtrasFailed = false;
      return;
    }
    const { scale } = layer.overview;
    const { bounds } = this.layout;
    const { furnitureBounds, furniture } = this.stillRoom;
    if (!furnitureBounds || containsBounds(bounds, furnitureBounds)) {
      layer.overviewExtras.clear();
      layer.overviewExtrasFailed = false;
      return;
    }

    const outliers: ScreenBounds[] = [];
    for (const item of furniture) {
      if (!containsBounds(bounds, item.paintBounds)) outliers.push(item.paintBounds);
    }
    const candidateKeys = affectedChunkKeys(outliers, scale, CHUNK_SIZE, CHANGE_MARGIN);
    const needed = new Set<string>();
    const ovLeft = Math.round(bounds.left * scale);
    const ovTop = Math.round(bounds.top * scale);
    const ovRight = ovLeft + layer.overview.canvas.width;
    const ovBottom = ovTop + layer.overview.canvas.height;
    for (const key of candidateKeys) {
      const [col, row] = key.split(',').map(Number);
      const x0 = col! * CHUNK_SIZE;
      const y0 = row! * CHUNK_SIZE;
      const insideOverview = x0 >= ovLeft && x0 + CHUNK_SIZE <= ovRight && y0 >= ovTop && y0 + CHUNK_SIZE <= ovBottom;
      if (!insideOverview) needed.add(key);
    }

    for (const key of layer.overviewExtras.keys()) {
      if (!needed.has(key)) layer.overviewExtras.delete(key);
    }
    if (damage && damage.length > 0) {
      for (const [key, sheet] of layer.overviewExtras) {
        const [col, row] = key.split(',').map(Number);
        if (!this.paintAreas(sheet, col! * CHUNK_SIZE, row! * CHUNK_SIZE, scale, damage, layer.opaque, painter)) {
          layer.overviewExtras.delete(key);
        }
      }
    }

    layer.overviewExtrasFailed = false;
    for (const key of needed) {
      if (layer.overviewExtras.has(key)) continue;
      const [col, row] = key.split(',').map(Number);
      const canvas = this.paintStill(
        col! * CHUNK_SIZE, row! * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, scale, layer.opaque, painter,
      );
      if (!canvas) {
        layer.overviewExtrasFailed = true;
        return;
      }
      layer.overviewExtras.set(key, canvas);
    }
  }

  private updateChunks(
    layer: CachedLayer, view: DeviceView, settled: boolean, coverage: ScreenBounds, painter: LayerPainter,
  ) {
    if (!settled) {
      layer.pending = undefined;
      return;
    }
    if (layer.shown?.scale !== view.scale && layer.pending?.scale !== view.scale) {
      layer.pending = { scale: view.scale, chunks: new Map() };
    }
    const target = layer.shown?.scale === view.scale ? layer.shown : layer.pending!;
    const visible = this.cells(view, view.scale, coverage);
    const missing = visible.filter(({ key }) => !target.chunks.has(key));
    for (const cell of missing.slice(0, CHUNKS_PER_FRAME)) this.paintChunk(target, cell, layer.opaque, painter);
    if (visible.some(({ key }) => !target.chunks.has(key))) return;
    layer.shown = target;
    layer.pending = undefined;
    if (missing.length > 0) return;
    // With nothing else to do, get ahead of the camera, and forget what it left behind.
    const next = this.cells(view, view.scale, coverage, 1).find(({ key }) => !target.chunks.has(key));
    if (!next) return;
    this.paintChunk(target, next, layer.opaque, painter);
    const near = new Set(this.cells(view, view.scale, coverage, 2).map(({ key }) => key));
    for (const key of target.chunks.keys()) if (!near.has(key)) target.chunks.delete(key);
  }

  /** The chunks of a zoom level that the view and the bounds have in common, plus `margin` chunks around it. */
  private cells(
    { scale, originX, originY, width, height }: DeviceView, chunkScale: number, bounds: ScreenBounds, margin = 0,
  ): Cell[] {
    const size = CHUNK_SIZE / chunkScale;
    const first = (view: number, room: number) => Math.max(Math.floor(view / size) - margin, Math.floor(room / size));
    const last = (view: number, room: number) => Math.min(Math.ceil(view / size) + margin, Math.ceil(room / size));
    const right = last((width - originX) / scale, bounds.right);
    const bottom = last((height - originY) / scale, bounds.bottom);
    const cells: Cell[] = [];
    for (let row = first(-originY / scale, bounds.top); row < bottom; row++) {
      for (let column = first(-originX / scale, bounds.left); column < right; column++) {
        cells.push({ key: `${column},${row}`, column, row });
      }
    }
    return cells;
  }

  private paintChunk(target: ChunkSet, { key, column, row }: Cell, opaque: boolean, painter: LayerPainter) {
    const canvas = this.paintStill(
      column * CHUNK_SIZE, row * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, target.scale, opaque, painter,
    );
    if (canvas) target.chunks.set(key, canvas);
  }

  private paintOverview(layer: CachedLayer, bounds: ScreenBounds, painter: LayerPainter) {
    const { left, right, top, bottom } = bounds;
    const scale = Math.min(FLOOR_CACHE_SCALE, OVERVIEW_SIZE / Math.max(1, right - left, bottom - top));
    const width = Math.max(1, Math.ceil((right - left) * scale));
    const height = Math.max(1, Math.ceil((bottom - top) * scale));
    const canvas = this.paintStill(left * scale, top * scale, width, height, scale, layer.opaque, painter);
    return canvas && { canvas, scale, bounds };
  }

  /** Everything static in a layer inside a rectangle of device pixels. */
  private paintStill(
    left: number, top: number, width: number, height: number, scale: number, opaque: boolean, painter: LayerPainter,
  ): Sheet | null {
    const canvas = this.canvasFactory(width, height);
    const ctx = getPixelContext(canvas);
    if (!canvas || !ctx || typeof ctx.clip !== 'function') return null;
    this.paintPart(ctx, left, top, scale, [{ left: 0, right: width, top: 0, bottom: height }], opaque, painter);
    return canvas;
  }

  /**
   * Paints the areas, in world pixels, again on a canvas that `paintStill` has made.
   * Returns false if dirty pixels exist on this canvas but the surface cannot be clipped/repaired.
   */
  private paintAreas(
    canvas: Sheet, left: number, top: number, scale: number, areas: readonly ScreenBounds[],
    opaque: boolean, painter: LayerPainter,
  ): boolean {
    const [originX, originY] = [-Math.round(left), -Math.round(top)];
    const parts = areas.map(area => ({
      left: Math.max(0, Math.floor(area.left * scale) + originX - CHANGE_MARGIN),
      right: Math.min(canvas.width, Math.ceil(area.right * scale) + originX + CHANGE_MARGIN),
      top: Math.max(0, Math.floor(area.top * scale) + originY - CHANGE_MARGIN),
      bottom: Math.min(canvas.height, Math.ceil(area.bottom * scale) + originY + CHANGE_MARGIN),
    })).filter(part => part.left < part.right && part.top < part.bottom);
    if (parts.length === 0) return true;
    const ctx = getPixelContext(canvas);
    if (!ctx || typeof ctx.clip !== 'function') return false;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    for (const part of parts) ctx.rect(part.left, part.top, part.right - part.left, part.bottom - part.top);
    ctx.clip();
    this.paintPart(ctx, left, top, scale, parts, opaque, painter);
    ctx.restore();
    return true;
  }

  /** Paints at least `parts` of a canvas whose corner is `left` and `top`, all of it in device pixels. */
  private paintPart(
    ctx: PixelContext, left: number, top: number, scale: number, parts: readonly ScreenBounds[],
    opaque: boolean, painter: LayerPainter,
  ) {
    const origin = { scale, originX: -Math.round(left), originY: -Math.round(top) };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (opaque) {
      ctx.fillStyle = this.layout.backdropColor;
      for (const part of parts) ctx.fillRect(part.left, part.top, part.right - part.left, part.bottom - part.top);
    } else {
      for (const part of parts) ctx.clearRect(part.left, part.top, part.right - part.left, part.bottom - part.top);
    }
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(scale, 0, 0, scale, origin.originX, origin.originY);
    // Filtered and rounded sprites can spill up to CHANGE_MARGIN device pixels beyond logical bounds.
    const areas = parts.map(part => ({
      left: (part.left - CHANGE_MARGIN - origin.originX) / scale,
      right: (part.right + CHANGE_MARGIN - origin.originX) / scale,
      top: (part.top - CHANGE_MARGIN - origin.originY) / scale,
      bottom: (part.bottom + CHANGE_MARGIN - origin.originY) / scale,
    }));
    const envelope = boundsUnion(areas);
    const hits = (bounds: ScreenBounds) =>
      overlaps(bounds, envelope) && (areas.length === 1 || areas.some(area => overlaps(bounds, area)));
    painter(ctx, origin, areas, hits);
  }

  /** The terrace, the ground floor and the lounge, with every shadow on them, at least inside `areas`. */
  drawBase(ctx: PixelContext, origin: DeviceOrigin, areas?: readonly ScreenBounds[]) {
    this.drawFloor(ctx, BASE_FLOOR, this.layout.bounds, (target, part) => this.paintBase(target, part), origin, areas);
  }

  /**
   * Expects the canvas to be transformed as `origin` says. Sprites are placed on whole
   * device pixels, because where a texel lies exactly between two pixels the smallest
   * rounding error would decide which one gets it, and a sprite has to look the same
   * in a finished chunk and next to an actor. Floors are drawn only inside `areas`.
   */
  draw(
    ctx: PixelContext, item: MapDrawable, origin: DeviceOrigin, areas?: readonly ScreenBounds[], ignoreFaded = false,
    liveFrame?: RoomAnimationFrame,
  ) {
    if (ignoreFaded || !this.faded.has(item.id)) {
      this.drawSolid(ctx, item, origin, areas, liveFrame);
      return;
    }
    const { globalAlpha } = ctx;
    ctx.globalAlpha = globalAlpha * COVER_ALPHA;
    this.drawSolid(ctx, item, origin, areas, liveFrame);
    ctx.globalAlpha = globalAlpha;
  }

  private drawSolid(
    ctx: PixelContext, item: MapDrawable, origin: DeviceOrigin, areas?: readonly ScreenBounds[],
    liveFrame?: RoomAnimationFrame,
  ) {
    if (item.slab) {
      const { slab } = item;
      this.drawFloor(
        ctx, slab.id, slab.screenBounds, (target, part) => this.paintSlab(target, slab, part), origin, areas,
      );
      return;
    }
    const record = liveFrame ? this.animatedRecords.get(item.placement) : undefined;
    const pose = record && liveFrame ? sampleRoomAnimation(record, liveFrame.nowMs, liveFrame.reducedMotion) : undefined;
    this.drawObject(ctx, item.placement, origin, pose);
  }

  /** One sprite of the map, whether or not it is a part of the layout. The canvas is transformed as for `draw`. */
  drawObject(
    ctx: PixelContext, placement: MapObjectPlacement, origin: DeviceOrigin, livePose?: RoomAnimationSample,
  ) {
    const sprite = this.sprite(placement);
    if (!sprite) return;
    const { flipX, pitch = 0, sprite: box } = placement;
    const { mips, x0, x1, y0, y1 } = sprite;
    const { scale, originX, originY } = origin;
    // Rounding the edges and not the size keeps neighboring wall bays joined at any zoom.
    const left = Math.round((box.left + x0 * box.width) * scale);
    const top = Math.round((box.top + y0 * box.height) * scale);
    const width = Math.round((box.left + x1 * box.width) * scale) - left;
    const height = Math.round((box.top + y1 * box.height) * scale) - top;
    const level = Math.round(Math.log2(mips[0]!.width / Math.max(1, width)));
    const image = mips[Math.min(mips.length - 1, Math.max(0, level))]!;
    if (livePose) {
      this.animationPainter.paintAnimatedSprite(ctx, image, { left, top, width, height }, origin, flipX, pitch, livePose);
    } else {
      if (flipX) ctx.setTransform(-1, -pitch, 0, 1, originX + left + width, originY + top + pitch * width);
      else ctx.setTransform(1, pitch, 0, 1, originX + left, originY + top);
      ctx.drawImage(image, 0, 0, width, height);
    }
    ctx.setTransform(scale, 0, 0, scale, originX, originY);
  }

  clear() {
    this.sprites = new WeakMap();
    this.mips.clear();
    this.animationPainter.clear();
    this.forgetRoom();
    this.stillRoom = createStillRoom(this.decals, this.items);
    this.fullAnimatedOrder = buildOrderedAnimatedEntries(this.stillRoom.world, this.stillRoom.overlays, this.animatedRecords);
    this.missing = [];
    this.screen = undefined;
  }

  /** Drops everything that was painted. The next frame paints the picture of the whole room before it shows anything. */
  private forgetRoom() {
    this.floorTiles.clear();
    resetCachedLayer(this.fullLayer);
    this.splitCache = undefined;
    this.cachedPartition = undefined;
  }

  private sprite(placement: MapObjectPlacement): CutSprite | undefined {
    const known = this.sprites.get(placement);
    if (known) return known;
    const mips = this.halved(placement);
    if (!mips) return undefined;
    const { flipX, clip } = placement;
    const xs = clip?.map(([x]) => (flipX ? 1 - x : x)) ?? [0, 1];
    const ys = clip?.map(([, y]) => y) ?? [0, 1];
    const sprite = { mips, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    this.sprites.set(placement, sprite);
    return sprite;
  }

  /**
   * Nearest-neighbor drawing drops whole rows of a sprite that is shown at a third
   * of its size. Halved copies keep window bars and balusters intact without
   * turning on smoothing.
   */
  private halved({ spriteUrl, clip }: MapObjectPlacement): SpriteImage[] | undefined {
    const key = clip ? `${spriteUrl}|${clip.join(' ')}` : spriteUrl;
    const known = this.mips.get(key);
    if (known) return known;
    const image = this.image(spriteUrl);
    if (!image) return undefined;
    const mips = [clip ? this.cut(image, clip) : image];
    for (let previous = mips[0]!; previous.width > 24 && previous.height > 24; previous = mips.at(-1)!) {
      const canvas = this.canvasFactory(Math.ceil(previous.width / 2), Math.ceil(previous.height / 2));
      const ctx = getPixelContext(canvas);
      if (!canvas || !ctx) break;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(previous, 0, 0, canvas.width, canvas.height);
      mips.push(canvas);
    }
    this.mips.set(key, mips);
    return mips;
  }

  private cut(image: SpriteImage, clip: NonNullable<MapObjectPlacement['clip']>): SpriteImage {
    const xs = clip.map(([x]) => x * image.width);
    const ys = clip.map(([, y]) => y * image.height);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const canvas = this.canvasFactory(
      Math.max(1, Math.round(Math.max(...xs) - left)), Math.max(1, Math.round(Math.max(...ys) - top)));
    const ctx = getPixelContext(canvas);
    if (!canvas || !ctx || typeof ctx.clip !== 'function') return image;
    ctx.beginPath();
    xs.forEach((x, i) => (i ? ctx.lineTo(x - left, ys[i]! - top) : ctx.moveTo(x - left, ys[i]! - top)));
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(image, -left, -top);
    return canvas;
  }

  /**
   * Draws a floor from its cache, which is made of tiles that are painted when they are
   * first needed: browsers stall on a canvas of tens of megabytes even when a frame needs
   * only a corner of it.
   */
  private drawFloor(
    ctx: PixelContext, key: string, bounds: ScreenBounds, paint: (ctx: PixelContext, part?: ScreenBounds) => void,
    { scale, originX, originY }: DeviceOrigin, areas?: readonly ScreenBounds[],
  ) {
    // Whole world pixels, with room for the lines along the edge.
    const left = Math.floor(bounds.left) - 2;
    const top = Math.floor(bounds.top) - 2;
    const width = Math.ceil((bounds.right + 2 - left) * FLOOR_CACHE_SCALE);
    const height = Math.ceil((bounds.bottom + 2 - top) * FLOOR_CACHE_SCALE);
    let startX = 0;
    let endX = width;
    let startY = 0;
    let endY = height;
    if (areas) {
      if (areas.length === 0) return;
      const env = boundsUnion(areas);
      startX = Math.max(0, Math.floor((env.left - left) * FLOOR_CACHE_SCALE / CHUNK_SIZE) * CHUNK_SIZE);
      endX = Math.min(width, Math.ceil((env.right - left) * FLOOR_CACHE_SCALE / CHUNK_SIZE) * CHUNK_SIZE);
      startY = Math.max(0, Math.floor((env.top - top) * FLOOR_CACHE_SCALE / CHUNK_SIZE) * CHUNK_SIZE);
      endY = Math.min(height, Math.ceil((env.bottom - top) * FLOOR_CACHE_SCALE / CHUNK_SIZE) * CHUNK_SIZE);
    }
    let deviceTransform = false;
    for (let y = startY; y < endY; y += CHUNK_SIZE) {
      for (let x = startX; x < endX; x += CHUNK_SIZE) {
        const w = Math.min(CHUNK_SIZE, width - x);
        const h = Math.min(CHUNK_SIZE, height - y);
        const part = {
          left: left + x / FLOOR_CACHE_SCALE, right: left + (x + w) / FLOOR_CACHE_SCALE,
          top: top + y / FLOOR_CACHE_SCALE, bottom: top + (y + h) / FLOOR_CACHE_SCALE,
        };
        if (areas && !areas.some(area => overlaps(area, part))) continue;
        const paddedPart = {
          left: part.left - 2, right: part.right + 2, top: part.top - 2, bottom: part.bottom + 2,
        };
        const tile = this.floorTile(`${key}|${x},${y}`, w, h, part, (target) => {
          target.setTransform(
            FLOOR_CACHE_SCALE, 0, 0, FLOOR_CACHE_SCALE, -left * FLOOR_CACHE_SCALE - x, -top * FLOOR_CACHE_SCALE - y);
          paint(target, paddedPart);
        });
        if (!tile) {
          if (deviceTransform) ctx.setTransform(scale, 0, 0, scale, originX, originY);
          paint(ctx);
          return;
        }
        if (ctx === this.screen) tile.shownAt = this.frame;
        if (!deviceTransform) {
          ctx.setTransform(1, 0, 0, 1, originX, originY);
          deviceTransform = true;
        }
        const deviceLeft = Math.round(part.left * scale);
        const deviceTop = Math.round(part.top * scale);
        ctx.drawImage(
          tile.canvas, deviceLeft, deviceTop,
          Math.round(part.right * scale) - deviceLeft, Math.round(part.bottom * scale) - deviceTop);
      }
    }
    if (deviceTransform) ctx.setTransform(scale, 0, 0, scale, originX, originY);
  }

  /** Null where offscreen canvases are not available. */
  private floorTile(
    key: string, width: number, height: number, bounds: ScreenBounds, paint: (ctx: PixelContext) => void,
  ): FloorTile | null {
    let tile = this.floorTiles.get(key);
    if (tile) this.floorTiles.delete(key);
    else {
      const canvas = this.canvasFactory(width, height);
      const ctx = getPixelContext(canvas);
      if (!canvas || !ctx || typeof ctx.clip !== 'function') return null;
      paint(ctx);
      this.dropFloorTiles();
      tile = { canvas, bounds, shownAt: -Infinity };
    }
    this.floorTiles.set(key, tile);
    return tile;
  }

  /** Makes room for one more. Whatever is on screen stays, or every frame would paint it again. */
  private dropFloorTiles() {
    for (const [key, { shownAt }] of this.floorTiles) {
      if (this.floorTiles.size < MAX_FLOOR_TILES) return;
      if (shownAt < this.frame - 1) this.floorTiles.delete(key);
    }
  }

  private paintBase(ctx: PixelContext, part?: ScreenBounds) {
    const base = this.layout.levels.filter(level => level.floorRenderLayer === 'base');
    for (const level of base) this.paintLevel(ctx, level, part);
    for (const deck of this.layout.levels) {
      if (deck.floorRenderLayer !== 'mezzanine' || !deck.shadeBelow) continue;
      ctx.save();
      ctx.globalAlpha = deck.shadeBelow;
      ctx.fillStyle = SHADOW_COLOR;
      for (const region of deck.tileRegions) {
        if (part) {
          const regionBounds = projectAABBToScreenBounds(
            { xMin: region.x, xMax: region.x + region.width, yMin: region.y, yMax: region.y + region.depth, zMin: 0, zMax: 0 },
            logical,
          );
          if (!overlaps(regionBounds, part)) continue;
        }
        quad(ctx, region.x, region.y, region.width, region.depth, 0);
        ctx.fill();
      }
      ctx.restore();
    }
    for (const level of base) this.paintShadows(ctx, level, part);
  }

  private paintSlab(ctx: PixelContext, slab: ModularFloorSlab, part?: ScreenBounds) {
    const level = this.layout.levels.find(l => l.id === slab.levelId);
    if (!level || typeof ctx.clip !== 'function') return;
    ctx.save();
    quad(ctx, slab.x, slab.y, slab.width, slab.depth, level.elevationSteps);
    ctx.clip();
    this.paintLevel(ctx, level, part);
    this.paintShadows(ctx, level, part);
    ctx.restore();
  }

  private paintLevel(ctx: PixelContext, level: ModularLevelDef, part?: ScreenBounds) {
    const z = level.elevationSteps;
    for (const face of level.platformFaces) {
      const end = face.axis === 'x'
        ? { x: face.tileX + face.length, y: face.tileY } : { x: face.tileX, y: face.tileY + face.length };
      const a = worldToScreen({ x: face.tileX, y: face.tileY, z }, logical);
      const b = worldToScreen({ ...end, z }, logical);
      const drop = face.drop * ELEVATION_STEP_PX;
      if (part) {
        const faceBounds = {
          left: Math.min(a.x, b.x), right: Math.max(a.x, b.x),
          top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) + drop,
        };
        if (!overlaps(faceBounds, part)) continue;
      }
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(b.x, b.y + drop);
      ctx.lineTo(a.x, a.y + drop);
      ctx.closePath();
      ctx.fillStyle = face.color;
      ctx.fill();
    }
    // Clip adjacent cells of one repeat together. This avoids antialiasing
    // seams and draws the source image once even for a fully painted patch.
    const patches = new Map<string, ModularTileRegion & { cells: ModularTileRegion[] }>();
    for (const cell of Object.values(this.layout.paint ?? {})) {
      if (cell.levelId !== level.id || (part && !overlaps(part, cell.bounds))) continue;
      const { span, spriteUrl, assetId } = cell;
      const x = Math.floor(cell.x / span) * span;
      const y = Math.floor(cell.y / span) * span;
      const key = `${assetId}:${x}:${y}`;
      const patch = patches.get(key);
      if (patch) patch.cells.push(cell);
      else patches.set(key, { assetId, spriteUrl, x, y, span, width: span, depth: span, cells: [cell] });
    }
    const regions: (ModularTileRegion & { cells?: ModularTileRegion[] })[] = [...level.tileRegions, ...patches.values()];
    for (const region of regions) {
      const image = this.image(region.spriteUrl);
      if (!image || typeof ctx.clip !== 'function') continue;
      const { x, y, width, depth, span } = region;
      if (part) {
        const regionBounds = projectAABBToScreenBounds(
          { xMin: x - 0.01, xMax: x + width + 0.01, yMin: y - 0.01, yMax: y + depth + 0.01, zMin: z, zMax: z },
          logical,
        );
        if (!overlaps(regionBounds, part)) continue;
      }
      ctx.save();
      // A hair wider than the region, or the edge pixels of two regions would both be see-through.
      ctx.beginPath();
      for (const cell of region.cells ?? [region]) {
        quad(ctx, cell.x - 0.01, cell.y - 0.01, cell.width + 0.02, cell.depth + 0.02, z, true);
      }
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const w = span * TILE_WIDTH + TILE_OVERLAP * 2;
      const h = w * image.height / image.width;
      const halfW = w / 2;
      const halfH = h / 2;
      // The pattern starts at tile (0, 0) and not at the region, so it runs on from one region to the next.
      for (let ty = Math.floor(y / span) * span; ty < y + depth; ty += span) {
        for (let tx = Math.floor(x / span) * span; tx < x + width; tx += span) {
          const center = worldToScreen({ x: tx + span / 2, y: ty + span / 2, z }, logical);
          if (part && (
            center.x + halfW <= part.left || center.x - halfW >= part.right ||
            center.y + halfH <= part.top || center.y - halfH >= part.bottom
          )) continue;
          ctx.drawImage(image, center.x - halfW, center.y - halfH, w, h);
        }
      }
      ctx.restore();
    }
    for (const { color, points } of level.inlays) {
      ctx.save();
      polygon(ctx, points, z);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();
    }
  }

  private paintShadows(ctx: PixelContext, level: ModularLevelDef, part?: ScreenBounds) {
    ctx.save();
    ctx.globalAlpha = CONTACT_SHADOW_ALPHA;
    ctx.fillStyle = ctx.strokeStyle = SHADOW_COLOR;
    ctx.lineWidth = SHADOW_OUTLINE;
    ctx.lineJoin = 'round';
    for (const obj of this.layout.objects) {
      const { shadow, levelId, aabb } = obj;
      if (shadow === 'none' || levelId !== level.id) continue;
      if (part && !overlaps(shadowBounds(obj), part)) continue;
      const width = aabb.xMax - aabb.xMin;
      const depth = aabb.yMax - aabb.yMin;
      if (shadow === 'box') quad(ctx, aabb.xMin, aabb.yMin, width, depth, aabb.zMin);
      else {
        const p = worldToScreen({ x: aabb.xMin + width / 2, y: aabb.yMin + depth / 2, z: aabb.zMin }, logical);
        const radius = roundShadowRadius(aabb);
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, radius, radius / 2, 0, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}
