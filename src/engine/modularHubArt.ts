import { sortRenderables } from './depthSort';
import { ELEVATION_STEP_PX, TILE_HEIGHT, TILE_WIDTH, worldToScreen } from './isoMath';
import { createCanvas, getPixelContext, type PixelContext, type SpriteImage } from './paperDoll';
import { logical } from './pixelBlock';
import type {
  MapObjectPlacement, ModularFloorSlab, ModularLevelDef, ModularWorldLayout, RenderableItem, ScreenBounds,
} from './types';

/** Canvas pixels per world pixel in the cached floors. */
const FLOOR_CACHE_SCALE = 1.5;
/** World pixels that floor tiles overlap, so that no seam shows between them. */
const TILE_OVERLAP = 0.75;
/** Device pixels along one side of a finished piece of the room. */
const CHUNK_SIZE = 512;
/** Pieces painted per frame, so that neither zooming nor walking ever costs a frame. */
const CHUNKS_PER_FRAME = 2;
/** The longer side of the small picture of the whole room that shows where a piece is missing. */
const OVERVIEW_SIZE = 2048;
const SHADOW_COLOR = '#180e0a';
const CONTACT_SHADOW_ALPHA = 0.16;
/** Floor tiles that are kept, at up to 1 MB each. More than that only if a single frame shows more. */
export const MAX_FLOOR_TILES = 32;

export type MapDrawable = RenderableItem & { kind: 'map_object'; screenBounds: ScreenBounds } & (
  { placement: MapObjectPlacement; slab?: undefined } | { slab: ModularFloorSlab; placement?: undefined }
);

/** A piece of a cached floor. */
interface FloorTile {
  canvas: SpriteImage;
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
  chunks: Map<string, SpriteImage>;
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

export function overlaps(a: ScreenBounds, b: ScreenBounds): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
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

/**
 * Paints the static room of a ModularWorldLayout.
 *
 * Only actors move, so the room itself is sorted once and painted once per zoom
 * level, into chunks. A frame copies the chunks and then repaints just the few
 * sprites around each actor, with the actor sorted in between.
 */
export class ModularHubArt {
  private readonly sprites = new Map<MapObjectPlacement, CutSprite>();
  private readonly mips = new Map<string, SpriteImage[]>();
  /** The one that was used last comes last. */
  private readonly floorTiles = new Map<string, FloorTile>();
  private screen?: PixelContext;
  private frame = 0;
  /** The same objects on every frame, back to front. */
  readonly decals: MapDrawable[];
  readonly items: MapDrawable[];
  private shown?: ChunkSet;
  /** The chunks of a new zoom level, until there are enough of them to fill the view. */
  private pending?: ChunkSet;
  /** Undefined until it is painted, null where offscreen canvases are not available. */
  private overview?: { canvas: SpriteImage; scale: number } | null;

  constructor(
    readonly layout: ModularWorldLayout,
    private readonly image: (url: string) => SpriteImage | undefined,
    private readonly canvasFactory: typeof createCanvas = createCanvas,
  ) {
    const decals: MapDrawable[] = [];
    const items: MapDrawable[] = [];
    for (const placement of layout.objects) {
      const { id, parentId, aabb, screenBounds } = placement;
      const item: MapDrawable = { kind: 'map_object', id, parentId, aabb, screenBounds, placement };
      (placement.layer === 'floor_decal' ? decals : items).push(item);
    }
    for (const slab of layout.slabs) {
      const { id, aabb, screenBounds } = slab;
      items.push({ kind: 'map_object', id, aabb, screenBounds, slab });
    }
    const ranked = (list: MapDrawable[]) => sortRenderables(list).map((item, rank) => ({ ...item, rank }));
    this.decals = ranked(decals);
    this.items = ranked(items);
  }

  /** Paints the picture of the whole room. Call it once every image is there. */
  prepare() {
    if (this.overview === undefined) this.overview = this.paintOverview();
  }

