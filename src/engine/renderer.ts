import type { WardrobeCatalog } from '@/data/wardrobeCatalog';
import { FURNITURE_NB3_PRELOAD_URLS } from '@/features/build/nb3Furniture';
import {
  drawKissBlush, drawKissGlowBehind, drawKissParticles, sampleKissAnimation, type KissAnimationSample,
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
  buildFurnitureDrawable, furnitureSpritePending, paintFurniture, paintFurnitureSprite,
  resolveFurnitureSpriteUrl, sameFurnitureVisualProps, unionBounds,
  type FurnitureDrawable, type FurnitureTintEntry,
} from './furnitureArt';
import { drawHeldFootprint, heldOffset, sameHeld } from './heldItem';
import { RetryingImageSet, type LoadStatus } from './imageRetry';
import {
  clampZoom, ELEVATION_STEP_PX, fitZoom, footprintToAABB, MIN_ZOOM, pickTileAtScreen,
  projectAABBToScreenBounds, scaleWorldPx, screenToWorld, TILE_HEIGHT, TILE_WIDTH, worldToScreen,
  type CameraState, type ScreenPoint, type WorldPoint,
} from './isoMath';
import { furnitureSpriteId } from './layout/resolve';
import {
  CHANGE_MARGIN, ModularHubArt, overlaps, type DeviceOrigin, type MapDrawable, type OrderedAnimatedEntry,
} from './modularHubArt';
import {
  composeDeckAlpha, DECK_PICK_SOLID_ALPHA, deckAlphaFromProgress, deckLevelIdSet, deckLevelsOf,
  deckSilhouetteWeight, isActorOnDeck, mustPrecede, stepDeckFade, underDeckLevelIds,
  type DeckLayerPartition,
} from './mezzanineFade';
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
  type ImageLoader, type ImageLoadInit, type PixelContext, type SpriteImage,
} from './paperDoll';
import { advanceWalkCycle, sampleLivingMotion, type WalkCycle } from './pathfinding';
import {
  isValidPetNb3Sheet, PET_NB3_CELL_HEIGHT, PET_NB3_CELL_WIDTH, PET_NB3_FOOT_X, PET_NB3_FOOT_Y,
  PET_SHADOW_ELLIPSE_RATIO, PET_SPRITE_MANIFEST, petNb3SheetCell, resolvePetSheetUrl,
} from './petSprites';
import { block, logical } from './pixelBlock';
import type { RoomAnimationFrame } from './roomAnimation';
import { intersectBounds, paintBoundsOf, swappedAreas, type StillDrawable } from './stillRoom';
import { stairUnder } from './sunlitHubLevel';
import type {
  HeldItem, ModularWorldLayout, PetAnchor, PetEntity, PickTileOptions, PlayerEntity, RenderableItem,
  ScreenBounds, SpeechAnchor, WorldSceneState,
} from './types';

/**
 * Maximum default device pixel ratio for the main canvas backing store.
 * At DPR 3, drawing the same view costs 2.25 times as many pixels as at DPR 2.
 * Callers can still request a specific backing resolution.
 */
export const MAX_RENDER_DPR = 2;

/** Behind a plain grid, and behind everything until the room is there and brings its own. */
const FALLBACK_BACKDROP = '#201815';
/** Share of the viewport that the opening view may fill. The rest is margin for the HUD. */
const OPENING_FILL = 0.92;
/** The chat bar covers the bottom edge, so the room sits a little above the middle. */
const ROOM_MIDDLE_Y = 0.495;
/** How fast the camera closes in on its target, per second. */
const ZOOM_RATE = 14;
const FOLLOW_RATE = 9;
/** How fast an item in hand is lifted higher, per second. */
const LIFT_RATE = 18;
/** One notch of a mouse wheel is about 100 pixels. */
const WHEEL_ZOOM_PER_PX = 0.0015;
/** In sprite pixels, a little wider than the shoes. */
const SHADOW_RADIUS = 15;
/** Opacity of the see-through silhouette of the local player behind a wall/prop. */
const OCCLUDED_SILHOUETTE_ALPHA = 0.35;
/** From this alpha value on, a pixel in front of a pet hides it from taps. */
const SOLID_ALPHA = 128;

/** Ratio between the 128px NB3 pet cell and the legacy 64px procedural cell grid. */
const PET_LEGACY_CELL_RATIO = PET_NB3_CELL_WIDTH / CELL_SIZE;
/** Minimum touch target size (in CSS pixels) for tapping pets on mobile. */
const PET_MIN_TOUCH_TARGET_PX = 44;
/** Duration (seconds) of the canvas-native pat heart burst animation. */
const PET_HEART_BURST_DURATION_SEC = 1.3;
/** Fade duration (ms) for a dying pet body during portal_descent. */
const PET_PORTAL_FADE_MS = 750;
/** Floating ephemeral mood badge animation parameters (world-pixel geometry in moodBadgeMetrics). */
const MOOD_BADGE_BOB_AMP = 2.6;
const MOOD_BADGE_BOB_SPEED = 2.1;
const MOOD_BADGE_POP_MS = 260;
const MOOD_BADGE_TUCK_MS = 180;

/**
 * Remaining pet sheets (all default and variant sheets reachable via `resolvePetSheetUrl`)
 * and all NB3 furniture sprites warmed lazily in the background once the room is shown.
 */
const BACKGROUND_WARMUP_URLS = [...new Set([
  ...Object.values(PET_SPRITE_MANIFEST).flatMap(spec => [spec.defaultSheetUrl, ...Object.values(spec.sheets)]),
  ...FURNITURE_NB3_PRELOAD_URLS,
].filter((url): url is string => Boolean(url)))];
/** Max sprites requested per idle slice during background warm-up so slow links stay responsive. */
const WARMUP_BATCH_SIZE = 2;
/** Ceiling for requestIdleCallback so continuous animation frames cannot starve warm-up. */
const WARMUP_IDLE_TIMEOUT_MS = 2000;
/** Initial fallback delay (ms) when requestIdleCallback is unavailable (e.g. Safari). */
const WARMUP_INITIAL_DELAY_MS = 1000;
/** Pause (ms) between fallback warm-up batches so active frames keep priority. */
const WARMUP_STEP_DELAY_MS = 32;

type WarmupHandle =
  | { kind: 'idle'; id: number }
  | { kind: 'timeout'; id: ReturnType<typeof setTimeout> };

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
  item: Drawable;
  /** Dying pets are non-interactive. */
  interactive: boolean;
  /** True when the actor sits on a mezzanine deck faded below the solid picking threshold. */
  onFadedDeck: boolean;
}

interface PetDeathVisual {
  rotateRad: number;
  sinkPx: number;
  alpha: number;
}

