import { findCatalogItem, findVariant, type CatalogItem, type Rotation } from '@/features/build/catalog';
import {
  FURNITURE_SPRITE_SPECS, furnitureSpriteLayout, furnitureSpriteUrl, variantColorAdjust, variantFilter,
  type FurnitureSpriteLayout, type VariantColorAdjust,
} from '@/features/build/nb3Furniture';
import { COVER_ALPHA } from './covering';
import {
  footprintToAABB, projectAABBToScreenBounds, TILE_WIDTH, worldToScreen, type ScreenPoint,
} from './isoMath';
import { furnitureSpriteId } from './layout/resolve';
import { createCanvas, getPixelContext, type PixelContext, type SpriteImage } from './paperDoll';
import { block, logical } from './pixelBlock';
import type { FurniturePlacement, RenderableItem, RenderLayer, ScreenBounds } from './types';

/** Scaling unit shared with the fallback contact-shadow ellipse path. */
const SHADOW_UNIT_RADIUS = 15;
const SHADOW_COLOR = '#180e0a';

export type FurnitureDrawable = RenderableItem & {
  kind: 'furniture';
  entity: FurniturePlacement;
  /** One can see through it, because it hides what is being arranged. */
  faded?: boolean;
  layer: RenderLayer;
  catalogItem?: CatalogItem;
  layout?: FurnitureSpriteLayout;
  sprite?: SpriteImage | null;
  cssFilter?: string;
  screenBounds: ScreenBounds;
  /** World-pixel bounds covering both the sprite and any contact shadow. */
  paintBounds: ScreenBounds;
  /** Resolved sprite URL (`entity.spriteUrl ?? spec?.src`) for readiness tracking. */
  spriteUrl?: string;
  /** Raw untinted source image identity used to construct `sprite`. */
  rawSprite?: SpriteImage | null;
};

export interface FurnitureTintEntry {
  source: SpriteImage;
  sprite: SpriteImage;
  cssFilter?: string;
}

