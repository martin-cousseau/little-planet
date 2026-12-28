import { memo } from 'react';
import type { CatalogItem, Rotation } from './catalog';
import { findVariant } from './catalog';
import { footprintPath, furnitureArt } from './furnitureArt';
import { rotatedSize } from './placement';

const CONTOUR = '#3b251c';

interface FurnitureSpriteProps {
  item: CatalogItem;
  variant?: string | null;
  rotation?: Rotation;
  /** Only the painted shapes take the pointer, not the empty corners around them. */
  hittable?: boolean;
  /** Fits the box of the parent. Without it, one unit is one world pixel. */
  icon?: boolean;
}

export const FurnitureSprite = memo(function FurnitureSprite({
  item, variant, rotation = 0, hittable = false, icon = false,
}: FurnitureSpriteProps) {
  const { shapes, bounds } = furnitureArt(item, findVariant(item, variant), rotation);
  const { width, depth } = rotatedSize(item, rotation);
  return (
    <svg
      aria-hidden="true"
      width={icon ? '100%' : bounds.width}
      height={icon ? '100%' : bounds.height}
      viewBox={`${bounds.left} ${bounds.top} ${bounds.width} ${bounds.height}`}
      className="pointer-events-none block overflow-visible"
    >
      {item.layer === 'world' && (
        // What makes it stand on the painted floor instead of floating over it.
        <path
          d={footprintPath(width, depth, 0.1)}
          fill="#180e0a" stroke="#180e0a" strokeWidth="7" strokeLinejoin="round" opacity="0.13"
        />
      )}
      {/* The dark contour of the painted room, around the whole silhouette */}
      {item.layer === 'world' && (
        <g pointerEvents="none" fill={CONTOUR} stroke={CONTOUR} strokeWidth="5" strokeLinejoin="round">
          {shapes.map(({ d, opacity }, index) => (opacity ? null : <path key={index} d={d} />))}
        </g>
      )}
      <g pointerEvents={hittable ? 'visiblePainted' : 'none'}>
        {shapes.map(({ d, fill, opacity }, index) => (
          <path key={index} d={d} fill={fill} opacity={opacity} pointerEvents={opacity ? 'none' : undefined} />
        ))}
      </g>
    </svg>
  );
});
