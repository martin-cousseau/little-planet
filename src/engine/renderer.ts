import { sortRenderables } from './depthSort';
import {
  clampZoom, ELEVATION_STEP_PX, fitZoom, footprintToAABB, MIN_ZOOM, pickTileAtScreen,
  projectAABBToScreenBounds, screenToWorld, TILE_HEIGHT, TILE_WIDTH, worldToScreen,
  type CameraState, type ScreenPoint, type WorldPoint,
} from './isoMath';
import {
  AVATAR_SCALE, CELL_SIZE, createCanvas, drawProceduralPet,
  drawProceduralStudio64, isValidNb3Sheet, loadImage, NB3_CELL_HEIGHT,
  NB3_CELL_WIDTH, NB3_FEMALE_SHEET_URL, NB3_FOOT_X, NB3_FOOT_Y,
  NB3_MALE_SHEET_URL, NB3_RENDER_SCALE, nb3SheetCell, nb3SheetUrl,
  PaperDollCache, sheetCell, SPRITE_FOOT, SPRITE_HEIGHT, SPRITE_WIDTH,
  type ImageLoader, type PixelContext, type SpriteImage,
} from './paperDoll';
import { advanceWalkCycle, sampleLivingMotion, type WalkCycle } from './pathfinding';
import { block, logical } from './pixelBlock';
import type {
  FurniturePlacement, PetEntity, PlatePlacement, PlayerEntity, RenderableItem, ScreenBounds, SpeechAnchor,
  WorldSceneState,
} from './types';

/** Behind everything until the plate has loaded and shows the color of its own backdrop. */
const FALLBACK_BACKDROP = '#201815';
/** Share of the viewport that the opening view may fill. The rest is margin for the HUD. */
const OPENING_FILL = 0.92;
/** The chat bar covers the bottom edge, so the room sits a little above the middle. */
const ROOM_MIDDLE_Y = 0.495;
/** How fast the camera closes in on its target, per second. */
const ZOOM_RATE = 14;
const FOLLOW_RATE = 9;
/** One notch of a mouse wheel is about 100 pixels. */
const WHEEL_ZOOM_PER_PX = 0.0015;
/** In sprite pixels, a little wider than the shoes. */
const SHADOW_RADIUS = 15;
/** Logical foot-row bias (in 1280×720 depth-map rows) so feet don't z-fight floor curbs. */
export const DEPTH_FOOT_BIAS = 3;
/** Opacity of the see-through silhouette of the local player behind a wall/prop. */
const OCCLUDED_SILHOUETTE_ALPHA = 0.35;
/** Offscreen scratch dimensions (in 1:1 sprite pixels) for depth-split actor compositing. */
const SCRATCH_SIZE = 72;
const SCRATCH_FOOT_X = 36;
const SCRATCH_FOOT_Y = 68;

export interface DecodedDepthMap {
  source: SpriteImage;
  width: number;
  height: number;
  /** 16-bit logical foot row per pixel: (R << 8) | B. 0 means non-occluding floor/background. */
  depth: Uint16Array;
  /** 1 where overhead beams, pendants or high foliage sit in front of ground actors. */
  overhead: Uint8Array;
}

/** True when a scene pixel from 05_depth16.png sits in front of an actor whose feet are at avatarFootRow. */
export function isDepthOccluded(
  depthValue: number,
  isOverhead: boolean,
  avatarFootRow: number,
  actorZ: number,
): boolean {
  if (depthValue <= 0) return false;
  if (isOverhead && actorZ < 3.5) return true;
  return depthValue > avatarFootRow + DEPTH_FOOT_BIAS;
}

function decodeDepthMap(
  source: SpriteImage,
  canvasFactory: typeof createCanvas,
): DecodedDepthMap | null {
  const width = source.width;
  const height = source.height;
  if (!width || !height) return null;
  const canvas = canvasFactory(width, height);
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx || typeof ctx.getImageData !== 'function') return null;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const count = width * height;
  const depth = new Uint16Array(count);
  const overhead = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    if (rgba[o + 3]! === 0) continue;
    depth[i] = (rgba[o]! << 8) | rgba[o + 2]!;
    overhead[i] = rgba[o + 1]! >= 128 ? 1 : 0;
  }
  return { source, width, height, depth, overhead };
}

interface RendererOptions {
  /** A shared wrapper can receive gestures from both the canvas and stick overlay. */
  gestureTarget?: HTMLElement;
  imageLoader?: ImageLoader;
  canvasFactory?: typeof createCanvas;
  onSpeechAnchors?: (anchors: SpeechAnchor[]) => void;
}

type Drawable = RenderableItem & (
  | { kind: 'furniture'; entity: FurniturePlacement; sprite?: SpriteImage | null }
  | { kind: 'player'; entity: PlayerEntity }
  | { kind: 'pet'; entity: PetEntity }
);

