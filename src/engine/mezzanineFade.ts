import { COVER_ALPHA } from './covering';
import { unionBounds, type FurnitureDrawable } from './furnitureArt';
import { assemblyOfMember } from './layout/definitions';
import { furnitureSpriteId } from './layout/resolve';
import { overlaps, paintBoundsOf, type StillDrawable, type StillRoom } from './stillRoom';
import type { WorldPoint } from './isoMath';
import type {
  AABB3D, FurniturePlacement, MapObjectPlacement, ModularFloorSlab, ModularLevelDef,
  ModularStairLink, ModularWorldLayout, PetEntity, PlayerEntity, ScreenBounds,
} from './types';

/** Target opacity of the mezzanine deck and everything on it while the local player is underneath. */
export const UNDER_DECK_ALPHA = 0.25;
/** Duration of the smooth fade transition when walking under or out from a mezzanine deck. */
export const DECK_FADE_DURATION_MS = 250;
/** Minimum opacity at which a fading deck still counts as solid for a tap (matches SOLID_ALPHA / 255). */
export const DECK_PICK_SOLID_ALPHA = 128 / 255;

const EPS = 1e-6;
/** Small horizontal leeway for furniture or perched pets resting right on a balcony edge. */
const DECK_EDGE_MARGIN = 0.25;
/** Vertical tolerance below a deck surface for items standing on that deck. */
const DECK_SURFACE_TOLERANCE = 0.5;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Returns every mezzanine-layer level in `layout`. */
export function deckLevelsOf(layout: ModularWorldLayout): ModularLevelDef[] {
  return layout.levels.filter((level) => level.floorRenderLayer === 'mezzanine');
}

/** Returns the set of mezzanine-layer level IDs in `layout`. */
export function deckLevelIdSet(layout: ModularWorldLayout): Set<string> {
  const ids = new Set<string>();
  for (const level of layout.levels) {
    if (level.floorRenderLayer === 'mezzanine') ids.add(level.id);
  }
  return ids;
}

/** Whether continuous world point `(x, y)` lies inside any tile region of `level`. */
export function pointInLevelRegions(level: ModularLevelDef, x: number, y: number, margin = 0): boolean {
  for (const region of level.tileRegions) {
    if (
      x >= region.x - margin &&
      x < region.x + region.width + margin &&
      y >= region.y - margin &&
      y < region.y + region.depth + margin
    ) {
      return true;
    }
  }
  return false;
}

function stairLinkAtTile(layout: ModularWorldLayout, tx: number, ty: number): ModularStairLink | undefined {
  for (const link of layout.stairs) {
    for (const tile of link.tiles) {
      if (tile.tileX === tx && tile.tileY === ty) return link;
    }
  }
  return undefined;
}

/**
 * Returns the mezzanine level IDs that currently overhang `position` while the actor stands
 * on the floor below them. Standing on the deck itself, elsewhere in the room, or on the
 * upper half of stairs emerging onto the deck returns an empty set.
 */
export function underDeckLevelIds(layout: ModularWorldLayout, position: WorldPoint): Set<string> {
  const result = new Set<string>();
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
    return result;
  }
  const tx = Math.floor(position.x);
  const ty = Math.floor(position.y);
  const underZ = layout.underHeightmap[ty]?.[tx];
  if (underZ === undefined || !Number.isFinite(underZ)) return result;

  const stair = stairLinkAtTile(layout, tx, ty);
  for (const deck of layout.levels) {
    if (deck.floorRenderLayer !== 'mezzanine') continue;
    if (!pointInLevelRegions(deck, tx + 0.5, ty + 0.5)) continue;
    if (deck.elevationSteps <= underZ + 0.05) continue;

    if (stair && (stair.toLevel === deck.id || stair.fromLevel === deck.id)) {
      const otherLevelId = stair.toLevel === deck.id ? stair.fromLevel : stair.toLevel;
      const lowerZ = layout.levels.find((l) => l.id === otherLevelId)?.elevationSteps ?? 0;
      const midpoint = lowerZ + (deck.elevationSteps - lowerZ) * 0.5;
      if (position.z < midpoint) result.add(deck.id);
      continue;
    }

    if (Math.abs(position.z - underZ) < Math.abs(position.z - deck.elevationSteps)) {
      result.add(deck.id);
    }
  }
  return result;
}

/** Convenience predicate for whether `position` is underneath any mezzanine deck in `layout`. */
export function isPositionUnderDeck(layout: ModularWorldLayout, position: WorldPoint): boolean {
  return underDeckLevelIds(layout, position).size > 0;
}

/**
 * Advances normalized fade progress in `[0, 1]` (`0` = solid, `1` = faded) toward `underDeck`.
 * Frame-rate independent; switches instantly when `reducedMotion` is true.
 */