function getPetDeathVisual(pet: PetEntity): PetDeathVisual | null {
  const stage = pet.deathStage;
  if (!stage || stage === 'alive') return null;
  if (stage === 'gone') {
    return { rotateRad: Math.PI / 2, sinkPx: 14, alpha: 0 };
  }
  const elapsed = Math.max(0, pet.deathElapsedMs ?? 0);
  if (stage === 'lightning') {
    if (elapsed < 280) {
      const t = elapsed / 280;
      return { rotateRad: ((-10 * Math.PI) / 180) * t, sinkPx: 0, alpha: 1 };
    }
    if (elapsed < 950) {
      const t = (elapsed - 280) / (950 - 280);
      return { rotateRad: ((-10 + 100 * t) * Math.PI) / 180, sinkPx: 4 * t, alpha: 1 };
    }
    return { rotateRad: Math.PI / 2, sinkPx: 4, alpha: 1 };
  }
  if (stage === 'reaper') return { rotateRad: Math.PI / 2, sinkPx: 4, alpha: 1 };
  if (stage === 'portal_descent') {
    const t = clamp(elapsed / PET_PORTAL_FADE_MS, 0, 1);
    return { rotateRad: Math.PI / 2, sinkPx: 4 + 10 * t, alpha: 1 - t };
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
  /**
   * Called on the first frame, and whenever the state of the room changes. It is ready
   * after the first frame that shows all of it. See `retryRoom` for what to do after a failure.
   */
  onRoomStatus?: (status: LoadStatus) => void;
}

/** World pixels around an actor or a kiss in which their shadows and effects stay. */
const REPAINT_MARGIN = 20;
const KISS_REPAINT_RADIUS = 80;
/** Vertical reach above kiss ground midpoint covering the glow halo and rising particles. */
const KISS_REPAINT_TOP = 215;

type PlayerDrawable = RenderableItem & { kind: 'player'; entity: PlayerEntity };

type Drawable =
  | FurnitureDrawable
  | MapDrawable
  | PlayerDrawable
  | (RenderableItem & { kind: 'pet'; entity: PetEntity; sheet: SpriteImage | null });

type ActorDrawable = Extract<Drawable, { kind: 'player' | 'pet' }>;

/** Conservative logical repaint bounds for a live actor, including pet flight shadow and effects. */
function liveActorBounds(item: ActorDrawable): ScreenBounds {
  const base = item.screenBounds!;
  if (item.kind !== 'pet') return base;
  const pet = item.entity;
  const spec = PET_SPRITE_MANIFEST[pet.species];
  const groundZ = pet.groundZ ?? pet.position.z;
  const shadowPt = worldToScreen({ x: pet.position.x, y: pet.position.y, z: groundZ }, logical);
  const rx = spec.shadowRadiusX;
  const ry = rx * PET_SHADOW_ELLIPSE_RATIO;
  let bounds = unionBounds(base, {
    left: shadowPt.x - rx,
    right: shadowPt.x + rx,
    top: shadowPt.y - ry,
    bottom: shadowPt.y + ry,
  });
  if (pet.heartBurstAtMs !== undefined || pet.action === 'sleep') {
    const unitScale = spec.renderScale * PET_LEGACY_CELL_RATIO;
    const bodyPt = worldToScreen(
      { x: pet.position.x, y: pet.position.y, z: groundZ + Math.max(0, pet.arcOffsetZ ?? 0) },
      logical,
    );
    bounds = unionBounds(bounds, {
      left: bodyPt.x - 24 * unitScale,
      right: bodyPt.x + 28 * unitScale,
      top: bodyPt.y - 44 * unitScale - 52,
      bottom: bodyPt.y,
    });
  }
  return bounds;
}

function actorItem(entity: PlayerEntity | PetEntity, sheet: SpriteImage | null): ActorDrawable {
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
    return { kind: 'pet', id: 'pet/' + entity.id, entity, sheet, aabb, screenBounds };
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
function isSeeThrough(item: Drawable): item is PlayerDrawable {
  return item.kind === 'player' && item.entity.isLocal === true;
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
  /** Requests still in flight in this hub, including the current warm-up batch. */
  private pendingImages = 0;
  private readonly gestures: HTMLElement;
  private anchors: SpeechAnchor[] = [];
  private petAnchors: PetAnchor[] = [];
  private hitBoxes: ActorHitBox[] = [];
  private ownMoodBadgeBounds: ScreenBounds | null = null;
  /** Everything on the last frame that can hide something else, back to front. */
  private drawn: Drawable[] = [];
  /** A single pixel, to look up what covers a pet. */
  private probe?: PixelContext | null;
  /** The room of the scene, if it has one. Nothing is drawn until all of its images are there. */
  private modular?: ModularHubArt;
  private roomImages?: RetryingImageSet;
  private modularShown = false;
  private reportedStatus?: LoadStatus;
  /** What covers the local player, and the local player cut to it. */
  private silhouette?: {
    cover: HTMLCanvasElement | OffscreenCanvas;
    coverCtx: PixelContext;
    body: HTMLCanvasElement | OffscreenCanvas;
    bodyCtx: PixelContext;
  };
  /** Reusable offscreen layer composite buffer for unified deck-alpha and above-layer actor rendering. */
  private layerScratch?: {
    canvas: HTMLCanvasElement | OffscreenCanvas;
    ctx: PixelContext;
  };
  /** Per-mezzanine-level fade progress in [0, 1] (0 = solid, 1 = faded under deck). */
  private readonly deckFadeProgress = new Map<string, number>();
  /** False until the first ready frame of the current hub initializes fade progress without a startup flash. */
  private deckFadeInitialized = false;
  /** Mezzanine level IDs currently fading (progress > 0) for this frame. */
  private activeFadingDeckLevels: ReadonlySet<string> = new Set();
  /** Effective composed opacity of the fading mezzanine deck for this frame. */
  private activeDeckAlpha = 1;
  /** Static drawable IDs belonging to the fading mezzanine deck for this frame (for picking & silhouette). */
  private activeDeckStaticIds: ReadonlySet<string> = new Set();
  /** Cached variant-tinted furniture bitmaps keyed by `${catalogId}:${variantId}`. */
  private readonly furnitureTints = new Map<string, FurnitureTintEntry>();
  /** Incremented on hub change or destroy so stale async image loads never settle into a new room. */
  private imageLoadGeneration = 0;
  /** Incremented whenever any entry in `this.images` transitions state (loading -> ready/failed). */
  private imageVersion = 0;
  /** Background warm-up state for remaining pet sheets and furniture sprites after roomReady. */
  private warmupGeneration = 0;
  private warmupStarted = false;
  private warmupIndex = 0;
  private warmupHandle?: WarmupHandle;
  /** Snapshot keys because the simulation may mutate its pet list in place. */
  private requestedPets: Pick<PetEntity, 'species' | 'variant'>[] = [];
  /** Last reconciled static furniture drawables, reused across steady frames. */
  private preparedFurniture: FurnitureDrawable[] = [];
  private preparedFurnitureById = new Map<string, FurnitureDrawable>();
  private lastFurnitureImageVersion = -1;
  private syncedModular?: ModularHubArt;
  private lastSyncedFurniture?: readonly FurnitureDrawable[];
  /** The stride of every actor in the scene, by actorKey. */
  private walkCycles = new Map<string, WalkCycle>();
  private readonly shadowGradients = new WeakMap<PixelContext, CanvasGradient>();
  /** What the canvas for the item in hand shows, and from where. */
  private heldFrame?: { canvas: HTMLCanvasElement; held: HeldItem; origin: DeviceOrigin; complete: boolean; lift: number; at: number };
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

  /**
   * Replace the floorHeightmap/stairs arrays when their contents change. Another layout of
   * the same hub is swapped in place: the room stays on screen, and so does the camera.
   */
  setScene(scene: WorldSceneState) {
    const changedHub = this.scene.hubId !== scene.hubId;
    const prevFurniture = this.scene.furniture;
    const prevPets = this.scene.pets;
    this.scene = scene;
    if (!changedHub) {
      const layout = scene.modularLayout;
      if (this.modular?.layout !== layout) {
        if (this.modular && layout) this.updateRoom(this.modular, layout);
        else this.loadRoom();
      }
      this.modular?.setFaded(scene.faded);
      if (scene.furniture !== prevFurniture) {
        this.requestFurnitureSprites();
      }
      if (scene.pets !== prevPets) this.requestPetSprites();
      return;
    }
    this.imageLoadGeneration++;
    this.imageVersion++;
    this.images.clear();
    this.pendingImages = 0;
    this.furnitureTints.clear();
    this.preparedFurniture = [];
    this.preparedFurnitureById.clear();
    this.lastFurnitureImageVersion = -1;
    this.syncedModular = undefined;
    this.lastSyncedFurniture = undefined;
    this.nb3Cache.clear();
    this.petNb3Cache.clear();
    this.floor = undefined;
    this.requestedPets = [];
    this.walkCycles.clear();
    this.moodTransitions.clear();
    this.deckFadeProgress.clear();
    this.deckFadeInitialized = false;
    this.activeFadingDeckLevels = new Set();
    this.activeDeckAlpha = 1;
    this.activeDeckStaticIds = new Set();
    this.ownMoodBadgeBounds = null;
    this.opening = true;
    this.following = true;
    this.loadScene();
    this.resize(this.width, this.height, this.dpr);
  }

  private requestPetSprites() {
    const { pets } = this.scene;
    for (let i = 0; i < pets.length; i++) {
      const { species, variant } = pets[i]!;
      const prev = this.requestedPets[i];
      if (prev?.species === species && prev.variant === variant) continue;
      this.image(resolvePetSheetUrl(species, variant) ?? undefined);
      this.requestedPets[i] = { species, variant };
    }
    this.requestedPets.length = pets.length;
  }

  private requestFurnitureSprites(furniture: HeldItem['furniture'] = this.scene.furniture) {
    for (const prop of furniture) {
      this.image(resolveFurnitureSpriteUrl(prop));
    }
  }

  private loadScene() {
    for (const url of [NB3_MALE_SHEET_URL, NB3_FEMALE_SHEET_URL]) {
      this.image(url);
    }
    this.requestPetSprites();
    this.requestFurnitureSprites();
    this.loadRoom();
  }

  private loadRoom() {
    const layout = this.scene.modularLayout;
    this.cancelWarmup();
    this.roomImages?.dispose();
    this.modular?.clear();
    this.modularShown = false;
    this.syncedModular = undefined;
    this.lastSyncedFurniture = undefined;
    this.heldFrame = undefined;
    this.deckFadeProgress.clear();
    this.deckFadeInitialized = false;
    this.activeFadingDeckLevels = new Set();
    this.activeDeckAlpha = 1;
    this.activeDeckStaticIds = new Set();
    const images = layout && new RetryingImageSet(layout.requiredUrls, this.options.imageLoader ?? loadImage);
    this.roomImages = images;
    this.modular = layout && new ModularHubArt(layout, url => images?.get(url), this.options.canvasFactory);
    this.modular?.setFaded(this.scene.faded);
  }

  /** Only the first shown frame and the last request to settle can queue another batch. */
  private scheduleWarmupStep() {
    if (this.destroyed || !this.warmupStarted || this.warmupHandle || this.pendingImages > 0 ||
        this.warmupIndex >= BACKGROUND_WARMUP_URLS.length) return;
    const generation = this.warmupGeneration;
    const run = () => {
      if (generation !== this.warmupGeneration) return;
      this.warmupHandle = undefined;
      // A foreground request may have started since the callback was scheduled.
      if (this.pendingImages > 0) return;
      let requested = 0;
      while (this.warmupIndex < BACKGROUND_WARMUP_URLS.length && requested < WARMUP_BATCH_SIZE) {
        const url = BACKGROUND_WARMUP_URLS[this.warmupIndex++]!;
        if (this.images.has(url)) continue;
        this.image(url, { fetchPriority: 'low' });
        requested++;
      }
    };
    if (typeof globalThis.requestIdleCallback === 'function') {
      const id = globalThis.requestIdleCallback(run, { timeout: WARMUP_IDLE_TIMEOUT_MS });
      this.warmupHandle = { kind: 'idle', id };
    } else {
      const delay = this.warmupIndex === 0 ? WARMUP_INITIAL_DELAY_MS : WARMUP_STEP_DELAY_MS;
      this.warmupHandle = { kind: 'timeout', id: setTimeout(run, delay) };
    }
  }

  private cancelWarmup() {
    this.warmupGeneration++;
    this.warmupStarted = false;
    this.warmupIndex = 0;
    const handle = this.warmupHandle;
    this.warmupHandle = undefined;
    if (!handle) return;
    if (handle.kind === 'idle') {
      if (typeof globalThis.cancelIdleCallback === 'function') {
        globalThis.cancelIdleCallback(handle.id);
      }
    } else {
      clearTimeout(handle.id);
    }
  }

  /** The next frame shows the new layout. A sprite that was not needed before appears once it has loaded. */
  private updateRoom(modular: ModularHubArt, layout: ModularWorldLayout) {
    this.roomImages?.require(layout.requiredUrls);
    modular.updateLayout(layout);
  }

  /** Whether the room can be seen. A plain grid needs no images and always can. */
  get roomReady(): boolean {
    return !this.modular || this.modularShown;
  }

  /** Asks again for the images that are missing after the room has failed to load. */
  retryRoom() {
    this.roomImages?.retry();
    this.reportRoom();
  }

  private reportRoom() {
    if (!this.roomImages) return;
    const status = this.modularShown ? 'ready' : this.roomImages.status;
    if (status === this.reportedStatus) return;
    this.reportedStatus = status;
    this.options.onRoomStatus?.(status);
  }

  /**
   * Reconciles `scene.furniture` at the frame boundary, reusing unchanged drawables and
   * rebuilding only items whose visual properties or resolved image state changed.
   */
  private reconcileFurniture(): readonly FurnitureDrawable[] {
    const incoming = this.scene.furniture;
    const fadedSet = this.scene.faded;
    const prev = this.preparedFurniture;
    const imagesChanged = this.imageVersion !== this.lastFurnitureImageVersion;

    if (!imagesChanged && incoming.length === prev.length) {
      let unchanged = true;
      for (let i = 0; i < incoming.length; i++) {
        const prop = incoming[i]!;
        const faded = Boolean(fadedSet?.has(furnitureSpriteId(prop.id)));
        if (!sameFurnitureVisualProps(prev[i]!.entity, prop) || Boolean(prev[i]!.faded) !== faded) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) return prev;
    }

    const factory = this.options.canvasFactory ?? createCanvas;
    const lookupImage = (url?: string) => this.image(url);
    const next: FurnitureDrawable[] = new Array(incoming.length);
    const nextById = new Map<string, FurnitureDrawable>();
    let sameList = incoming.length === prev.length;

    for (let i = 0; i < incoming.length; i++) {
      const prop = incoming[i]!;
      const faded = Boolean(fadedSet?.has(furnitureSpriteId(prop.id)));
      const existing = this.preparedFurnitureById.get(prop.id);
      let drawable: FurnitureDrawable;
      if (
        existing &&
        !nextById.has(prop.id) &&
        sameFurnitureVisualProps(existing.entity, prop) &&
        Boolean(existing.faded) === faded &&
        (!imagesChanged || this.image(existing.spriteUrl) === existing.rawSprite)
      ) {
        drawable = existing;
      } else {
        drawable = buildFurnitureDrawable(prop, lookupImage, this.furnitureTints, factory, faded);
      }
      next[i] = drawable;
      nextById.set(prop.id, drawable);
      if (sameList && prev[i] !== drawable) sameList = false;
    }

    this.lastFurnitureImageVersion = this.imageVersion;
    if (sameList) return prev;
    this.preparedFurniture = next;
    this.preparedFurnitureById = nextById;
    return next;
  }

  private resolveValidNb3Layer(url: string | null): SpriteImage | null {
    if (!url) return null;
    const img = this.image(url);
    return isValidNb3Sheet(img) ? img : null;
  }

  /** A garment is used only once its skin mask is ready, so no untinted skin flashes up. */
  private resolveNb3Garment(
    url: string | null,
    skinUrl: string | null,
  ): { sheet: SpriteImage | null; skin: SpriteImage | null } {
    const sheet = this.resolveValidNb3Layer(url);
    const skin = this.resolveValidNb3Layer(skinUrl);
    return skinUrl && !skin ? { sheet: null, skin: null } : { sheet, skin };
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
    const { sheet: bottom, skin: bottomSkin } = this.resolveNb3Garment(
      layerUrls.bottom,
      layerUrls.bottomSkin,
    );
    const { sheet: top, skin: topSkin } = this.resolveNb3Garment(layerUrls.top, layerUrls.topSkin);
    const shoes = this.resolveValidNb3Layer(layerUrls.shoes);
    const hairFrontLoaded = this.resolveValidNb3Layer(layerUrls.hairFront);
    const hairFront = baseSheet === preferred ? hairFrontLoaded : null;
    const accessory = this.resolveValidNb3Layer(layerUrls.accessory);

    const hasLayers = Boolean(bottom || top || shoes || hairFront || accessory);
    const layers: Nb3LayerSheets | undefined = hasLayers
      ? { bottom, bottomSkin, top, topSkin, shoes, hairFront, accessory }
      : undefined;
    return this.nb3Cache.getSheet(baseSheet, player.outfit, layers);
  }

  /** Undefined defers the whole actor. Only missing or unusable art gets a procedural body. */
  private petNb3Sheet(pet: PetEntity): SpriteImage | null | undefined {
    const url = resolvePetSheetUrl(pet.species, pet.variant);
    if (!url) return null;
    const sheet = this.image(url);
    if (sheet === undefined) return undefined;
    if (!isValidPetNb3Sheet(sheet)) return null;
    return this.petNb3Cache.getSheet(sheet, pet.species, pet.variant);
  }

  resize(
    width = this.canvas.clientWidth || this.canvas.width / this.dpr,
    height = this.canvas.clientHeight || this.canvas.height / this.dpr,
    dpr = Math.min(MAX_RENDER_DPR, globalThis.devicePixelRatio || 1),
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
    const crisp = Math.floor(zoom * dpr) / dpr;
    this.openingZoom = crisp > zoom * 0.87 ? crisp : zoom;
    if (this.opening) this.view.zoom = this.targetZoom = this.openingZoom;
    else this.targetZoom = this.clampZoom(this.targetZoom);
    this.moveCamera(0);
  }

  /** What the camera keeps in view, in world pixels around tile (0, 0). */
  private room(): ScreenBounds {
    const { modularLayout, gridWidth, gridHeight } = this.scene;
    return modularLayout?.bounds ?? projectAABBToScreenBounds({
      xMin: 0, xMax: gridWidth, yMin: 0, yMax: gridHeight, zMin: 0, zMax: elevations(this.scene).max + 2,
    }, logical);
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

  /**
   * The tile that is seen at a point of the canvas. Null next to the room, and until it can be seen.
   * With `throughDeck`, a floor that lies above another one is looked through wherever there is a
   * floor behind it. Whoever asks decides: walking goes by `deckSeeThrough`, and build mode by the
   * floor that is being arranged.
   */
  pickTile(screen: ScreenPoint, { throughDeck = false }: PickTileOptions = {}): WorldPoint | null {
    if (!this.roomReady) return null;
    const { gridWidth, gridHeight, floorHeightmap, stairs, modularLayout } = this.scene;
    const base = this.screenToWorld(screen);
    const { min, max } = elevations(this.scene);
    const pick = (heightAt: (x: number, y: number) => number) =>
      pickTileAtScreen(screen, this.view, heightAt, max, gridWidth, gridHeight, min);
    const topHeight = (x: number, y: number) => {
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
    };
    const under = modularLayout?.underHeightmap;
    if (!under) return pick(topHeight);
    const underHeight = (x: number, y: number) => under[y]?.[x] ?? NaN;
    if (throughDeck) {
      const through = pick((x, y) => {
        const height = underHeight(x, y);
        return Number.isFinite(height) ? height : topHeight(x, y);
      });
      if (through) return through;
    }
    // Below a mezzanine there is a second floor. The higher of the two hides the other.
    const top = pick(topHeight);
    const below = pick(underHeight);
    return below && (!top || below.z > top.z) ? below : top;
  }

  /** Whether the mezzanine has faded so far that a tap on it means what is below. */
  get deckSeeThrough(): boolean {
    return this.activeDeckAlpha < DECK_PICK_SOLID_ALPHA;
  }

  /** Whether an actor is on a mezzanine that is looked through. A tap goes past them, to the floor below. */
  isLookedThrough(actor: Pick<PlayerEntity, 'position'> | PetEntity): boolean {
    const layout = this.scene.modularLayout;
    return this.deckSeeThrough && layout !== undefined &&
      isActorOnDeck(actor, layout, this.activeFadingDeckLevels);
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
   * Pass 2 applies a 44x44 CSS-px minimum mobile touch target around interactive pets.
   * A pet that is hidden behind something solid at that point is never hit.
   * Faded mezzanine deck geometry and actors on a faded deck do not block picking pets underneath.
   */
  pickPet(screen: ScreenPoint): string | null {
    // Pass 1: Strict visual bounds — foreground solid players block taps onto pets behind them.
    for (let i = this.hitBoxes.length - 1; i >= 0; i--) {
      const box = this.hitBoxes[i]!;
      if (box.onFadedDeck || !pointInBounds(box.tight, screen)) continue;
      if (box.kind === 'player') return null;
      if (box.interactive && !this.isCovered(box.item, screen)) return box.id;
    }

    // Pass 2: 44 CSS-px minimum touch forgiveness. What counts is the closest part of the pet.
    for (let i = this.hitBoxes.length - 1; i >= 0; i--) {
      const { kind, interactive, onFadedDeck, padded, tight, item, id } = this.hitBoxes[i]!;
      if (kind !== 'pet' || !interactive || onFadedDeck || !pointInBounds(padded, screen)) continue;
      const closest = {
        x: clamp(screen.x, tight.left, tight.right), y: clamp(screen.y, tight.top, tight.bottom),
      };
      if (!this.isCovered(item, closest, screen)) return id;
    }

    return null;
  }

  /**
   * Whether the room or a piece of furniture hides an actor at a point of the canvas. Paints
   * only what was drawn in front of it there, and only one pixel, so ask on input and not on
   * every frame. Faded mezzanine deck objects are treated as non-solid while the deck is faded.
   */
  private isCovered(actor: Drawable, { x, y }: ScreenPoint, tap?: ScreenPoint): boolean {
    const { view, dpr } = this;
    const { scale, originX, originY } = this.deviceOrigin();
    const point = { x: (x - view.originX) / view.zoom, y: (y - view.originY) / view.zoom };
    const tapPoint = tap && { x: (tap.x - view.originX) / view.zoom, y: (tap.y - view.originY) / view.zoom };
    const ignoreFadedDeck = this.deckSeeThrough;
    const inFront: (MapDrawable | FurnitureDrawable)[] = [];
    for (let i = this.drawn.indexOf(actor) + 1; i < this.drawn.length; i++) {
      const item = this.drawn[i]!;
      if (item.kind !== 'map_object' && item.kind !== 'furniture') continue;
      if (ignoreFadedDeck && this.activeDeckStaticIds.has(item.id)) continue;
      const overlaps = pointInBounds(item.screenBounds!, point);
      // Until there are pixels to probe, protect the projected sprite at both the
      // actual tap and the closest point used for a padded mobile hit.
      if (item.kind === 'furniture' && furnitureSpritePending(item)) {
        if (overlaps || (tapPoint && pointInBounds(item.screenBounds, tapPoint))) return true;
      } else if (overlaps) {
        inFront.push(item);
      }
    }
    if (inFront.length === 0) return false;
    const probe = this.probe ??= getPixelContext((this.options.canvasFactory ?? createCanvas)(1, 1));
    if (!probe) return false;
    const origin = { scale, originX: originX - Math.floor(x * dpr), originY: originY - Math.floor(y * dpr) };
    const pixel = {
      left: -origin.originX / scale, right: (1 - origin.originX) / scale,
      top: -origin.originY / scale, bottom: (1 - origin.originY) / scale,
    };
    probe.setTransform(1, 0, 0, 1, 0, 0);
    probe.clearRect(0, 0, 1, 1);
    probe.imageSmoothingEnabled = false;
    probe.setTransform(scale, 0, 0, scale, origin.originX, origin.originY);
    for (const item of inFront) {
      if (item.kind === 'map_object') this.modular?.draw(probe, item, origin, [pixel]);
      else if (item.kind === 'furniture') paintFurnitureSprite(probe, item, !this.modular);
    }
    return probe.getImageData(0, 0, 1, 1).data[3]! >= SOLID_ALPHA;
  }

  private image(url?: string, init?: ImageLoadInit) {
    if (!url || this.destroyed) return null;
    if (!this.images.has(url)) {
      this.images.set(url, undefined);
      this.pendingImages++;
      const gen = this.imageLoadGeneration;
      const settle = (image: SpriteImage | null) => {
        if (this.destroyed || this.imageLoadGeneration !== gen || !this.images.has(url)) return;
        this.images.set(url, image);
        this.imageVersion++;
        this.pendingImages--;
        if (this.pendingImages === 0) this.scheduleWarmupStep();
      };
      const loader = this.options.imageLoader ?? loadImage;
      (init ? loader(url, init) : loader(url)).then(settle, () => settle(null));
    }
    return this.images.get(url);
  }

  private drawGridFloor() {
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

  private ensureShadowGradient(targetCtx: PixelContext) {
    let gradient = this.shadowGradients.get(targetCtx);
    if (!gradient) {
      gradient = targetCtx.createRadialGradient(0, 0, 0, 0, 0, SHADOW_RADIUS);
      gradient.addColorStop(0, 'rgba(32, 18, 12, 0.38)');
      gradient.addColorStop(0.5, 'rgba(32, 18, 12, 0.24)');
      gradient.addColorStop(0.82, 'rgba(32, 18, 12, 0.08)');
      gradient.addColorStop(1, 'rgba(32, 18, 12, 0)');
      this.shadowGradients.set(targetCtx, gradient);
    }
    return gradient;
  }

  private drawShadow(targetCtx: PixelContext, x: number, y: number, strideLiftPx = 0) {
    const gradient = this.ensureShadowGradient(targetCtx);
    const liftFactor = Math.max(0.86, 1 - strideLiftPx * 0.05);
    targetCtx.save();
    targetCtx.translate(x, y);
    targetCtx.scale(AVATAR_SCALE * liftFactor, (AVATAR_SCALE / 2) * liftFactor);
    targetCtx.fillStyle = gradient;
    targetCtx.beginPath();
    targetCtx.arc(0, 0, SHADOW_RADIUS, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.restore();
  }

  /** Grounded 2:1 isometric contact shadow for pets, scaled by species and attenuated by arcOffsetZ. */
  private drawPetShadow(targetCtx: PixelContext, x: number, y: number, pet: PetEntity, strideLiftWorldPx: number) {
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

    const gradient = this.ensureShadowGradient(targetCtx);
    const rx = spec.shadowRadiusX * scale;
    const ry = spec.shadowRadiusX * PET_SHADOW_ELLIPSE_RATIO * scale;
    targetCtx.save();
    targetCtx.globalAlpha = alpha;
    targetCtx.translate(x, y);
    targetCtx.scale(rx / SHADOW_RADIUS, ry / SHADOW_RADIUS);
    targetCtx.fillStyle = gradient;
    targetCtx.beginPath();
    targetCtx.arc(0, 0, SHADOW_RADIUS, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.restore();
  }

  private drawPetSprite(
    targetCtx: PixelContext,
    pet: PetEntity,
    nb3: SpriteImage | null,
    x: number,
    y: number,
    scale: number,
    motion: ReturnType<typeof sampleLivingMotion>,
    deathVisual: PetDeathVisual | null,
  ) {
    if (deathVisual && deathVisual.alpha <= 0) return;

    const prevSmooth = targetCtx.imageSmoothingEnabled;
    const prevQuality = targetCtx.imageSmoothingQuality;
    targetCtx.save();
    targetCtx.globalCompositeOperation = 'source-over';
    // Living pets MUST ALWAYS draw at globalAlpha = 1.0 (never translucent / see-through on their target layer).
    targetCtx.globalAlpha = deathVisual ? clamp(deathVisual.alpha, 0, 1) : 1;

    if (deathVisual && (deathVisual.rotateRad !== 0 || deathVisual.sinkPx !== 0)) {
      const unitScale = scale * PET_LEGACY_CELL_RATIO;
      const pivotX = x;
      const pivotY = y - 16 * unitScale;
      targetCtx.translate(pivotX, pivotY + deathVisual.sinkPx * unitScale);
      if (typeof targetCtx.rotate === 'function') {
        targetCtx.rotate(deathVisual.rotateRad);
      }
      targetCtx.translate(-pivotX, -pivotY);
    }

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

  private drawPlayerSprite(
    targetCtx: PixelContext,
    player: PlayerEntity,
    x: number,
    y: number,
    motion: ReturnType<typeof sampleLivingMotion>,
  ) {
    const cellSize = CELL_SIZE * AVATAR_SCALE;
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
        x - NB3_FOOT_X * NB3_RENDER_SCALE,
        y - NB3_FOOT_Y * NB3_RENDER_SCALE,
        NB3_CELL_WIDTH * NB3_RENDER_SCALE,
        NB3_CELL_HEIGHT * NB3_RENDER_SCALE,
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

  /** The local player shines through whatever pieces of the room were drawn on top of them. */
  private drawSilhouetteBehind(
    item: PlayerDrawable,
    inFront: readonly { piece: MapDrawable; weight: number; ignoreFaded?: boolean }[],
    timeSec: number,
  ) {
    if (!this.modular) return;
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
      target.globalAlpha = 1;
      target.imageSmoothingEnabled = false;
      target.clearRect(0, 0, width, height);
      target.setTransform(scale, 0, 0, scale, origin.originX, origin.originY);
    }
    const area = {
      left: -origin.originX / scale, right: (width - origin.originX) / scale,
      top: -origin.originY / scale, bottom: (height - origin.originY) / scale,
    };
    for (const { piece, weight, ignoreFaded } of inFront) {
      if (weight <= 0) continue;
      if (weight < 1) {
        coverCtx.save();
        coverCtx.globalAlpha = weight;
        this.modular.draw(coverCtx, piece, origin, [area], Boolean(ignoreFaded));
        coverCtx.restore();
      } else {
        this.modular.draw(coverCtx, piece, origin, [area], Boolean(ignoreFaded));
      }
    }

    const player = item.entity;
    const motion = sampleLivingMotion(
      timeSec, player.animPhaseOffset, player.action === 'walk', this.walkCycles.get(actorKey(player)));
    const p = worldToScreen(player.position, logical);
    this.drawPlayerSprite(
      bodyCtx, player, this.snap(p.x), this.snap(p.y - motion.strideLiftPx * AVATAR_SCALE), motion);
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

  private ensureLayerScratch(width: number, height: number) {
    const old = this.layerScratch;
    if (old && old.canvas.width >= width && old.canvas.height >= height) return old;
    const factory = this.options.canvasFactory ?? createCanvas;
    const canvas = factory(
      Math.max(width, old?.canvas.width ?? 0),
      Math.max(height, old?.canvas.height ?? 0),
    );
    const ctx = getPixelContext(canvas);
    this.layerScratch = canvas && ctx && typeof ctx.clip === 'function' ? { canvas, ctx } : undefined;
    return this.layerScratch;
  }

  /**
   * Draws a Sims-style warm frosted halo pill + bottom pointer pip floating above a player.
   * Depth-sorted inside `drawItem()`, reduced-motion safe, zero `ctx.filter`, and smoothly
   * tucks aside & shrinks whenever a live chat/emote bubble is active above the same player.
   */
  private drawPlayerMoodBadge(
    targetCtx: PixelContext,
    player: PlayerEntity,
    p: ScreenPoint,
    leanX: number,
    isNb3: boolean,
    timeSec: number,
    frameNowMs: number,
  ) {
    const mood = player.ephemeralMood;
    if (!mood || !mood.emoji) {
      this.moodTransitions.delete(player.id);
      return;
    }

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

    let alpha = player.action === 'sleep' ? 0.82 : 1;
    alpha *= 1 + (0.9 - 1) * tuckT;

    const ctx = targetCtx;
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
    targetCtx: PixelContext,
    x: number,
    y: number,
    timeSec: number,
    phaseOffset: number,
    spriteHeightWorldPx = CELL_SIZE * AVATAR_SCALE,
  ) {
    const ctx = targetCtx;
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
  private drawPetHeartBurst(targetCtx: PixelContext, x: number, y: number, elapsedSec: number) {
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
    const ctx = targetCtx;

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

  private drawFurnitureSprite(ctx: PixelContext, item: FurnitureDrawable) {
    paintFurnitureSprite(ctx, item, !this.modular);
  }

  private drawItem(
    item: ActorDrawable,
    timeSec: number,
    wallNowMs: number,
    frameNowMs: number,
    targetCtx: PixelContext = this.ctx,
    onFadedDeck = false,
  ) {
    const { originX, originY, zoom } = this.view;

    if (item.kind === 'pet') {
      const pet = item.entity;
      const spec = PET_SPRITE_MANIFEST[pet.species];
      const unitScale = spec.renderScale * PET_LEGACY_CELL_RATIO;
      const groundZ = pet.groundZ ?? pet.position.z;
      const arcOffsetZ = Math.max(0, pet.arcOffsetZ ?? 0);
      const isDying = !!pet.deathStage && pet.deathStage !== 'alive';
      const deathVisual = getPetDeathVisual(pet);
      const moving = !isDying && pet.action === 'walk';
      const motion = sampleLivingMotion(timeSec, pet.animPhaseOffset, moving, this.walkCycles.get(actorKey(pet)));

      const shadowPt = worldToScreen({ x: pet.position.x, y: pet.position.y, z: groundZ }, logical);
      const bodyPt = worldToScreen({ x: pet.position.x, y: pet.position.y, z: groundZ + arcOffsetZ }, logical);
      const strideLiftWorldPx = pet.isPerched || arcOffsetZ > 0 || isDying
        ? 0
        : motion.strideLiftPx * unitScale;
      const bodyX = this.snap(bodyPt.x);
      const bodyY = this.snap(bodyPt.y - strideLiftWorldPx);
      const shadowX = this.snap(shadowPt.x);
      const shadowY = this.snap(shadowPt.y);

      this.drawPetShadow(targetCtx, shadowX, shadowY, pet, strideLiftWorldPx);
      this.drawPetSprite(targetCtx, pet, item.sheet, bodyX, bodyY, spec.renderScale, motion, deathVisual);

      if (!isDying) {
        if (pet.action === 'sleep') {
          this.drawSleepZzz(targetCtx, bodyX, bodyY, timeSec, pet.animPhaseOffset, 44 * unitScale);
        }
        if (pet.heartBurstAtMs !== undefined) {
          const elapsedSec = (frameNowMs - pet.heartBurstAtMs) / 1000;
          if (elapsedSec >= 0 && elapsedSec <= PET_HEART_BURST_DURATION_SEC) {
            this.drawPetHeartBurst(targetCtx, bodyX, bodyY - 40 * unitScale, elapsedSec);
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
        item,
        interactive: !isDying,
        onFadedDeck,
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
    this.drawShadow(
      targetCtx,
      this.snap(p.x + leanX * 0.45),
      this.snap(p.y + leanY * 0.45),
      motion.strideLiftPx + bounceY * 0.35,
    );
    this.drawPlayerSprite(targetCtx, player, x, y, motion);

    const isNb3 = this.playerNb3Sheet(player) !== null;
    if (kv && kv.blushAlpha > 0.01) {
      // Verified NB3 cheek anchor sits ~96 sprite px above feet (directly beneath eyes at row ~36).
      const cheekHeightPx = isNb3 ? 96 * NB3_RENDER_SCALE : 44 * AVATAR_SCALE;
      drawKissBlush(targetCtx, x, y - cheekHeightPx, player.facing, kv.blushAlpha);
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
      item,
      interactive: false,
      onFadedDeck,
    });

    if (player.action === 'sleep') {
      this.drawSleepZzz(targetCtx, x, y, timeSec, player.animPhaseOffset);
    }
    this.drawPlayerMoodBadge(targetCtx, player, p, leanX, isNb3, timeSec, frameNowMs);
    this.anchors.push({
      entityId: player.id, displayName: player.displayName, isLocal: player.isLocal,
      // The top of the hair. Standing still or walking, speech does not bob along.
      screenX: originX + p.x * zoom, screenY: originY + (p.y - CELL_SIZE * AVATAR_SCALE) * zoom,
      text: player.speechBubble && player.speechBubble.expiresAt > wallNowMs ? player.speechBubble.text : undefined,
      emote: player.emote && player.emote.expiresAt > wallNowMs ? player.emote.icon : undefined,
    });
  }

  /** How opaque the mezzanine deck is shown right now, whether the player or build mode looks below it. */
  get deckAlpha(): number {
    const { modular } = this;
    if (!modular) return this.activeDeckAlpha;
    return composeDeckAlpha(this.activeDeckAlpha, modular.buildFadesWholeDeck(deckLevelIdSet(modular.layout)));
  }

  renderFrame(nowMs: number) {
    if (this.destroyed) return;
    const dtMs = Math.max(0, nowMs - (this.lastFrame ?? nowMs));
    const dt = dtMs / 1000;
    this.lastFrame = nowMs;
    this.moveCamera(dt);
    this.advanceWalkCycles(dt);
    const furniture = this.reconcileFurniture();
    if (this.modular) {
      if (this.syncedModular !== this.modular || this.lastSyncedFurniture !== furniture) {
        this.modular.setFurniture(furniture);
        this.syncedModular = this.modular;
        this.lastSyncedFurniture = furniture;
      }
      if (!this.modularShown && this.roomImages?.status === 'ready') {
        this.modular.prepare();
        this.modularShown = true;
      }
    }
    const reducedMotion = prefersReducedMotion();
    this.advanceDeckFade(dtMs, reducedMotion);
    // drawWorld normally handles in-place mutations, but is skipped until the room opens.
    if (!this.roomReady) this.requestPetSprites();
    const { ctx, scene } = this;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.modular && this.modularShown ? this.modular.layout.backdropColor : FALLBACK_BACKDROP;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const origin = this.deviceOrigin();
    ctx.setTransform(origin.scale, 0, 0, origin.scale, origin.originX, origin.originY);
    this.anchors = [];
    this.petAnchors = [];
    this.hitBoxes = [];
    this.drawn = [];
    this.ownMoodBadgeBounds = null;
    // Nobody stands in a room that is not there yet.
    if (this.roomReady) this.drawWorld(nowMs / 1000, nowMs, furniture, origin, reducedMotion);

    // Tint only the world. The HUD receives untinted CSS-pixel anchors.
    if (scene.timeOfDayTint) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = scene.timeOfDayTint;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.options.onSpeechAnchors?.(this.anchors);
    this.options.onPetAnchors?.(this.petAnchors);
    this.reportRoom();
    if (this.roomReady && !this.warmupStarted) {
      this.warmupStarted = true;
      this.scheduleWarmupStep();
    }
  }

  /** Updates per-mezzanine fade progress when the local player enters or leaves beneath a deck. */
  private advanceDeckFade(dtMs: number, reduced: boolean) {
    if (!this.modular) {
      this.deckFadeProgress.clear();
      this.activeFadingDeckLevels = new Set();
      this.activeDeckAlpha = 1;
      this.activeDeckStaticIds = new Set();
      return;
    }
    const layout = this.modular.layout;
    const deckLevels = deckLevelsOf(layout);
    if (deckLevels.length === 0) {
      this.deckFadeProgress.clear();
      this.activeFadingDeckLevels = new Set();
      this.activeDeckAlpha = 1;
      this.activeDeckStaticIds = new Set();
      if (this.roomReady) this.deckFadeInitialized = true;
      return;
    }
    const local = this.scene.players.find((player) => player.isLocal);
    const underLevels = local ? underDeckLevelIds(layout, local.position) : new Set<string>();
    const validIds = new Set(deckLevels.map((level) => level.id));
    for (const key of this.deckFadeProgress.keys()) {
      if (!validIds.has(key)) this.deckFadeProgress.delete(key);
    }

    const active = new Set<string>();
    let maxProgress = 0;
    for (const level of deckLevels) {
      const isUnder = underLevels.has(level.id);
      const prev = this.deckFadeProgress.get(level.id) ?? 0;
      const next = !this.deckFadeInitialized
        ? (isUnder ? 1 : 0)
        : stepDeckFade(prev, isUnder, dtMs, reduced);
      this.deckFadeProgress.set(level.id, next);
      if (next > 0) {
        active.add(level.id);
        if (next > maxProgress) maxProgress = next;
      }
    }
    if (this.roomReady) this.deckFadeInitialized = true;

    if (active.size === 0) {
      this.activeFadingDeckLevels = active;
      this.activeDeckAlpha = 1;
      this.activeDeckStaticIds = new Set();
      return;
    }
    const underAlpha = deckAlphaFromProgress(maxProgress);
    const buildWhole = this.modular.buildFadesWholeDeck(active);
    const effectiveAlpha = composeDeckAlpha(underAlpha, buildWhole);
    this.activeFadingDeckLevels = active;
    this.activeDeckAlpha = effectiveAlpha;
    this.activeDeckStaticIds = effectiveAlpha < 1
      ? this.modular.partitionForDecks(active).deckStaticIds
      : new Set();
  }

  /** Rebuilt from the scene on every frame, which also forgets whoever has left. */
  private advanceWalkCycles(dt: number) {
    const { players, pets } = this.scene;
    this.walkCycles = new Map([...players, ...pets].map((actor) => {
      const key = actorKey(actor);
      return [key, advanceWalkCycle(this.walkCycles.get(key), actor.position, actor.action === 'walk', dt)];
    }));
  }

  private snappedArea({ left, right, top, bottom }: ScreenBounds, margin: number): ScreenBounds {
    return {
      left: this.snap(left - margin), right: this.snap(right + margin),
      top: this.snap(top - margin), bottom: this.snap(bottom + margin),
    };
  }

  private kissRepaintBounds(kiss: ScreenPoint): ScreenBounds {
    return {
      left: this.snap(kiss.x - KISS_REPAINT_RADIUS),
      right: this.snap(kiss.x + KISS_REPAINT_RADIUS),
      top: this.snap(kiss.y - KISS_REPAINT_TOP),
      bottom: this.snap(kiss.y + KISS_REPAINT_RADIUS),
    };
  }

  private worldViewport(origin: DeviceOrigin): ScreenBounds {
    return {
      left: -origin.originX / origin.scale,
      right: (this.canvas.width - origin.originX) / origin.scale,
      top: -origin.originY / origin.scale,
      bottom: (this.canvas.height - origin.originY) / origin.scale,
    };
  }

  private visibleLiveArea(
    envelope: ScreenBounds, origin: DeviceOrigin, viewport: ScreenBounds,
  ): ScreenBounds | null {
    const snapped: ScreenBounds = {
      left: Math.floor(envelope.left * origin.scale - CHANGE_MARGIN) / origin.scale,
      right: Math.ceil(envelope.right * origin.scale + CHANGE_MARGIN) / origin.scale,
      top: Math.floor(envelope.top * origin.scale - CHANGE_MARGIN) / origin.scale,
      bottom: Math.ceil(envelope.bottom * origin.scale + CHANGE_MARGIN) / origin.scale,
    };
    return intersectBounds(snapped, viewport);
  }

  /**
   * Partitions visible animated entries into:
   * - occluded or repaint-overlapping items (whose snapped visible areas are appended to `repaint`), and
   * - unoccluded items disjoint from `repaint` & `keepoutAreas` (`directLive`), which can paint
   *   directly onto the already-blitted cached layer in exact sorted order with zero static replay.
   */
  private partitionVisibleLive(
    entries: readonly OrderedAnimatedEntry[],
    origin: DeviceOrigin,
    viewport: ScreenBounds,
    repaint: ScreenBounds[],
    options: {
      readonly keepoutAreas?: readonly ScreenBounds[];
      readonly skipIds?: ReadonlySet<string>;
      readonly forceReplay?: boolean;
    } = {},
  ): MapDrawable[] {
    if (entries.length === 0) return [];
    const { keepoutAreas, skipIds, forceReplay = false } = options;
    const queryPad = CHANGE_MARGIN / origin.scale;
    const staticPad = queryPad * 2;
    const candidates: { item: MapDrawable; envelope: ScreenBounds; visible: ScreenBounds }[] = [];

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      if (skipIds?.has(entry.item.id)) continue;
      const visible = this.visibleLiveArea(entry.record.envelope, origin, viewport);
      if (!visible) continue;
      if (forceReplay || entry.staticOccluderGap < staticPad) {
        repaint.push(visible);
      } else {
        candidates.push({ item: entry.item, envelope: entry.record.envelope, visible });
      }
    }

    if (candidates.length === 0) return [];

    const overlapsPadded = (env: ScreenBounds, list: readonly ScreenBounds[]) => {
      for (let i = 0; i < list.length; i++) {
        const r = list[i]!;
        if (
          env.left < r.right + queryPad &&
          r.left - queryPad < env.right &&
          env.top < r.bottom + queryPad &&
          r.top - queryPad < env.bottom
        ) {
          return true;
        }
      }
      return false;
    };

    let changed = true;
    while (changed && candidates.length > 0) {
      changed = false;
      for (let i = 0; i < candidates.length;) {
        const cand = candidates[i]!;
        if (
          overlapsPadded(cand.envelope, repaint) ||
          (keepoutAreas !== undefined && keepoutAreas.length > 0 && overlapsPadded(cand.envelope, keepoutAreas))
        ) {
          repaint.push(cand.visible);
          candidates.splice(i, 1);
          changed = true;
        } else {
          i++;
        }
      }
    }

    return candidates.map((cand) => cand.item);
  }

  /**
   * Copies the finished modular room onto the canvas. Returns the parts of it, in world
   * pixels, that have to be painted again because live actors or effects occupy them, or
   * undefined if nothing is cached and all of it has to be painted.
   */
  private drawStillRoom(
    modular: ModularHubArt,
    origin: DeviceOrigin,
    actors: readonly ActorDrawable[],
    kiss: ScreenPoint | null,
  ): ScreenBounds[] | undefined {
    const { ctx, view, canvas } = this;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const drawn = modular.drawStill(
      ctx, { ...origin, width: canvas.width, height: canvas.height }, view.zoom === this.targetZoom);
    ctx.restore();
    if (!drawn) return undefined;
    // On whole device pixels, or the edges of the repainted parts would show.
    const areas = actors.map(item => this.snappedArea(liveActorBounds(item), REPAINT_MARGIN));
    if (kiss) areas.push(this.kissRepaintBounds(kiss));
    return areas;
  }

  /** Lasts until the next `restore`. */
  private clipTo(areas: readonly ScreenBounds[] | undefined, targetCtx: PixelContext = this.ctx) {
    if (!areas) return;
    targetCtx.save();
    targetCtx.beginPath();
    for (const { left, top, right, bottom } of areas) targetCtx.rect(left, top, right - left, bottom - top);
    targetCtx.clip();
  }

  private makeQueryMatcher(repaint: readonly ScreenBounds[], scale: number) {
    const pad = CHANGE_MARGIN / scale;
    const queryAreas = repaint.map(r => ({
      left: r.left - pad, right: r.right + pad, top: r.top - pad, bottom: r.bottom + pad,
    }));
    let queryEnvelope = queryAreas[0]!;
    for (let i = 1; i < queryAreas.length; i++) queryEnvelope = unionBounds(queryEnvelope, queryAreas[i]!);
    const hitsRepaint = (bounds: ScreenBounds) =>
      overlaps(bounds, queryEnvelope) && (queryAreas.length === 1 || queryAreas.some(a => overlaps(bounds, a)));
    return { queryAreas, hitsRepaint };
  }

  private compositeActorBounds(item: ActorDrawable): ScreenBounds {
    const base = liveActorBounds(item);
    if (item.kind === 'player' && (item.entity.ephemeralMood || item.entity.action === 'sleep')) {
      return {
        left: base.left - 32,
        right: base.right + 32,
        top: base.top - 64,
        bottom: base.bottom,
      };
    }
    return base;
  }

  private drawWorld(
    timeSec: number, frameNowMs: number, furniture: readonly FurnitureDrawable[], origin: DeviceOrigin,
    reducedMotion: boolean,
  ) {
    const { scene, modular } = this;
    const wallNowMs = Date.now();

    const actors: ActorDrawable[] = [];
    for (const actor of [...scene.players, ...scene.pets]) {
      const sheet = 'species' in actor ? this.petNb3Sheet(actor) : null;
      if (sheet === undefined) continue;
      const item = actorItem(actor, sheet);
      if (modular) {
        const { x, y, z } = actor.position;
        item.parentId = stairUnder(modular.layout, x, y, z, (item.aabb.xMax - item.aabb.xMin) / 2);
      }
      actors.push(item);
    }
    const liveFrame: RoomAnimationFrame = { nowMs: frameNowMs, reducedMotion };
    const kissEffect = scene.kissEffect ?? null;
    const kissMidScreen = kissEffect ? worldToScreen(kissEffect.midPoint, logical) : null;
    const kissSample = kissEffect
      ? sampleKissAnimation(kissEffect.progress, reducedMotion)
      : null;

    if (modular) {
      const viewport = this.worldViewport(origin);
      if (this.activeFadingDeckLevels.size > 0 && this.activeDeckAlpha < 1) {
        this.drawWorldSplit(
          modular, actors, kissMidScreen, kissSample, timeSec, wallNowMs, frameNowMs, origin, viewport, liveFrame,
        );
        return;
      }

      const still = modular.stillRoom;
      const repaint = this.drawStillRoom(modular, origin, actors, kissMidScreen);

      if (repaint !== undefined) {
        const sortedResult = actors.length > 0
          ? still.worldGraph.sortWith(actors)
          : { items: still.world, staticOrderChanged: false };
        const { items: sorted, staticOrderChanged } = sortedResult;
        if (staticOrderChanged) {
          const sortedStatic: StillDrawable[] = [];
          for (const item of sorted) {
            if (item.kind === 'map_object' || item.kind === 'furniture') sortedStatic.push(item);
          }
          for (const area of swappedAreas(still.world, sortedStatic)) {
            repaint.push({
              left: Math.floor(area.left * origin.scale - CHANGE_MARGIN) / origin.scale,
              right: Math.ceil(area.right * origin.scale + CHANGE_MARGIN) / origin.scale,
              top: Math.floor(area.top * origin.scale - CHANGE_MARGIN) / origin.scale,
              bottom: Math.ceil(area.bottom * origin.scale + CHANGE_MARGIN) / origin.scale,
            });
          }
        }
        const keepoutAreas: ScreenBounds[] = [];
        for (const actor of actors) {
          if (actor.kind === 'player' && (actor.entity.ephemeralMood || actor.entity.action === 'sleep')) {
            keepoutAreas.push(this.snappedArea(this.compositeActorBounds(actor), REPAINT_MARGIN));
          }
        }
        const directLive = this.partitionVisibleLive(
          modular.orderedAnimatedEntries(), origin, viewport, repaint,
          { keepoutAreas, forceReplay: staticOrderChanged },
        );

        this.drawn = [...sorted, ...still.overlays];

        // Unoccluded animated props disjoint from repaint draw directly onto the cached room with zero replay.
        for (const item of directLive) {
          modular.drawStillItem(this.ctx, item, origin, undefined, false, liveFrame);
        }

        if (repaint.length === 0) return;

        const { queryAreas, hitsRepaint } = this.makeQueryMatcher(repaint, origin.scale);

        this.clipTo(repaint);
        this.ctx.fillStyle = modular.layout.backdropColor;
        for (const { left, top, right, bottom } of repaint) {
          this.ctx.fillRect(left, top, right - left, bottom - top);
        }
        modular.drawBase(this.ctx, origin, queryAreas);
        for (const item of still.decals) {
          if (hitsRepaint(paintBoundsOf(item))) modular.drawStillItem(this.ctx, item, origin, queryAreas);
        }

        let kissHaloDrawn = false;
        let local: PlayerDrawable | undefined;
        const inFront: { piece: MapDrawable; weight: number }[] = [];
        // Static room and furniture are clipped to repaint boxes; live actors are never clipped.
        let clipped = true;
        for (const item of sorted) {
          if (item.kind === 'map_object' || item.kind === 'furniture') {
            if (local && item.kind === 'map_object' && overlaps(item.screenBounds, local.screenBounds!)) {
              inFront.push({ piece: item, weight: 1 });
            }
            if (!hitsRepaint(modular.liveBoundsOf(item))) continue;
            if (!clipped) {
              this.clipTo(repaint);
              clipped = true;
            }
            modular.drawStillItem(this.ctx, item, origin, queryAreas, false, liveFrame);
            continue;
          }
          if (clipped) {
            this.ctx.restore();
            clipped = false;
          }
          if (!kissHaloDrawn && kissMidScreen && kissSample && item.kind === 'player') {
            drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
            kissHaloDrawn = true;
          }
          this.drawItem(item, timeSec, wallNowMs, frameNowMs);
          if (isSeeThrough(item)) local = item;
        }
        if (clipped) this.ctx.restore();
        if (local && inFront.length > 0) this.drawSilhouetteBehind(local, inFront, timeSec);

        if (kissMidScreen && kissSample) {
          if (!kissHaloDrawn) drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
          drawKissParticles(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
        }
        let overlayClipped = false;
        for (const item of still.overlays) {
          if (!hitsRepaint(item.paintBounds)) continue;
          if (!overlayClipped) {
            this.clipTo(repaint);
            overlayClipped = true;
          }
          paintFurniture(this.ctx, item, false);
        }
        if (overlayClipped) this.ctx.restore();
        return;
      }

      // Direct modular painting fallback (offscreen canvas or clip unavailable).
      modular.drawBase(this.ctx, origin);
      for (const item of still.decals) modular.drawStillItem(this.ctx, item, origin);

      const sorted = still.worldGraph.sortWith(actors).items;
      this.drawn = [...sorted, ...still.overlays];
      let kissHaloDrawn = false;
      let local: PlayerDrawable | undefined;
      const inFront: { piece: MapDrawable; weight: number }[] = [];
      for (const item of sorted) {
        if (item.kind === 'map_object' || item.kind === 'furniture') {
          if (local && item.kind === 'map_object' && overlaps(item.screenBounds, local.screenBounds!)) {
            inFront.push({ piece: item, weight: 1 });
          }
          modular.drawStillItem(this.ctx, item, origin, undefined, false, liveFrame);
          continue;
        }
        if (!kissHaloDrawn && kissMidScreen && kissSample && item.kind === 'player') {
          drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
          kissHaloDrawn = true;
        }
        this.drawItem(item, timeSec, wallNowMs, frameNowMs);
        if (isSeeThrough(item)) local = item;
      }
      if (local && inFront.length > 0) this.drawSilhouetteBehind(local, inFront, timeSec);

      if (kissMidScreen && kissSample) {
        if (!kissHaloDrawn) drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
        drawKissParticles(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
      }
      for (const item of still.overlays) paintFurniture(this.ctx, item, false);
      return;
    }

    // Plain grid (non-modular) rendering.
    this.drawGridFloor();
    const floorDecals: FurnitureDrawable[] = [];
    const items: Drawable[] = [];
    const foreground: FurnitureDrawable[] = [];
    for (const item of furniture) {
      if (item.layer === 'floor_decal') floorDecals.push(item);
      else if (item.layer === 'overlay') foreground.push(item);
      else items.push(item);
    }
    items.push(...actors);

    for (const item of sortRenderables(floorDecals)) paintFurniture(this.ctx, item, true);

    const sorted = sortRenderables(items);
    this.drawn = [...sorted, ...foreground];
    let kissHaloDrawn = false;
    for (const item of sorted) {
      if (item.kind === 'furniture') {
        paintFurniture(this.ctx, item, true);
      } else if (item.kind !== 'map_object') {
        if (!kissHaloDrawn && kissMidScreen && kissSample && item.kind === 'player') {
          drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
          kissHaloDrawn = true;
        }
        this.drawItem(item, timeSec, wallNowMs, frameNowMs);
      }
    }
    if (kissMidScreen && kissSample) {
      if (!kissHaloDrawn) drawKissGlowBehind(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
      drawKissParticles(this.ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
    }
    for (const item of foreground) paintFurniture(this.ctx, item, true);
  }

  /**
   * Four-band split modular rendering used while a mezzanine deck is fading (`activeDeckAlpha < 1`):
   * 1. `below` — base floor + under-deck architecture + under-deck actors (full opacity).
   * 2. `deck` — cached transparent deck layer + on-deck actors composited as one unit at `activeDeckAlpha`.
   * 3. `above` — cached transparent foreground non-deck layer + foreground actors (full opacity).
   * 4. `tail` — rare deck items sorting after an `above` item (e.g. stair handrail head) + their dependents.
   */
  private drawWorldSplit(
    modular: ModularHubArt,
    actors: readonly ActorDrawable[],
    kissMidScreen: ScreenPoint | null,
    kissSample: KissAnimationSample | null,
    timeSec: number,
    wallNowMs: number,
    frameNowMs: number,
    origin: DeviceOrigin,
    viewport: ScreenBounds,
    liveFrame: RoomAnimationFrame,
  ) {
    const deckLevels = this.activeFadingDeckLevels;
    const deckAlpha = this.activeDeckAlpha;
    const buildWhole = modular.buildFadesWholeDeck(deckLevels);
    const partition: DeckLayerPartition = modular.partitionForDecks(deckLevels);
    const still = modular.stillRoom;
    const pickThrough = this.deckSeeThrough;
    const settled = this.view.zoom === this.targetZoom;

    const sortedResult = still.worldGraph.sortWith(actors);
    const sorted = sortedResult.items;
    this.drawn = [...sorted, ...still.overlays];

    const belowStream: Drawable[] = [];
    const deckStream: Drawable[] = [];
    const aboveStream: Drawable[] = [];
    const tailStream: Drawable[] = [];
    const belowActors: ActorDrawable[] = [];
    const deckActors: ActorDrawable[] = [];
    const aboveActors: ActorDrawable[] = [];
    const tailActors: ActorDrawable[] = [];
    const placedDeck: Drawable[] = [];
    const placedAbove: Drawable[] = [];
    const placedTail: Drawable[] = [];
    const deckActorSet = new Set<ActorDrawable>();
    const promotedBelowToAbove: ScreenBounds[] = [];
    const promotedBelowToTail: ScreenBounds[] = [];
    let promotedIds: Set<string> | undefined;

    const overlapsAnyActor = (bounds: ScreenBounds, list: readonly ActorDrawable[]) => {
      for (let i = 0; i < list.length; i++) {
        if (overlaps(bounds, liveActorBounds(list[i]!))) return true;
      }
      return false;
    };
    const precededByAny = (target: Drawable, list: readonly Drawable[]) => {
      for (let i = 0; i < list.length; i++) {
        if (mustPrecede(list[i]!, target)) return true;
      }
      return false;
    };

    for (const item of sorted) {
      if (item.kind === 'map_object' || item.kind === 'furniture') {
        if (partition.tailIds.has(item.id)) {
          tailStream.push(item);
          placedTail.push(item);
        } else if (partition.aboveIds.has(item.id)) {
          aboveStream.push(item);
          placedAbove.push(item);
        } else if (partition.deckIds.has(item.id)) {
          deckStream.push(item);
          placedDeck.push(item);
        } else {
          const lb = modular.liveBoundsOf(item);
          if (tailActors.length > 0 && overlapsAnyActor(lb, tailActors)) {
            tailStream.push(item);
            placedTail.push(item);
            promotedBelowToTail.push(lb);
            (promotedIds ??= new Set()).add(item.id);
          } else if (aboveActors.length > 0 && overlapsAnyActor(lb, aboveActors)) {
            aboveStream.push(item);
            placedAbove.push(item);
            promotedBelowToAbove.push(lb);
            (promotedIds ??= new Set()).add(item.id);
          } else {
            belowStream.push(item);
          }
        }
        continue;
      }

      if (isActorOnDeck(item.entity, modular.layout, deckLevels)) {
        deckActorSet.add(item);
        if (precededByAny(item, placedAbove) || precededByAny(item, placedTail)) {
          tailStream.push(item);
          placedTail.push(item);
          tailActors.push(item);
        } else {
          deckStream.push(item);
          placedDeck.push(item);
          deckActors.push(item);
        }
      } else if (precededByAny(item, placedTail)) {
        tailStream.push(item);
        placedTail.push(item);
        tailActors.push(item);
      } else if (precededByAny(item, placedDeck) || precededByAny(item, placedAbove)) {
        aboveStream.push(item);
        placedAbove.push(item);
        aboveActors.push(item);
      } else {
        belowStream.push(item);
        belowActors.push(item);
      }
    }

    let kissBand: 'below' | 'deck' | 'above' | 'tail' | null = null;
    if (kissMidScreen && kissSample) {
      const hasPlayer = (list: readonly ActorDrawable[]) => list.some((a) => a.kind === 'player');
      if (hasPlayer(deckActors)) kissBand = 'deck';
      else if (hasPlayer(tailActors)) kissBand = 'tail';
      else if (hasPlayer(aboveActors)) kissBand = 'above';
      else kissBand = 'below';
    }

    // Collect local player silhouette coverers from exact full order (fading out deck silhouette smoothly).
    const silWeight = deckSilhouetteWeight(deckAlpha);
    let local: PlayerDrawable | undefined;
    const inFront: { piece: MapDrawable; weight: number; ignoreFaded?: boolean }[] = [];
    for (const item of sorted) {
      if (item.kind === 'map_object') {
        if (local && overlaps(item.screenBounds, local.screenBounds!)) {
          const isDeckPiece = partition.deckStaticIds.has(item.id);
          const weight = isDeckPiece ? silWeight : 1;
          if (weight > 0) inFront.push({ piece: item, weight, ignoreFaded: isDeckPiece && buildWhole });
        }
      } else if (isSeeThrough(item)) {
        local = item;
      }
    }

    // Expand any static order swaps into the affected band's repaint areas.
    const bandSwaps = (expected: readonly StillDrawable[], stream: readonly Drawable[]): ScreenBounds[] => {
      if (!sortedResult.staticOrderChanged) return [];
      const actual: StillDrawable[] = [];
      for (const item of stream) {
        if (item.kind === 'map_object' || item.kind === 'furniture') actual.push(item);
      }
      return swappedAreas(expected, actual).map((area) => ({
        left: Math.floor(area.left * origin.scale - CHANGE_MARGIN) / origin.scale,
        right: Math.ceil(area.right * origin.scale + CHANGE_MARGIN) / origin.scale,
        top: Math.floor(area.top * origin.scale - CHANGE_MARGIN) / origin.scale,
        bottom: Math.ceil(area.bottom * origin.scale + CHANGE_MARGIN) / origin.scale,
      }));
    };

    const bandAnimated = modular.splitBandAnimatedEntries(deckLevels);
    const keepoutFor = (list: readonly ActorDrawable[]): ScreenBounds[] => {
      const areas: ScreenBounds[] = [];
      for (const actor of list) {
        if (actor.kind === 'player' && (actor.entity.ephemeralMood || actor.entity.action === 'sleep')) {
          areas.push(this.snappedArea(this.compositeActorBounds(actor), REPAINT_MARGIN));
        }
      }
      return areas;
    };

    const { ctx, canvas } = this;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const cached = modular.drawSplitBelow(
      ctx, { ...origin, width: canvas.width, height: canvas.height }, settled, deckLevels,
    );
    ctx.restore();

    // PASS 1: BELOW (full opacity)
    const belowRepaint: ScreenBounds[] = [
      ...belowActors.map((item) => this.snappedArea(liveActorBounds(item), REPAINT_MARGIN)),
      ...promotedBelowToAbove.map((area) => this.snappedArea(area, CHANGE_MARGIN / origin.scale)),
      ...promotedBelowToTail.map((area) => this.snappedArea(area, CHANGE_MARGIN / origin.scale)),
      ...bandSwaps(partition.belowWorld, belowStream),
    ];
    if (kissBand === 'below' && kissMidScreen) belowRepaint.push(this.kissRepaintBounds(kissMidScreen));
    const belowDirectLive = cached
      ? this.partitionVisibleLive(bandAnimated.below, origin, viewport, belowRepaint, {
          keepoutAreas: keepoutFor(belowActors),
          skipIds: promotedIds,
          forceReplay: sortedResult.staticOrderChanged,
        })
      : [];

    if (cached) {
      for (const item of belowDirectLive) {
        modular.drawStillItem(ctx, item, origin, undefined, false, liveFrame);
      }
      if (belowRepaint.length > 0) {
        const { queryAreas, hitsRepaint } = this.makeQueryMatcher(belowRepaint, origin.scale);
        this.clipTo(belowRepaint, ctx);
        ctx.fillStyle = modular.layout.backdropColor;
        for (const { left, top, right, bottom } of belowRepaint) {
          ctx.fillRect(left, top, right - left, bottom - top);
        }
        modular.drawBase(ctx, origin, queryAreas);
        for (const item of partition.belowDecals) {
          if (hitsRepaint(paintBoundsOf(item))) modular.drawStillItem(ctx, item, origin, queryAreas);
        }
        let kissHaloDrawn = false;
        let clipped = true;
        for (const item of belowStream) {
          if (item.kind === 'map_object' || item.kind === 'furniture') {
            if (!hitsRepaint(modular.liveBoundsOf(item))) continue;
            if (!clipped) {
              this.clipTo(belowRepaint, ctx);
              clipped = true;
            }
            modular.drawStillItem(ctx, item, origin, queryAreas, false, liveFrame);
            continue;
          }
          if (clipped) {
            ctx.restore();
            clipped = false;
          }
          if (!kissHaloDrawn && kissBand === 'below' && kissMidScreen && kissSample && item.kind === 'player') {
            drawKissGlowBehind(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
            kissHaloDrawn = true;
          }
          this.drawItem(item, timeSec, wallNowMs, frameNowMs, ctx, false);
        }
        if (clipped) ctx.restore();
        if (kissBand === 'below' && kissMidScreen && kissSample) {
          if (!kissHaloDrawn) drawKissGlowBehind(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
          drawKissParticles(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
        }
      }
    } else {
      modular.drawBase(ctx, origin);
      for (const item of partition.belowDecals) modular.drawStillItem(ctx, item, origin);
      let kissHaloDrawn = false;
      for (const item of belowStream) {
        if (item.kind === 'map_object' || item.kind === 'furniture') {
          modular.drawStillItem(ctx, item, origin, undefined, false, liveFrame);
          continue;
        }
        if (!kissHaloDrawn && kissBand === 'below' && kissMidScreen && kissSample && item.kind === 'player') {
          drawKissGlowBehind(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
          kissHaloDrawn = true;
        }
        this.drawItem(item, timeSec, wallNowMs, frameNowMs, ctx, false);
      }
      if (kissBand === 'below' && kissMidScreen && kissSample) {
        if (!kissHaloDrawn) drawKissGlowBehind(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
        drawKissParticles(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
      }
    }

    // PASS 2: DECK (unified offscreen composite at deckAlpha)
    const deckExtraRepaint: ScreenBounds[] = [...bandSwaps(partition.deckWorld, deckStream)];
    const deckActorAreas = deckActors.map((item) => this.snappedArea(liveActorBounds(item), REPAINT_MARGIN));
    const deckKeepout = [
      ...deckActorAreas,
      ...keepoutFor(deckActors),
      ...(kissBand === 'deck' && kissMidScreen ? [this.kissRepaintBounds(kissMidScreen)] : []),
    ];
    const deckDirectLive = this.partitionVisibleLive(bandAnimated.deck, origin, viewport, deckExtraRepaint, {
      keepoutAreas: deckKeepout,
      forceReplay: sortedResult.staticOrderChanged,
    });
    this.drawTransparentBand({
      modular,
      origin,
      viewport,
      alpha: deckAlpha,
      cached,
      staticBounds: partition.deckBounds,
      decals: partition.deckDecals,
      stream: deckStream,
      overlays: partition.deckOverlays,
      bandActors: deckActors,
      extraRepaint: deckExtraRepaint,
      directLive: deckDirectLive,
      ignoreFaded: buildWhole,
      onFadedDeck: pickThrough,
      drawCachedLayer: (targetCtx, view) => modular.drawSplitDeck(targetCtx, view, settled, deckLevels),
      kissMidScreen: kissBand === 'deck' ? kissMidScreen : null,
      kissSample: kissBand === 'deck' ? kissSample : null,
      timeSec,
      wallNowMs,
      frameNowMs,
      liveFrame,
    });

    // PASS 3: ABOVE (foreground non-deck geometry and actors at full opacity)
    const aboveExtraRepaint: ScreenBounds[] = [
      ...promotedBelowToAbove.map((area) => this.snappedArea(area, CHANGE_MARGIN / origin.scale)),
      ...bandSwaps(partition.aboveWorld, aboveStream),
    ];
    const aboveActorAreas = aboveActors.map((item) => this.snappedArea(liveActorBounds(item), REPAINT_MARGIN));
    const aboveKeepout = [
      ...aboveActorAreas,
      ...keepoutFor(aboveActors),
      ...(kissBand === 'above' && kissMidScreen ? [this.kissRepaintBounds(kissMidScreen)] : []),
    ];
    const aboveDirectLive = this.partitionVisibleLive(bandAnimated.above, origin, viewport, aboveExtraRepaint, {
      keepoutAreas: aboveKeepout,
      forceReplay: sortedResult.staticOrderChanged,
    });
    this.drawTransparentBand({
      modular,
      origin,
      viewport,
      alpha: 1,
      cached,
      staticBounds: partition.aboveBounds,
      decals: [],
      stream: aboveStream,
      overlays: partition.aboveOverlays,
      bandActors: aboveActors,
      extraRepaint: aboveExtraRepaint,
      directLive: aboveDirectLive,
      ignoreFaded: false,
      onFadedDeck: false,
      drawCachedLayer: (targetCtx, view) => modular.drawSplitAbove(targetCtx, view, settled, deckLevels),
      kissMidScreen: kissBand === 'above' ? kissMidScreen : null,
      kissSample: kissBand === 'above' ? kissSample : null,
      timeSec,
      wallNowMs,
      frameNowMs,
      liveFrame,
    });

    // PASS 4: TAIL (rare deck items sorting after foreground items, e.g. stair handrail head, plus dependents)
    const isTailDeck = (item: Drawable) =>
      item.kind === 'player' || item.kind === 'pet'
        ? deckActorSet.has(item)
        : partition.deckStaticIds.has(item.id);
    let tailKissHaloDrawn = false;
    for (let i = 0; i < tailStream.length;) {
      if (isTailDeck(tailStream[i]!)) {
        const run: Drawable[] = [];
        while (i < tailStream.length && isTailDeck(tailStream[i]!)) {
          run.push(tailStream[i]!);
          i++;
        }
        this.drawTailDeckRun(
          modular, origin, run, deckAlpha, buildWhole, pickThrough, timeSec, wallNowMs, frameNowMs, liveFrame,
        );
        continue;
      }
      const item = tailStream[i]!;
      i++;
      if (item.kind === 'map_object' || item.kind === 'furniture') {
        modular.drawStillItem(ctx, item, origin, undefined, false, liveFrame);
      } else {
        if (!tailKissHaloDrawn && kissBand === 'tail' && kissMidScreen && kissSample && item.kind === 'player') {
          drawKissGlowBehind(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
          tailKissHaloDrawn = true;
        }
        this.drawItem(item, timeSec, wallNowMs, frameNowMs, ctx, false);
      }
    }
    if (kissBand === 'tail' && kissMidScreen && kissSample) {
      if (!tailKissHaloDrawn) drawKissGlowBehind(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
      drawKissParticles(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
    }

    // PASS 5: Local player silhouette behind solid (and still-fading) map objects
    if (local && inFront.length > 0) this.drawSilhouetteBehind(local, inFront, timeSec);
  }

  private drawTransparentBand(opts: {
    modular: ModularHubArt;
    origin: DeviceOrigin;
    viewport: ScreenBounds;
    alpha: number;
    cached: boolean;
    staticBounds: ScreenBounds | null;
    decals: readonly StillDrawable[];
    stream: readonly Drawable[];
    overlays: readonly FurnitureDrawable[];
    bandActors: readonly ActorDrawable[];
    extraRepaint: readonly ScreenBounds[];
    directLive: readonly MapDrawable[];
    ignoreFaded: boolean;
    onFadedDeck: boolean;
    drawCachedLayer: (targetCtx: PixelContext, view: { scale: number; originX: number; originY: number; width: number; height: number }) => boolean;
    kissMidScreen: ScreenPoint | null;
    kissSample: KissAnimationSample | null;
    timeSec: number;
    wallNowMs: number;
    frameNowMs: number;
    liveFrame: RoomAnimationFrame;
  }) {
    const {
      modular, origin, viewport, alpha, cached, staticBounds, decals, stream, overlays, bandActors, extraRepaint,
      directLive, ignoreFaded, onFadedDeck, drawCachedLayer, kissMidScreen, kissSample, timeSec, wallNowMs, frameNowMs,
      liveFrame,
    } = opts;
    if (!staticBounds && bandActors.length === 0 && extraRepaint.length === 0 && directLive.length === 0 && !kissMidScreen) {
      return;
    }

    const { ctx, canvas } = this;
    const hasReplay = bandActors.length > 0 || extraRepaint.length > 0 || kissMidScreen !== null;
    const drawDirectToScreen = () => {
      for (const item of directLive) {
        modular.drawStillItem(ctx, item, origin, undefined, ignoreFaded, liveFrame);
      }
    };

    // Fast path: cached layer with no clipped replay and no translucent live items blits straight to screen (zero scratch).
    if (cached && !hasReplay && (directLive.length === 0 || alpha >= 1)) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = alpha;
      ctx.globalCompositeOperation = 'source-over';
      const ok = drawCachedLayer(ctx, { ...origin, width: canvas.width, height: canvas.height });
      ctx.restore();
      if (ok) {
        if (directLive.length > 0) drawDirectToScreen();
        return;
      }
    }

    // Active region that must composite on offscreen scratch (replay rects, plus translucent directLive).
    let activeBounds: ScreenBounds | null = null;
    for (const actor of bandActors) {
      const ab = this.snappedArea(this.compositeActorBounds(actor), REPAINT_MARGIN);
      activeBounds = activeBounds ? unionBounds(activeBounds, ab) : ab;
    }
    for (const area of extraRepaint) {
      activeBounds = activeBounds ? unionBounds(activeBounds, area) : area;
    }
    if (alpha < 1) {
      for (const item of directLive) {
        const visible = this.visibleLiveArea(modular.liveBoundsOf(item), origin, viewport);
        if (visible) activeBounds = activeBounds ? unionBounds(activeBounds, visible) : visible;
      }
    }
    if (kissMidScreen) {
      const kb = this.kissRepaintBounds(kissMidScreen);
      activeBounds = activeBounds ? unionBounds(activeBounds, kb) : kb;
    }

    let fullBounds = staticBounds;
    if (activeBounds) fullBounds = fullBounds ? unionBounds(fullBounds, activeBounds) : activeBounds;
    if (alpha >= 1) {
      for (const item of directLive) {
        const lb = modular.liveBoundsOf(item);
        fullBounds = fullBounds ? unionBounds(fullBounds, lb) : lb;
      }
    }
    if (!fullBounds) return;

    const clampRect = (b: ScreenBounds) => {
      const left = Math.max(0, Math.floor(b.left * origin.scale + origin.originX) - CHANGE_MARGIN);
      const top = Math.max(0, Math.floor(b.top * origin.scale + origin.originY) - CHANGE_MARGIN);
      const right = Math.min(canvas.width, Math.ceil(b.right * origin.scale + origin.originX) + CHANGE_MARGIN);
      const bottom = Math.min(canvas.height, Math.ceil(b.bottom * origin.scale + origin.originY) + CHANGE_MARGIN);
      return { left, top, right, bottom, w: right - left, h: bottom - top };
    };

    const fullRect = clampRect(fullBounds);
    if (fullRect.w <= 0 || fullRect.h <= 0) return;

    // When cached and the active scratch region is completely off-screen, blit the static layer directly.
    const activeRect = cached && activeBounds ? clampRect(activeBounds) : null;
    if (cached && activeRect && (activeRect.w <= 0 || activeRect.h <= 0)) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = alpha;
      ctx.globalCompositeOperation = 'source-over';
      const ok = drawCachedLayer(ctx, { ...origin, width: canvas.width, height: canvas.height });
      ctx.restore();
      if (ok) {
        if (alpha >= 1 && directLive.length > 0) drawDirectToScreen();
        return;
      }
    }

    // When cached and activeRect covers strictly less than 75% of fullRect, blit the untouched outer
    // region directly to screen via <=4 disjoint strips and shrink the offscreen scratch to activeRect.
    const useBoundedScratch = Boolean(
      cached &&
      activeRect &&
      activeRect.w > 0 &&
      activeRect.h > 0 &&
      staticBounds &&
      typeof ctx.clip === 'function' &&
      activeRect.w * activeRect.h < fullRect.w * fullRect.h * 0.75,
    );
    let targetRect = useBoundedScratch ? activeRect! : fullRect;
    const scratch = this.ensureLayerScratch(targetRect.w, targetRect.h);
    if (!scratch) {
      // Fallback when offscreen canvases are unavailable: draw directly onto the main context.
      ctx.save();
      ctx.globalAlpha = alpha;
      for (const item of decals) modular.drawStillItem(ctx, item, origin, undefined, ignoreFaded);
      let kissHaloDrawn = false;
      for (const item of stream) {
        if (item.kind === 'map_object' || item.kind === 'furniture') {
          modular.drawStillItem(ctx, item, origin, undefined, ignoreFaded, liveFrame);
        } else {
          if (!kissHaloDrawn && kissMidScreen && kissSample && item.kind === 'player') {
            drawKissGlowBehind(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
            kissHaloDrawn = true;
          }
          this.drawItem(item, timeSec, wallNowMs, frameNowMs, ctx, onFadedDeck);
        }
      }
      if (kissMidScreen && kissSample) {
        if (!kissHaloDrawn) drawKissGlowBehind(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
        drawKissParticles(ctx, kissMidScreen.x, kissMidScreen.y, kissSample);
      }
      for (const item of overlays) paintFurniture(ctx, item, false, ignoreFaded);
      ctx.restore();
      return;
    }

    let outerDrawn = false;
    if (useBoundedScratch) {
      const { left, top, right, bottom } = targetRect;
      const hasOuter = left > 0 || top > 0 || right < canvas.width || bottom < canvas.height;
      if (hasOuter) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = alpha;
        ctx.globalCompositeOperation = 'source-over';
        ctx.beginPath();
        if (top > 0) ctx.rect(0, 0, canvas.width, top);
        if (bottom < canvas.height) ctx.rect(0, bottom, canvas.width, canvas.height - bottom);
        if (left > 0) ctx.rect(0, top, left, bottom - top);
        if (right < canvas.width) ctx.rect(right, top, canvas.width - right, bottom - top);
        ctx.clip();
        outerDrawn = drawCachedLayer(ctx, { ...origin, width: canvas.width, height: canvas.height });
        ctx.restore();
        if (!outerDrawn) {
          targetRect = fullRect;
          const fullScratch = this.ensureLayerScratch(targetRect.w, targetRect.h);
          if (!fullScratch) return;
        }
      } else {
        outerDrawn = true;
      }
    }

    const activeScratch = this.layerScratch!;
    const { left: clipLeft, top: clipTop, w, h } = targetRect;
    const sCtx = activeScratch.ctx;
    const scratchOrigin: DeviceOrigin = {
      scale: origin.scale,
      originX: origin.originX - clipLeft,
      originY: origin.originY - clipTop,
    };
    sCtx.save();
    sCtx.setTransform(1, 0, 0, 1, 0, 0);
    sCtx.globalAlpha = 1;
    sCtx.globalCompositeOperation = 'source-over';
    sCtx.imageSmoothingEnabled = false;
    sCtx.beginPath();
    sCtx.rect(0, 0, w, h);
    sCtx.clip();
    sCtx.clearRect(0, 0, w, h);

    const layerCached = cached && (!useBoundedScratch || outerDrawn) &&
      drawCachedLayer(sCtx, { ...scratchOrigin, width: w, height: h });
    if (layerCached) {
      if (alpha < 1 && directLive.length > 0) {
        sCtx.setTransform(origin.scale, 0, 0, origin.scale, scratchOrigin.originX, scratchOrigin.originY);
        for (const item of directLive) {
          modular.drawStillItem(sCtx, item, scratchOrigin, undefined, ignoreFaded, liveFrame);
        }
      }
      const repaint: ScreenBounds[] = [
        ...bandActors.map((item) => this.snappedArea(liveActorBounds(item), REPAINT_MARGIN)),
        ...extraRepaint,
      ];
      if (kissMidScreen) repaint.push(this.kissRepaintBounds(kissMidScreen));
      if (repaint.length > 0) {
        const { queryAreas, hitsRepaint } = this.makeQueryMatcher(repaint, origin.scale);
        sCtx.setTransform(origin.scale, 0, 0, origin.scale, scratchOrigin.originX, scratchOrigin.originY);
        this.clipTo(repaint, sCtx);
        for (const { left, top, right, bottom } of repaint) {
          sCtx.clearRect(left, top, right - left, bottom - top);
        }
        for (const item of decals) {
          if (hitsRepaint(paintBoundsOf(item))) modular.drawStillItem(sCtx, item, scratchOrigin, queryAreas, ignoreFaded);
        }
        let kissHaloDrawn = false;
        let clipped = true;
        for (const item of stream) {
          if (item.kind === 'map_object' || item.kind === 'furniture') {
            if (!hitsRepaint(modular.liveBoundsOf(item))) continue;
            if (!clipped) {
              this.clipTo(repaint, sCtx);
              clipped = true;
            }
            modular.drawStillItem(sCtx, item, scratchOrigin, queryAreas, ignoreFaded, liveFrame);
            continue;
          }
          if (clipped) {
            sCtx.restore();
            clipped = false;
          }
          if (!kissHaloDrawn && kissMidScreen && kissSample && item.kind === 'player') {
            drawKissGlowBehind(sCtx, kissMidScreen.x, kissMidScreen.y, kissSample);
            kissHaloDrawn = true;
          }
          this.drawItem(item, timeSec, wallNowMs, frameNowMs, sCtx, onFadedDeck);
        }
        if (clipped) sCtx.restore();
        if (kissMidScreen && kissSample) {
          if (!kissHaloDrawn) drawKissGlowBehind(sCtx, kissMidScreen.x, kissMidScreen.y, kissSample);
          drawKissParticles(sCtx, kissMidScreen.x, kissMidScreen.y, kissSample);
        }
        let overlayClipped = false;
        for (const item of overlays) {
          if (!hitsRepaint(item.paintBounds)) continue;
          if (!overlayClipped) {
            this.clipTo(repaint, sCtx);
            overlayClipped = true;
          }
          paintFurniture(sCtx, item, false, ignoreFaded);
        }
        if (overlayClipped) sCtx.restore();
      }
    } else {
      sCtx.setTransform(origin.scale, 0, 0, origin.scale, scratchOrigin.originX, scratchOrigin.originY);
      for (const item of decals) modular.drawStillItem(sCtx, item, scratchOrigin, undefined, ignoreFaded);
      let kissHaloDrawn = false;
      for (const item of stream) {
        if (item.kind === 'map_object' || item.kind === 'furniture') {
          modular.drawStillItem(sCtx, item, scratchOrigin, undefined, ignoreFaded, liveFrame);
        } else {
          if (!kissHaloDrawn && kissMidScreen && kissSample && item.kind === 'player') {
            drawKissGlowBehind(sCtx, kissMidScreen.x, kissMidScreen.y, kissSample);
            kissHaloDrawn = true;
          }
          this.drawItem(item, timeSec, wallNowMs, frameNowMs, sCtx, onFadedDeck);
        }
      }
      if (kissMidScreen && kissSample) {
        if (!kissHaloDrawn) drawKissGlowBehind(sCtx, kissMidScreen.x, kissMidScreen.y, kissSample);
        drawKissParticles(sCtx, kissMidScreen.x, kissMidScreen.y, kissSample);
      }
      for (const item of overlays) paintFurniture(sCtx, item, false, ignoreFaded);
    }
    sCtx.restore();

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(activeScratch.canvas, 0, 0, w, h, clipLeft, clipTop, w, h);
    ctx.restore();

    if (layerCached && alpha >= 1 && directLive.length > 0) {
      drawDirectToScreen();
    }
  }

  private drawTailDeckRun(
    modular: ModularHubArt,
    origin: DeviceOrigin,
    run: readonly Drawable[],
    alpha: number,
    ignoreFaded: boolean,
    onFadedDeck: boolean,
    timeSec: number,
    wallNowMs: number,
    frameNowMs: number,
    liveFrame: RoomAnimationFrame,
  ) {
    let bounds: ScreenBounds | null = null;
    for (const item of run) {
      const ib = item.kind === 'map_object' || item.kind === 'furniture'
        ? modular.liveBoundsOf(item)
        : this.snappedArea(this.compositeActorBounds(item), REPAINT_MARGIN);
      bounds = bounds ? unionBounds(bounds, ib) : ib;
    }
    if (!bounds) return;

    const { ctx, canvas } = this;
    const clipLeft = Math.max(0, Math.floor(bounds.left * origin.scale + origin.originX) - CHANGE_MARGIN);
    const clipTop = Math.max(0, Math.floor(bounds.top * origin.scale + origin.originY) - CHANGE_MARGIN);
    const clipRight = Math.min(canvas.width, Math.ceil(bounds.right * origin.scale + origin.originX) + CHANGE_MARGIN);
    const clipBottom = Math.min(canvas.height, Math.ceil(bounds.bottom * origin.scale + origin.originY) + CHANGE_MARGIN);
    const w = clipRight - clipLeft;
    const h = clipBottom - clipTop;
    if (w <= 0 || h <= 0) return;

    const scratch = this.ensureLayerScratch(w, h);
    if (!scratch) {
      ctx.save();
      ctx.globalAlpha = alpha;
      for (const item of run) {
        if (item.kind === 'map_object' || item.kind === 'furniture') {
          modular.drawStillItem(ctx, item, origin, undefined, ignoreFaded, liveFrame);
        } else {
          this.drawItem(item, timeSec, wallNowMs, frameNowMs, ctx, onFadedDeck);
        }
      }
      ctx.restore();
      return;
    }

    const sCtx = scratch.ctx;
    const scratchOrigin: DeviceOrigin = {
      scale: origin.scale,
      originX: origin.originX - clipLeft,
      originY: origin.originY - clipTop,
    };
    sCtx.save();
    sCtx.setTransform(1, 0, 0, 1, 0, 0);
    sCtx.globalAlpha = 1;
    sCtx.globalCompositeOperation = 'source-over';
    sCtx.imageSmoothingEnabled = false;
    sCtx.beginPath();
    sCtx.rect(0, 0, w, h);
    sCtx.clip();
    sCtx.clearRect(0, 0, w, h);
    sCtx.setTransform(origin.scale, 0, 0, origin.scale, scratchOrigin.originX, scratchOrigin.originY);
    for (const item of run) {
      if (item.kind === 'map_object' || item.kind === 'furniture') {
        modular.drawStillItem(sCtx, item, scratchOrigin, undefined, ignoreFaded, liveFrame);
      } else {
        this.drawItem(item, timeSec, wallNowMs, frameNowMs, sCtx, onFadedDeck);
      }
    }
    sCtx.restore();

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(scratch.canvas, 0, 0, w, h, clipLeft, clipTop, w, h);
    ctx.restore();
  }

  /**
   * Shows the item in hand on a canvas of its own, which lies above the tiles of build mode.
   * Call it after every frame. The canvas is painted only if something has changed.
   */
  drawHeld(canvas: HTMLCanvasElement, held: HeldItem, nowMs: number) {
    if (this.destroyed) return;
    if (!this.roomReady) {
      this.requestFurnitureSprites(held.furniture);
      return;
    }
    const old = this.heldFrame?.canvas === canvas ? this.heldFrame : undefined;
    const origin = this.deviceOrigin();
    const gap = held.lift - (old?.lift ?? held.lift);
    const step = prefersReducedMotion() ? 1 : ease(LIFT_RATE, Math.max(0, nowMs - (old?.at ?? nowMs)) / 1000);
    const lift = Math.abs(gap) < 0.1 ? held.lift : held.lift - gap * (1 - step);
    const { width, height } = this.canvas;
    const isSameSize = canvas.width === width && canvas.height === height;
    if (old?.complete && isSameSize && old.lift === lift && sameHeld(old.held, held) && old.origin.scale === origin.scale &&
        old.origin.originX === origin.originX && old.origin.originY === origin.originY) {
      old.at = nowMs;
      return;
    }
    const ctx = getPixelContext(canvas);
    if (!ctx) return;
    // Setting the size clears a canvas, even to the same one.
    if (!isSameSize) [canvas.width, canvas.height] = [width, height];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(origin.scale, 0, 0, origin.scale, origin.originX, origin.originY);
    drawHeldFootprint(ctx, { ...held, lift }, this.dpr / origin.scale);
    this.heldFrame = { canvas, held, origin, lift, at: nowMs, complete: this.drawHeldSprites(ctx, held, origin, lift) };
  }

  /** Everything that is in hand, back to front. False if an image has not arrived yet. */
  private drawHeldSprites(ctx: PixelContext, held: HeldItem, { scale, originX, originY }: DeviceOrigin, lift: number): boolean {
    const { x, y } = heldOffset(held);
    const origin = {
      scale, originX: originX + Math.round(x * scale), originY: originY + Math.round((y - lift) * scale),
    };
    ctx.setTransform(scale, 0, 0, scale, origin.originX, origin.originY);
    let complete = true;
    const objects = held.objects.map((placement): MapDrawable => {
      const { id, parentId, aabb, screenBounds } = placement;
      return { kind: 'map_object', id, parentId, aabb, screenBounds, placement };
    });
    for (const item of sortRenderables<FurnitureDrawable | MapDrawable>(
      [...objects, ...held.furniture.map(prop => buildFurnitureDrawable(prop, url => this.image(url), this.furnitureTints, this.options.canvasFactory ?? createCanvas))])) {
      if (item.kind === 'furniture') {
        complete &&= !furnitureSpritePending(item);
        this.drawFurnitureSprite(ctx, item);
      } else if (item.placement) {
        complete &&= this.roomImages?.get(item.placement.spriteUrl) !== undefined;
        ctx.imageSmoothingEnabled = false;
        this.modular?.drawObject(ctx, item.placement, origin);
      }
    }
    return complete;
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
    this.cancelWarmup();
    this.destroyed = true;
    this.gestures.removeEventListener('wheel', this.wheel);
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) {
      this.gestures.removeEventListener(type, this.touch);
    }
    this.imageLoadGeneration++;
    this.imageVersion++;
    this.images.clear();
    this.pendingImages = 0;
    this.furnitureTints.clear();
    this.preparedFurniture = [];
    this.preparedFurnitureById.clear();
    this.lastFurnitureImageVersion = -1;
    this.syncedModular = undefined;
    this.lastSyncedFurniture = undefined;
    this.requestedPets = [];
    this.cache.clear();
    this.nb3Cache.clear();
    this.petNb3Cache.clear();
    this.emojiCache.clear();
    this.moodTransitions.clear();
    this.floor = undefined;
    this.roomImages?.dispose();
    this.roomImages = undefined;
    this.modular?.clear();
    this.modular = undefined;
    this.modularShown = false;
    this.silhouette = undefined;
    this.layerScratch = undefined;
    this.deckFadeProgress.clear();
    this.deckFadeInitialized = false;
    this.activeFadingDeckLevels = new Set();
    this.activeDeckAlpha = 1;
    this.activeDeckStaticIds = new Set();
    this.heldFrame = undefined;
    this.probe = undefined;
    this.drawn = [];
    this.walkCycles.clear();
    this.anchors = [];
    this.petAnchors = [];
    this.hitBoxes = [];
    this.ownMoodBadgeBounds = null;
  }
}
