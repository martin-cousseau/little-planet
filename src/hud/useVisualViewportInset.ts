'use client';

import { useEffect, useState } from 'react';

/** Anything smaller than this is browser-chrome jitter, not a keyboard. */
export const KEYBOARD_JITTER_PX = 40;

/**
 * How much of the layout viewport the soft keyboard (and any visual-viewport
 * shift) covers at the bottom. iOS Safari and standalone PWAs keep the layout
 * viewport, and so every `position: fixed; bottom: 0` element, where it was,
 * while the keyboard covers the lower part of the screen.
 */
export function computeKeyboardInset(
  layoutHeight: number,
  visualHeight: number,
  visualOffsetTop: number,
): number {
  if (![layoutHeight, visualHeight, visualOffsetTop].every((value) => Number.isFinite(value))) {
    return 0;
  }
  const inset = Math.max(0, Math.round(layoutHeight - (visualHeight + visualOffsetTop)));
  return inset < KEYBOARD_JITTER_PX ? 0 : inset;
}

/** Reads the current inset, or 0 on the server and where `visualViewport` is missing. */
export function readKeyboardInset(win: Window | undefined = typeof window === 'undefined' ? undefined : window): number {
  const vv = win?.visualViewport;
  if (!win || !vv) return 0;
  // Pinch-zoom also shrinks the visual viewport; that is not a keyboard.
  if (vv.scale && Math.abs(vv.scale - 1) > 0.01) return 0;
  return computeKeyboardInset(win.innerHeight, vv.height, vv.offsetTop);
}

/** Follows the soft keyboard through `visualViewport` resize/scroll, with a window resize fallback. */
export function useVisualViewportInset(): number {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    const update = () => {
      const next = readKeyboardInset();
      setInset((previous) => (previous === next ? previous : next));
    };
    update();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return inset;
}
