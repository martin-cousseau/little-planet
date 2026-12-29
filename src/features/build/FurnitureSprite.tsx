import { memo } from 'react';
import type { CatalogItem, Rotation } from './catalog';
import { footprintPath } from './furnitureArt';
import {
  furnitureHitPath,
  furnitureSpriteLayout,
  getFurnitureSpriteSpec,
  isMirroredRotation,
  variantFilter,
} from './nb3Furniture';

interface FurnitureSpriteProps {
  item: CatalogItem;
  variant?: string | null;
  rotation?: Rotation;
  /** Only the item silhouette takes the pointer, not the empty corners around it. */
  hittable?: boolean;
  /** Fits the box of the parent. Without it, one unit is one world pixel. */
  icon?: boolean;
  /** Without the contact shadow, for an item that is held above the floor. */
  floating?: boolean;
}

export const FurnitureSprite = memo(function FurnitureSprite({
  item, variant, rotation = 0, hittable = false, icon = false, floating = false,
}: FurnitureSpriteProps) {
  const filter = variantFilter(item, variant);

  if (icon) {
    const spec = getFurnitureSpriteSpec(item.id);
    const flipped = isMirroredRotation(rotation);
    return (
      <span className="pointer-events-none flex h-full w-full items-center justify-center">
        {/* Raw img keeps exact /assets/furniture/*.png paths and CSS transforms inside scaled build UI. */}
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
          style={{
            transform: flipped ? 'scaleX(-1)' : undefined,
            filter,
          }}
        />
      </span>
    );
  }

  const layout = furnitureSpriteLayout(item, rotation);
  const viewBox = `${layout.left} ${layout.top} ${layout.width} ${layout.height}`;
  const shadowInset = item.stackable ? 0.22 : 0.12;

  return (
    <div
      className="pointer-events-none relative"
      style={{ width: layout.width, height: layout.height }}
    >
      {item.layer === 'world' && !floating && (
        <svg
          aria-hidden="true"
          width={layout.width}
          height={layout.height}
          viewBox={viewBox}
          className="pointer-events-none absolute inset-0 block overflow-visible"
        >
          {/* Soft floor/tabletop contact shadow so painted sprites sit grounded instead of floating. */}
          <path
            d={footprintPath(layout.footprintWidth, layout.footprintDepth, shadowInset)}
            fill="#180e0a"
            stroke="#180e0a"
            strokeWidth={item.stackable ? 5 : 7}
            strokeLinejoin="round"
            opacity={item.stackable ? 0.11 : 0.14}
          />
        </svg>
      )}
      {/* Raw img renders downscaled ~256px NB3 PNGs directly in world-pixel coordinates. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={layout.spec.src}
        alt=""
        aria-hidden="true"
        draggable={false}
        decoding="async"
        width={layout.width}
        height={layout.height}
        className="pointer-events-none relative block h-full w-full select-none [image-rendering:auto]"
        style={{
          transform: layout.flipped ? 'scaleX(-1)' : undefined,
          filter,
        }}
      />
      {hittable && (
        <svg
          aria-hidden="true"
          width={layout.width}
          height={layout.height}
          viewBox={viewBox}
          className="pointer-events-none absolute inset-0 block overflow-visible"
        >
          <path
            d={furnitureHitPath(item, rotation)}
            fill="transparent"
            pointerEvents="all"
          />
        </svg>
      )}
    </div>
  );
});