  /**
   * Copies the finished room onto an untransformed canvas. While the zoom is still
   * moving, the last chunks are stretched. Returns false if nothing can be cached here
   * and the room has to be painted sprite by sprite.
   */
  drawStill(ctx: PixelContext, view: DeviceView, settled: boolean): boolean {
    this.screen = ctx;
    this.frame++;
    this.prepare();
    if (!this.overview) return false;
    this.updateChunks(view, settled);
    const { bounds } = this.layout;
    const shown = this.shown;
    const cells = shown ? this.cells(view, shown.scale) : [];
    if (!shown || cells.some(({ key }) => !shown.chunks.has(key))) {
      const { canvas, scale } = this.overview;
      const ratio = view.scale / scale;
      ctx.imageSmoothingEnabled = true;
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

  private updateChunks(view: DeviceView, settled: boolean) {
    if (!settled) {
      this.pending = undefined;
      return;
    }
    if (this.shown?.scale !== view.scale && this.pending?.scale !== view.scale) {
      this.pending = { scale: view.scale, chunks: new Map() };
    }
    const target = this.shown?.scale === view.scale ? this.shown : this.pending!;
    const missing = this.cells(view, view.scale).filter(({ key }) => !target.chunks.has(key));
    const ready = missing.length <= CHUNKS_PER_FRAME;
    for (const cell of missing.slice(0, CHUNKS_PER_FRAME)) this.paintChunk(target, cell);
    if (!ready) return;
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
    const { bounds } = this.layout;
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
  private paintStill(left: number, top: number, width: number, height: number, scale: number): SpriteImage | null {
    const canvas = this.canvasFactory(width, height);
    const ctx = getPixelContext(canvas);
    if (!canvas || !ctx || typeof ctx.clip !== 'function') return null;
    ctx.fillStyle = this.layout.backdropColor;
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = false;
    const origin = { scale, originX: -Math.round(left), originY: -Math.round(top) };
    ctx.setTransform(scale, 0, 0, scale, origin.originX, origin.originY);
    const area = {
      left: left / scale, right: (left + width) / scale, top: top / scale, bottom: (top + height) / scale,
    };
    this.drawBase(ctx, origin, [area]);
    for (const item of [...this.decals, ...this.items]) {
      if (overlaps(item.screenBounds, area)) this.draw(ctx, item, origin, [area]);
    }
    return canvas;
  }

  /** The terrace, the ground floor and the lounge, with every shadow on them, at least inside `areas`. */
  drawBase(ctx: PixelContext, origin: DeviceOrigin, areas?: readonly ScreenBounds[]) {
    this.drawFloor(ctx, 'base', this.layout.bounds, target => this.paintBase(target), origin, areas);
  }

  /**
   * Expects the canvas to be transformed as `origin` says. Sprites are placed on whole
   * device pixels, because where a texel lies exactly between two pixels the smallest
   * rounding error would decide which one gets it, and a sprite has to look the same
   * in a finished chunk and next to an actor. Floors are drawn only inside `areas`.
   */
  draw(ctx: PixelContext, item: MapDrawable, origin: DeviceOrigin, areas?: readonly ScreenBounds[]) {
    if (item.slab) {
      const { slab } = item;
      this.drawFloor(ctx, slab.id, slab.screenBounds, target => this.paintSlab(target, slab), origin, areas);
      return;
    }
    const { placement } = item;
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
    this.sprites.clear();
    this.mips.clear();
    this.floorTiles.clear();
    this.screen = undefined;
    this.shown = this.pending = this.overview = undefined;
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
    ctx: PixelContext, key: string, bounds: ScreenBounds, paint: (ctx: PixelContext) => void,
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
        const tile = this.floorTile(`${key}|${x},${y}`, w, h, (target) => {
          target.setTransform(
            FLOOR_CACHE_SCALE, 0, 0, FLOOR_CACHE_SCALE, -left * FLOOR_CACHE_SCALE - x, -top * FLOOR_CACHE_SCALE - y);
          paint(target);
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
    key: string, width: number, height: number, paint: (ctx: PixelContext) => void,
  ): FloorTile | null {
    let tile = this.floorTiles.get(key);
    if (tile) this.floorTiles.delete(key);
    else {
      const canvas = this.canvasFactory(width, height);
      const ctx = getPixelContext(canvas);
      if (!canvas || !ctx || typeof ctx.clip !== 'function') return null;
      paint(ctx);
      this.dropFloorTiles();
      tile = { canvas, shownAt: -Infinity };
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

  private paintBase(ctx: PixelContext) {
    const base = this.layout.levels.filter(level => level.floorRenderLayer === 'base');
    for (const level of base) this.paintLevel(ctx, level);
    for (const deck of this.layout.levels) {
      if (deck.floorRenderLayer !== 'mezzanine' || !deck.shadeBelow) continue;
      ctx.save();
      ctx.globalAlpha = deck.shadeBelow;
      ctx.fillStyle = SHADOW_COLOR;
      for (const region of deck.tileRegions) {
        quad(ctx, region.x, region.y, region.width, region.depth, 0);
        ctx.fill();
      }
      ctx.restore();
    }
    for (const level of base) this.paintShadows(ctx, level);
  }

  private paintSlab(ctx: PixelContext, slab: ModularFloorSlab) {
    const level = this.layout.levels.find(l => l.id === slab.levelId);
    if (!level || typeof ctx.clip !== 'function') return;
    ctx.save();
    quad(ctx, slab.x, slab.y, slab.width, slab.depth, level.elevationSteps);
    ctx.clip();
    this.paintLevel(ctx, level);
    this.paintShadows(ctx, level);
    ctx.restore();
  }

  private paintLevel(ctx: PixelContext, level: ModularLevelDef) {
    const z = level.elevationSteps;
    for (const face of level.platformFaces) {
      const end = face.axis === 'x'
        ? { x: face.tileX + face.length, y: face.tileY } : { x: face.tileX, y: face.tileY + face.length };
      const a = worldToScreen({ x: face.tileX, y: face.tileY, z }, logical);
      const b = worldToScreen({ ...end, z }, logical);
      const drop = face.drop * ELEVATION_STEP_PX;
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
      ctx.save();
      // A hair wider than the region, or the edge pixels of two regions would both be see-through.
      quad(ctx, x - 0.01, y - 0.01, width + 0.02, depth + 0.02, z);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const w = span * TILE_WIDTH + TILE_OVERLAP * 2;
      const h = w * image.height / image.width;
      // The pattern starts at tile (0, 0) and not at the region, so it runs on from one region to the next.
      for (let ty = Math.floor(y / span) * span; ty < y + depth; ty += span) {
        for (let tx = Math.floor(x / span) * span; tx < x + width; tx += span) {
          const center = worldToScreen({ x: tx + span / 2, y: ty + span / 2, z }, logical);
          ctx.drawImage(image, center.x - w / 2, center.y - h / 2, w, h);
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

  private paintShadows(ctx: PixelContext, level: ModularLevelDef) {
    ctx.save();
    ctx.globalAlpha = CONTACT_SHADOW_ALPHA;
    ctx.fillStyle = ctx.strokeStyle = SHADOW_COLOR;
    ctx.lineWidth = TILE_HEIGHT / 5;
    ctx.lineJoin = 'round';
    for (const { shadow, levelId, aabb } of this.layout.objects) {
      if (shadow === 'none' || levelId !== level.id) continue;
      const width = aabb.xMax - aabb.xMin;
      const depth = aabb.yMax - aabb.yMin;
      if (shadow === 'box') quad(ctx, aabb.xMin, aabb.yMin, width, depth, aabb.zMin);
      else {
        const p = worldToScreen({ x: aabb.xMin + width / 2, y: aabb.yMin + depth / 2, z: aabb.zMin }, logical);
        const radius = (width + depth) * TILE_WIDTH / 4 * Math.SQRT1_2;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, radius, radius / 2, 0, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}
