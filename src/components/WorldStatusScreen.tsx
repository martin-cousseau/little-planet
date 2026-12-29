'use client';

import { useEffect } from 'react';

export interface WorldStatusScreenProps {
  /** What went wrong. Without it, the world is still opening. */
  error?: string;
  /** Runs when the player asks for it, and when the device comes back online after an error. */
  onRetry: () => void;
  /** Shows only the backdrop, for a wait that is likely to be too short to read about. */
  quiet?: boolean;
}

/** Covers the canvas and its overlays until the world can be shown. The HUD stays above it. */
export function WorldStatusScreen({ error, onRetry, quiet = false }: WorldStatusScreenProps) {
  const failed = error !== undefined;
  useEffect(() => {
    if (!failed) return;
    window.addEventListener('online', onRetry);
    return () => window.removeEventListener('online', onRetry);
  }, [failed, onRetry]);

  return (
    <div className="absolute inset-0 z-[2] flex flex-col items-center justify-center gap-4 bg-[radial-gradient(circle_at_50%_18%,#4a352a_0%,#2a1f1a_45%,#1d1613_100%)] px-6 text-center">
      {!failed && !quiet && (
        <p role="status" className="lp-glass-pill rounded-full px-4 py-2 text-sm font-medium">
          Opening Little Planet…
        </p>
      )}
      {failed && (
        <>
          <p role="alert" className="max-w-[min(20rem,calc(100vw-160px))] text-sm">
            {error}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-11 rounded-full bg-[var(--lp-accent-sage)] px-5 text-sm font-semibold text-[var(--lp-outline-plum)]"
          >
            Try again
          </button>
        </>
      )}
    </div>
  );
}
