import { sortRenderables } from './depthSort';
import {
  clampIntegerZoom, ELEVATION_STEP_PX, footprintToAABB, pickTileAtScreen,
  projectAABBToScreenBounds, screenToWorld, TILE_HEIGHT, TILE_WIDTH, worldToScreen,
  type CameraState, type ScreenPoint, type WorldPoint,
} from './isoMath';
import {
  CELL_SIZE, drawProceduralPet, drawProceduralStudio64, loadImage, PaperDollCache,
  sheetCell, type ImageLoader, type PixelContext, type SpriteImage,
} from './paperDoll';
import { sampleLivingMotion } from './pathfinding';
import type {
  AABB3D, FurniturePlacement, PetEntity, PlayerEntity, RenderableItem, SpeechAnchor, WorldSceneState,
} from './types';

const logical: CameraState = { originX: 0, originY: 0, zoom: 1 };

interface RendererOptions {
  camera?: CameraState;
  /** A shared wrapper can receive gestures from both the canvas and stick overlay. */
  gestureTarget?: HTMLElement;
  imageLoader?: ImageLoader;
  onSpeechAnchors?: (anchors: SpeechAnchor[]) => void;
}

type Drawable = RenderableItem & (
  | { kind: 'furniture'; entity: FurniturePlacement; sprite?: SpriteImage | null }
  | { kind: 'player'; entity: PlayerEntity }
  | { kind: 'pet'; entity: PetEntity }
);

function projected(x: number, y: number, z: number) {
  const p = worldToScreen({ x, y, z }, logical);
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

/** Rasterize 2:1 edges as two-pixel runs. Canvas path strokes would blend edge pixels. */
function block(ctx: PixelContext, box: AABB3D, color: string, grid = false) {
  const { x, y } = projected(box.xMin, box.yMin, box.zMax);
  const w = Math.max(1, Math.round((box.xMax - box.xMin) * TILE_HEIGHT / 2));
  const d = Math.max(1, Math.round((box.yMax - box.yMin) * TILE_HEIGHT / 2));
  const h = Math.round((box.zMax - box.zMin) * ELEVATION_STEP_PX);
  if (h > 0) {
    for (let side = 0; side < 2; side++) {
      const length = side ? d : w;
      const start = side ? w : d;
      const sign = side ? -1 : 1;
      for (let i = 0; i < length; i++) {
        const left = x + sign * (i - start) * 2 - side * 2;
        ctx.fillStyle = color;
        ctx.fillRect(left, y + start + i, 2, h);
        ctx.fillStyle = side ? '#42243b66' : '#6636483a';
        ctx.fillRect(left, y + start + i, 2, h);
        ctx.fillStyle = '#402837';
        ctx.fillRect(left, y + start + i + h - 1, 2, 1);
      }
    }
  }
  for (let i = 0; i < w + d; i++) {
    const left = x + (Math.max(0, i - d) - Math.min(i + 1, d)) * 2;
    const right = x + (Math.min(i + 1, w) - Math.max(0, i - w)) * 2;
    ctx.fillStyle = color;
    ctx.fillRect(left, y + i, right - left, 1);
    ctx.fillStyle = grid ? '#87544527' : '#fff1cc99';
    if (i < d) ctx.fillRect(left, y + i, 2, 1);
    if (i < w) ctx.fillRect(right - 2, y + i, 2, 1);
  }
}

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
  const p = projected(x, y, z);
  const aabb = footprintToAABB(x - 0.25, y - 0.25, z,
    { width: 0.5, depth: 0.5, height: 'species' in entity ? 1 : 1.8 });
  const screenBounds = { left: p.x - 32, right: p.x + 32, top: p.y - 64, bottom: p.y };
  return 'species' in entity
    ? { kind: 'pet', id: 'pet/' + entity.id, entity, aabb, screenBounds }
    : { kind: 'player', id: 'player/' + entity.id, entity, aabb, screenBounds };
}

