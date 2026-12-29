import { findAssembly } from '@/engine/layout/definitions';
import { outlineOf } from '@/engine/layout/validate';
import { arrangeLevel } from '@/engine/sunlitHubLevel';
import { NO_EDITS } from '@/engine/layout/resolve';
import type { CatalogItem } from './catalog';

/** An object of the original map, as something that can be held and put down like furniture. */
export interface MapItem {
  /** Of the assembly. */
  objectId: string;
  label: string;
  /** In whole tiles on the floor, and as it is drawn on a table. */
  footprint: { width: number; depth: number; height: number };
  layer: 'floor' | 'world';
  /** Belongs on a table. */
  stackable: boolean;
}

/** Anything that build mode can hold. */
export type BuildItem = CatalogItem | MapItem;

export const isMapItem = (item: BuildItem): item is MapItem => 'objectId' in item;

/** Whether something is placed in half tiles, because it is smaller than one and stands on a table. */
export const isFine = (item: BuildItem) => isMapItem(item) && item.stackable;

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
      layer: isRug ? 'floor' : 'world', stackable: assembly.placement === 'surface',
    } : null;
    known.set(objectId, item);
  }
  return item;
}
