import { findAssembly } from '@/engine/layout/definitions';
import { distinctAssemblyRotations } from '@/engine/layout/mountTracks';
import { NO_EDITS } from '@/engine/layout/resolve';
import { structureKindOf, type StructureKind } from '@/engine/layout/structure';
import { outlineOf } from '@/engine/layout/validate';
import { arrangeLevel } from '@/engine/sunlitHubLevel';
import type { CatalogItem, Rotation } from './catalog';
import { catalogDistinctFacings } from './nb3Furniture';

/** An object of the original map, as something that can be held and put down like furniture. */
export interface MapItem {
  /** Of the assembly. */
  objectId: string;
  label: string;
  /** In whole tiles on the floor/mount, and as it is drawn on a table. */
  footprint: { width: number; depth: number; height: number };
  layer: 'floor' | 'world';
  /** Belongs on a table. */
  stackable: boolean;
  /** Hangs on a wall, loft edge, ceiling beam, or fixture host. */
  mounted: boolean;
  /** Structural classification (`main_staircase`, `lounge_steps`, `column`), or null. */
  structureKind: StructureKind | null;
  /** Whether this assembly may be stored or permanently deleted. False for the last route to a level. */
  deletable: boolean;
  /** Distinct legal rotations for this assembly (excludes visual no-op turns). */
  rotations: readonly Rotation[];
}

/** Anything that build mode can hold. */
export type BuildItem = CatalogItem | MapItem;

export const isMapItem = (item: BuildItem): item is MapItem => 'objectId' in item;

/** Whether something is placed in half tiles, because it is smaller than one and stands on a table. */
export const isFine = (item: BuildItem) => isMapItem(item) && item.stackable;

/** Distinct legal facings for an item (never includes visual no-op turns). */
export function distinctFacingsOf(item: BuildItem): readonly Rotation[] {
  return isMapItem(item) ? item.rotations : catalogDistinctFacings(item.id);
}

/** True only when Rotate will actually switch to a different legal facing. */
export const canRotateItem = (item: BuildItem): boolean => distinctFacingsOf(item).length > 1;

/** Maps a stored rotation onto the matching distinct facing of `item`. */
export function normalizeFacing(rotation: Rotation, item?: BuildItem): Rotation {
  if (!item) return (rotation % 2) as Rotation;
  const facings = distinctFacingsOf(item);
  if (facings.includes(rotation)) return rotation;
  const sameParity = facings.find((facing) => facing % 2 === rotation % 2);
  return sameParity ?? facings[0]!;
}

const known = new Map<string, MapItem | null>();

/** Null for what cannot be arranged. */
export function mapItem(objectId: string): MapItem | null {
  let item = known.get(objectId);
  if (item === undefined) {
    const assembly = findAssembly(objectId);
    const outline = outlineOf(objectId, 0);
    const { width, depth, height } = outline ?? { width: 0, depth: 0, height: 0 };
    const isRug = arrangeLevel(NO_EDITS).props.some(({ id, layer }) => id === assembly?.members[0] && layer === 'floor_decal');
    item = assembly && outline ? {
      objectId, label: assembly.label, footprint: { width, depth, height },
      layer: isRug ? 'floor' : 'world',
      stackable: assembly.placement === 'surface',
      mounted: assembly.placement === 'mounted',
      structureKind: structureKindOf(objectId),
      deletable: assembly.deletable,
      rotations: distinctAssemblyRotations(assembly),
    } : null;
    known.set(objectId, item);
  }
  return item;
}