export interface FurnitureShadowGeometry {
  p0: ScreenPoint;
  p1: ScreenPoint;
  p2: ScreenPoint;
  p3: ScreenPoint;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  lineWidth: number;
  alpha: number;
  bounds: ScreenBounds;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function degreesToRotation(rotation: 0 | 90 | 180 | 270): Rotation {
  return (((Math.round(rotation / 90) % 4) + 4) % 4) as Rotation;
}

export function unionBounds(a: ScreenBounds, b: ScreenBounds): ScreenBounds {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

export function boundsEqual(a: ScreenBounds, b: ScreenBounds): boolean {
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

/**
 * Reproduces CSS `hue-rotate() saturate() brightness()` per-pixel on RGBA ImageData
 * (iOS Safari WebKit-safe; preserves the alpha channel verbatim).
 */
export function applyVariantColorAdjust(data: Uint8ClampedArray, adj: VariantColorAdjust): void {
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

/**
 * Resolves a variant-tinted bitmap for a furniture sprite, or caches the CSS filter fallback
 * when pixel readback is unavailable so failed readbacks are never polled per frame.
 */
export function resolveFurnitureTint(
  catalogItem: CatalogItem,
  variant: string | null | undefined,
  rawSprite: SpriteImage | null | undefined,
  tintCache: Map<string, FurnitureTintEntry>,
  canvasFactory: typeof createCanvas = createCanvas,
  spriteKeySuffix = '',
): { sprite: SpriteImage | null | undefined; cssFilter?: string } {
  if (!rawSprite) return { sprite: rawSprite };
  const adj = variantColorAdjust(catalogItem, variant);
  if (!adj) return { sprite: rawSprite };

  const variantId = findVariant(catalogItem, variant).id;
  const key = `${catalogItem.id}:${variantId}${spriteKeySuffix}`;
  const cached = tintCache.get(key);
  if (cached && cached.source === rawSprite) {
    return { sprite: cached.sprite, cssFilter: cached.cssFilter };
  }

  const w = rawSprite.width;
  const h = rawSprite.height;
  const canvas = w > 0 && h > 0 ? canvasFactory(w, h) : null;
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
      tintCache.set(key, { source: rawSprite, sprite: canvas });
      return { sprite: canvas };
    } catch {
      // Cross-origin or headless canvas readback blocked; fall back to ctx.filter.
    }
  }

  const cssFilter = variantFilter(catalogItem, variant);
  tintCache.set(key, { source: rawSprite, sprite: rawSprite, cssFilter });
  return { sprite: rawSprite, cssFilter };
}

/**
 * Computes both the drawing geometry and conservative logical bounds of a placed
 * world furniture contact shadow (covering both the rounded-stroke quad and fallback ellipse).
 */
export function furnitureShadowGeometry(
  origin: ScreenPoint,
  footprintWidth: number,
  footprintDepth: number,
  stackable: boolean,
): FurnitureShadowGeometry {
  const inset = stackable ? 0.22 : 0.12;
  const x0 = inset;
  const y0 = inset;
  const x1 = Math.max(inset, footprintWidth - inset);
  const y1 = Math.max(inset, footprintDepth - inset);
  const lp0 = worldToScreen({ x: x0, y: y0, z: 0 }, logical);
  const lp1 = worldToScreen({ x: x1, y: y0, z: 0 }, logical);
  const lp2 = worldToScreen({ x: x1, y: y1, z: 0 }, logical);
  const lp3 = worldToScreen({ x: x0, y: y1, z: 0 }, logical);
  const p0 = { x: origin.x + lp0.x, y: origin.y + lp0.y };
  const p1 = { x: origin.x + lp1.x, y: origin.y + lp1.y };
  const p2 = { x: origin.x + lp2.x, y: origin.y + lp2.y };
  const p3 = { x: origin.x + lp3.x, y: origin.y + lp3.y };

  const lineWidth = stackable ? 5 : 7;
  const halfStroke = lineWidth / 2;
  const alpha = stackable ? 0.11 : 0.14;
  const cx = (p0.x + p2.x) / 2;
  const cy = (p0.y + p2.y) / 2;
  const rx = ((footprintWidth + footprintDepth) * TILE_WIDTH) / 4 * 0.88;
  const ry = rx * 0.5;

  const quadLeft = Math.min(p0.x, p1.x, p2.x, p3.x) - halfStroke;
  const quadRight = Math.max(p0.x, p1.x, p2.x, p3.x) + halfStroke;
  const quadTop = Math.min(p0.y, p1.y, p2.y, p3.y) - halfStroke;
  const quadBottom = Math.max(p0.y, p1.y, p2.y, p3.y) + halfStroke;

  return {
    p0, p1, p2, p3, cx, cy, rx, ry, lineWidth, alpha,
    bounds: {
      left: Math.min(quadLeft, cx - rx),
      right: Math.max(quadRight, cx + rx),
      top: Math.min(quadTop, cy - ry),
      bottom: Math.max(quadBottom, cy + ry),
    },
  };
}

/** Whether two furniture placements produce the same visual output (ignoring non-visual fields). */
export function sameFurnitureVisualProps(a: FurniturePlacement, b: FurniturePlacement): boolean {
  return (
    a.id === b.id &&
    a.catalogId === b.catalogId &&
    a.x === b.x &&
    a.y === b.y &&
    a.z === b.z &&
    a.width === b.width &&
    a.depth === b.depth &&
    a.height === b.height &&
    a.rotation === b.rotation &&
    (a.variant ?? null) === (b.variant ?? null) &&
    Boolean(a.stackable) === Boolean(b.stackable) &&
    a.spriteUrl === b.spriteUrl &&
    a.color === b.color &&
    a.layer === b.layer &&
    a.parentId === b.parentId
  );
}

/** Whether two prepared furniture drawables paint identically at the same bounds and layer. */
export function sameFurnitureDrawable(a: FurnitureDrawable, b: FurnitureDrawable): boolean {
  return (
    a === b || (
      sameFurnitureVisualProps(a.entity, b.entity) &&
      a.layer === b.layer &&
      Boolean(a.faded) === Boolean(b.faded) &&
      a.sprite === b.sprite &&
      a.cssFilter === b.cssFilter &&
      a.parentId === b.parentId &&
      a.layerOrder === b.layerOrder &&
      boundsEqual(a.screenBounds, b.screenBounds) &&
      boundsEqual(a.paintBounds, b.paintBounds)
    )
  );
}

/**
 * Resolves the sprite URL for a furniture placement, preferring an explicit
 * custom `spriteUrl` over the rotation-aware catalog/spec default.
 */
export function resolveFurnitureSpriteUrl(
  entity: Pick<FurniturePlacement, 'catalogId' | 'spriteUrl'> & Partial<Pick<FurniturePlacement, 'rotation'>>,
  catalogItem?: CatalogItem,
  layout?: Pick<FurnitureSpriteLayout, 'src'>,
): string | undefined {
  if (entity.spriteUrl != null) return entity.spriteUrl;
  if (layout) return layout.src;
  const resolvedCatalog = catalogItem ?? findCatalogItem(entity.catalogId);
  return resolvedCatalog
    ? furnitureSpriteUrl(resolvedCatalog.id, degreesToRotation(entity.rotation ?? 0))
    : FURNITURE_SPRITE_SPECS[entity.catalogId]?.src;
}

/** A missing URL or a failed request (null) has already reached its fallback. */
export function furnitureSpritePending(item: FurnitureDrawable): boolean {
  return Boolean(item.spriteUrl) && item.rawSprite === undefined;
}

export function buildFurnitureDrawable(
  sourceEntity: FurniturePlacement,
  lookupImage: (url?: string) => SpriteImage | null | undefined,
  tintCache: Map<string, FurnitureTintEntry>,
  canvasFactory: typeof createCanvas = createCanvas,
  faded = false,
): FurnitureDrawable {
  // Snapshot visual fields so subsequent caller mutations never corrupt cached bounds.
  const entity: FurniturePlacement = { ...sourceEntity };
  const catalogItem = findCatalogItem(entity.catalogId);
  const spec = catalogItem ? FURNITURE_SPRITE_SPECS[catalogItem.id] : FURNITURE_SPRITE_SPECS[entity.catalogId];
  const rotation = degreesToRotation(entity.rotation);
  const layout = catalogItem && spec ? furnitureSpriteLayout(catalogItem, rotation) : undefined;
  const spriteUrl = resolveFurnitureSpriteUrl(entity, catalogItem, layout);
  const rawSprite = lookupImage(spriteUrl);

  let sprite: SpriteImage | null | undefined = rawSprite;
  let cssFilter: string | undefined;

  if (catalogItem && layout) {
    const resolved = resolveFurnitureTint(
      catalogItem, entity.variant, rawSprite, tintCache, canvasFactory, layout.rear ? ':rear' : '',
    );
    sprite = resolved.sprite;
    cssFilter = resolved.cssFilter;
  }

  const aabb = footprintToAABB(entity.x, entity.y, entity.z, entity, entity.rotation);
  const layer: RenderLayer = entity.layer ?? (catalogItem?.layer === 'floor' ? 'floor_decal' : 'world');
  let screenBounds: ScreenBounds;
  let paintBounds: ScreenBounds;

  if (layout) {
    const origin = worldToScreen({ x: entity.x, y: entity.y, z: entity.z }, logical);
    screenBounds = {
      left: origin.x + layout.left,
      top: origin.y + layout.top,
      right: origin.x + layout.left + layout.width,
      bottom: origin.y + layout.top + layout.height,
    };
    if (layer === 'world') {
      const shadow = furnitureShadowGeometry(origin, layout.footprintWidth, layout.footprintDepth, Boolean(entity.stackable));
      paintBounds = unionBounds(screenBounds, shadow.bounds);
    } else {
      paintBounds = screenBounds;
    }
  } else {
    screenBounds = projectAABBToScreenBounds(aabb, logical);
    if (sprite) {
      const center = (screenBounds.left + screenBounds.right) / 2;
      screenBounds.left = Math.round(center - sprite.width / 2);
      screenBounds.right = screenBounds.left + sprite.width;
      screenBounds.bottom = Math.round(screenBounds.bottom);
      screenBounds.top = screenBounds.bottom - sprite.height;
    }
    paintBounds = screenBounds;
  }

  return {
    id: furnitureSpriteId(entity.id),
    parentId: entity.parentId,
    kind: 'furniture',
    entity,
    faded: faded || undefined,
    layer,
    catalogItem,
    layout,
    aabb,
    sprite,
    cssFilter,
    screenBounds,
    paintBounds,
    spriteUrl,
    rawSprite,
  };
}

/** Subtle 2:1 isometric ground/tabletop contact shadow under placed world furniture. */
export function paintFurnitureShadow(ctx: PixelContext, item: FurnitureDrawable): void {
  const { entity, layout } = item;
  if (!layout || !item.sprite || item.layer !== 'world') return;
  const origin = worldToScreen({ x: entity.x, y: entity.y, z: entity.z }, logical);
  const geom = furnitureShadowGeometry(origin, layout.footprintWidth, layout.footprintDepth, Boolean(entity.stackable));

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = geom.alpha;
  ctx.fillStyle = SHADOW_COLOR;
  ctx.strokeStyle = SHADOW_COLOR;
  ctx.lineWidth = geom.lineWidth;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function' && typeof ctx.closePath === 'function') {
    ctx.moveTo(geom.p0.x, geom.p0.y);
    ctx.lineTo(geom.p1.x, geom.p1.y);
    ctx.lineTo(geom.p2.x, geom.p2.y);
    ctx.lineTo(geom.p3.x, geom.p3.y);
    ctx.closePath();
    ctx.fill();
    if (typeof ctx.stroke === 'function') ctx.stroke();
  } else {
    ctx.translate(geom.cx, geom.cy);
    ctx.scale(geom.rx / SHADOW_UNIT_RADIUS, geom.ry / SHADOW_UNIT_RADIUS);
    ctx.arc(0, 0, SHADOW_UNIT_RADIUS, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Paints only the furniture sprite (or plain-grid fallback block). Used directly by hit-test probes. */
export function paintFurnitureSprite(
  ctx: PixelContext, item: FurnitureDrawable, plainGrid = false, ignoreFaded = false,
): void {
  const { layout, sprite, cssFilter, entity, aabb, screenBounds } = item;
  if (!sprite) {
    if (!layout && plainGrid && !furnitureSpritePending(item)) block(ctx, aabb, entity.color ?? '#cc9268');
    return;
  }
  ctx.save();
  ctx.globalAlpha = item.faded && !ignoreFaded ? COVER_ALPHA : 1;
  ctx.globalCompositeOperation = 'source-over';
  if (!layout) {
    ctx.drawImage(sprite, screenBounds.left, screenBounds.top);
    ctx.restore();
    return;
  }
  const origin = worldToScreen({ x: entity.x, y: entity.y, z: entity.z }, logical);
  const drawX = origin.x + layout.left;
  const drawY = origin.y + layout.top;
  const prevSmooth = ctx.imageSmoothingEnabled;
  const prevQuality = ctx.imageSmoothingQuality;
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = 'high';
  }
  if (cssFilter && 'filter' in ctx) {
    ctx.filter = cssFilter;
  }
  if (layout.flipped) {
    ctx.translate(drawX + layout.width, drawY);
    ctx.scale(-1, 1);
    ctx.drawImage(sprite, 0, 0, layout.width, layout.height);
  } else {
    ctx.drawImage(sprite, drawX, drawY, layout.width, layout.height);
  }
  if (cssFilter && 'filter' in ctx) {
    ctx.filter = 'none';
  }
  ctx.restore();
  ctx.imageSmoothingEnabled = prevSmooth;
  if ('imageSmoothingQuality' in ctx && prevQuality !== undefined) {
    ctx.imageSmoothingQuality = prevQuality;
  }
}

/** Paints a furniture item including its contact shadow (for world items with catalog layouts). */
export function paintFurniture(
  ctx: PixelContext, item: FurnitureDrawable, plainGrid = false, ignoreFaded = false,
): void {
  if (item.layout && item.sprite && item.layer === 'world' && (!item.faded || ignoreFaded)) {
    paintFurnitureShadow(ctx, item);
  }
  paintFurnitureSprite(ctx, item, plainGrid, ignoreFaded);
}
