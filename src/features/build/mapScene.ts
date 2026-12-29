import { coveringIds, type Coverer } from '@/engine/covering';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { furnitureKey } from '@/engine/layout/ops';
import { furnitureSpriteId } from '@/engine/layout/resolve';
import type { AABB3D, FurniturePlacement, MapObjectPlacement, ModularWorldLayout } from '@/engine/types';
import { memoizeLast } from '../shared/memoizeLast';
import { handOf, previewOf, type BuildStore } from './buildStore';
import { heldSprites, liftedWith, type Lifted } from './held';
import type { LayoutPlacement } from './layoutContracts';
import { isDeck, levelOfRow } from './layoutWorld';
import { furnitureBox, furnitureSpriteBounds, toEngineFurniture } from './nb3Furniture';
import { rotatedSize } from './placement';

/**
 * The map as build mode shows it: without whatever is in hand, and with everything
 * see-through that hides the place it is held over. Outside of build mode this is the map
 * as it is. All of it stays the same object until it changes, so it can be asked for on every frame.
 */

export interface MapScene {
  modularLayout: ModularWorldLayout | undefined;
  furniture: FurniturePlacement[];
  /** Sprite ids. */
  faded: ReadonlySet<string>;
}

const NOTHING: ReadonlySet<string> = new Set();
const NOTHING_LIFTED: Lifted = { sprites: NOTHING, furniture: NOTHING };

const withoutLifted = memoizeLast((
  layout: ModularWorldLayout, { sprites }: Lifted, held: readonly MapObjectPlacement[],
): ModularWorldLayout => {
  // Something out of storage may need an image that the room can do without.
  const urls = new Set([...layout.requiredUrls, ...held.map(({ spriteUrl }) => spriteUrl)]);
  if (sprites.size === 0 && urls.size === layout.requiredUrls.length) return layout;
  return { ...layout, objects: layout.objects.filter(({ id }) => !sprites.has(id)), requiredUrls: [...urls] };
});

const standing = memoizeLast((placements: readonly LayoutPlacement[], { furniture }: Lifted) =>
  placements.filter(({ id }) => !furniture.has(furnitureKey(id))));
const engineFurniture = memoizeLast(toEngineFurniture);

const placementOf = new Map(SUNLIT_LAYOUT.assemblies.flatMap(({ members, placement }) =>
  members.map((member) => [member, placement] as const)));

/** The loft and everything on it, except for walls that hide nothing but the wall below them. */
const deckIds = memoizeLast((layout: ModularWorldLayout, placements: readonly LayoutPlacement[]): string[] => [
  ...layout.slabs.filter(({ levelId }) => isDeck(levelId)).map(({ id }) => id),
  ...layout.objects.filter(({ id, levelId, aabb }) => {
    if (!isDeck(levelId)) return false;
    const placement = placementOf.get(id);
    // One step up hides what is one tile further back in both directions.
    const hidesFloor = aabb.xMax - aabb.zMin > 0 && aabb.yMax - aabb.zMin > 0;
    return (placement !== 'shell' && placement !== 'mounted') || hidesFloor;
  }).map(({ id }) => id),
  ...placements.filter((row) => isDeck(levelOfRow(row))).map(({ id }) => furnitureSpriteId(id)),
]);

const coverers = memoizeLast((layout: ModularWorldLayout, furniture: readonly FurniturePlacement[]): Coverer[] => [
  ...layout.objects.filter(({ layer }) => layer !== 'floor_decal'),
  ...layout.slabs,
  ...furniture.filter(({ layer }) => layer !== 'floor_decal').map((prop) =>
    ({ id: furnitureSpriteId(prop.id), aabb: furnitureBox(prop), screenBounds: furnitureSpriteBounds(prop) })),
]);

/** Floors are as good as flat. What stands on them does not hide its own place. */
const FLOOR_HEIGHT = 0.1;

let lastFaded: ReadonlySet<string> = NOTHING;

/** The same set as last time if the same sprites are in it, so that nothing is painted again. */
function settled(ids: readonly string[]): ReadonlySet<string> {
  const next = new Set(ids);
  if (next.size !== lastFaded.size || ids.some((id) => !lastFaded.has(id))) lastFaded = next;
  return lastFaded;
}

/** What one has to see through to arrange a floor, and to see the place below the item in hand. */
export const fadedIds = memoizeLast((
  layout: ModularWorldLayout, placements: readonly LayoutPlacement[], furniture: readonly FurniturePlacement[],
  homeLevel: string, place: AABB3D | null,
): ReadonlySet<string> => {
  const covering = place ? coveringIds(place, coverers(layout, furniture)) : [];
  const belowDeck = !isDeck(homeLevel) || layout.slabs.some(({ id, levelId }) => isDeck(levelId) && covering.includes(id));
  return settled(belowDeck ? [...deckIds(layout, placements), ...covering] : covering);
});

const boxAt = memoizeLast((x: number, y: number, z: number, width: number, depth: number): AABB3D =>
  ({ xMin: x, xMax: x + width, yMin: y, yMax: y + depth, zMin: z, zMax: z + FLOOR_HEIGHT }));

function placeInHand(state: BuildStore): AABB3D | null {
  const hand = handOf(state);
  const preview = previewOf(state);
  if (!hand || !preview || !state.aim) return null;
  const { width, depth } = rotatedSize(hand.item, hand.rotation);
  return boxAt(state.aim.x, state.aim.y, preview.elevation, width, depth);
}

export function mapScene(state: BuildStore, room: ModularWorldLayout | undefined): MapScene {
  const { buildModeActive, placements, layout, homeLevel } = state;
  const hand = buildModeActive ? handOf(state) : null;
  const lifted = hand?.key ? liftedWith(layout, hand.key) : NOTHING_LIFTED;
  const left = standing(placements, lifted);
  const furniture = engineFurniture(left);
  if (!room || !buildModeActive) return { modularLayout: room, furniture, faded: NOTHING };
  const held = hand ? heldSprites(layout, hand.item, hand.variant, hand.rotation, hand.key).objects : [];
  const modularLayout = withoutLifted(room, lifted, held);
  return { modularLayout, furniture, faded: fadedIds(modularLayout, left, furniture, homeLevel, placeInHand(state)) };
}