export function stepDeckFade(
  current: number,
  underDeck: boolean,
  dtMs: number,
  reducedMotion: boolean,
  durationMs = DECK_FADE_DURATION_MS,
): number {
  const target = underDeck ? 1 : 0;
  if (reducedMotion || durationMs <= 0) return target;
  const clampedCurrent = clamp(current, 0, 1);
  if (clampedCurrent === target) return target;
  const step = Math.max(0, dtMs) / durationMs;
  return clampedCurrent < target
    ? Math.min(target, clampedCurrent + step)
    : Math.max(target, clampedCurrent - step);
}

/** Maps linear fade progress `t in [0, 1]` through smoothstep to deck opacity in `[minAlpha, 1]`. */
export function deckAlphaFromProgress(progress: number, minAlpha = UNDER_DECK_ALPHA): number {
  const t = clamp(progress, 0, 1);
  const eased = t * t * (3 - 2 * t);
  return 1 + (minAlpha - 1) * eased;
}

/** Composes under-deck fade with build-mode whole-deck fade by taking the more transparent alpha. */
export function composeDeckAlpha(underDeckAlpha: number, buildModeFadesDeck: boolean): number {
  const clamped = clamp(underDeckAlpha, 0, 1);
  return buildModeFadesDeck ? Math.min(COVER_ALPHA, clamped) : clamped;
}

/**
 * Smooth silhouette weight for fading deck geometry during the first half of a fade tween,
 * avoiding a visibility dip while keeping the local player crisp once the deck is see-through.
 */
export function deckSilhouetteWeight(effectiveDeckAlpha: number): number {
  return clamp((effectiveDeckAlpha - 0.5) / 0.5, 0, 1);
}

/**
 * Whether a map object belongs to one of `deckLevelIds` as part of the fading loft
 * (excluding far back-wall shell/mounted geometry that sits behind the entire room floor).
 */
export function isDeckMapObject(
  obj: Pick<MapObjectPlacement, 'id' | 'levelId' | 'aabb'>,
  deckLevelIds: ReadonlySet<string>,
): boolean {
  if (!deckLevelIds.has(obj.levelId)) return false;
  const placement = assemblyOfMember(obj.id)?.placement;
  // One step up hides what is one tile further back in both directions.
  const hidesFloor = obj.aabb.xMax - obj.aabb.zMin > 0 && obj.aabb.yMax - obj.aabb.zMin > 0;
  return (placement !== 'shell' && placement !== 'mounted') || hidesFloor;
}

/** Whether a floor slab belongs to one of `deckLevelIds`. */
export function isDeckSlab(slab: Pick<ModularFloorSlab, 'levelId'>, deckLevelIds: ReadonlySet<string>): boolean {
  return deckLevelIds.has(slab.levelId);
}

/** Whether a placed furniture item stands on (or is stacked on a host standing on) one of `deckLevelIds`. */
export function isFurnitureOnDeck(
  item: FurniturePlacement,
  layout: ModularWorldLayout,
  deckLevelIds: ReadonlySet<string>,
  furnitureBySpriteId?: ReadonlyMap<string, FurniturePlacement>,
  mapObjectsById?: ReadonlyMap<string, MapObjectPlacement>,
): boolean {
  if (deckLevelIds.size === 0) return false;

  // Follow parent chain so small props stacked on a table inherit their host's floor.
  let current: FurniturePlacement = item;
  const visited = new Set<string>();
  while (current.parentId && !visited.has(current.parentId)) {
    visited.add(current.parentId);
    const mapHost = mapObjectsById
      ? mapObjectsById.get(current.parentId)
      : layout.objects.find((obj) => obj.id === current.parentId);
    if (mapHost) return deckLevelIds.has(mapHost.levelId);
    const furnHost = furnitureBySpriteId?.get(current.parentId);
    if (!furnHost) break;
    current = furnHost;
  }

  const swap = current.rotation === 90 || current.rotation === 270;
  const width = swap ? current.depth : current.width;
  const depth = swap ? current.width : current.depth;
  const cx = current.x + width / 2;
  const cy = current.y + depth / 2;
  const tx = Math.floor(cx);
  const ty = Math.floor(cy);
  const underZ = layout.underHeightmap[ty]?.[tx];

  for (const deck of layout.levels) {
    if (!deckLevelIds.has(deck.id)) continue;
    if (!pointInLevelRegions(deck, cx, cy, DECK_EDGE_MARGIN)) continue;
    if (current.z < deck.elevationSteps - DECK_SURFACE_TOLERANCE) continue;
    if (
      underZ === undefined ||
      !Number.isFinite(underZ) ||
      current.z >= deck.elevationSteps - 0.1 ||
      Math.abs(current.z - deck.elevationSteps) <= Math.abs(current.z - underZ)
    ) {
      return true;
    }
  }
  return false;
}

