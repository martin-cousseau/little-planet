import { scaleWorldPx } from '@/engine/isoMath';

/** Floating ephemeral mood badge geometry in logical world pixels (1:1 at camera.zoom = 1). */
export const MOOD_BADGE_RADIUS = 14;
export const MOOD_BADGE_DIAMETER = MOOD_BADGE_RADIUS * 2;
export const MOOD_BADGE_EMOJI_SIZE = 18;
export const MOOD_BADGE_TUCK_SCALE = 0.76;
export const MOOD_BADGE_MIN_TOUCH_PX = 44;

export interface MoodBadgeScreenMetrics {
  radiusPx: number;
  diameterPx: number;
  emojiSizePx: number;
}

/**
 * Computes the rendered CSS-pixel size of a floating mood badge at `zoom`.
 * Uses the same linear `worldPx * zoom` transform applied by `IsoRenderer`.
 */
export function getMoodBadgeScreenMetrics(
  zoom: number,
  scale = 1,
): MoodBadgeScreenMetrics {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 0;
  return {
    radiusPx: scaleWorldPx(MOOD_BADGE_RADIUS * safeScale, zoom),
    diameterPx: scaleWorldPx(MOOD_BADGE_DIAMETER * safeScale, zoom),
    emojiSizePx: scaleWorldPx(MOOD_BADGE_EMOJI_SIZE * safeScale, zoom),
  };
}
