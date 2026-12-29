import { COVER_ALPHA } from './covering';
import { sortRenderables } from './depthSort';
import { paintFurniture, unionBounds, type FurnitureDrawable } from './furnitureArt';
import { ELEVATION_STEP_PX, projectAABBToScreenBounds, TILE_HEIGHT, TILE_WIDTH, worldToScreen } from './isoMath';
import { createCanvas, getPixelContext, type PixelContext, type Sheet, type SpriteImage } from './paperDoll';
import { logical } from './pixelBlock';
import {
  affectedChunkKeys, createStillRoom, diffStillRoomFurniture, overlaps, paintBoundsOf, swappedAreas,
  type MapDrawable, type StillDrawable, type StillRoom,
} from './stillRoom';
import type {
  AABB3D, MapObjectPlacement, ModularFloorSlab, ModularLevelDef, ModularWorldLayout, ScreenBounds,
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

function polygon(ctx: PixelContext, points: readonly (readonly [number, number])[], z: number) {
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    const p = worldToScreen({ x, y, z }, logical);
    if (i) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
  });
  ctx.closePath();
}

function quad(ctx: PixelContext, x: number, y: number, width: number, depth: number, z: number) {
  polygon(ctx, [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]], z);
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

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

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

/**
 * Paints the static room of a ModularWorldLayout together with its placed furniture.
 *
 * Only actors move, so the static room (map geometry + placed furniture) is sorted once
 * per edit and painted once per zoom level into chunks. A frame copies the chunks and
 * repaints just the small regions around live actors and effects, with actors sorted in
 * between. Layout or furniture edits repaint only the parts of the chunks and overview
 * that changed.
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
  private shown?: ChunkSet;
  /** The chunks of a new zoom level, until there are enough of them to fill the view. */
  private pending?: ChunkSet;
  /** Undefined until it is painted, null where offscreen canvases are not available. */
  private overview?: { canvas: Sheet; scale: number } | null;
  /** Supplemental overview tiles at `overview.scale` for furniture overhanging `layout.bounds`. */
  private readonly overviewExtras = new Map<string, Sheet>();
  private overviewExtrasFailed = false;
  /** Images that an updated layout needs and that have not arrived. */
  private missing: string[] = [];
  /** Sprites and slabs that are see-through for now. */
  private faded = NOTHING;

  constructor(
    public layout: ModularWorldLayout,
    private readonly image: (url: string) => SpriteImage | undefined,
    private readonly canvasFactory: typeof createCanvas = createCanvas,
  ) {
    ({ decals: this.decals, items: this.items } = sortLayout(layout));
    this.stillRoom = createStillRoom(this.decals, this.items);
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
    if (damage.length > 0) {
      this.repaint(damage);
      this.pruneChunksOutsideCoverage();
      this.syncOverviewExtras(damage);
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
    // Halved and cut images depend on nothing but the image and are still good.
    this.sprites = new WeakMap();
    this.missing = layout.requiredUrls.filter(url => !this.image(url));

    const ground = ({ levels, slabs, backdropColor }: ModularWorldLayout) => [levels, slabs, backdropColor];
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

    const moved = !same(before.layout.bounds, layout.bounds);
    for (const [key, tile] of this.floorTiles) {
      // The ground floor is cut into tiles from the corner of the room.
      const shifted = moved && key.startsWith(`${BASE_FLOOR}|`);
      if (shifted || shadows.some(area => overlaps(area, tile.bounds))) this.floorTiles.delete(key);
    }
    if (moved) {
      this.overview = undefined;
      this.overviewExtras.clear();
      this.overviewExtrasFailed = false;
    }
    const damage = [
      ...changed.map(({ screenBounds }) => screenBounds), ...shadows,
      ...swappedAreas(before.stillRoom.decals, this.stillRoom.decals),
      ...swappedAreas(before.stillRoom.world, this.stillRoom.world),
    ];
    this.repaint(damage);
    this.pruneChunksOutsideCoverage();
    this.syncOverviewExtras(damage);
  }

  /** Makes some of the room see-through, and everything else solid again. */
  setFaded(faded: ReadonlySet<string> = NOTHING) {
    if (faded === this.faded) return;
    const before = this.faded;
    this.faded = faded;
    this.repaint(this.items.filter(({ id }) => before.has(id) !== faded.has(id)).map(({ screenBounds }) => screenBounds));
  }

  /** Paints the picture of the whole room. Call it once every image is there. */
  prepare() {
    if (this.overview === undefined) {
      this.overview = this.paintOverview();
      this.syncOverviewExtras();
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
    if (!this.overview || this.overviewExtrasFailed) return false;
    this.updateChunks(view, settled);
    const { bounds } = this.layout;
    const shown = this.shown;
    const cells = shown ? this.cells(view, shown.scale) : [];
    if (!shown || cells.some(({ key }) => !shown.chunks.has(key))) {
      const { canvas, scale } = this.overview;
      const ratio = view.scale / scale;
      ctx.imageSmoothingEnabled = true;
      if (this.overviewExtras.size > 0) {
        const extraSize = CHUNK_SIZE * ratio;
        for (const [key, extra] of this.overviewExtras) {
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
    if (!shown) return true;
    const size = CHUNK_SIZE * view.scale / shown.scale;
    for (const { key, column, row } of cells) {
      const chunk = shown.chunks.get(key);
      if (chunk) ctx.drawImage(chunk, view.originX + column * size, view.originY + row * size, size, size);
    }
    return true;
  }

  /** Paints either a map object/slab or a placed furniture record onto a transformed context. */
  drawStillItem(ctx: PixelContext, item: StillDrawable, origin: DeviceOrigin, areas?: readonly ScreenBounds[]) {
    if (item.kind === 'map_object') this.draw(ctx, item, origin, areas);
    else paintFurniture(ctx, item, false);
  }

  /** World-pixel envelope covered by chunks (layout bounds plus any overhanging furniture). */
  private coverageBounds(): ScreenBounds {
    const { furnitureBounds } = this.stillRoom;
    return furnitureBounds ? unionBounds(this.layout.bounds, furnitureBounds) : this.layout.bounds;
  }

  /** Adds the sprites that an updated layout had to leave out. */
  private showArrivals() {
    const arrived = new Set(this.missing.filter(url => this.image(url)));
    if (arrived.size === 0) return;
    this.missing = this.missing.filter(url => !arrived.has(url));
    const { levels, objects } = this.layout;
    if (levels.some(level => level.tileRegions.some(region => arrived.has(region.spriteUrl)))) this.forgetRoom();
    else {
      const damage = objects.filter(({ spriteUrl }) => arrived.has(spriteUrl)).map(({ screenBounds }) => screenBounds);
      this.repaint(damage);
      this.syncOverviewExtras(damage);
    }
  }

  /** Paints some parts of the room again, in every finished piece that shows them. */
  private repaint(areas: readonly ScreenBounds[]) {
    if (areas.length === 0) return;
    for (const set of [this.shown, this.pending]) {
      if (!set) continue;
      for (const [key, chunk] of set.chunks) {
        const [column, row] = key.split(',').map(Number);
        if (!this.paintAreas(chunk, column! * CHUNK_SIZE, row! * CHUNK_SIZE, set.scale, areas)) {
          set.chunks.delete(key);
        }
      }
    }
    if (!this.overview) return;
    const { canvas, scale } = this.overview;
    if (!this.paintAreas(canvas, this.layout.bounds.left * scale, this.layout.bounds.top * scale, scale, areas)) {
      this.overview = undefined;
      this.overviewExtras.clear();
      this.overviewExtrasFailed = false;
    }
  }

  /** Removes resident chunks outside the current room + furniture coverage envelope. */
  private pruneChunksOutsideCoverage() {
    const bounds = this.coverageBounds();
    for (const set of [this.shown, this.pending]) {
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
  private syncOverviewExtras(damage?: readonly ScreenBounds[]) {
    if (!this.overview) {
      this.overviewExtras.clear();
      this.overviewExtrasFailed = false;
      return;
    }
    const { scale } = this.overview;
    const { bounds } = this.layout;
    const { furnitureBounds, furniture } = this.stillRoom;
    if (!furnitureBounds || containsBounds(bounds, furnitureBounds)) {
      this.overviewExtras.clear();
      this.overviewExtrasFailed = false;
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
    const ovRight = ovLeft + this.overview.canvas.width;
    const ovBottom = ovTop + this.overview.canvas.height;
    for (const key of candidateKeys) {
      const [col, row] = key.split(',').map(Number);
      const x0 = col! * CHUNK_SIZE;
      const y0 = row! * CHUNK_SIZE;
      const insideOverview = x0 >= ovLeft && x0 + CHUNK_SIZE <= ovRight && y0 >= ovTop && y0 + CHUNK_SIZE <= ovBottom;
      if (!insideOverview) needed.add(key);
    }

    for (const key of this.overviewExtras.keys()) {
      if (!needed.has(key)) this.overviewExtras.delete(key);
    }
    if (damage && damage.length > 0) {
      for (const [key, sheet] of this.overviewExtras) {
        const [col, row] = key.split(',').map(Number);
        if (!this.paintAreas(sheet, col! * CHUNK_SIZE, row! * CHUNK_SIZE, scale, damage)) {
          this.overviewExtras.delete(key);
        }
      }
    }

    this.overviewExtrasFailed = false;
    for (const key of needed) {
      if (this.overviewExtras.has(key)) continue;
      const [col, row] = key.split(',').map(Number);
      const canvas = this.paintStill(col! * CHUNK_SIZE, row! * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, scale);
      if (!canvas) {
        this.overviewExtrasFailed = true;
        return;
      }
      this.overviewExtras.set(key, canvas);
    }
  }

  private updateChunks(view: DeviceView, settled: boolean) {
    if (!settled) {
      this.pending = undefined;
      return;
    }
    if (this.shown?.scale !== view.scale && this.pending?.scale !== view.scale) {
      this.pending = { scale: view.scale, chunks: new Map() };
    }
    const target = this.shown?.scale === view.scale ? this.shown : this.pending!;
    const visible = this.cells(view, view.scale);
    const missing = visible.filter(({ key }) => !target.chunks.has(key));
    for (const cell of missing.slice(0, CHUNKS_PER_FRAME)) this.paintChunk(target, cell);
    if (visible.some(({ key }) => !target.chunks.has(key))) return;
    this.shown = target;
    this.pending = undefined;
    if (missing.length > 0) return;
    // With nothing else to do, get ahead of the camera, and forget what it left behind.
    const next = this.cells(view, view.scale, 1).find(({ key }) => !target.chunks.has(key));
    if (!next) return;
    this.paintChunk(target, next);
    const near = new Set(this.cells(view, view.scale, 2).map(({ key }) => key));
    for (const key of target.chunks.keys()) if (!near.has(key)) target.chunks.delete(key);
  }

  /** The chunks of a zoom level that the view and the room have in common, plus `margin` chunks around it. */
  private cells({ scale, originX, originY, width, height }: DeviceView, chunkScale: number, margin = 0): Cell[] {
    const bounds = this.coverageBounds();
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

  private paintChunk(target: ChunkSet, { key, column, row }: Cell) {
    const canvas = this.paintStill(column * CHUNK_SIZE, row * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, target.scale);
    if (canvas) target.chunks.set(key, canvas);
  }

  private paintOverview() {
    const { left, right, top, bottom } = this.layout.bounds;
    const scale = Math.min(FLOOR_CACHE_SCALE, OVERVIEW_SIZE / Math.max(right - left, bottom - top));
    const canvas = this.paintStill(
      left * scale, top * scale, Math.ceil((right - left) * scale), Math.ceil((bottom - top) * scale), scale);
    return canvas && { canvas, scale };
  }

  /** Everything that never moves inside a rectangle of device pixels. */
  private paintStill(left: number, top: number, width: number, height: number, scale: number): Sheet | null {
    const canvas = this.canvasFactory(width, height);
    const ctx = getPixelContext(canvas);
    if (!canvas || !ctx || typeof ctx.clip !== 'function') return null;
    this.paintPart(ctx, left, top, scale, [{ left: 0, right: width, top: 0, bottom: height }]);
    return canvas;
  }

  /**
   * Paints the areas, in world pixels, again on a canvas that `paintStill` has made.
   * Returns false if dirty pixels exist on this canvas but the surface cannot be clipped/repaired.
   */
  private paintAreas(
    canvas: Sheet, left: number, top: number, scale: number, areas: readonly ScreenBounds[],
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
    this.paintPart(ctx, left, top, scale, parts);
    ctx.restore();
    return true;
  }

  /** Paints at least `parts` of a canvas whose corner is `left` and `top`, all of it in device pixels. */
  private paintPart(ctx: PixelContext, left: number, top: number, scale: number, parts: readonly ScreenBounds[]) {
    const origin = { scale, originX: -Math.round(left), originY: -Math.round(top) };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.layout.backdropColor;
    for (const part of parts) ctx.fillRect(part.left, part.top, part.right - part.left, part.bottom - part.top);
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

    this.drawBase(ctx, origin, areas);
    for (const item of this.stillRoom.decals) {
      if (hits(paintBoundsOf(item))) this.drawStillItem(ctx, item, origin, areas);
    }
    for (const item of this.stillRoom.world) {
      if (hits(paintBoundsOf(item))) this.drawStillItem(ctx, item, origin, areas);
    }
    for (const item of this.stillRoom.overlays) {
      if (hits(item.paintBounds)) paintFurniture(ctx, item, false);
    }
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
  draw(ctx: PixelContext, item: MapDrawable, origin: DeviceOrigin, areas?: readonly ScreenBounds[]) {
    if (!this.faded.has(item.id)) {
      this.drawSolid(ctx, item, origin, areas);
      return;
    }
    const { globalAlpha } = ctx;
    ctx.globalAlpha = globalAlpha * COVER_ALPHA;
    this.drawSolid(ctx, item, origin, areas);
    ctx.globalAlpha = globalAlpha;
  }

  private drawSolid(ctx: PixelContext, item: MapDrawable, origin: DeviceOrigin, areas?: readonly ScreenBounds[]) {
    if (item.slab) {
      const { slab } = item;
      this.drawFloor(
        ctx, slab.id, slab.screenBounds, (target, part) => this.paintSlab(target, slab, part), origin, areas,
      );
      return;
    }
    this.drawObject(ctx, item.placement, origin);
  }

  /** One sprite of the map, whether or not it is a part of the layout. The canvas is transformed as for `draw`. */
  drawObject(ctx: PixelContext, placement: MapObjectPlacement, origin: DeviceOrigin) {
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
    if (flipX) ctx.setTransform(-1, -pitch, 0, 1, originX + left + width, originY + top + pitch * width);
    else ctx.setTransform(1, pitch, 0, 1, originX + left, originY + top);
    ctx.drawImage(image, 0, 0, width, height);
    ctx.setTransform(scale, 0, 0, scale, originX, originY);
  }

  clear() {
    this.sprites = new WeakMap();
    this.mips.clear();
    this.forgetRoom();
    this.stillRoom = createStillRoom(this.decals, this.items);
    this.missing = [];
    this.screen = undefined;
  }

  /** Drops everything that was painted. The next frame paints the picture of the whole room before it shows anything. */
  private forgetRoom() {
    this.floorTiles.clear();
    this.shown = this.pending = this.overview = undefined;
    this.overviewExtras.clear();
    this.overviewExtrasFailed = false;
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
    for (let y = 0; y < height; y += CHUNK_SIZE) {
      for (let x = 0; x < width; x += CHUNK_SIZE) {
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
          paint(ctx);
          return;
        }
        if (ctx === this.screen) tile.shownAt = this.frame;
        const deviceLeft = Math.round(part.left * scale);
        const deviceTop = Math.round(part.top * scale);
        ctx.setTransform(1, 0, 0, 1, originX, originY);
        ctx.drawImage(
          tile.canvas, deviceLeft, deviceTop,
          Math.round(part.right * scale) - deviceLeft, Math.round(part.bottom * scale) - deviceTop);
        ctx.setTransform(scale, 0, 0, scale, originX, originY);
      }
    }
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
    for (const region of level.tileRegions) {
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
      quad(ctx, x - 0.01, y - 0.01, width + 0.02, depth + 0.02, z);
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