function furnitureItem(entity: FurniturePlacement, sprite?: SpriteImage | null): Drawable {
  const aabb = footprintToAABB(entity.x, entity.y, entity.z, entity, entity.rotation);
  const screenBounds = projectAABBToScreenBounds(aabb, logical);
  if (sprite) {
    const center = (screenBounds.left + screenBounds.right) / 2;
    screenBounds.left = Math.round(center - sprite.width / 2);
    screenBounds.right = screenBounds.left + sprite.width;
    screenBounds.bottom = Math.round(screenBounds.bottom);
    screenBounds.top = screenBounds.bottom - sprite.height;
  }
  return { id: 'furniture/' + entity.id, kind: 'furniture', entity, aabb, sprite, screenBounds };
}

function actorItem(entity: PlayerEntity | PetEntity): Drawable {
  const { x, y, z } = entity.position;
  const p = worldToScreen(entity.position, logical);
  // Same footprint as slideMove. A wider box would overlap furniture the actor
  // is leaning on, which leaves the depth sort without an answer.
  const aabb = footprintToAABB(x - 0.2, y - 0.2, z,
    { width: 0.4, depth: 0.4, height: 'species' in entity ? 1 : 1.8 });
  const left = p.x - SPRITE_FOOT.x * AVATAR_SCALE;
  const top = p.y - SPRITE_FOOT.y * AVATAR_SCALE;
  const screenBounds = {
    left, top, right: left + SPRITE_WIDTH * AVATAR_SCALE, bottom: top + SPRITE_HEIGHT * AVATAR_SCALE,
  };
  return 'species' in entity
    ? { kind: 'pet', id: 'pet/' + entity.id, entity, aabb, screenBounds }
    : { kind: 'player', id: 'player/' + entity.id, entity, aabb, screenBounds };
}

/** Identifies an actor from frame to frame, across players and pets. */
function actorKey(entity: PlayerEntity | PetEntity): string {
  if ('species' in entity) return `pet:${entity.id}`;
  return `player:${entity.isLocal ? 'local' : 'partner'}:${entity.id}`;
}

/** Only the local player shines through whatever hides them. Everyone else is simply out of sight. */
function isSeeThrough(entity: PlayerEntity | PetEntity): boolean {
  return 'isLocal' in entity && entity.isLocal;
}

/** Lowest and highest walking surface, counting the ground. */
function elevations({ floorHeightmap, stairs }: WorldSceneState) {
  const all = [0, ...floorHeightmap.flat().filter(Number.isFinite), ...stairs.flatMap(s => [s.zStart, s.zEnd])];
  return { min: Math.min(...all), max: Math.max(...all) };
}

function drawFloor(ctx: PixelContext, scene: WorldSceneState) {
  const slopes = new Map(scene.stairs.map(s => [s.tileY * scene.gridWidth + s.tileX, s]));
  for (let y = 0; y < scene.gridHeight; y++) {
    for (let x = 0; x < scene.gridWidth; x++) {
      const slope = slopes.get(y * scene.gridWidth + x);
      const color = slope ? '#d6a679' : (x + y) % 2 ? '#f0d7b4' : '#ecd1ad';
      const count = slope ? 8 : 1;
      for (let i = 0; i < count; i++) {
        const z = slope ? slope.zStart + (slope.zEnd - slope.zStart) * (i + 0.5) / count
          : scene.floorHeightmap[y]?.[x] ?? 0;
        if (!Number.isFinite(z)) continue;
        const width = slope?.axis === 'x' ? 1 / count : 1;
        const depth = slope?.axis === 'y' ? 1 / count : 1;
        const left = width === 1 ? x : x + i * width;
        const top = depth === 1 ? y : y + i * depth;
        block(ctx, { xMin: left, xMax: left + width, yMin: top, yMax: top + depth,
          zMin: Math.min(z, 0) - 0.4, zMax: z }, color, true);
      }
    }
  }
}

/** The color of an image's top-left pixel, or null if that is see-through or cannot be read. */
function cornerColor(image: SpriteImage, canvasFactory: typeof createCanvas) {
  const ctx = canvasFactory(1, 1)?.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, 1, 1, 0, 0, 1, 1);
  try {
    const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
    if (alpha !== 255) return null;
    return '#' + [r!, g!, b!].map(value => value.toString(16).padStart(2, '0')).join('');
  } catch {
    // Browsers do not reveal the pixels of an image from another origin.
    return null;
  }
}

/**
 * The painting with everything around the building faded into the backdrop.
 * A painted surround is never quite one color, so its outline would show.
 */
function blendSurround(
  image: SpriteImage, { width, height, building }: PlatePlacement, backdrop: string,
  canvasFactory: typeof createCanvas,
) {
  const canvas = canvasFactory(image.width, image.height);
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return image;
  ctx.drawImage(image, 0, 0);
  ctx.scale(image.width / width, image.height / height);
  for (const [x, y, toX, toY] of [
    [0, 0, building.left, 0], [width, 0, building.right, 0],
    [0, 0, 0, building.top], [0, height, 0, building.bottom],
  ] as const) {
    const fade = ctx.createLinearGradient(x, y, toX, toY);
    fade.addColorStop(0, backdrop);
    fade.addColorStop(1, backdrop + '00');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, width, height);
  }
  return canvas;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Share of the remaining way to go in `dt` seconds. Looks the same at any frame rate. */