/** Whether a live player or pet stands or perches on one of `deckLevelIds`. */
export function isActorOnDeck(
  actor: Pick<PlayerEntity, 'position'> | PetEntity,
  layout: ModularWorldLayout,
  deckLevelIds: ReadonlySet<string>,
): boolean {
  if (deckLevelIds.size === 0) return false;
  const { x, y } = actor.position;
  const isPet = 'species' in actor;
  const supportZ = isPet ? (actor.groundZ ?? actor.position.z) : actor.position.z;
  const margin = isPet && actor.isPerched ? DECK_EDGE_MARGIN : 0;

  for (const deck of layout.levels) {
    if (!deckLevelIds.has(deck.id)) continue;
    if (!pointInLevelRegions(deck, x, y, margin)) continue;
    if (supportZ < deck.elevationSteps - DECK_SURFACE_TOLERANCE) continue;
    const tx = Math.floor(x);
    const ty = Math.floor(y);
    const underZ = layout.underHeightmap[ty]?.[tx];
    if (
      underZ === undefined ||
      !Number.isFinite(underZ) ||
      supportZ >= deck.elevationSteps - 0.1 ||
      Math.abs(supportZ - deck.elevationSteps) <= Math.abs(supportZ - underZ)
    ) {
      return true;
    }
  }
  return false;
}

function behind(a: AABB3D, b: AABB3D): boolean {
  return a.xMax <= b.xMin + EPS || a.yMax <= b.yMin + EPS || a.zMax <= b.zMin + EPS;
}

/**
 * Whether item `a` has a direct topological depth edge requiring it to draw before `b`.
 * Mirrors the edge rule in `depthSort.ts`.
 */
export function mustPrecede(
  a: { id: string; parentId?: string; aabb: AABB3D; screenBounds?: ScreenBounds },
  b: { id: string; parentId?: string; aabb: AABB3D; screenBounds?: ScreenBounds },
): boolean {
  if (b.parentId === a.id) return true;
  if (a.parentId === b.id) return false;
  if (a.screenBounds && b.screenBounds && !overlaps(a.screenBounds, b.screenBounds)) return false;
  return Number(behind(b.aabb, a.aabb)) - Number(behind(a.aabb, b.aabb)) < 0;
}

export interface DeckLayerPartition {
  readonly deckLevelIds: ReadonlySet<string>;
  readonly deckKey: string;
  /** All static drawable IDs belonging to the fading deck (across deck and tail bands). */
  readonly deckStaticIds: ReadonlySet<string>;
  readonly belowDecals: readonly StillDrawable[];
  readonly deckDecals: readonly StillDrawable[];
  readonly belowWorld: readonly StillDrawable[];
  readonly deckWorld: readonly StillDrawable[];
  readonly aboveWorld: readonly StillDrawable[];
  readonly tailWorld: readonly StillDrawable[];
  readonly deckOverlays: readonly FurnitureDrawable[];
  readonly aboveOverlays: readonly FurnitureDrawable[];
  readonly belowIds: ReadonlySet<string>;
  readonly deckIds: ReadonlySet<string>;
  readonly aboveIds: ReadonlySet<string>;
  readonly tailIds: ReadonlySet<string>;
  readonly deckBounds: ScreenBounds | null;
  readonly aboveBounds: ScreenBounds | null;
}

export function deckLevelsKey(deckLevelIds: ReadonlySet<string>): string {
  return [...deckLevelIds].sort().join('|');
}

function unionPaintBounds(items: readonly StillDrawable[], initial: ScreenBounds | null = null): ScreenBounds | null {
  let bounds = initial;
  for (const item of items) {
    const pb = paintBoundsOf(item);
    bounds = bounds ? unionBounds(bounds, pb) : pb;
  }
  return bounds;
}

/**
 * Partitions a static `StillRoom` into four depth-ordered bands for cached deck-alpha compositing:
 * 1. `below` — ground floor, under-deck architecture, back walls, and items behind/outside the deck.
 * 2. `deck` — the fading mezzanine slab(s), edges, railings, and static objects/furniture on the deck.
 * 3. `above` — foreground ground/lounge geometry sorting after the deck (stairs, atrium tree, etc.).
 * 4. `tail` — rare deck items sorting after an `above` item (e.g. stair handrail head) and their dependents.
 */
