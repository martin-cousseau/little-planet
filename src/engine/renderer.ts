import type { WardrobeCatalog } from '@/data/wardrobeCatalog';
import { findCatalogItem, findVariant, type CatalogItem, type Rotation } from '@/features/build/catalog';
import {
  FURNITURE_NB3_PRELOAD_URLS, FURNITURE_SPRITE_SPECS, furnitureSpriteLayout,
  variantColorAdjust, variantFilter, type FurnitureSpriteLayout, type VariantColorAdjust,
} from '@/features/build/nb3Furniture';
import {
  drawKissBlush, drawKissGlowBehind, drawKissParticles, sampleKissAnimation,
} from '@/features/interactions/kissCanvasFx';
import {
  MOOD_BADGE_EMOJI_SIZE,
  MOOD_BADGE_MIN_TOUCH_PX,
  MOOD_BADGE_RADIUS,
  MOOD_BADGE_TUCK_SCALE,
} from '@/features/mood/moodBadgeMetrics';
import { sortRenderables } from './depthSort';
import { EMOJI_FONT_STACK, EmojiGlyphCache } from './emojiGlyphCache';
import {
  clampZoom, ELEVATION_STEP_PX, fitZoom, footprintToAABB, MIN_ZOOM, pickTileAtScreen,
  projectAABBToScreenBounds, scaleWorldPx, screenToWorld, TILE_HEIGHT, TILE_WIDTH, worldToScreen,
  type CameraState, type ScreenPoint, type WorldPoint,
} from './isoMath';
import { ModularHubArt, overlaps, type DeviceOrigin, type MapDrawable } from './modularHubArt';
import {
  Nb3OutfitSheetCache,
  resolveNb3OutfitLayerUrls,
  type Nb3LayerSheets,
} from './nb3OutfitRecolor';
import { Nb3PetSheetCache } from './nb3PetRecolor';
import {
  AVATAR_SCALE, CELL_SIZE, createCanvas, getPixelContext, drawProceduralPet,
  drawProceduralStudio64, isValidNb3Sheet, loadImage, NB3_CELL_HEIGHT,
  NB3_CELL_WIDTH, NB3_FEMALE_SHEET_URL, NB3_FOOT_X, NB3_FOOT_Y,
  NB3_MALE_SHEET_URL, NB3_RENDER_SCALE, nb3SheetCell, nb3SheetUrl,
  PaperDollCache, sheetCell, SPRITE_FOOT, SPRITE_HEIGHT, SPRITE_WIDTH,
  type ImageLoader, type PixelContext, type SpriteImage,
} from './paperDoll';
import { advanceWalkCycle, sampleLivingMotion, type WalkCycle } from './pathfinding';
import {
  isValidPetNb3Sheet, PET_NB3_CELL_HEIGHT, PET_NB3_CELL_WIDTH, PET_NB3_FOOT_X, PET_NB3_FOOT_Y,
  PET_NB3_PRELOAD_URLS, PET_SHADOW_ELLIPSE_RATIO, PET_SPRITE_MANIFEST, petNb3SheetCell,
  resolvePetSheetUrl,
} from './petSprites';
import { block, logical } from './pixelBlock';
import { stairUnder } from './sunlitHubLevel';
import type {
  FurniturePlacement, PetAnchor, PetEntity, PlatePlacement, PlayerEntity, RenderableItem,
  RenderLayer, ScreenBounds, SpeechAnchor, WorldSceneState,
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
  const ctx = getPixelContext(canvas);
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

/** Ratio between the 128px NB3 pet cell and the legacy 64px procedural cell grid. */
const PET_LEGACY_CELL_RATIO = PET_NB3_CELL_WIDTH / CELL_SIZE;
/** Minimum touch target size (in CSS pixels) for tapping pets on mobile. */
const PET_MIN_TOUCH_TARGET_PX = 44;
/** Duration (seconds) of the canvas-native pat heart burst animation. */
const PET_HEART_BURST_DURATION_SEC = 1.3;
/** Fade duration (ms) for a dying pet body during portal_descent. */
const PET_PORTAL_FADE_MS = 750;
/** Fraction of visible opaque pixels below which a pet is treated as fully occluded by architecture. */
const PET_OCCLUDED_VISIBILITY_THRESHOLD = 0.15;
/** Floating ephemeral mood badge animation parameters (world-pixel geometry in moodBadgeMetrics). */
const MOOD_BADGE_BOB_AMP = 2.6;
const MOOD_BADGE_BOB_SPEED = 2.1;
const MOOD_BADGE_POP_MS = 260;
const MOOD_BADGE_TUCK_MS = 180;

interface MoodBadgeTransitionState {
  emoji: string;
  changedAtMs: number;
  tuckProgress: number;
  tuckUpdatedAtMs: number;
}

interface ActorHitBox {
  kind: 'player' | 'pet';
  id: string;
  /** Tight rendered sprite bounds in canvas-local CSS pixels. */
  tight: ScreenBounds;
  /** Padded touch target (>= 44x44 CSS px) centered on the pet body. */
  padded: ScreenBounds;
  /** True if > 85% of the pet's sprite pixels were occluded by the 16-bit depth map. */
  fullyOccluded: boolean;
  /** Dying pets are non-interactive. */
  interactive: boolean;
}

interface PetDeathVisual {
  rotateRad: number;
  sinkPx: number;
  flashAmount: number;
  darkenFactor: number;
  satFactor: number;
  alpha: number;
}

function getPetDeathVisual(pet: PetEntity): PetDeathVisual | null {
  const stage = pet.deathStage;
  if (!stage || stage === 'alive') return null;
  if (stage === 'gone') {
    return { rotateRad: Math.PI / 2, sinkPx: 14, flashAmount: 0, darkenFactor: 0.4, satFactor: 0.2, alpha: 0 };
  }
  const elapsed = Math.max(0, pet.deathElapsedMs ?? 0);
  if (stage === 'lightning') {
    if (elapsed < 280) {
      const t = elapsed / 280;
      return {
        rotateRad: ((-10 * Math.PI) / 180) * t,
        sinkPx: 0,
        flashAmount: 1 - t * 0.4,
        darkenFactor: 1,
        satFactor: 0.15,
        alpha: 1,
      };
    }
    if (elapsed < 950) {
      const t = (elapsed - 280) / (950 - 280);
      return {
        rotateRad: ((-10 + 100 * t) * Math.PI) / 180,
        sinkPx: 4 * t,
        flashAmount: 0,
        darkenFactor: 1 - 0.55 * t,
        satFactor: 0.15 + 0.2 * t,
        alpha: 1,
      };
    }
    return { rotateRad: Math.PI / 2, sinkPx: 4, flashAmount: 0, darkenFactor: 0.45, satFactor: 0.35, alpha: 1 };
  }
  if (stage === 'reaper') {
    return { rotateRad: Math.PI / 2, sinkPx: 4, flashAmount: 0, darkenFactor: 0.45, satFactor: 0.35, alpha: 1 };
  }
  if (stage === 'portal_descent') {
    const t = clamp(elapsed / PET_PORTAL_FADE_MS, 0, 1);
    return {
      rotateRad: Math.PI / 2,
      sinkPx: 4 + 10 * t,
      flashAmount: 0,
      darkenFactor: 0.4,
      satFactor: 0.2,
      alpha: 1 - t,
    };
  }
  return null;
}

function pointInBounds(bounds: ScreenBounds, point: ScreenPoint): boolean {
  return point.x >= bounds.left && point.x <= bounds.right && point.y >= bounds.top && point.y <= bounds.bottom;
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

interface RendererOptions {
  /** A shared wrapper can receive gestures from both the canvas and stick overlay. */
  gestureTarget?: HTMLElement;
  imageLoader?: ImageLoader;
  canvasFactory?: typeof createCanvas;
  wardrobeCatalog?: WardrobeCatalog;
  onSpeechAnchors?: (anchors: SpeechAnchor[]) => void;
  onPetAnchors?: (anchors: PetAnchor[]) => void;
  /** Called once if a sprite of the modular room cannot be loaded. The painted plate stays. */
  onModularFailed?: () => void;
}

interface DepthScratch {
  width: number;
  height: number;
  actor: HTMLCanvasElement | OffscreenCanvas;
  actorCtx: PixelContext;
  visible: HTMLCanvasElement | OffscreenCanvas;
  visibleCtx: PixelContext;
  occluded: HTMLCanvasElement | OffscreenCanvas | null;
  occludedCtx: PixelContext | null;
  cacheKey?: string;
  cacheSprite?: SpriteImage;
  cacheDepthMap?: DecodedDepthMap;
  hasVisible?: boolean;
}

type FurnitureDrawable = RenderableItem & {
  kind: 'furniture';
  entity: FurniturePlacement;
  layer: RenderLayer;
  catalogItem?: CatalogItem;
  layout?: FurnitureSpriteLayout;
  sprite?: SpriteImage | null;
  cssFilter?: string;
};

/** World pixels around an actor or a kiss in which their shadows and effects stay. */
const REPAINT_MARGIN = 20;
const KISS_REPAINT_RADIUS = 80;

type Drawable =
  | FurnitureDrawable
  | MapDrawable
  | (RenderableItem & { kind: 'player'; entity: PlayerEntity })
  | (RenderableItem & { kind: 'pet'; entity: PetEntity });

type ActorDrawable = Extract<Drawable, { kind: 'player' | 'pet' }>;

function degreesToRotation(rotation: 0 | 90 | 180 | 270): Rotation {
  return (((Math.round(rotation / 90) % 4) + 4) % 4) as Rotation;
}

function furnitureItem(
  entity: FurniturePlacement,
  sprite?: SpriteImage | null,
  catalogItem?: CatalogItem,
  layout?: FurnitureSpriteLayout,
  cssFilter?: string,
): FurnitureDrawable {
  const aabb = footprintToAABB(entity.x, entity.y, entity.z, entity, entity.rotation);
  const layer: RenderLayer = entity.layer ?? (catalogItem?.layer === 'floor' ? 'floor_decal' : 'world');
  let screenBounds: ScreenBounds;
  if (layout) {
    const origin = worldToScreen({ x: entity.x, y: entity.y, z: entity.z }, logical);
    screenBounds = {
      left: origin.x + layout.left,
      top: origin.y + layout.top,
      right: origin.x + layout.left + layout.width,
      bottom: origin.y + layout.top + layout.height,
    };
  } else {
    screenBounds = projectAABBToScreenBounds(aabb, logical);
    if (sprite) {
      const center = (screenBounds.left + screenBounds.right) / 2;
      screenBounds.left = Math.round(center - sprite.width / 2);
      screenBounds.right = screenBounds.left + sprite.width;
      screenBounds.bottom = Math.round(screenBounds.bottom);
      screenBounds.top = screenBounds.bottom - sprite.height;
    }
  }
  return {
    id: 'furniture/' + entity.id,
    kind: 'furniture',
    entity,
    layer,
    catalogItem,
    layout,
    aabb,
    sprite,
    cssFilter,
    screenBounds,
  };
}

function actorItem(entity: PlayerEntity | PetEntity): ActorDrawable {
  const { x, y, z } = entity.position;
  const p = worldToScreen(entity.position, logical);
  if ('species' in entity) {
    const spec = PET_SPRITE_MANIFEST[entity.species];
    const groundZ = entity.groundZ ?? z;
    const arcOffsetZ = Math.max(0, entity.arcOffsetZ ?? 0);
    // Slightly tighter footprint than players so greeting pets never deadlock sortRenderables.
    const aabb = footprintToAABB(x - 0.18, y - 0.18, groundZ, {
      width: 0.36,
      depth: 0.36,
      height: (entity.isPerched ? 0.8 : 0.75) + arcOffsetZ,
    });
    const left = p.x - PET_NB3_FOOT_X * spec.renderScale;
    const top = p.y - PET_NB3_FOOT_Y * spec.renderScale;
    const screenBounds = {
      left,
      top,
      right: left + PET_NB3_CELL_WIDTH * spec.renderScale,
      bottom: top + PET_NB3_CELL_HEIGHT * spec.renderScale,
    };
    return { kind: 'pet', id: 'pet/' + entity.id, entity, aabb, screenBounds };
  }
  // Same footprint as slideMove. A wider box would overlap furniture the actor
  // is leaning on, which leaves the depth sort without an answer.
  const aabb = footprintToAABB(x - 0.2, y - 0.2, z, { width: 0.4, depth: 0.4, height: 1.8 });
  const left = p.x - SPRITE_FOOT.x * AVATAR_SCALE;
  const top = p.y - SPRITE_FOOT.y * AVATAR_SCALE;
  const screenBounds = {
    left, top, right: left + SPRITE_WIDTH * AVATAR_SCALE, bottom: top + SPRITE_HEIGHT * AVATAR_SCALE,
  };
  return { kind: 'player', id: 'player/' + entity.id, entity, aabb, screenBounds };
}

/** Identifies an actor from frame to frame, across players and pets. */
function actorKey(entity: PlayerEntity | PetEntity): string {
  if ('species' in entity) return `pet:${entity.id}`;
  return `player:${entity.isLocal ? 'local' : 'partner'}:${entity.id}`;
}

/** Only the local player shines through whatever hides them. Pets, remote partners, and furniture NEVER do. */
function isSeeThrough(item: Drawable): boolean {
  return item.kind === 'player' && item.entity.isLocal === true;
}

/**
 * Reproduces CSS `hue-rotate() saturate() brightness()` per-pixel on RGBA ImageData
 * (iOS Safari WebKit-safe; preserves the alpha channel verbatim).
 */
function applyVariantColorAdjust(data: Uint8ClampedArray, adj: VariantColorAdjust) {
  const rad = (adj.hueRotateDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const h00 = 0.213 + 0.787 * cos - 0.213 * sin;
  const h01 = 0.715 - 0.715 * cos - 0.715 * sin;
  const h02 = 0.072 - 0.072 * cos + 0.928 * sin;
  const h10 = 0.213 - 0.213 * cos + 0.143 * sin;
  const h11 = 0.715 + 0.285 * cos + 0.14 * sin;
  const h12 = 0.072 - 0.072 * cos - 0.283 * sin;
  const h20 = 0.213 - 0.213 * cos - 0.787 * sin;
  const h21 = 0.715 - 0.715 * cos + 0.715 * sin;
  const h22 = 0.072 + 0.928 * cos + 0.072 * sin;

  const s = adj.saturate;
  const s00 = 0.213 + 0.787 * s;
  const s01 = 0.715 - 0.715 * s;
  const s02 = 0.072 - 0.072 * s;
  const s10 = 0.213 - 0.213 * s;
  const s11 = 0.715 + 0.285 * s;
  const s12 = 0.072 - 0.072 * s;
  const s20 = 0.213 - 0.213 * s;
  const s21 = 0.715 - 0.715 * s;
  const s22 = 0.072 + 0.928 * s;

  const b = adj.brightness;
  const doHue = adj.hueRotateDeg !== 0;
  const doSat = s !== 1;
  const doBright = b !== 1;

  for (let o = 0; o < data.length; o += 4) {
    if (data[o + 3]! === 0) continue;
    let r = data[o]!;
    let g = data[o + 1]!;
    let bl = data[o + 2]!;
    if (doHue) {
      const nr = clamp(h00 * r + h01 * g + h02 * bl, 0, 255);
      const ng = clamp(h10 * r + h11 * g + h12 * bl, 0, 255);
      const nb = clamp(h20 * r + h21 * g + h22 * bl, 0, 255);
      r = nr;
      g = ng;
      bl = nb;
    }
    if (doSat) {
      const nr = clamp(s00 * r + s01 * g + s02 * bl, 0, 255);
      const ng = clamp(s10 * r + s11 * g + s12 * bl, 0, 255);
      const nb = clamp(s20 * r + s21 * g + s22 * bl, 0, 255);
      r = nr;
      g = ng;
      bl = nb;
    }
    if (doBright) {
      r = clamp(r * b, 0, 255);
      g = clamp(g * b, 0, 255);
      bl = clamp(bl * b, 0, 255);
    }
    data[o] = Math.round(r);
    data[o + 1] = Math.round(g);
    data[o + 2] = Math.round(bl);
  }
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
  const ctx = getPixelContext(canvasFactory(1, 1));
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
  const ctx = getPixelContext(canvas);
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
  private readonly nb3Cache: Nb3OutfitSheetCache;
  private readonly petNb3Cache: Nb3PetSheetCache;
  private readonly emojiCache: EmojiGlyphCache;
  private readonly moodTransitions = new Map<string, MoodBadgeTransitionState>();
  /** Undefined while an image loads, null once that has failed. */
  private readonly images = new Map<string, SpriteImage | null | undefined>();
  private readonly gestures: HTMLElement;
  private anchors: SpeechAnchor[] = [];
  private petAnchors: PetAnchor[] = [];
  private hitBoxes: ActorHitBox[] = [];
  private ownMoodBadgeBounds: ScreenBounds | null = null;
  /** The loaded plate and the version of it that melts into the backdrop. */
  private plate?: { source: SpriteImage; art: SpriteImage };
  private paintedDepthMap?: DecodedDepthMap;
  /** Set as long as the scene asks for a modular room, drawn as soon as all of it is loaded. */
  private modular?: ModularHubArt;
  private modularShown = false;
  /** What covers the local player, and the local player cut to it. */
  private silhouette?: {
    cover: HTMLCanvasElement | OffscreenCanvas;
    coverCtx: PixelContext;
    body: HTMLCanvasElement | OffscreenCanvas;
    bodyCtx: PixelContext;
  };
  /**
   * Dedicated depth-compositing canvases per actor and placed furniture item.
   * Reusing one shared canvas across items within a single frame breaks on
   * Safari / iOS WebKit, where ctx.drawImage(offscreenCanvas) is queued
   * asynchronously and samples the last item written before GPU flush.
   * `occluded` is only allocated for the local player; pets, remote partners,
   * and furniture NEVER get a see-through silhouette canvas.
   */
  private readonly depthScratches = new Map<string, DepthScratch>();
  /** Cached variant-tinted furniture bitmaps keyed by `${catalogId}:${variantId}`. */
  private readonly furnitureTints = new Map<string, { source: SpriteImage; tinted: SpriteImage }>();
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
    this.nb3Cache = new Nb3OutfitSheetCache({ canvasFactory: options.canvasFactory });
    this.petNb3Cache = new Nb3PetSheetCache({ canvasFactory: options.canvasFactory });
    this.emojiCache = new EmojiGlyphCache({ canvasFactory: options.canvasFactory });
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
    if (!changedHub) {
      if (this.modular?.layout !== this.modularLayout()) this.loadModular();
      return;
    }
    this.images.clear();
    this.furnitureTints.clear();
    this.nb3Cache.clear();
    this.petNb3Cache.clear();
    this.floor = undefined;
    this.plate = undefined;
    this.paintedDepthMap = undefined;
    this.walkCycles.clear();
    this.moodTransitions.clear();
    this.ownMoodBadgeBounds = null;
    this.backdrop = FALLBACK_BACKDROP;
    this.opening = true;
    this.following = true;
    this.loadScene();
    this.resize(this.width, this.height, this.dpr);
  }

  private loadScene() {
    const { cleanPlateUrl, topOverlayUrl, depthMapUrl } = this.scene;
    for (const url of [
      cleanPlateUrl,
      depthMapUrl,
      topOverlayUrl,
      NB3_MALE_SHEET_URL,
      NB3_FEMALE_SHEET_URL,
      ...PET_NB3_PRELOAD_URLS,
      ...FURNITURE_NB3_PRELOAD_URLS,
    ]) {
      this.image(url);
    }
    this.loadModular();
  }

  private modularLayout() {
    return this.scene.modularEnabled ? this.scene.modularLayout : undefined;
  }

  private loadModular() {
    const layout = this.modularLayout();
    this.modular?.clear();
    this.modular = layout && new ModularHubArt(layout, url => this.image(url), this.options.canvasFactory);
    this.modularShown = false;
    // Starts the downloads.
    void this.modular?.status;
  }

  /** Swaps the painting for the modular room, in one frame, once nothing of it is missing. */
  private updateModular() {
    if (!this.modular || this.modularShown) return;
    const { status } = this.modular;
    if (status === 'failed') {
      this.modular = undefined;
      this.options.onModularFailed?.();
    } else if (status === 'ready') {
      this.modularShown = true;
      this.resize(this.width, this.height, this.dpr);
    }
  }

  /** Only the painting hides actors by pixel depth. In the modular room the sort takes care of it. */
  private get depthMap(): DecodedDepthMap | undefined {
    return this.modularShown ? undefined : this.paintedDepthMap;
  }

  private resolveFurnitureSprite(
    catalogItem: CatalogItem,
    variant: string | null | undefined,
    rawSprite: SpriteImage | null | undefined,
  ): { sprite: SpriteImage | null | undefined; cssFilter?: string } {
    if (!rawSprite) return { sprite: rawSprite };
    const adj = variantColorAdjust(catalogItem, variant);
    if (!adj) return { sprite: rawSprite };

    const variantId = findVariant(catalogItem, variant).id;
    const key = `${catalogItem.id}:${variantId}`;
    const cached = this.furnitureTints.get(key);
    if (cached && cached.source === rawSprite) {
      return { sprite: cached.tinted };
    }

    const w = rawSprite.width;
    const h = rawSprite.height;
    const factory = this.options.canvasFactory ?? createCanvas;
    const canvas = w > 0 && h > 0 ? factory(w, h) : null;
    const tCtx = getPixelContext(canvas);
    if (
      canvas &&
      tCtx &&
      typeof tCtx.getImageData === 'function' &&
      typeof tCtx.putImageData === 'function'
    ) {
      try {
        tCtx.save();
        tCtx.globalAlpha = 1;
        tCtx.globalCompositeOperation = 'source-over';
        tCtx.clearRect(0, 0, w, h);
        tCtx.drawImage(rawSprite, 0, 0, w, h);
        tCtx.restore();
        const imgData = tCtx.getImageData(0, 0, w, h);
        applyVariantColorAdjust(imgData.data, adj);
        tCtx.putImageData(imgData, 0, 0);
        this.furnitureTints.set(key, { source: rawSprite, tinted: canvas });
        return { sprite: canvas };
      } catch {
        // Cross-origin or headless canvas readback blocked; fall back to ctx.filter.
      }
    }

    return { sprite: rawSprite, cssFilter: variantFilter(catalogItem, variant) };
  }

  private furnitureDrawable(prop: FurniturePlacement): FurnitureDrawable {
    const catalogItem = findCatalogItem(prop.catalogId);
    const spec = catalogItem ? FURNITURE_SPRITE_SPECS[catalogItem.id] : FURNITURE_SPRITE_SPECS[prop.catalogId];
    const spriteUrl = prop.spriteUrl ?? spec?.src;
    const rawSprite = this.image(spriteUrl);
    if (catalogItem && spec) {
      const layout = furnitureSpriteLayout(catalogItem, degreesToRotation(prop.rotation));
      const resolved = this.resolveFurnitureSprite(catalogItem, prop.variant, rawSprite);
      return furnitureItem(prop, resolved.sprite, catalogItem, layout, resolved.cssFilter);
    }
    return furnitureItem(prop, rawSprite);
  }

  private resolveValidNb3Layer(url: string | null): SpriteImage | null {
    if (!url) return null;
    const img = this.image(url);
    return isValidNb3Sheet(img) ? img : null;
  }

  private playerNb3Sheet(player: PlayerEntity): SpriteImage | null {
    const layerUrls = resolveNb3OutfitLayerUrls(
      player.outfit,
      undefined,
      this.options.wardrobeCatalog,
    );
    const preferred = this.image(layerUrls.hairBase);
    let baseSheet: SpriteImage | null = null;
    if (isValidNb3Sheet(preferred)) {
      baseSheet = preferred;
    } else {
      const baseUrl = nb3SheetUrl(player.outfit);
      if (layerUrls.hairBase !== baseUrl) {
        const fallback = this.image(baseUrl);
        if (isValidNb3Sheet(fallback)) {
          baseSheet = fallback;
        }
      }
    }
    if (!baseSheet) return null;

    // Lazy-load any NB3 layer sheets referenced in the catalog for this outfit.
    const bottom = this.resolveValidNb3Layer(layerUrls.bottom);
    const top = this.resolveValidNb3Layer(layerUrls.top);
    const shoes = this.resolveValidNb3Layer(layerUrls.shoes);
    const hairFrontLoaded = this.resolveValidNb3Layer(layerUrls.hairFront);
    const hairFront = baseSheet === preferred ? hairFrontLoaded : null;
    const accessory = this.resolveValidNb3Layer(layerUrls.accessory);

    const hasLayers = Boolean(bottom || top || shoes || hairFront || accessory);
    const layers: Nb3LayerSheets | undefined = hasLayers
      ? { bottom, top, shoes, hairFront, accessory }
      : undefined;
    return this.nb3Cache.getSheet(baseSheet, player.outfit, layers);
  }

  private petNb3Sheet(pet: PetEntity): SpriteImage | null {
    const url = resolvePetSheetUrl(pet.species, pet.variant);
    if (!url) return null;
    const sheet = this.image(url);
    if (!isValidPetNb3Sheet(sheet)) return null;
    return this.petNb3Cache.getSheet(sheet, pet.species, pet.variant);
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
    if (this.modular && this.modularShown) return this.modular.layout.bounds;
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
    const { min, max } = elevations(this.scene);
    const top = pickTileAtScreen(screen, this.view, (x, y) => {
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
    }, max, gridWidth, gridHeight, min);
    // Below a mezzanine there is a second floor. The higher of the two hides the other.
    const under = this.modularLayout()?.underHeightmap;
    if (!under) return top;
    const below = pickTileAtScreen(
      screen, this.view, (x, y) => under[y]?.[x] ?? NaN, max, gridWidth, gridHeight, min);
    return below && (!top || below.z > top.z) ? below : top;
  }

  getSpeechAnchors() {
    return this.anchors;
  }

  getPetAnchors(): readonly PetAnchor[] {
    return this.petAnchors;
  }

  getOwnMoodBadgeBounds(): ScreenBounds | null {
    return this.ownMoodBadgeBounds;
  }

  /** Returns true if `screen` (canvas-local CSS pixels) taps the local player's floating mood pill. */
  pickOwnMoodBadge(screen: ScreenPoint): boolean {
    if (!this.ownMoodBadgeBounds) return false;
    return pointInBounds(this.ownMoodBadgeBounds, screen);
  }

  /**
   * Native canvas hit-testing for pets in inverse painter's order (front-to-back).
   * Pass 1 checks tight visual sprite bounds (blocking taps when a foreground player covers the pet).
   * Pass 2 applies a 44x44 CSS-px minimum mobile touch target around interactive, visible pets.
   */
  pickPet(screen: ScreenPoint): string | null {
    // Pass 1: Strict visual bounds — foreground players block taps onto pets behind them.
    for (let i = this.hitBoxes.length - 1; i >= 0; i--) {
      const box = this.hitBoxes[i]!;
      if (!pointInBounds(box.tight, screen)) continue;
      if (box.kind === 'player') return null;
      if (box.interactive && !box.fullyOccluded) return box.id;
    }

    // Pass 2: 44 CSS-px minimum touch forgiveness around interactive, non-occluded pets.
    for (let i = this.hitBoxes.length - 1; i >= 0; i--) {
      const box = this.hitBoxes[i]!;
      if (box.kind !== 'pet' || !box.interactive || box.fullyOccluded) continue;
      if (pointInBounds(box.padded, screen)) return box.id;
    }

    return null;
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
      const ctx = getPixelContext(canvas);
      if (canvas && ctx) {
        ctx.translate(-x, -y);
        drawFloor(ctx, this.scene);
        this.floor = { scene: this.scene, canvas, x, y };
      }
    }
    if (this.floor) this.ctx.drawImage(this.floor.canvas, this.floor.x, this.floor.y);
    else drawFloor(this.ctx, this.scene);
  }

  private deviceOrigin(): DeviceOrigin {
    const { view, dpr } = this;
    return {
      scale: view.zoom * dpr, originX: Math.round(view.originX * dpr), originY: Math.round(view.originY * dpr),
    };
  }

  /** The nearest world coordinate on a whole device pixel. A sprite that moves in between shimmers. */
  private snap(value: number) {
    const scale = this.view.zoom * this.dpr;
    return Math.round(value * scale) / scale;
  }

  private ensureDepthScratch(key: string, width: number, height: number, needsOccluded = false): DepthScratch | null {
    const existing = this.depthScratches.get(key);
    if (
      existing &&
      existing.width === width &&
      existing.height === height &&
      (!needsOccluded || existing.occluded !== null)
    ) {
      return existing;
    }
    const factory = this.options.canvasFactory ?? createCanvas;
    const actor = factory(width, height);
    const visible = factory(width, height);
    const occluded = needsOccluded ? factory(width, height) : null;
    const actorCtx = getPixelContext(actor);
    const visibleCtx = getPixelContext(visible);
    const occludedCtx = getPixelContext(occluded);
    if (
      !actor || !visible || !actorCtx || !visibleCtx ||
      (needsOccluded && (!occluded || !occludedCtx)) ||
      typeof actorCtx.getImageData !== 'function' ||
      typeof visibleCtx.createImageData !== 'function'
    ) {
      return null;
    }
    const created = { width, height, actor, actorCtx, visible, visibleCtx, occluded, occludedCtx };
    this.depthScratches.set(key, created);
    return created;
  }

  private ensureShadowGradient() {
    if (!this.shadow) {
      this.shadow = this.ctx.createRadialGradient(0, 0, 0, 0, 0, SHADOW_RADIUS);
      this.shadow.addColorStop(0, 'rgba(32, 18, 12, 0.38)');
      this.shadow.addColorStop(0.5, 'rgba(32, 18, 12, 0.24)');
      this.shadow.addColorStop(0.82, 'rgba(32, 18, 12, 0.08)');
      this.shadow.addColorStop(1, 'rgba(32, 18, 12, 0)');
    }
    return this.shadow;
  }

  private drawShadow(x: number, y: number, strideLiftPx = 0, occluded = false) {
    const { ctx } = this;
    const gradient = this.ensureShadowGradient();
    const liftFactor = Math.max(0.86, 1 - strideLiftPx * 0.05);
    ctx.save();
    if (occluded) ctx.globalAlpha = OCCLUDED_SILHOUETTE_ALPHA;
    ctx.translate(x, y);
    ctx.scale(AVATAR_SCALE * liftFactor, (AVATAR_SCALE / 2) * liftFactor);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, SHADOW_RADIUS, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Grounded 2:1 isometric contact shadow for pets, scaled by species and attenuated by arcOffsetZ. */
  private drawPetShadow(x: number, y: number, pet: PetEntity, strideLiftWorldPx: number) {
    const spec = PET_SPRITE_MANIFEST[pet.species];
    const totalLiftSteps = Math.max(0, pet.arcOffsetZ ?? 0) + strideLiftWorldPx / ELEVATION_STEP_PX;
    const scale = Math.max(0.38, 1 - totalLiftSteps * 0.16);
    let alpha = Math.max(0.18, 1 - totalLiftSteps * 0.22);
    if (pet.deathStage === 'portal_descent') {
      alpha *= 1 - clamp((pet.deathElapsedMs ?? 0) / PET_PORTAL_FADE_MS, 0, 1);
    } else if (pet.deathStage === 'gone') {
      alpha = 0;
    }
    if (alpha <= 0.01) return;

    const { ctx } = this;
    const gradient = this.ensureShadowGradient();
    const rx = spec.shadowRadiusX * scale;
    const ry = spec.shadowRadiusX * PET_SHADOW_ELLIPSE_RATIO * scale;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.scale(rx / SHADOW_RADIUS, ry / SHADOW_RADIUS);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, SHADOW_RADIUS, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Subtle 2:1 isometric ground/tabletop contact shadow under placed world furniture. */
  private drawFurnitureShadow(
    origin: ScreenPoint,
    footprintWidth: number,
    footprintDepth: number,
    stackable: boolean,
  ) {
    const { ctx } = this;
    const inset = stackable ? 0.22 : 0.12;
    const x0 = inset;
    const y0 = inset;
    const x1 = Math.max(inset, footprintWidth - inset);
    const y1 = Math.max(inset, footprintDepth - inset);
    const p0 = worldToScreen({ x: x0, y: y0, z: 0 }, logical);
    const p1 = worldToScreen({ x: x1, y: y0, z: 0 }, logical);
    const p2 = worldToScreen({ x: x1, y: y1, z: 0 }, logical);
    const p3 = worldToScreen({ x: x0, y: y1, z: 0 }, logical);

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = stackable ? 0.11 : 0.14;
    ctx.fillStyle = '#180e0a';
    ctx.strokeStyle = '#180e0a';
    ctx.lineWidth = stackable ? 5 : 7;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function' && typeof ctx.closePath === 'function') {
      ctx.moveTo(origin.x + p0.x, origin.y + p0.y);
      ctx.lineTo(origin.x + p1.x, origin.y + p1.y);
      ctx.lineTo(origin.x + p2.x, origin.y + p2.y);
      ctx.lineTo(origin.x + p3.x, origin.y + p3.y);
      ctx.closePath();
      ctx.fill();
      if (typeof ctx.stroke === 'function') ctx.stroke();
    } else {
      const cx = origin.x + (p0.x + p2.x) / 2;
      const cy = origin.y + (p0.y + p2.y) / 2;
      const rx = ((footprintWidth + footprintDepth) * TILE_WIDTH) / 4 * 0.88;
      const ry = rx * 0.5;
      ctx.translate(cx, cy);
      ctx.scale(rx / SHADOW_RADIUS, ry / SHADOW_RADIUS);
      ctx.arc(0, 0, SHADOW_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /**
   * Composites a placed Build Mode furniture sprite through the 16-bit depth occlusion map.
   * Strictly clips occluded pixels with ZERO see-through silhouette, and caches the resulting
   * `furn:${id}` visible bitmap across frames until placement, sprite, or depthMap changes.
   */
  private drawFurnitureWithDepth(
    item: Extract<Drawable, { kind: 'furniture' }>,
    origin: ScreenPoint,
  ): boolean {
    const { depthMap } = this;
    const { plate } = this.scene;
    const { layout, sprite, entity: prop } = item;
    if (!depthMap || !plate || !layout || !sprite) return false;
    const scratchW = sprite.width;
    const scratchH = sprite.height;
    if (scratchW <= 0 || scratchH <= 0) return false;

    // Strict invariant: placed furniture NEVER gets a see-through silhouette.
    const scratch = this.ensureDepthScratch(`furn:${prop.id}`, scratchW, scratchH, false);
    if (!scratch) return false;

    const isFloor = item.layer === 'floor_decal';
    const drawX = origin.x + layout.left;
    const drawY = origin.y + layout.top;
    const drawW = layout.width;
    const drawH = layout.height;
    const cacheKey = `${prop.catalogId}|${prop.variant ?? ''}|${prop.rotation}|${prop.x}|${prop.y}|${prop.z}|${isFloor ? 'floor' : 'world'}|${item.cssFilter ?? ''}`;

    if (
      scratch.cacheKey !== cacheKey ||
      scratch.cacheSprite !== sprite ||
      scratch.cacheDepthMap !== depthMap
    ) {
      const { actorCtx, visibleCtx } = scratch;
      actorCtx.save();
      actorCtx.globalAlpha = 1;
      actorCtx.globalCompositeOperation = 'source-over';
      actorCtx.imageSmoothingEnabled = false;
      if (item.cssFilter && 'filter' in actorCtx) {
        actorCtx.filter = item.cssFilter;
      }
      actorCtx.clearRect(0, 0, scratchW, scratchH);
      if (layout.flipped) {
        actorCtx.translate(scratchW, 0);
        actorCtx.scale(-1, 1);
      }
      actorCtx.drawImage(sprite, 0, 0, sprite.width, sprite.height, 0, 0, scratchW, scratchH);
      if (item.cssFilter && 'filter' in actorCtx) {
        actorCtx.filter = 'none';
      }
      actorCtx.restore();

      const src = actorCtx.getImageData(0, 0, scratchW, scratchH).data;
      const visImg = visibleCtx.createImageData(scratchW, scratchH);
      const vis = visImg.data;

      const plateOriginX = plate.originX * plate.scale;
      const plateOriginY = plate.originY * plate.scale;
      const invPlateW = depthMap.width / (plate.width * plate.scale);
      const invPlateH = depthMap.height / (plate.height * plate.scale);
      const dw = depthMap.width;
      const dh = depthMap.height;
      const depthBuf = depthMap.depth;
      const overBuf = depthMap.overhead;
      const stepX = drawW / scratchW;
      const stepY = drawH / scratchH;

      const colDu = new Int32Array(scratchW);
      const colFootRow = isFloor ? null : new Float32Array(scratchW);

      const floorSample = this.scene.floorHeightmap[Math.floor(prop.y)]?.[Math.floor(prop.x)];
      const depthBaseZ = prop.stackable && Number.isFinite(floorSample) && floorSample! < prop.z
        ? floorSample!
        : prop.z;
      const { xMin, xMax, yMin, yMax } = item.aabb;
      const cxMin = Math.min(xMin + 0.5, (xMin + xMax) / 2);
      const cxMax = Math.max(xMax - 0.5, (xMin + xMax) / 2);
      const cyMin = Math.min(yMin + 0.5, (yMin + yMax) / 2);
      const cyMax = Math.max(yMax - 0.5, (yMin + yMax) / 2);
      const wxLeft = (cxMin - cyMax) * (TILE_WIDTH / 2);
      const wxRight = (cxMax - cyMin) * (TILE_WIDTH / 2);

      for (let sx = 0; sx < scratchW; sx++) {
        const wx = drawX + (sx + 0.5) * stepX;
        colDu[sx] = Math.floor((wx + plateOriginX) * invPlateW);
        if (colFootRow) {
          const clampedWx = clamp(wx, wxLeft, wxRight);
          const baseWy = Math.min(
            clampedWx * 0.5 + cyMax * TILE_HEIGHT,
            -clampedWx * 0.5 + cxMax * TILE_HEIGHT,
          ) - depthBaseZ * ELEVATION_STEP_PX;
          colFootRow[sx] = (baseWy + plateOriginY) * invPlateH;
        }
      }

      let hasVisible = false;
      for (let sy = 0; sy < scratchH; sy++) {
        const wy = drawY + (sy + 0.5) * stepY;
        const pixelRow = (wy + plateOriginY) * invPlateH;
        const dv = Math.floor(pixelRow);
        const rowInBounds = dv >= 0 && dv < dh;
        const rowBase = dv * dw;
        for (let sx = 0; sx < scratchW; sx++) {
          const o = (sy * scratchW + sx) * 4;
          const a = src[o + 3]!;
          if (a === 0) continue;
          let isOcc = false;
          if (rowInBounds) {
            const du = colDu[sx]!;
            if (du >= 0 && du < dw) {
              const idx = rowBase + du;
              const refRow = colFootRow ? colFootRow[sx]! : pixelRow;
              isOcc = isDepthOccluded(depthBuf[idx]!, overBuf[idx] === 1, refRow, prop.z);
            }
          }
          if (isOcc) continue;
          hasVisible = true;
          vis[o] = src[o]!;
          vis[o + 1] = src[o + 1]!;
          vis[o + 2] = src[o + 2]!;
          vis[o + 3] = a;
        }
      }

      if (hasVisible) {
        visibleCtx.putImageData(visImg, 0, 0);
      }
      scratch.cacheKey = cacheKey;
      scratch.cacheSprite = sprite;
      scratch.cacheDepthMap = depthMap;
      scratch.hasVisible = hasVisible;
    }

    if (scratch.hasVisible) {
      const prevSmooth = this.ctx.imageSmoothingEnabled;
      const prevQuality = this.ctx.imageSmoothingQuality;
      this.ctx.save();
      this.ctx.globalAlpha = 1;
      this.ctx.globalCompositeOperation = 'source-over';
      this.ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in this.ctx) {
        this.ctx.imageSmoothingQuality = 'high';
      }
      this.ctx.drawImage(scratch.visible, drawX, drawY, drawW, drawH);
      this.ctx.restore();
      this.ctx.imageSmoothingEnabled = prevSmooth;
      if ('imageSmoothingQuality' in this.ctx && prevQuality !== undefined) {
        this.ctx.imageSmoothingQuality = prevQuality;
      }
    }

    return true;
  }

  private drawPetSprite(
    targetCtx: PixelContext,
    pet: PetEntity,
    x: number,
    y: number,
    scale: number,
    motion: ReturnType<typeof sampleLivingMotion>,
    deathVisual: PetDeathVisual | null,
    applyDeathAlpha = false,
  ) {
    const isLiving = !deathVisual || !pet.deathStage || pet.deathStage === 'alive';
    if (!isLiving && deathVisual.alpha <= 0) return;

    const prevSmooth = targetCtx.imageSmoothingEnabled;
    const prevQuality = targetCtx.imageSmoothingQuality;
    targetCtx.save();
    targetCtx.globalCompositeOperation = 'source-over';
    // Living pets MUST ALWAYS draw at globalAlpha = 1.0 (never translucent / see-through).
    targetCtx.globalAlpha = !isLiving && applyDeathAlpha ? clamp(deathVisual.alpha, 0, 1) : 1;

    if (!isLiving && (deathVisual.rotateRad !== 0 || deathVisual.sinkPx !== 0)) {
      const unitScale = scale * PET_LEGACY_CELL_RATIO;
      const pivotX = x;
      const pivotY = y - 16 * unitScale;
      targetCtx.translate(pivotX, pivotY + deathVisual.sinkPx * unitScale);
      if (typeof targetCtx.rotate === 'function') {
        targetCtx.rotate(deathVisual.rotateRad);
      }
      targetCtx.translate(-pivotX, -pivotY);
    }

    const nb3 = this.petNb3Sheet(pet);
    if (nb3) {
      const cell = petNb3SheetCell(pet.facing, pet.routineState, motion.walkFrameIndex, pet.subAnimPhase);
      targetCtx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in targetCtx) {
        targetCtx.imageSmoothingQuality = 'high';
      }
      targetCtx.drawImage(
        nb3,
        cell.x,
        cell.y,
        PET_NB3_CELL_WIDTH,
        PET_NB3_CELL_HEIGHT,
        x - PET_NB3_FOOT_X * scale,
        y - PET_NB3_FOOT_Y * scale,
        PET_NB3_CELL_WIDTH * scale,
        PET_NB3_CELL_HEIGHT * scale,
      );
    } else {
      drawProceduralPet(targetCtx, x, y, PET_NB3_CELL_WIDTH * scale, pet, motion);
    }

    targetCtx.restore();
    targetCtx.imageSmoothingEnabled = prevSmooth;
    if ('imageSmoothingQuality' in targetCtx && prevQuality !== undefined) {
      targetCtx.imageSmoothingQuality = prevQuality;
    }
  }

  private drawActorSprite(
    targetCtx: PixelContext,
    item: Extract<Drawable, { kind: 'player' | 'pet' }>,
    x: number,
    y: number,
    cellSize: number,
    motion: ReturnType<typeof sampleLivingMotion>,
    nb3Scale = NB3_RENDER_SCALE,
    deathVisual: PetDeathVisual | null = null,
  ) {
    if (item.kind === 'pet') {
      this.drawPetSprite(targetCtx, item.entity, x, y, nb3Scale, motion, deathVisual);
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
    depthRefPoint: ScreenPoint,
    motion: ReturnType<typeof sampleLivingMotion>,
    deathVisual: PetDeathVisual | null = null,
  ): { drawn: boolean; fullyOccluded: boolean } {
    const { depthMap } = this;
    const { plate } = this.scene;
    if (!depthMap || !plate) return { drawn: false, fullyOccluded: false };

    const isPet = item.kind === 'pet';
    const isPetNb3 = item.kind === 'pet' && this.petNb3Sheet(item.entity) !== null;
    const isPlayerNb3 = item.kind === 'player' && this.playerNb3Sheet(item.entity) !== null;
    const scratchW = isPet ? PET_NB3_CELL_WIDTH : isPlayerNb3 ? NB3_CELL_WIDTH : SCRATCH_SIZE;
    const scratchH = isPet ? PET_NB3_CELL_HEIGHT : isPlayerNb3 ? NB3_CELL_HEIGHT : SCRATCH_SIZE;
    const footX = isPet ? PET_NB3_FOOT_X : isPlayerNb3 ? NB3_FOOT_X : SCRATCH_FOOT_X;
    const footY = isPet ? PET_NB3_FOOT_Y : isPlayerNb3 ? NB3_FOOT_Y : SCRATCH_FOOT_Y;
    const worldScale = isPet
      ? PET_SPRITE_MANIFEST[item.entity.species].renderScale
      : isPlayerNb3
        ? NB3_RENDER_SCALE
        : AVATAR_SCALE;

    // Strict invariant: only the local player gets a see-through silhouette. Pets, remote partners, and furniture NEVER do.
    const seeThrough = isSeeThrough(item);
    const scratch = this.ensureDepthScratch(actorKey(item.entity), scratchW, scratchH, seeThrough);
    if (!scratch) return { drawn: false, fullyOccluded: false };

    const { actorCtx, visible, visibleCtx, occluded, occludedCtx } = scratch;
    actorCtx.save();
    actorCtx.globalAlpha = 1;
    actorCtx.globalCompositeOperation = 'source-over';
    actorCtx.imageSmoothingEnabled = false;
    actorCtx.clearRect(0, 0, scratchW, scratchH);
    this.drawActorSprite(actorCtx, item, footX, footY, CELL_SIZE, motion, 1, isPet ? deathVisual : null);
    actorCtx.restore();

    const src = actorCtx.getImageData(0, 0, scratchW, scratchH).data;
    const visImg = visibleCtx.createImageData(scratchW, scratchH);
    const occImg = seeThrough && occludedCtx ? occludedCtx.createImageData(scratchW, scratchH) : null;
    const vis = visImg.data;
    const occ = occImg?.data ?? null;

    const plateOriginX = plate.originX * plate.scale;
    const plateOriginY = plate.originY * plate.scale;
    const invPlateW = depthMap.width / (plate.width * plate.scale);
    const invPlateH = depthMap.height / (plate.height * plate.scale);
    const avatarFootRow = (depthRefPoint.y + plateOriginY) * invPlateH;
    const actorZ = item.entity.position.z;
    const dw = depthMap.width;
    const dh = depthMap.height;
    const depthBuf = depthMap.depth;
    const overBuf = depthMap.overhead;

    let hasVisible = false;
    let hasOccluded = false;
    let totalOpaquePixels = 0;
    let visiblePixels = 0;

    for (let sy = 0; sy < scratchH; sy++) {
      const wy = y + (sy - footY) * worldScale;
      const dv = Math.floor((wy + plateOriginY) * invPlateH);
      const rowInBounds = dv >= 0 && dv < dh;
      const rowBase = dv * dw;
      for (let sx = 0; sx < scratchW; sx++) {
        const o = (sy * scratchW + sx) * 4;
        const a = src[o + 3]!;
        if (a === 0) continue;
        totalOpaquePixels++;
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
          if (!seeThrough || !occ) continue;
          hasOccluded = true;
          // Soft translucent silhouette tint so the local player can find themselves behind walls/trees.
          occ[o] = Math.round(src[o]! * 0.78 + 226 * 0.22);
          occ[o + 1] = Math.round(src[o + 1]! * 0.78 + 236 * 0.22);
          occ[o + 2] = Math.round(src[o + 2]! * 0.78 + 246 * 0.22);
          occ[o + 3] = Math.round(a * OCCLUDED_SILHOUETTE_ALPHA);
        } else {
          visiblePixels++;
          let r = src[o]!;
          let g = src[o + 1]!;
          let b = src[o + 2]!;
          let outA = a;
          // iOS Safari WebKit-safe RGBA pixel tinting for dying pet flash/darken/fade (zero ctx.filter).
          // Living pets (deathVisual === null) always keep their exact source alpha untouched.
          if (isPet && deathVisual) {
            if (deathVisual.flashAmount > 0) {
              const f = deathVisual.flashAmount;
              r = Math.round(r + (235 - r) * f);
              g = Math.round(g + (252 - g) * f);
              b = Math.round(b + (255 - b) * f);
            } else {
              const luma = 0.299 * r + 0.587 * g + 0.114 * b;
              const s = deathVisual.satFactor;
              const d = deathVisual.darkenFactor;
              r = Math.round((luma + (r - luma) * s) * d);
              g = Math.round((luma + (g - luma) * s) * d);
              b = Math.round((luma + (b - luma) * s) * d);
            }
            outA = Math.round(a * deathVisual.alpha);
          }
          if (outA > 0) {
            hasVisible = true;
            vis[o] = clamp(r, 0, 255);
            vis[o + 1] = clamp(g, 0, 255);
            vis[o + 2] = clamp(b, 0, 255);
            vis[o + 3] = clamp(outA, 0, 255);
          }
        }
      }
    }

    const drawX = x - footX * worldScale;
    const drawY = y - footY * worldScale;
    const drawW = scratchW * worldScale;
    const drawH = scratchH * worldScale;
    const prevSmooth = this.ctx.imageSmoothingEnabled;
    const prevQuality = this.ctx.imageSmoothingQuality;
    if (hasVisible) {
      visibleCtx.putImageData(visImg, 0, 0);
      this.ctx.save();
      this.ctx.globalAlpha = 1;
      this.ctx.globalCompositeOperation = 'source-over';
      if (isPetNb3) {
        this.ctx.imageSmoothingEnabled = true;
        if ('imageSmoothingQuality' in this.ctx) {
          this.ctx.imageSmoothingQuality = 'high';
        }
      } else if (isPet || isPlayerNb3) {
        this.ctx.imageSmoothingEnabled = false;
      }
      this.ctx.drawImage(visible, drawX, drawY, drawW, drawH);
      this.ctx.restore();
      this.ctx.imageSmoothingEnabled = prevSmooth;
      if ('imageSmoothingQuality' in this.ctx && prevQuality !== undefined) {
        this.ctx.imageSmoothingQuality = prevQuality;
      }
    }
    if (seeThrough && hasOccluded && occImg && occluded && occludedCtx) {
      occludedCtx.putImageData(occImg, 0, 0);
      this.ctx.save();
      this.ctx.globalAlpha = 1;
      this.ctx.globalCompositeOperation = 'source-over';
      if (isPlayerNb3) {
        this.ctx.imageSmoothingEnabled = false;
      }
      this.ctx.drawImage(occluded, drawX, drawY, drawW, drawH);
      this.ctx.restore();
      this.ctx.imageSmoothingEnabled = prevSmooth;
      if ('imageSmoothingQuality' in this.ctx && prevQuality !== undefined) {
        this.ctx.imageSmoothingQuality = prevQuality;
      }
    }

    const fullyOccluded =
      totalOpaquePixels > 0 && visiblePixels / totalOpaquePixels < PET_OCCLUDED_VISIBILITY_THRESHOLD;
    return { drawn: true, fullyOccluded };
  }

  /**
   * The local player shines through whatever modular pieces were drawn on top of
   * them, just like behind the walls of the painting.
   */
  private drawSilhouetteBehind(item: ActorDrawable, inFront: readonly MapDrawable[], timeSec: number) {
    if (item.kind !== 'player' || !this.modular) return;
    const { ctx } = this;
    const { left, top, right, bottom } = item.screenBounds!;
    const scale = Math.min(2, this.view.zoom * this.dpr);
    const width = Math.ceil((right - left) * scale);
    const height = Math.ceil((bottom - top) * scale);
    const scratch = this.ensureSilhouetteScratch(width, height);
    if (!scratch) return;
    const { cover, coverCtx, body, bodyCtx } = scratch;
    const origin = { scale, originX: -Math.round(left * scale), originY: -Math.round(top * scale) };
    for (const target of [coverCtx, bodyCtx]) {
      target.setTransform(1, 0, 0, 1, 0, 0);
      target.globalCompositeOperation = 'source-over';
      target.imageSmoothingEnabled = false;
      target.clearRect(0, 0, width, height);
      target.setTransform(scale, 0, 0, scale, origin.originX, origin.originY);
    }
    for (const piece of inFront) this.modular.draw(coverCtx, piece, origin);

    const player = item.entity;
    const motion = sampleLivingMotion(
      timeSec, player.animPhaseOffset, player.action === 'walk', this.walkCycles.get(actorKey(player)));
    const p = worldToScreen(player.position, logical);
    this.drawActorSprite(
      bodyCtx, item, this.snap(p.x), this.snap(p.y - motion.strideLiftPx * AVATAR_SCALE), CELL_SIZE * AVATAR_SCALE, motion);
    bodyCtx.setTransform(1, 0, 0, 1, 0, 0);
    bodyCtx.globalCompositeOperation = 'source-atop';
    bodyCtx.fillStyle = 'rgba(226, 236, 246, 0.22)';
    bodyCtx.fillRect(0, 0, width, height);
    bodyCtx.globalCompositeOperation = 'destination-in';
    bodyCtx.drawImage(cover, 0, 0, width, height, 0, 0, width, height);
    bodyCtx.globalCompositeOperation = 'source-over';

    ctx.save();
    ctx.globalAlpha = OCCLUDED_SILHOUETTE_ALPHA;
    ctx.drawImage(
      body, 0, 0, width, height, -origin.originX / scale, -origin.originY / scale, width / scale, height / scale);
    ctx.restore();
  }

  private ensureSilhouetteScratch(width: number, height: number) {
    const old = this.silhouette;
    if (old && old.cover.width >= width && old.cover.height >= height) return old;
    const factory = this.options.canvasFactory ?? createCanvas;
    const cover = factory(width, height);
    const body = factory(width, height);
    const coverCtx = getPixelContext(cover);
    const bodyCtx = getPixelContext(body);
    this.silhouette = cover && body && coverCtx && bodyCtx ? { cover, coverCtx, body, bodyCtx } : undefined;
    return this.silhouette;
  }

  private isFootOccluded(
    samplePoint: ScreenPoint,
    actorZ: number,
    depthRefPoint: ScreenPoint = samplePoint,
  ): boolean {
    const { depthMap } = this;
    const { plate } = this.scene;
    if (!depthMap || !plate) return false;
    const du = Math.floor(((samplePoint.x + plate.originX * plate.scale) / (plate.width * plate.scale)) * depthMap.width);
    const dv = Math.floor(((samplePoint.y + plate.originY * plate.scale) / (plate.height * plate.scale)) * depthMap.height);
    if (du < 0 || du >= depthMap.width || dv < 0 || dv >= depthMap.height) return false;
    const idx = dv * depthMap.width + du;
    const avatarFootRow = ((depthRefPoint.y + plate.originY * plate.scale) / (plate.height * plate.scale)) * depthMap.height;
    return isDepthOccluded(depthMap.depth[idx]!, depthMap.overhead[idx] === 1, avatarFootRow, actorZ);
  }

  /**
   * Draws a Sims-style warm frosted halo pill + bottom pointer pip floating above a player.
   * Depth-sorted inside `drawItem()`, reduced-motion safe, zero `ctx.filter`, and smoothly
   * tucks aside & shrinks whenever a live chat/emote bubble is active above the same player.
   */
  private drawPlayerMoodBadge(
    player: PlayerEntity,
    p: ScreenPoint,
    leanX: number,
    isNb3: boolean,
    fullyOccluded: boolean,
    timeSec: number,
    frameNowMs: number,
  ) {
    const mood = player.ephemeralMood;
    if (!mood || !mood.emoji) {
      this.moodTransitions.delete(player.id);
      return;
    }

    // Remote partner badges stay completely hidden behind foreground architecture.
    if (fullyOccluded && !player.isLocal) return;

    const reducedMotion = prefersReducedMotion();
    const hasBubble = Boolean(player.hasActiveSpeechBubble);

    let state = this.moodTransitions.get(player.id);
    if (!state) {
      state = {
        emoji: mood.emoji,
        changedAtMs: frameNowMs,
        tuckProgress: hasBubble ? 1 : 0,
        tuckUpdatedAtMs: frameNowMs,
      };
      this.moodTransitions.set(player.id, state);
    } else {
      if (state.emoji !== mood.emoji) {
        state.emoji = mood.emoji;
        state.changedAtMs = frameNowMs;
      }
      const targetTuck = hasBubble ? 1 : 0;
      if (reducedMotion) {
        state.tuckProgress = targetTuck;
      } else {
        const dtMs = Math.max(0, frameNowMs - state.tuckUpdatedAtMs);
        const step = dtMs / MOOD_BADGE_TUCK_MS;
        if (state.tuckProgress < targetTuck) {
          state.tuckProgress = Math.min(targetTuck, state.tuckProgress + step);
        } else if (state.tuckProgress > targetTuck) {
          state.tuckProgress = Math.max(targetTuck, state.tuckProgress - step);
        }
      }
      state.tuckUpdatedAtMs = frameNowMs;
    }

    const headTopY = p.y - (isNb3 ? 128 * NB3_RENDER_SCALE : 56 * AVATAR_SCALE);
    const defaultX = p.x + leanX * 0.5;
    const defaultY = headTopY - 24;

    // Choose tuck side away from any immediately adjacent player on the right.
    let tuckSign = 1;
    for (const other of this.scene.players) {
      if (other.id === player.id) continue;
      const otherPt = worldToScreen(other.position, logical);
      const dx = otherPt.x - p.x;
      const dy = Math.abs(otherPt.y - p.y);
      if (dx > 0 && dx < TILE_WIDTH * 1.5 && dy < TILE_HEIGHT * 2.5) {
        tuckSign = -1;
        break;
      }
    }
    const tuckX = defaultX + tuckSign * 24;
    const tuckY = headTopY - 6;

    const tuckT = state.tuckProgress;
    const bobY = reducedMotion
      ? 0
      : Math.sin(timeSec * MOOD_BADGE_BOB_SPEED + player.animPhaseOffset) * MOOD_BADGE_BOB_AMP;

    let popScale = 1;
    if (!reducedMotion) {
      const popT = clamp((frameNowMs - state.changedAtMs) / MOOD_BADGE_POP_MS, 0, 1);
      if (popT < 0.6) {
        popScale = 0.72 + (1.12 - 0.72) * (popT / 0.6);
      } else if (popT < 1) {
        popScale = 1.12 + (1.0 - 1.12) * ((popT - 0.6) / 0.4);
      }
    }

    const cx = defaultX + (tuckX - defaultX) * tuckT;
    const cy = defaultY + (tuckY - defaultY) * tuckT + bobY * (1 - 0.5 * tuckT);
    const scale = (1 + (MOOD_BADGE_TUCK_SCALE - 1) * tuckT) * popScale;

    let alpha = fullyOccluded ? OCCLUDED_SILHOUETTE_ALPHA : 1;
    if (player.action === 'sleep') alpha *= 0.82;
    alpha *= 1 + (0.9 - 1) * tuckT;

    const { ctx } = this;
    const r = MOOD_BADGE_RADIUS;
    const isKiss = mood.source === 'kiss_streak' || mood.source === 'kiss_locked';
    const rimStroke = mood.isSpicy
      ? 'rgba(255, 159, 178, 0.96)'
      : isKiss
        ? 'rgba(245, 167, 179, 0.86)'
        : 'rgba(255, 244, 224, 0.64)';

    const prevSmooth = ctx.imageSmoothingEnabled;
    const prevQuality = ctx.imageSmoothingQuality;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = 'source-over';
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);

    // Subtle soft drop circle (no ctx.shadowBlur for iOS Safari performance).
    if (typeof ctx.arc === 'function') {
      ctx.beginPath();
      ctx.arc(0, 1.8, r + 1.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(16, 11, 9, 0.28)';
      ctx.fill();
    }

    // Soft outer pulse halo at spicy tiers (10+ / 🔞+).
    if (mood.isSpicy && typeof ctx.arc === 'function' && typeof ctx.stroke === 'function') {
      const pulse = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(timeSec * 3.8);
      ctx.beginPath();
      ctx.arc(0, 0, r + 3.2 + (reducedMotion ? 0 : pulse * 1.4), 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 159, 178, ${(0.26 + pulse * 0.24).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Tiny Sims-style bottom pointer pip (fades out while tucked beside a chat bubble).
    const pipAlpha = Math.max(0, 1 - tuckT * 1.4);
    if (
      pipAlpha > 0.05 &&
      typeof ctx.moveTo === 'function' &&
      typeof ctx.lineTo === 'function' &&
      typeof ctx.closePath === 'function'
    ) {
      ctx.save();
      ctx.globalAlpha = alpha * pipAlpha;
      ctx.beginPath();
      ctx.moveTo(-4, r - 1.5);
      ctx.lineTo(4, r - 1.5);
      ctx.lineTo(0, r + 3.4);
      ctx.closePath();
      ctx.fillStyle = 'rgba(26, 19, 16, 0.78)';
      ctx.fill();
      if (typeof ctx.stroke === 'function') {
        ctx.strokeStyle = rimStroke;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Warm frosted espresso halo pill.
    if (typeof ctx.arc === 'function') {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(26, 19, 16, 0.78)';
      ctx.fill();
      if (typeof ctx.stroke === 'function') {
        ctx.strokeStyle = rimStroke;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }

    // Emoji glyph: cached offscreen 64x64 sprite with direct fillText fallback.
    const glyph = this.emojiCache.getGlyph(mood.emoji);
    if (glyph) {
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) {
        ctx.imageSmoothingQuality = 'high';
      }
      const half = MOOD_BADGE_EMOJI_SIZE / 2;
      ctx.drawImage(glyph, -half, -half + 0.5, MOOD_BADGE_EMOJI_SIZE, MOOD_BADGE_EMOJI_SIZE);
    } else if (typeof ctx.fillText === 'function') {
      ctx.font = `16px ${EMOJI_FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff9f0';
      ctx.fillText(mood.emoji, 0, 0.8);
    }

    ctx.restore();
    ctx.imageSmoothingEnabled = prevSmooth;
    if ('imageSmoothingQuality' in ctx && prevQuality !== undefined) {
      ctx.imageSmoothingQuality = prevQuality;
    }

    if (player.isLocal) {
      const { originX, originY, zoom } = this.view;
      const screenCx = originX + cx * zoom;
      const screenCy = originY + cy * zoom;
      const hitHalf = Math.max(scaleWorldPx(r * scale, zoom) + 4, MOOD_BADGE_MIN_TOUCH_PX / 2);
      this.ownMoodBadgeBounds = {
        left: screenCx - hitHalf,
        right: screenCx + hitHalf,
        top: screenCy - hitHalf,
        bottom: screenCy + hitHalf,
      };
    }
  }

  /** Subtle animated floating Zzz above a sleeping/resting player or pet. */
  private drawSleepZzz(
    x: number,
    y: number,
    timeSec: number,
    phaseOffset: number,
    spriteHeightWorldPx = CELL_SIZE * AVATAR_SCALE,
  ) {
    const { ctx } = this;
    if (typeof ctx.fillText !== 'function' || typeof ctx.strokeText !== 'function') return;
    const letters = ['z', 'z', 'Z'] as const;
    const sizes = [11, 14, 18] as const;
    const cycleSec = 2.7;
    const baseY = y - spriteHeightWorldPx + 6;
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

  /** Crisp pixel-art heart burst rising above a patted pet directly on the canvas (zero DOM). */
  private drawPetHeartBurst(x: number, y: number, elapsedSec: number) {
    const t = clamp(elapsedSec / PET_HEART_BURST_DURATION_SEC, 0, 1);
    const reduced = prefersReducedMotion();
    const alpha = reduced
      ? (t < 0.8 ? 1 : (1 - t) / 0.2)
      : (t < 0.2 ? t / 0.2 : 1 - (t - 0.2) / 0.8);
    if (alpha <= 0.02) return;

    const riseY = reduced ? -12 : 4 - t * 38;
    const popScale = reduced ? 1 : (t < 0.2 ? 0.55 + (t / 0.2) * 0.55 : 1.1 - (t - 0.2) * 0.12);
    const px = 2.5 * popScale;
    const cx = this.snap(x);
    const cy = this.snap(y + riseY);
    const { ctx } = this;

    // 7x6 pixel heart matrix
    const rows = [
      '.oo.oo.',
      'o##o##o',
      'o#####o',
      '.o###o.',
      '..o#o..',
      '...o...',
    ];
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    for (let ry = 0; ry < rows.length; ry++) {
      const row = rows[ry]!;
      for (let rx = 0; rx < row.length; rx++) {
        const ch = row[rx];
        if (ch === '.') continue;
        ctx.fillStyle = ch === 'o' ? '#fff6e8' : '#ee8577';
        ctx.fillRect(
          Math.round(cx + (rx - 3.5) * px),
          Math.round(cy + (ry - 3) * px),
          Math.ceil(px),
          Math.ceil(px),
        );
      }
    }
    ctx.restore();
  }

  private drawItem(item: Drawable, timeSec: number, wallNowMs: number, frameNowMs: number) {
    const { ctx } = this;
    if (item.kind === 'map_object') {
      this.modular?.draw(ctx, item, this.deviceOrigin());
      return;
    }
    if (item.kind === 'furniture') {
      const prop = item.entity;
      if (item.layout) {
        if (!item.sprite) return;
        const origin = worldToScreen({ x: prop.x, y: prop.y, z: prop.z }, logical);
        if (item.layer === 'world') {
          const centerX = prop.x + item.layout.footprintWidth / 2;
          const centerY = prop.y + item.layout.footprintDepth / 2;
          const floorSample = this.scene.floorHeightmap[Math.floor(prop.y)]?.[Math.floor(prop.x)];
          const depthBaseZ = prop.stackable && Number.isFinite(floorSample) && floorSample! < prop.z
            ? floorSample!
            : prop.z;
          const shadowCenter = worldToScreen({ x: centerX, y: centerY, z: prop.z }, logical);
          const depthRef = worldToScreen({ x: centerX, y: centerY, z: depthBaseZ }, logical);
          if (!this.isFootOccluded(shadowCenter, prop.z, depthRef)) {
            this.drawFurnitureShadow(
              origin,
              item.layout.footprintWidth,
              item.layout.footprintDepth,
              !!prop.stackable,
            );
          }
        }
        if (this.drawFurnitureWithDepth(item, origin)) return;

        const drawX = origin.x + item.layout.left;
        const drawY = origin.y + item.layout.top;
        const drawW = item.layout.width;
        const drawH = item.layout.height;
        const prevSmooth = ctx.imageSmoothingEnabled;
        const prevQuality = ctx.imageSmoothingQuality;
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.imageSmoothingEnabled = true;
        if ('imageSmoothingQuality' in ctx) {
          ctx.imageSmoothingQuality = 'high';
        }
        if (item.cssFilter && 'filter' in ctx) {
          ctx.filter = item.cssFilter;
        }
        if (item.layout.flipped) {
          ctx.translate(drawX + drawW, drawY);
          ctx.scale(-1, 1);
          ctx.drawImage(item.sprite, 0, 0, drawW, drawH);
        } else {
          ctx.drawImage(item.sprite, drawX, drawY, drawW, drawH);
        }
        if (item.cssFilter && 'filter' in ctx) {
          ctx.filter = 'none';
        }
        ctx.restore();
        ctx.imageSmoothingEnabled = prevSmooth;
        if ('imageSmoothingQuality' in ctx && prevQuality !== undefined) {
          ctx.imageSmoothingQuality = prevQuality;
        }
        return;
      }

      if (item.sprite) {
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(item.sprite, item.screenBounds!.left, item.screenBounds!.top);
        ctx.restore();
      } else if (this.scene.renderMode === 'modular_grid') {
        // Placeholder blocks are for modular rooms only, never on top of a painting.
        block(ctx, item.aabb, prop.color ?? '#cc9268');
      }
      return;
    }

    const { originX, originY, zoom } = this.view;

    if (item.kind === 'pet') {
      const pet = item.entity;
      const spec = PET_SPRITE_MANIFEST[pet.species];
      const unitScale = spec.renderScale * PET_LEGACY_CELL_RATIO;
      const groundZ = pet.groundZ ?? pet.position.z;
      const arcOffsetZ = Math.max(0, pet.arcOffsetZ ?? 0);
      const depthBaseZ = pet.depthBaseZ ?? groundZ;
      const isDying = !!pet.deathStage && pet.deathStage !== 'alive';
      const deathVisual = getPetDeathVisual(pet);
      const moving = !isDying && pet.action === 'walk';
      const motion = sampleLivingMotion(timeSec, pet.animPhaseOffset, moving, this.walkCycles.get(actorKey(pet)));

      const shadowPt = worldToScreen({ x: pet.position.x, y: pet.position.y, z: groundZ }, logical);
      const bodyPt = worldToScreen({ x: pet.position.x, y: pet.position.y, z: groundZ + arcOffsetZ }, logical);
      const depthRefPt = worldToScreen({ x: pet.position.x, y: pet.position.y, z: depthBaseZ }, logical);
      const strideLiftWorldPx = pet.isPerched || arcOffsetZ > 0 || isDying
        ? 0
        : motion.strideLiftPx * unitScale;
      const bodyX = this.snap(bodyPt.x);
      const bodyY = this.snap(bodyPt.y - strideLiftWorldPx);
      const shadowX = this.snap(shadowPt.x);
      const shadowY = this.snap(shadowPt.y);

      const shadowOccluded = this.isFootOccluded(shadowPt, pet.position.z, depthRefPt);
      if (!shadowOccluded) {
        this.drawPetShadow(shadowX, shadowY, pet, strideLiftWorldPx);
      }

      const depthResult = this.drawActorWithDepth(item, bodyX, bodyY, depthRefPt, motion, deathVisual);
      if (!depthResult.drawn) {
        this.drawPetSprite(ctx, pet, bodyX, bodyY, spec.renderScale, motion, deathVisual, true);
      }

      const fullyOccluded = depthResult.fullyOccluded;
      if (!isDying && !fullyOccluded) {
        if (pet.action === 'sleep') {
          this.drawSleepZzz(bodyX, bodyY, timeSec, pet.animPhaseOffset, 44 * unitScale);
        }
        if (pet.heartBurstAtMs !== undefined) {
          const elapsedSec = (frameNowMs - pet.heartBurstAtMs) / 1000;
          if (elapsedSec >= 0 && elapsedSec <= PET_HEART_BURST_DURATION_SEC) {
            this.drawPetHeartBurst(bodyX, bodyY - 40 * unitScale, elapsedSec);
          }
        }
      }

      // Record CSS-pixel hit-test boxes in exact painter's order.
      const halfW = 24 * unitScale;
      const topH = 44 * unitScale;
      const botH = 4 * unitScale;
      const tight: ScreenBounds = {
        left: originX + (bodyPt.x - halfW) * zoom,
        right: originX + (bodyPt.x + halfW) * zoom,
        top: originY + (bodyPt.y - topH) * zoom,
        bottom: originY + (bodyPt.y + botH) * zoom,
      };
      const cx = (tight.left + tight.right) / 2;
      const cy = (tight.top + tight.bottom) / 2;
      const padW = Math.max(PET_MIN_TOUCH_TARGET_PX, tight.right - tight.left);
      const padH = Math.max(PET_MIN_TOUCH_TARGET_PX, tight.bottom - tight.top);
      const padded: ScreenBounds = {
        left: cx - padW / 2,
        right: cx + padW / 2,
        top: cy - padH / 2,
        bottom: cy + padH / 2,
      };
      this.hitBoxes.push({
        kind: 'pet',
        id: pet.id,
        tight,
        padded,
        fullyOccluded,
        interactive: !isDying,
      });

      this.petAnchors.push({
        petId: pet.id,
        name: pet.name,
        screenX: originX + bodyPt.x * zoom,
        screenY: originY + bodyPt.y * zoom,
        groundScreenX: originX + shadowPt.x * zoom,
        groundScreenY: originY + shadowPt.y * zoom,
        zoom,
        deathStage: pet.deathStage ?? 'alive',
        visible: !fullyOccluded,
      });
      return;
    }

    const player = item.entity;
    const walking = player.action === 'walk';
    const motion = sampleLivingMotion(timeSec, player.animPhaseOffset, walking, this.walkCycles.get(actorKey(player)));
    const p = worldToScreen(player.position, logical);
    const kv = player.kissVisual;
    const leanX = kv?.leanX ?? 0;
    const leanY = kv?.leanY ?? 0;
    const bounceY = kv?.bounceY ?? 0;
    const x = this.snap(p.x + leanX);
    const y = this.snap(p.y - motion.strideLiftPx * AVATAR_SCALE + leanY - bounceY);
    const footOccluded = this.isFootOccluded(p, player.position.z);
    if (!footOccluded || isSeeThrough(item)) {
      this.drawShadow(
        this.snap(p.x + leanX * 0.45),
        this.snap(p.y + leanY * 0.45),
        motion.strideLiftPx + bounceY * 0.35,
        footOccluded,
      );
    }

    const depthResult = this.drawActorWithDepth(item, x, y, p, motion);
    if (!depthResult.drawn) {
      this.drawActorSprite(ctx, item, x, y, CELL_SIZE * AVATAR_SCALE, motion);
    }

    const isNb3 = this.playerNb3Sheet(player) !== null;
    if (kv && kv.blushAlpha > 0.01 && !depthResult.fullyOccluded) {
      // Verified NB3 cheek anchor sits ~96 sprite px above feet (directly beneath eyes at row ~36).
      const cheekHeightPx = isNb3 ? 96 * NB3_RENDER_SCALE : 44 * AVATAR_SCALE;
      drawKissBlush(ctx, x, y - cheekHeightPx, player.facing, kv.blushAlpha);
    }

    // Record player visual bounds so foreground avatars block pet taps behind them.
    const halfW = isNb3 ? 28 * NB3_RENDER_SCALE : 18 * AVATAR_SCALE;
    const topH = isNb3 ? 128 * NB3_RENDER_SCALE : 56 * AVATAR_SCALE;
    const playerTight: ScreenBounds = {
      left: originX + (p.x - halfW) * zoom,
      right: originX + (p.x + halfW) * zoom,
      top: originY + (p.y - topH) * zoom,
      bottom: originY + p.y * zoom,
    };
    this.hitBoxes.push({
      kind: 'player',
      id: player.id,
      tight: playerTight,
      padded: playerTight,
      fullyOccluded: false,
      interactive: false,
    });

    if (player.action === 'sleep') {
      this.drawSleepZzz(x, y, timeSec, player.animPhaseOffset);
    }
    this.drawPlayerMoodBadge(
      player,
      p,
      leanX,
      isNb3,
      depthResult.fullyOccluded,
      timeSec,
      frameNowMs,
    );
    this.anchors.push({
      entityId: player.id, displayName: player.displayName, isLocal: player.isLocal,
      // The top of the hair. Standing still or walking, speech does not bob along.
      screenX: originX + p.x * zoom, screenY: originY + (p.y - CELL_SIZE * AVATAR_SCALE) * zoom,
      text: player.speechBubble && player.speechBubble.expiresAt > wallNowMs ? player.speechBubble.text : undefined,
      emote: player.emote && player.emote.expiresAt > wallNowMs ? player.emote.icon : undefined,
    });
  }

  renderFrame(nowMs: number) {
    if (this.destroyed) return;
    const dt = Math.max(0, nowMs - (this.lastFrame ?? nowMs)) / 1000;
    this.lastFrame = nowMs;
    this.moveCamera(dt);
    this.advanceWalkCycles(dt);
    this.updateModular();
    const { ctx, scene, view, dpr, modularShown } = this;
    const source = scene.renderMode === 'shell_hybrid' && !modularShown ? this.image(scene.cleanPlateUrl) : null;
    const canvasFactory = this.options.canvasFactory ?? createCanvas;
    if (source && scene.plate && source !== this.plate?.source) {
      this.backdrop = cornerColor(source, canvasFactory) ?? FALLBACK_BACKDROP;
      this.plate = { source, art: blendSurround(source, scene.plate, this.backdrop, canvasFactory) };
    }
    const depthSource = scene.renderMode === 'shell_hybrid' && !modularShown ? this.image(scene.depthMapUrl) : null;
    if (depthSource && depthSource !== this.paintedDepthMap?.source) {
      this.paintedDepthMap = decodeDepthMap(depthSource, canvasFactory) ?? undefined;
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = modularShown ? this.modular!.layout.backdropColor : this.backdrop;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const scale = view.zoom * dpr;
    ctx.setTransform(scale, 0, 0, scale, view.originX * dpr, view.originY * dpr);
    this.anchors = [];
    this.petAnchors = [];
    this.hitBoxes = [];
    this.ownMoodBadgeBounds = null;
    // Nobody stands in a room that is not there yet.
    if (source !== undefined) this.drawWorld(nowMs / 1000, nowMs);

    // Tint only the world. The HUD receives untinted CSS-pixel anchors.
    if (scene.timeOfDayTint) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = scene.timeOfDayTint;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.options.onSpeechAnchors?.(this.anchors);
    this.options.onPetAnchors?.(this.petAnchors);
  }

  /** Rebuilt from the scene on every frame, which also forgets whoever has left. */
  private advanceWalkCycles(dt: number) {
    const { players, pets } = this.scene;
    this.walkCycles = new Map([...players, ...pets].map((actor) => {
      const key = actorKey(actor);
      return [key, advanceWalkCycle(this.walkCycles.get(key), actor.position, actor.action === 'walk', dt)];
    }));
  }

  /**
   * Copies the finished modular room onto the canvas. Returns the parts of it, in world
   * pixels, that have to be painted again because something in them can move, or
   * undefined if nothing is cached and all of it has to be painted.
   */
  private drawStillRoom(
    modular: ModularHubArt, movable: readonly Drawable[], kiss: ScreenPoint | null,
  ): ScreenBounds[] | undefined {
    const { ctx, view, canvas } = this;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const drawn = modular.drawStill(
      ctx, { ...this.deviceOrigin(), width: canvas.width, height: canvas.height }, view.zoom === this.targetZoom);
    ctx.restore();
    if (!drawn) return undefined;
    // On whole device pixels, or the edges of the repainted parts would show.
    const area = ({ left, right, top, bottom }: ScreenBounds, margin: number): ScreenBounds => ({
      left: this.snap(left - margin), right: this.snap(right + margin),
      top: this.snap(top - margin), bottom: this.snap(bottom + margin),
    });
    const areas = movable.map(item => area(item.screenBounds!, REPAINT_MARGIN));
    if (kiss) areas.push(area({ left: kiss.x, right: kiss.x, top: kiss.y, bottom: kiss.y }, KISS_REPAINT_RADIUS));
    return areas;
  }

  /** Lasts until the next `restore`. */
  private clipTo(areas: readonly ScreenBounds[] | undefined) {
    if (!areas) return;
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const { left, top, right, bottom } of areas) ctx.rect(left, top, right - left, bottom - top);
    ctx.clip();
  }

  private drawWorld(timeSec: number, frameNowMs: number) {
    const { scene } = this;
    const modular = this.modularShown ? this.modular : undefined;
    const painted = !modular && scene.renderMode === 'shell_hybrid';
    const wallNowMs = Date.now();

    const floorDecals: Drawable[] = [];
    const items: Drawable[] = [];
    const foreground: Drawable[] = [];
    for (const prop of scene.furniture) {
      const item = this.furnitureDrawable(prop);
      if (item.layer === 'floor_decal') floorDecals.push(item);
      else if (item.layer === 'overlay') foreground.push(item);
      else items.push(item);
    }
    for (const actor of [...scene.players, ...scene.pets]) {
      const item = actorItem(actor);
      if (modular) {
        const { x, y, z } = actor.position;
        item.parentId = stairUnder(modular.layout, x, y, z, (item.aabb.xMax - item.aabb.xMin) / 2);
      }
      items.push(item);
    }
    const kissEffect = scene.kissEffect ?? null;
    const kissMidScreen = kissEffect ? worldToScreen(kissEffect.midPoint, logical) : null;

    // 1. The painted room or cached slabs, followed by ground decals (rugs).
    let repaint: ScreenBounds[] | undefined;
    if (modular) {
      repaint = this.drawStillRoom(modular, [...floorDecals, ...items], kissMidScreen);
      const nearby = (item: MapDrawable) => !repaint || repaint.some(area => overlaps(area, item.screenBounds));
      floorDecals.push(...modular.decals.filter(nearby));
      items.push(...modular.items.filter(nearby));
      this.clipTo(repaint);
      if (repaint) {
        this.ctx.fillStyle = modular.layout.backdropColor;
        for (const { left, top, right, bottom } of repaint) this.ctx.fillRect(left, top, right - left, bottom - top);
      }
      modular.drawBase(this.ctx, this.deviceOrigin(), repaint);
    } else if (!painted) this.modularFloor();
    else if (this.plate) this.drawPlate(this.plate.art);
    for (const decal of sortRenderables(floorDecals)) {
      this.drawItem(decal, timeSec, wallNowMs, frameNowMs);
    }

    // 2. World geometry, placed furniture, and actors. When the 16-bit depth map is active, it
    // handles all foreground occlusion (including rails/front walls) and the local player's silhouette.
    const overlay = painted && !this.depthMap && this.image(scene.topOverlayUrl);
    const kissSample = kissEffect
      ? sampleKissAnimation(kissEffect.progress, prefersReducedMotion())
      : null;
    const kissOcclusionScale =
      kissEffect && kissMidScreen && this.isFootOccluded(kissMidScreen, kissEffect.midPoint.z)
        ? 0.45
        : 1;
    let kissHaloDrawn = false;

    const above: Drawable[] = [];
    let local: ActorDrawable | undefined;
    const inFront: MapDrawable[] = [];
    // The room is repainted only where somebody is. They themselves are never cut off.
    let clipped = !!repaint;
    for (const item of sortRenderables(items)) {
      if (repaint && clipped !== (item.kind === 'map_object')) {
        clipped = !clipped;
        if (clipped) this.clipTo(repaint);
        else this.ctx.restore();
      }
      if (overlay && item.aabb.zMin >= (scene.topOverlayElevationBand ?? Infinity)) {
        above.push(item);
      } else {
        if (!kissHaloDrawn && kissMidScreen && kissSample && item.kind === 'player') {
          drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample, kissOcclusionScale);
          kissHaloDrawn = true;
        }
        this.drawItem(item, timeSec, wallNowMs, frameNowMs);
        if (modular && item.kind === 'player' && isSeeThrough(item)) local = item;
        else if (local && item.kind === 'map_object' && overlaps(item.screenBounds, local.screenBounds!)) {
          inFront.push(item);
        }
      }
    }
    if (clipped) this.ctx.restore();
    if (local && inFront.length > 0) this.drawSilhouetteBehind(local, inFront, timeSec);

    // 3. Occlusion and the part of the world above it.
    if (overlay) this.drawPlate(overlay);
    for (const item of above) {
      if (!kissHaloDrawn && kissMidScreen && kissSample && item.kind === 'player') {
        drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample, kissOcclusionScale);
        kissHaloDrawn = true;
      }
      this.drawItem(item, timeSec, wallNowMs, frameNowMs);
    }
    if (kissMidScreen && kissSample) {
      if (!kissHaloDrawn) {
        drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample, kissOcclusionScale);
      }
      drawKissParticles(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample, kissOcclusionScale);
    }
    for (const item of foreground) this.drawItem(item, timeSec, wallNowMs, frameNowMs);

    const activeScratchCount = scene.players.length + scene.pets.length + scene.furniture.length;
    if (this.depthScratches.size > activeScratchCount) {
      const activeKeys = new Set<string>([
        ...scene.players.map(actorKey),
        ...scene.pets.map(actorKey),
        ...scene.furniture.map((prop) => `furn:${prop.id}`),
      ]);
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
    this.furnitureTints.clear();
    this.cache.clear();
    this.nb3Cache.clear();
    this.petNb3Cache.clear();
    this.emojiCache.clear();
    this.moodTransitions.clear();
    this.floor = undefined;
    this.paintedDepthMap = undefined;
    this.modular?.clear();
    this.modular = undefined;
    this.modularShown = false;
    this.silhouette = undefined;
    this.depthScratches.clear();
    this.walkCycles.clear();
    this.anchors = [];
    this.petAnchors = [];
    this.hitBoxes = [];
    this.ownMoodBadgeBounds = null;
  }
}