function ease(rate: number, dt: number) {
  return 1 - Math.exp(-rate * dt);
}

/** Limits a camera origin so that a room spanning from..to fills the view. A smaller room stays centered. */
function cover(origin: number, from: number, to: number, size: number, centered: number) {
  return to - from < size ? centered : clamp(origin, size - to, -from);
}

/** Wheel travel in pixels. Firefox may count lines, and a trackpad pinch arrives as tiny Ctrl + wheel steps. */
function wheelTravel({ deltaY, deltaMode, ctrlKey }: WheelEvent) {
  const travel = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return ctrlKey ? clamp(travel, -15, 15) * 10 : travel;
}

export class IsoRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly cache: PaperDollCache;
  /** Undefined while an image loads, null once that has failed. */
  private readonly images = new Map<string, SpriteImage | null | undefined>();
  private readonly gestures: HTMLElement;
  private anchors: SpeechAnchor[] = [];
  /** The loaded plate and the version of it that melts into the backdrop. */
  private plate?: { source: SpriteImage; art: SpriteImage };
  private depthMap?: DecodedDepthMap;
  /**
   * Dedicated depth-compositing canvases per actor.
   * Reusing one shared canvas across actors within a single frame breaks on
   * Safari / iOS WebKit, where ctx.drawImage(offscreenCanvas) is queued
   * asynchronously and samples the last actor written before GPU flush.
   */
  private readonly depthScratches = new Map<string, {
    width: number;
    height: number;
    actor: HTMLCanvasElement | OffscreenCanvas;
    actorCtx: PixelContext;
    visible: HTMLCanvasElement | OffscreenCanvas;
    visibleCtx: PixelContext;
    occluded: HTMLCanvasElement | OffscreenCanvas;
    occludedCtx: PixelContext;
  }>();
  /** The stride of every actor in the scene, by actorKey. */
  private walkCycles = new Map<string, WalkCycle>();
  private backdrop = FALLBACK_BACKDROP;
  private shadow?: CanvasGradient;
  private floor?: { scene: WorldSceneState; canvas: SpriteImage; x: number; y: number };
  private width = 0;
  private height = 0;
  private dpr = 1;

  /** The camera as drawn. Its origin lies on whole device pixels, x and y are the exact ones. */
  private readonly view: CameraState = { originX: 0, originY: 0, zoom: 1 };
  private x = 0;
  private y = 0;
  private targetZoom = 1;
  /** The point on screen that the zoom is centered on. */
  private pivot: ScreenPoint = { x: 0, y: 0 };
  private pinch?: { distance: number; zoom: number; middle: ScreenPoint };
  /** Shows the whole room. Held through every resize until the first zoom gesture. */
  private openingZoom = 1;
  private opening = true;
  /** A zoom gesture leaves the camera where it was pointed. Walking makes it follow again. */
  private following = true;

  private lastFrame?: number;
  private raf?: number;
  private destroyed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private scene: WorldSceneState,
    private readonly options: RendererOptions = {},
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas2D is unavailable');
    this.ctx = ctx;
    this.cache = new PaperDollCache({ imageLoader: options.imageLoader, canvasFactory: options.canvasFactory });
    this.loadScene();
    this.resize();
    this.gestures = options.gestureTarget ?? canvas;
    this.gestures.addEventListener('wheel', this.wheel, { passive: false });
    this.gestures.addEventListener('touchstart', this.touch, { passive: false });
    this.gestures.addEventListener('touchmove', this.touch, { passive: false });
    this.gestures.addEventListener('touchend', this.touch);
    this.gestures.addEventListener('touchcancel', this.touch);
  }

  get camera(): Readonly<CameraState> {
    return this.view;
  }

  /** Replace the floorHeightmap/stairs arrays when their contents change. */
  setScene(scene: WorldSceneState) {
    const changedHub = this.scene.hubId !== scene.hubId;
    this.scene = scene;
    if (!changedHub) return;
    this.images.clear();
    this.floor = undefined;
    this.plate = undefined;
    this.depthMap = undefined;
    this.walkCycles.clear();
    this.backdrop = FALLBACK_BACKDROP;
    this.opening = true;
    this.following = true;
    this.loadScene();
    this.resize(this.width, this.height, this.dpr);
  }

  private loadScene() {
    const { cleanPlateUrl, topOverlayUrl, depthMapUrl } = this.scene;
    for (const url of [cleanPlateUrl, depthMapUrl, topOverlayUrl, NB3_MALE_SHEET_URL, NB3_FEMALE_SHEET_URL]) {
      this.image(url);
    }
  }

  private playerNb3Sheet(player: PlayerEntity): SpriteImage | null {
    const sheet = this.image(nb3SheetUrl(player.outfit));
    return isValidNb3Sheet(sheet) ? sheet : null;
  }

  resize(
    width = this.canvas.clientWidth || this.canvas.width / this.dpr,
    height = this.canvas.clientHeight || this.canvas.height / this.dpr,
    dpr = globalThis.devicePixelRatio || 1,
  ) {
    // There is nothing to fit the room into while the canvas is hidden.
    if (!width || !height) return;
    // Whatever is in the middle of the view stays there.
    this.x += (width - this.width) / 2;
    this.y += (height - this.height) / 2;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);

    const zoom = fitZoom(this.room(), width, height) * OPENING_FILL;
    // Art drawn at a whole number of device pixels is at its crispest, if one is close enough.
    const artPixel = (this.scene.plate?.scale ?? 1) * dpr;
    const crisp = Math.floor(zoom * artPixel) / artPixel;
    this.openingZoom = crisp > zoom * 0.87 ? crisp : zoom;
    if (this.opening) this.view.zoom = this.targetZoom = this.openingZoom;
    else this.targetZoom = this.clampZoom(this.targetZoom);
    this.moveCamera(0);
  }

  /** What the camera keeps in view, in world pixels around tile (0, 0). */
  private room(): ScreenBounds {
    const { plate, gridWidth, gridHeight } = this.scene;
    if (!plate) {
      return projectAABBToScreenBounds({
        xMin: 0, xMax: gridWidth, yMin: 0, yMax: gridHeight, zMin: 0, zMax: elevations(this.scene).max + 2,
      }, logical);
    }
    const { building, originX, originY, scale } = plate;
    return {
      left: (building.left - originX) * scale, right: (building.right - originX) * scale,
      top: (building.top - originY) * scale, bottom: (building.bottom - originY) * scale,
    };
  }

  /** On a phone the whole room only fits below MIN_ZOOM. Zooming out must get back to it. */
  private clampZoom(value: number) {
    return clampZoom(value, Math.min(MIN_ZOOM, this.openingZoom));
  }

  /** Eases to a zoom level, centered on a point of the canvas. */
  setZoom(value: number, pivot: ScreenPoint = { x: this.width / 2, y: this.height / 2 }) {
    this.targetZoom = this.clampZoom(value);
    this.pivot = pivot;
    this.opening = false;
    this.following = false;
  }

  private moveCamera(dt: number) {
    const { view, pivot, width, height, dpr } = this;
    const gap = this.targetZoom - view.zoom;
    const zoom = Math.abs(gap) < 0.001 ? this.targetZoom : view.zoom + gap * ease(ZOOM_RATE, dt);
    this.x = pivot.x + (this.x - pivot.x) * zoom / view.zoom;
    this.y = pivot.y + (this.y - pivot.y) * zoom / view.zoom;
    view.zoom = zoom;

    const { left, right, top, bottom } = this.room();
    const centerX = (width - (left + right) * zoom) / 2;
    const centerY = height * ROOM_MIDDLE_Y - (top + bottom) * zoom / 2;
    const local = this.scene.players.find(player => player.isLocal);
    if (local?.action === 'walk') this.following = true;
    if (local && this.following) {
      const p = worldToScreen(local.position, logical);
      const step = ease(FOLLOW_RATE, dt);
      this.x += (cover(width / 2 - p.x * zoom, left * zoom, right * zoom, width, centerX) - this.x) * step;
      this.y += (cover(height / 2 - p.y * zoom, top * zoom, bottom * zoom, height, centerY) - this.y) * step;
    }
    // The room may leave the middle only as far as it has outgrown the opening view.
    // That never moves the point under the cursor on the way in, and recenters the room on the way out.
    const slack = Math.max(0, zoom - this.openingZoom) / 2;
    this.x = clamp(this.x, centerX - (right - left) * slack, centerX + (right - left) * slack);
    this.y = clamp(this.y, centerY - (bottom - top) * slack, centerY + (bottom - top) * slack);
    view.originX = Math.round(this.x * dpr) / dpr;
    view.originY = Math.round(this.y * dpr) / dpr;
  }

  private localPoint(x: number, y: number) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: x - rect.left, y: y - rect.top };
  }

  private wheel = (event: WheelEvent) => {
    event.preventDefault();
    this.setZoom(this.targetZoom - wheelTravel(event) * WHEEL_ZOOM_PER_PX,
      this.localPoint(event.clientX, event.clientY));
  };

  private touch = (event: TouchEvent) => {
    // Adding or lifting a finger starts over from the current view.
    if (event.type !== 'touchmove') this.pinch = undefined;
    const a = event.touches[0];
    const b = event.touches[1];
    if (!a || !b) return;
    if (event.cancelable) event.preventDefault();
    const distance = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    const middle = this.localPoint((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    const pinch = this.pinch ??= { distance, zoom: this.view.zoom, middle };
    // The room stays under the fingers when they move together.
    this.x += middle.x - pinch.middle.x;
    this.y += middle.y - pinch.middle.y;
    pinch.middle = middle;
    this.setZoom(pinch.zoom * distance / pinch.distance, middle);
  };

  screenToWorld(screen: ScreenPoint, z = 0): WorldPoint {
    return screenToWorld(screen, this.view, z);
  }

  pickTile(screen: ScreenPoint) {
    const { gridWidth, gridHeight, floorHeightmap, stairs } = this.scene;
    const base = this.screenToWorld(screen);
    return pickTileAtScreen(screen, this.view, (x, y) => {
      const slope = stairs.find(s => s.tileX === x && s.tileY === y);
      if (!slope) return floorHeightmap[y]?.[x] ?? 0;
      // Intersect the ray (base.x + z, base.y + z) with the stair plane.
      const rise = slope.zEnd - slope.zStart;
      const offset = slope.axis === 'x' ? base.x - x : base.y - y;
      if (rise === 1) {
        // The ramp is parallel to the ray. Only a coincident ray touches it.
        return Math.abs(slope.zStart + offset) < 1e-8 ? slope.zStart + 0.5 : NaN;
      }
      return (slope.zStart + rise * offset) / (1 - rise);
    }, elevations(this.scene).max, gridWidth, gridHeight);
  }

  getSpeechAnchors() {
    return this.anchors;
  }

  private image(url?: string) {
    if (!url) return null;
    if (!this.images.has(url)) {
      this.images.set(url, undefined);
      const settle = (image: SpriteImage | null) => {
        if (this.images.has(url)) this.images.set(url, image);
      };
      (this.options.imageLoader ?? loadImage)(url).then(settle, () => settle(null));
    }
    return this.images.get(url);
  }

  private drawPlate(image: SpriteImage) {
    const { plate } = this.scene;
    if (!plate) return;
    const { width, height, originX, originY, scale } = plate;
    this.ctx.drawImage(image, -originX * scale, -originY * scale, width * scale, height * scale);
  }

  private modularFloor() {
    const { gridWidth, gridHeight, floorHeightmap, stairs } = this.scene;
    const old = this.floor?.scene;
    if (!old || old.floorHeightmap !== floorHeightmap || old.stairs !== stairs ||
        old.gridWidth !== gridWidth || old.gridHeight !== gridHeight) {
      this.floor = undefined;
      const { min, max } = elevations(this.scene);
      const x = -gridHeight * TILE_WIDTH / 2;
      const y = -Math.ceil(max * ELEVATION_STEP_PX);
      const canvas = (this.options.canvasFactory ?? createCanvas)(
        (gridWidth + gridHeight) * TILE_WIDTH / 2,
        (gridWidth + gridHeight) * TILE_HEIGHT / 2 - y + Math.ceil((1 - min) * ELEVATION_STEP_PX));
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        ctx.translate(-x, -y);
        drawFloor(ctx, this.scene);
        this.floor = { scene: this.scene, canvas, x, y };
      }
    }
    if (this.floor) this.ctx.drawImage(this.floor.canvas, this.floor.x, this.floor.y);
    else drawFloor(this.ctx, this.scene);
  }

  /** The nearest world coordinate on a whole device pixel. A sprite that moves in between shimmers. */
  private snap(value: number) {
    const scale = this.view.zoom * this.dpr;
    return Math.round(value * scale) / scale;
  }

  private ensureDepthScratch(key: string, width: number, height: number) {
    const existing = this.depthScratches.get(key);
    if (existing && existing.width === width && existing.height === height) return existing;
    const factory = this.options.canvasFactory ?? createCanvas;
    const actor = factory(width, height);
    const visible = factory(width, height);
    const occluded = factory(width, height);
    const actorCtx = actor?.getContext('2d');
    const visibleCtx = visible?.getContext('2d');
    const occludedCtx = occluded?.getContext('2d');
    if (
      !actor || !visible || !occluded || !actorCtx || !visibleCtx || !occludedCtx ||
      typeof actorCtx.getImageData !== 'function' ||
      typeof visibleCtx.createImageData !== 'function'
    ) {
      return null;
    }
    const created = { width, height, actor, actorCtx, visible, visibleCtx, occluded, occludedCtx };
    this.depthScratches.set(key, created);
    return created;
  }

  private drawShadow(x: number, y: number, strideLiftPx = 0, occluded = false) {
    const { ctx } = this;
    if (!this.shadow) {
      this.shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, SHADOW_RADIUS);
      this.shadow.addColorStop(0, 'rgba(32, 18, 12, 0.38)');
      this.shadow.addColorStop(0.5, 'rgba(32, 18, 12, 0.24)');
      this.shadow.addColorStop(0.82, 'rgba(32, 18, 12, 0.08)');
      this.shadow.addColorStop(1, 'rgba(32, 18, 12, 0)');
    }
    const liftFactor = Math.max(0.86, 1 - strideLiftPx * 0.05);
    ctx.save();
    if (occluded) ctx.globalAlpha = OCCLUDED_SILHOUETTE_ALPHA;
    ctx.translate(x, y);
    ctx.scale(AVATAR_SCALE * liftFactor, (AVATAR_SCALE / 2) * liftFactor);
    ctx.fillStyle = this.shadow;
    ctx.beginPath();
    ctx.arc(0, 0, SHADOW_RADIUS, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawActorSprite(
    targetCtx: PixelContext,
    item: Extract<Drawable, { kind: 'player' | 'pet' }>,
    x: number,
    y: number,
    cellSize: number,
    motion: ReturnType<typeof sampleLivingMotion>,
    nb3Scale = NB3_RENDER_SCALE,
  ) {
    if (item.kind === 'pet') {
      drawProceduralPet(targetCtx, x, y, cellSize, item.entity, motion);
      return;
    }
    const player = item.entity;
    const nb3 = this.playerNb3Sheet(player);
    if (nb3) {
      const cell = nb3SheetCell(player.facing, player.action, motion.walkFrameIndex);
      const prevSmooth = targetCtx.imageSmoothingEnabled;
      targetCtx.imageSmoothingEnabled = false;
      targetCtx.drawImage(
        nb3,
        cell.x,
        cell.y,
        NB3_CELL_WIDTH,
        NB3_CELL_HEIGHT,
        x - NB3_FOOT_X * nb3Scale,
        y - NB3_FOOT_Y * nb3Scale,
        NB3_CELL_WIDTH * nb3Scale,
        NB3_CELL_HEIGHT * nb3Scale,
      );
      targetCtx.imageSmoothingEnabled = prevSmooth;
      return;
    }
    const outfit = this.cache.getSheet(player.outfit);
    if (outfit) {
      const cell = sheetCell(player.facing, player.action, motion.walkFrameIndex);
      targetCtx.drawImage(outfit, cell.x, cell.y, CELL_SIZE, CELL_SIZE, x - cellSize / 2, y - cellSize, cellSize, cellSize);
    } else {
      drawProceduralStudio64(targetCtx, x, y, cellSize, {
        ...motion, walkFrame: motion.walkFrameIndex, outfit: player.outfit, action: player.action, facing: player.facing,
      });
    }
  }

  private drawActorWithDepth(
    item: Extract<Drawable, { kind: 'player' | 'pet' }>,
    x: number,
    y: number,
    footPoint: ScreenPoint,
    motion: ReturnType<typeof sampleLivingMotion>,
  ): boolean {
    const { depthMap } = this;
    const { plate } = this.scene;
    if (!depthMap || !plate) return false;
    const isNb3 = item.kind === 'player' && this.playerNb3Sheet(item.entity) !== null;
    const scratchW = isNb3 ? NB3_CELL_WIDTH : SCRATCH_SIZE;
    const scratchH = isNb3 ? NB3_CELL_HEIGHT : SCRATCH_SIZE;
    const footX = isNb3 ? NB3_FOOT_X : SCRATCH_FOOT_X;
    const footY = isNb3 ? NB3_FOOT_Y : SCRATCH_FOOT_Y;
    const worldScale = isNb3 ? NB3_RENDER_SCALE : AVATAR_SCALE;

    const scratch = this.ensureDepthScratch(actorKey(item.entity), scratchW, scratchH);
    if (!scratch) return false;

    const { actorCtx, visible, visibleCtx, occluded, occludedCtx } = scratch;
    actorCtx.imageSmoothingEnabled = false;
    actorCtx.clearRect(0, 0, scratchW, scratchH);
    this.drawActorSprite(actorCtx, item, footX, footY, CELL_SIZE, motion, 1);

    const src = actorCtx.getImageData(0, 0, scratchW, scratchH).data;
    const seeThrough = isSeeThrough(item.entity);
    const visImg = visibleCtx.createImageData(scratchW, scratchH);
    const occImg = occludedCtx.createImageData(scratchW, scratchH);
    const vis = visImg.data;
    const occ = occImg.data;

    const plateOriginX = plate.originX * plate.scale;
    const plateOriginY = plate.originY * plate.scale;
    const invPlateW = depthMap.width / (plate.width * plate.scale);
    const invPlateH = depthMap.height / (plate.height * plate.scale);
    const avatarFootRow = (footPoint.y + plateOriginY) * invPlateH;
    const actorZ = item.entity.position.z;
    const dw = depthMap.width;
    const dh = depthMap.height;
    const depthBuf = depthMap.depth;
    const overBuf = depthMap.overhead;

    let hasVisible = false;
    let hasOccluded = false;

    for (let sy = 0; sy < scratchH; sy++) {
      const wy = y + (sy - footY) * worldScale;
      const dv = Math.floor((wy + plateOriginY) * invPlateH);
      const rowInBounds = dv >= 0 && dv < dh;
      const rowBase = dv * dw;
      for (let sx = 0; sx < scratchW; sx++) {
        const o = (sy * scratchW + sx) * 4;
        const a = src[o + 3]!;
        if (a === 0) continue;
        let isOcc = false;
        if (rowInBounds) {
          const wx = x + (sx - footX) * worldScale;
          const du = Math.floor((wx + plateOriginX) * invPlateW);
          if (du >= 0 && du < dw) {
            const idx = rowBase + du;
            isOcc = isDepthOccluded(depthBuf[idx]!, overBuf[idx] === 1, avatarFootRow, actorZ);
          }
        }
        if (isOcc) {
          if (!seeThrough) continue;
          hasOccluded = true;
          // Soft translucent silhouette tint so players can find themselves behind walls/trees.
          occ[o] = Math.round(src[o]! * 0.78 + 226 * 0.22);
          occ[o + 1] = Math.round(src[o + 1]! * 0.78 + 236 * 0.22);
          occ[o + 2] = Math.round(src[o + 2]! * 0.78 + 246 * 0.22);
          occ[o + 3] = Math.round(a * OCCLUDED_SILHOUETTE_ALPHA);
        } else {
          hasVisible = true;
          vis[o] = src[o]!;
          vis[o + 1] = src[o + 1]!;
          vis[o + 2] = src[o + 2]!;
          vis[o + 3] = a;
        }
      }
    }

    const drawX = x - footX * worldScale;
    const drawY = y - footY * worldScale;
    const drawW = scratchW * worldScale;
    const drawH = scratchH * worldScale;
    const prevSmooth = this.ctx.imageSmoothingEnabled;
    if (isNb3) this.ctx.imageSmoothingEnabled = false;
    if (hasVisible) {
      visibleCtx.putImageData(visImg, 0, 0);
      this.ctx.drawImage(visible, drawX, drawY, drawW, drawH);
    }
    if (hasOccluded) {
      occludedCtx.putImageData(occImg, 0, 0);
      this.ctx.drawImage(occluded, drawX, drawY, drawW, drawH);
    }
    this.ctx.imageSmoothingEnabled = prevSmooth;
    return true;
  }

  private isFootOccluded(footPoint: ScreenPoint, actorZ: number): boolean {
    const { depthMap } = this;
    const { plate } = this.scene;
    if (!depthMap || !plate) return false;
    const du = Math.floor(((footPoint.x + plate.originX * plate.scale) / (plate.width * plate.scale)) * depthMap.width);
    const dv = Math.floor(((footPoint.y + plate.originY * plate.scale) / (plate.height * plate.scale)) * depthMap.height);
    if (du < 0 || du >= depthMap.width || dv < 0 || dv >= depthMap.height) return false;
    const idx = dv * depthMap.width + du;
    const avatarFootRow = ((footPoint.y + plate.originY * plate.scale) / (plate.height * plate.scale)) * depthMap.height;
    return isDepthOccluded(depthMap.depth[idx]!, depthMap.overhead[idx] === 1, avatarFootRow, actorZ);
  }

  /** Subtle animated floating Zzz above a sleeping/resting player. */
  private drawSleepZzz(x: number, y: number, timeSec: number, phaseOffset: number) {
    const { ctx } = this;
    if (typeof ctx.fillText !== 'function' || typeof ctx.strokeText !== 'function') return;
    const letters = ['z', 'z', 'Z'] as const;
    const sizes = [11, 14, 18] as const;
    const cycleSec = 2.7;
    const baseY = y - CELL_SIZE * AVATAR_SCALE + 6;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (let i = 0; i < letters.length; i++) {
      const t = (((timeSec + phaseOffset + i * (cycleSec / letters.length)) % cycleSec) + cycleSec) % cycleSec / cycleSec;
      const alpha = (t < 0.2 ? t / 0.2 : t > 0.65 ? (1 - t) / 0.35 : 1) * 0.85;
      if (alpha <= 0.02) continue;
      const dx = 10 + i * 7 + Math.sin(t * Math.PI * 2 + i) * 5;
      const dy = -t * 36;
      ctx.globalAlpha = alpha;
      ctx.font = `700 ${sizes[i]}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = '#2E1F33';
      ctx.strokeText(letters[i]!, x + dx, baseY + dy);
      ctx.fillStyle = '#FFF6E5';
      ctx.fillText(letters[i]!, x + dx, baseY + dy);
    }
    ctx.restore();
  }

  private drawItem(item: Drawable, timeSec: number, now: number) {
    const { ctx } = this;
    if (item.kind === 'furniture') {
      if (item.sprite) ctx.drawImage(item.sprite, item.screenBounds!.left, item.screenBounds!.top);
      // Placeholder blocks are for modular rooms only, never on top of a painting.
      else if (this.scene.renderMode === 'modular_grid') block(ctx, item.aabb, item.entity.color ?? '#cc9268');
      return;
    }
    const actor = item.entity;
    const walking = actor.action === 'walk';
    const motion = sampleLivingMotion(timeSec, actor.animPhaseOffset, walking, this.walkCycles.get(actorKey(actor)));
    const p = worldToScreen(actor.position, logical);
    const x = this.snap(p.x);
    const y = this.snap(p.y - motion.strideLiftPx * AVATAR_SCALE);
    const footOccluded = this.isFootOccluded(p, actor.position.z);
    if (!footOccluded || isSeeThrough(actor)) {
      this.drawShadow(x, this.snap(p.y), motion.strideLiftPx, footOccluded);
    }

    if (!this.drawActorWithDepth(item, x, y, p, motion)) {
      this.drawActorSprite(ctx, item, x, y, CELL_SIZE * AVATAR_SCALE, motion);
    }

    if (item.kind === 'pet') return;
    const player = item.entity;
    if (player.action === 'sleep') {
      this.drawSleepZzz(x, y, timeSec, player.animPhaseOffset);
    }
    const { originX, originY, zoom } = this.view;
    this.anchors.push({
      entityId: player.id, displayName: player.displayName, isLocal: player.isLocal,
      // The top of the hair. Standing still or walking, speech does not bob along.
      screenX: originX + p.x * zoom, screenY: originY + (p.y - CELL_SIZE * AVATAR_SCALE) * zoom,
      text: player.speechBubble && player.speechBubble.expiresAt > now ? player.speechBubble.text : undefined,
      emote: player.emote && player.emote.expiresAt > now ? player.emote.icon : undefined,
    });
  }

  renderFrame(nowMs: number) {
    if (this.destroyed) return;
    const dt = Math.max(0, nowMs - (this.lastFrame ?? nowMs)) / 1000;
    this.lastFrame = nowMs;
    this.moveCamera(dt);
    this.advanceWalkCycles(dt);
    const { ctx, scene, view, dpr } = this;
    const source = scene.renderMode === 'shell_hybrid' ? this.image(scene.cleanPlateUrl) : null;
    const canvasFactory = this.options.canvasFactory ?? createCanvas;
    if (source && scene.plate && source !== this.plate?.source) {
      this.backdrop = cornerColor(source, canvasFactory) ?? FALLBACK_BACKDROP;
      this.plate = { source, art: blendSurround(source, scene.plate, this.backdrop, canvasFactory) };
    }
    const depthSource = scene.renderMode === 'shell_hybrid' ? this.image(scene.depthMapUrl) : null;
    if (depthSource && depthSource !== this.depthMap?.source) {
      this.depthMap = decodeDepthMap(depthSource, canvasFactory) ?? undefined;
    }

    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.backdrop;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const scale = view.zoom * dpr;
    ctx.setTransform(scale, 0, 0, scale, view.originX * dpr, view.originY * dpr);
    this.anchors = [];
    // Nobody stands in a room that is not there yet.
    if (source !== undefined) this.drawWorld(nowMs / 1000);

    // Tint only the world. The HUD receives untinted CSS-pixel anchors.
    if (scene.timeOfDayTint) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = scene.timeOfDayTint;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.options.onSpeechAnchors?.(this.anchors);
  }

  /** Rebuilt from the scene on every frame, which also forgets whoever has left. */
  private advanceWalkCycles(dt: number) {
    const { players, pets } = this.scene;
    this.walkCycles = new Map([...players, ...pets].map((actor) => {
      const key = actorKey(actor);
      return [key, advanceWalkCycle(this.walkCycles.get(key), actor.position, actor.action === 'walk', dt)];
    }));
  }

  private drawWorld(timeSec: number) {
    const { scene } = this;
    const painted = scene.renderMode === 'shell_hybrid';
    const now = Date.now();

    // 1. The painted room or cached slabs, followed by ground decals.
    if (!painted) this.modularFloor();
    else if (this.plate) this.drawPlate(this.plate.art);
    const items: Drawable[] = [];
    const foreground: Drawable[] = [];
    for (const prop of scene.furniture) {
      const item = furnitureItem(prop, this.image(prop.spriteUrl));
      if (prop.layer === 'floor_decal') this.drawItem(item, timeSec, now);
      else if (prop.layer === 'overlay') foreground.push(item);
      else items.push(item);
    }

    // 2. World geometry and actors. When the 16-bit depth map is active, it handles all
    // foreground occlusion (including rails/front walls) and the local player's see-through silhouette.
    const overlay = painted && !this.depthMap && this.image(scene.topOverlayUrl);
    for (const player of scene.players) items.push(actorItem(player));
    for (const pet of scene.pets) items.push(actorItem(pet));
    const above: Drawable[] = [];
    for (const item of sortRenderables(items)) {
      if (overlay && item.aabb.zMin >= (scene.topOverlayElevationBand ?? Infinity)) above.push(item);
      else this.drawItem(item, timeSec, now);
    }

    // 3. Occlusion and the part of the world above it.
    if (overlay) this.drawPlate(overlay);
    for (const item of [...above, ...foreground]) this.drawItem(item, timeSec, now);

    if (this.depthScratches.size > scene.players.length + scene.pets.length) {
      const activeKeys = new Set([...scene.players, ...scene.pets].map(actorKey));
      for (const key of this.depthScratches.keys()) {
        if (!activeKeys.has(key)) this.depthScratches.delete(key);
      }
    }
  }

  private tick = (now: number) => {
    this.raf = requestAnimationFrame(this.tick);
    this.renderFrame(now);
  };

  start() {
    if (!this.destroyed && this.raf === undefined) this.raf = requestAnimationFrame(this.tick);
  }

  stop() {
    if (this.raf !== undefined) cancelAnimationFrame(this.raf);
    this.raf = undefined;
    this.lastFrame = undefined;
  }

  destroy() {
    this.stop();
    this.destroyed = true;
    this.gestures.removeEventListener('wheel', this.wheel);
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) {
      this.gestures.removeEventListener(type, this.touch);
    }
    this.images.clear();
    this.cache.clear();
    this.floor = undefined;
    this.depthMap = undefined;
    this.depthScratches.clear();
    this.walkCycles.clear();
    this.anchors = [];
  }
}
