import { memo } from 'react';
import type { CatalogItem } from './catalog';
import { getFurnitureSpriteSpec, variantFilter } from './nb3Furniture';

/** The picture of an item from the catalog. It fits the box of the parent. On the map, the engine draws it. */
export const FurnitureSprite = memo(function FurnitureSprite({ item, variant }: { item: CatalogItem; variant?: string | null }) {
  const spec = getFurnitureSpriteSpec(item.id);
  return (
    <span className="pointer-events-none flex h-full w-full items-center justify-center">
      {/* Raw img keeps exact /assets/furniture/*.png paths. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={spec.src}
        alt=""
        aria-hidden="true"
        draggable={false}
        decoding="async"
        width={spec.nativeWidth}
        height={spec.nativeHeight}
        className="block h-auto w-auto max-h-full max-w-full object-contain select-none [image-rendering:auto]"
        style={{ filter: variantFilter(item, variant) }}
      />
    </span>
  );
});
