import { memo } from 'react';
import { findAssembly } from '@/engine/layout/definitions';
import { NO_EDITS } from '@/engine/layout/resolve';
import { drawObjects } from '@/engine/sunlitHubLevel';

/** The picture of an object of the original map. It fits the box of the parent. */
export const MapObjectIcon = memo(function MapObjectIcon({ objectId }: { objectId: string }) {
  const [object] = drawObjects(NO_EDITS, new Set(findAssembly(objectId)?.members));
  if (!object) return null;
  const { spriteUrl, flipX, sprite: { width, height } } = object;
  return (
    <span className="pointer-events-none flex h-full w-full items-center justify-center">
      {/* The very file that the canvas has loaded already. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={spriteUrl}
        alt=""
        aria-hidden="true"
        draggable={false}
        decoding="async"
        width={Math.round(width)}
        height={Math.round(height)}
        className="block h-auto w-auto max-h-full max-w-full select-none object-contain"
        style={{ transform: flipX ? 'scaleX(-1)' : undefined }}
      />
    </span>
  );
});