export function partitionStillRoomForDecks(
  stillRoom: StillRoom,
  layout: ModularWorldLayout,
  deckLevelIds: ReadonlySet<string>,
): DeckLayerPartition {
  const mapObjectsById = new Map<string, MapObjectPlacement>();
  for (const obj of layout.objects) mapObjectsById.set(obj.id, obj);
  const furnitureBySpriteId = new Map<string, FurniturePlacement>();
  for (const item of stillRoom.furniture) {
    furnitureBySpriteId.set(furnitureSpriteId(item.entity.id), item.entity);
  }

  const deckStaticIds = new Set<string>();
  const isDeckStatic = (item: StillDrawable): boolean => {
    if (item.kind === 'map_object') {
      return item.slab
        ? isDeckSlab(item.slab, deckLevelIds)
        : isDeckMapObject(item.placement, deckLevelIds);
    }
    return isFurnitureOnDeck(item.entity, layout, deckLevelIds, furnitureBySpriteId, mapObjectsById);
  };

  const belowDecals: StillDrawable[] = [];
  const deckDecals: StillDrawable[] = [];
  for (const item of stillRoom.decals) {
    if (isDeckStatic(item)) {
      deckStaticIds.add(item.id);
      deckDecals.push(item);
    } else {
      belowDecals.push(item);
    }
  }

  const deckOverlays: FurnitureDrawable[] = [];
  const aboveOverlays: FurnitureDrawable[] = [];
  for (const item of stillRoom.overlays) {
    if (isDeckStatic(item)) {
      deckStaticIds.add(item.id);
      deckOverlays.push(item);
    } else {
      aboveOverlays.push(item);
    }
  }

  const world = stillRoom.world;
  const worldIsDeck = new Uint8Array(world.length);
  for (let i = 0; i < world.length; i++) {
    if (isDeckStatic(world[i]!)) {
      worldIsDeck[i] = 1;
      deckStaticIds.add(world[i]!.id);
    }
  }

  const belowWorld: StillDrawable[] = [];
  const deckWorld: StillDrawable[] = [];
  const aboveWorld: StillDrawable[] = [];
  const tailWorld: StillDrawable[] = [];
  const belowIds = new Set<string>();
  const deckIds = new Set<string>();
  const aboveIds = new Set<string>();
  const tailIds = new Set<string>();

  const dependsOn = (item: StillDrawable, band: readonly StillDrawable[]): boolean => {
    for (let i = 0; i < band.length; i++) {
      if (mustPrecede(band[i]!, item)) return true;
    }
    return false;
  };

  for (let i = 0; i < world.length; i++) {
    const item = world[i]!;
    if (worldIsDeck[i] === 1) {
      if (dependsOn(item, aboveWorld) || dependsOn(item, tailWorld)) {
        tailWorld.push(item);
        tailIds.add(item.id);
      } else {
        deckWorld.push(item);
        deckIds.add(item.id);
      }
      continue;
    }

    // Back-wall shell/mounted pieces on a fading deck level sit behind deck furniture unless
    // anchored to an `above` parent (e.g., an upper post continuing a ground-floor post in front of the deck).
    const isDeckBackShell =
      item.kind === 'map_object' &&
      item.placement !== undefined &&
      deckLevelIds.has(item.placement.levelId);
    if (isDeckBackShell && !dependsOn(item, aboveWorld) && !dependsOn(item, tailWorld)) {
      belowWorld.push(item);
      belowIds.add(item.id);
      continue;
    }

    if (dependsOn(item, tailWorld)) {
      tailWorld.push(item);
      tailIds.add(item.id);
    } else if (dependsOn(item, deckWorld) || dependsOn(item, aboveWorld)) {
      aboveWorld.push(item);
      aboveIds.add(item.id);
    } else {
      belowWorld.push(item);
      belowIds.add(item.id);
    }
  }

  for (const item of belowDecals) belowIds.add(item.id);
  for (const item of deckDecals) deckIds.add(item.id);
  for (const item of deckOverlays) deckIds.add(item.id);
  for (const item of aboveOverlays) aboveIds.add(item.id);

  let deckBounds = unionPaintBounds(deckDecals);
  deckBounds = unionPaintBounds(deckWorld, deckBounds);
  deckBounds = unionPaintBounds(deckOverlays, deckBounds);

  let aboveBounds = unionPaintBounds(aboveWorld);
  aboveBounds = unionPaintBounds(aboveOverlays, aboveBounds);

  return {
    deckLevelIds: new Set(deckLevelIds),
    deckKey: deckLevelsKey(deckLevelIds),
    deckStaticIds,
    belowDecals,
    deckDecals,
    belowWorld,
    deckWorld,
    aboveWorld,
    tailWorld,
    deckOverlays,
    aboveOverlays,
    belowIds,
    deckIds,
    aboveIds,
    tailIds,
    deckBounds,
    aboveBounds,
  };
}