function drawFloor(ctx: PixelContext, scene: WorldSceneState) {
  const slopes = new Map(scene.stairs.map(s => [s.tileY * scene.gridWidth + s.tileX, s]));
  for (let y = 0; y < scene.gridHeight; y++) {
    for (let x = 0; x < scene.gridWidth; x++) {
      const slope = slopes.get(y * scene.gridWidth + x);
      const color = (x + y) % 2 ? '#f0d7b4' : '#ecd1ad';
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

export class IsoRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly cache: PaperDollCache;
  private readonly images = new Map<string, SpriteImage | null>();
  private readonly gestures: HTMLElement;
  private readonly view: CameraState;
  private anchors: SpeechAnchor[] = [];
  private width = 0;
  private height = 0;
  private dpr = 1;
  private followX = 0;
  private followY = 0;
  private lastFrame?: number;
  private raf?: number;
  private destroyed = false;
  private pinch?: { distance: number; zoom: number };
  private floor?: { scene: WorldSceneState; canvas: HTMLCanvasElement; x: number; y: number };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private scene: WorldSceneState,
    private readonly options: RendererOptions = {},
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas2D is unavailable');
    this.ctx = ctx;
    this.view = { originX: 0, originY: 0, zoom: clampIntegerZoom(options.camera?.zoom ?? 2) };
    this.cache = new PaperDollCache({ imageLoader: options.imageLoader });
    this.resize();
    const focus = this.focus();
    this.setOrigin(options.camera?.originX ?? this.width / 2 - focus.x * this.view.zoom,
      options.camera?.originY ?? this.height / 2 - focus.y * this.view.zoom);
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
    if (changedHub) {
      this.images.clear();
      this.floor = undefined;
      const focus = this.focus();
      this.setOrigin(this.width / 2 - focus.x * this.view.zoom, this.height / 2 - focus.y * this.view.zoom);
    }
  }

  private focus() {
    const local = this.scene.players.find(p => p.isLocal);
    const center = { x: this.scene.gridWidth / 2, y: this.scene.gridHeight / 2, z: 0 };
    return worldToScreen(local?.position ?? center, logical);
  }

  private setOrigin(x: number, y: number) {
    this.followX = x;
    this.followY = y;
    this.view.originX = Math.round(x);
    this.view.originY = Math.round(y);
  }

  resize(
    width = this.canvas.clientWidth || this.canvas.width / this.dpr,
    height = this.canvas.clientHeight || this.canvas.height / this.dpr,
    dpr = globalThis.devicePixelRatio || 1,
  ) {
    this.setOrigin(this.followX + (width - this.width) / 2, this.followY + (height - this.height) / 2);
    this.width = width;
    this.height = height;
    this.dpr = Math.max(1, Math.round(dpr));
    this.canvas.width = Math.round(width * this.dpr);
    this.canvas.height = Math.round(height * this.dpr);
    this.ctx.imageSmoothingEnabled = false;
  }

  setZoom(value: number, pivot: ScreenPoint = { x: this.width / 2, y: this.height / 2 }) {
    const zoom = clampIntegerZoom(value);
    const ratio = zoom / this.view.zoom;
    this.setOrigin(pivot.x + (this.followX - pivot.x) * ratio, pivot.y + (this.followY - pivot.y) * ratio);
    this.view.zoom = zoom;
  }

  private localPoint(x: number, y: number) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: x - rect.left, y: y - rect.top };
  }

  private wheel = (event: WheelEvent) => {
    event.preventDefault();
    this.setZoom(this.view.zoom - Math.sign(event.deltaY), this.localPoint(event.clientX, event.clientY));
  };

  private touch = (event: TouchEvent) => {
    const a = event.touches[0];
    const b = event.touches[1];
    if (!a || !b) {
      this.pinch = undefined;
      return;
    }
    if (event.cancelable) event.preventDefault();
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    this.pinch ??= { distance: Math.max(distance, 1), zoom: this.view.zoom };
    this.setZoom(this.pinch.zoom * distance / this.pinch.distance,
      this.localPoint((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2));
  };

  screenToWorld(screen: ScreenPoint, z = 0): WorldPoint {
    return screenToWorld(screen, this.view, z);
  }

  pickTile(screen: ScreenPoint) {
    const { gridWidth, gridHeight, floorHeightmap, stairs } = this.scene;
    const base = this.screenToWorld(screen);
    let max = 0;
    for (const row of floorHeightmap) {
      for (const z of row) if (Number.isFinite(z)) max = Math.max(max, z);
    }
    for (const s of stairs) max = Math.max(max, s.zStart, s.zEnd);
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
    }, max, gridWidth, gridHeight);
  }

  getSpeechAnchors() {
    return this.anchors;
  }

  private image(url?: string) {
    if (!url) return null;
    if (!this.images.has(url)) {
      this.images.set(url, null);
      (this.options.imageLoader ?? loadImage)(url).then(image => {
        if (this.images.has(url)) this.images.set(url, image);
      }).catch(() => { /* Keep using the procedural asset. */ });
    }
    return this.images.get(url);
  }

  private drawPlate(image: SpriteImage) {
    const center = projected(this.scene.gridWidth / 2, this.scene.gridHeight / 2, 0);
    this.ctx.drawImage(image, Math.round(center.x - image.width / 2), Math.round(center.y - image.height / 2));
  }

  private modularFloor() {
    const { gridWidth, gridHeight, floorHeightmap, stairs } = this.scene;
    const old = this.floor?.scene;
    if (!old || old.floorHeightmap !== floorHeightmap || old.stairs !== stairs ||
        old.gridWidth !== gridWidth || old.gridHeight !== gridHeight) {
      this.floor = undefined;
      const canvas = this.canvas.ownerDocument?.createElement('canvas');
      if (canvas) {
        let max = 0;
        let min = 0;
        for (const row of floorHeightmap) {
          for (const z of row) {
            if (!Number.isFinite(z)) continue;
            max = Math.max(max, z);
            min = Math.min(min, z);
          }
        }
        for (const s of stairs) {
          max = Math.max(max, s.zStart, s.zEnd);
          min = Math.min(min, s.zStart, s.zEnd);
        }
        const x = -gridHeight * TILE_WIDTH / 2;
        const y = -Math.ceil(max * ELEVATION_STEP_PX);
        canvas.width = (gridWidth + gridHeight) * TILE_WIDTH / 2;
        canvas.height = (gridWidth + gridHeight) * TILE_HEIGHT / 2 - y + Math.ceil((1 - min) * ELEVATION_STEP_PX);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.translate(-x, -y);
          drawFloor(ctx, this.scene);
          this.floor = { scene: this.scene, canvas, x, y };
        }
      }
    }
    if (this.floor) this.ctx.drawImage(this.floor.canvas, this.floor.x, this.floor.y);
    else drawFloor(this.ctx, this.scene);
  }

  private drawFurniture(item: Drawable & { kind: 'furniture' }) {
    const sprite = item.sprite;
    const bounds = item.screenBounds!;
    if (sprite) {
      this.ctx.drawImage(sprite, bounds.left, bounds.top);
    } else block(this.ctx, item.aabb, item.entity.color ?? '#cc9268');
  }

  private drawItem(item: Drawable, timeSec: number, now: number) {
    if (item.kind === 'furniture') return this.drawFurniture(item);
    const actor = item.entity;
    const { x, y, z } = actor.position;
    const p = projected(x, y, z);
    this.ctx.fillStyle = '#40283733';
    this.ctx.fillRect(p.x - 12, p.y - 2, 24, 3);
    this.ctx.fillRect(p.x - 8, p.y + 1, 16, 1);
    const motion = sampleLivingMotion(timeSec, actor.animPhaseOffset, actor.action === 'walk');
    if (item.kind === 'pet') {
      drawProceduralPet(this.ctx, p.x, p.y, CELL_SIZE, item.entity, motion);
      return;
    }
    const player = item.entity;
    const sheet = this.cache.getSheet(player.outfit);
    if (sheet) {
      const cell = sheetCell(player.facing, player.action, motion.walkFrameIndex);
      this.ctx.drawImage(sheet, cell.x, cell.y, CELL_SIZE, CELL_SIZE,
        p.x - CELL_SIZE / 2, p.y - CELL_SIZE + motion.breathOffsetPx, CELL_SIZE, CELL_SIZE);
    } else {
      drawProceduralStudio64(this.ctx, p.x, p.y, CELL_SIZE, {
        ...motion, walkFrame: motion.walkFrameIndex, outfit: player.outfit, action: player.action, facing: player.facing,
      });
    }
    const { originX, originY, zoom } = this.view;
    this.anchors.push({
      entityId: player.id, displayName: player.displayName, isLocal: player.isLocal,
      screenX: originX + p.x * zoom, screenY: originY + (p.y - CELL_SIZE) * zoom,
      text: player.speechBubble && player.speechBubble.expiresAt > now ? player.speechBubble.text : undefined,
      emote: player.emote && player.emote.expiresAt > now ? player.emote.icon : undefined,
    });
  }

  renderFrame(nowMs: number) {
    if (this.destroyed) return;
    const dt = Math.max(0, nowMs - (this.lastFrame ?? nowMs)) / 1000;
    this.lastFrame = nowMs;
    const { ctx, scene, view, dpr } = this;
    if (scene.players.some(p => p.isLocal)) {
      const target = this.focus();
      const f = 1 - Math.exp(-9 * dt);
      this.setOrigin(this.followX + (this.width / 2 - target.x * view.zoom - this.followX) * f,
        this.followY + (this.height / 2 - target.y * view.zoom - this.followY) * f);
    }
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.translate(view.originX, view.originY);
    ctx.scale(view.zoom, view.zoom);

    // 1. Stationary shell or cached slabs, followed by ground decals.
    const shell = scene.renderMode === 'shell_hybrid';
    const plate = shell && this.image(scene.cleanPlateUrl);
    if (plate) this.drawPlate(plate);
    else this.modularFloor();
    const items: Drawable[] = [];
    const foreground: Drawable[] = [];
    for (const prop of scene.furniture) {
      const item = furnitureItem(prop, this.image(prop.spriteUrl));
      if (prop.layer === 'floor_decal') this.drawItem(item, 0, 0);
      else if (prop.layer === 'overlay') foreground.push(item);
      else items.push(item);
    }

    // 2. World geometry and actors. Split at the railing's elevation when present.
    this.anchors = [];
    const now = Date.now();
    const overlay = shell && this.image(scene.topOverlayUrl);
    for (const player of scene.players) items.push(actorItem(player));
    for (const pet of scene.pets) items.push(actorItem(pet));
    const above: Drawable[] = [];
    for (const item of sortRenderables(items)) {
      if (overlay && item.aabb.zMin >= (scene.topOverlayElevationBand ?? Infinity)) above.push(item);
      else this.drawItem(item, nowMs / 1000, now);
    }

    // 3. Occlusion and the part of the world above it.
    if (overlay) this.drawPlate(overlay);
    for (const item of above) this.drawItem(item, nowMs / 1000, now);
    for (const item of foreground) this.drawItem(item, nowMs / 1000, now);

    // 4. Tint only the world. The HUD receives untinted CSS-pixel anchors.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (scene.timeOfDayTint) {
      ctx.fillStyle = scene.timeOfDayTint;
      ctx.fillRect(0, 0, this.width, this.height);
    }
    this.options.onSpeechAnchors?.(this.anchors);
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
    this.anchors = [];
  }
}
