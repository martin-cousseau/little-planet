'use client';

import { useState } from 'react';
import { SunlitCoinIcon } from './SunlitCoinIcon';

export const SUNLIT_COIN_IMAGE_SRC = '/assets/ui/sunlit-coin-3d.png';

export interface SunlitCoinArtProps {
  /** Rendered square size in CSS pixels. Defaults to 24. */
  size?: number;
  /** When true, fills the parent container (`h-full w-full`) instead of fixing inline pixel dimensions. */
  fill?: boolean;
  className?: string;
  loading?: 'eager' | 'lazy';
  /** Invoked if the 3D PNG fails to load and the component falls back to the SVG emblem. */
  onFallback?: () => void;
}

/**
 * Canonical 3D golden heart Sunlit Coin artwork.
 * Renders the 128x128 transparent PNG and falls back cleanly to the embossed SVG emblem on error.
 */
export function SunlitCoinArt({
  size = 24,
  fill = false,
  className,
  loading = 'eager',
  onFallback,
}: SunlitCoinArtProps) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return <SunlitCoinIcon size={size} className={className} />;
  }

  const baseClasses = fill
    ? 'block h-full w-full shrink-0 object-contain select-none pointer-events-none'
    : 'block shrink-0 object-contain select-none pointer-events-none';

  return (
    /* Raw img renders the 128x128 transparent PNG directly at every HUD, badge, and row size. */
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={SUNLIT_COIN_IMAGE_SRC}
      alt=""
      aria-hidden="true"
      width={fill ? 128 : size}
      height={fill ? 128 : size}
      loading={loading}
      decoding="async"
      draggable={false}
      style={fill ? undefined : { width: size, height: size }}
      className={className ? `${baseClasses} ${className}` : baseClasses}
      onError={() => {
        setFailed(true);
        onFallback?.();
      }}
    />
  );
}
