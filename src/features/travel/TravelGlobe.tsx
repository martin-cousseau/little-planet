'use client';

import type { RefObject } from 'react';
import type { TravelGeoStatus } from './useTravelGlobe';

export interface TravelGlobeProps {
  containerRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  geoStatus: TravelGeoStatus;
  onRetryGeography: () => void;
  focusedCountryName?: string | null;
}

export function TravelGlobe({
  containerRef,
  canvasRef,
  geoStatus,
  onRetryGeography,
  focusedCountryName,
}: TravelGlobeProps) {
  const ariaLabel = focusedCountryName
    ? `Interactive Earth globe focused on ${focusedCountryName}. Drag to rotate, scroll or pinch to zoom, use arrow keys to rotate, plus or minus to zoom, space to pause rotation, and Home to reset view.`
    : 'Interactive Earth globe. Drag to rotate, scroll or pinch to zoom, use arrow keys to rotate, plus or minus to zoom, space to pause rotation, and Home to reset view.';

  return (
    <div ref={containerRef} className="travel-globe-stage">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="application"
        aria-label={ariaLabel}
        data-testid="travel-globe-canvas"
        className="travel-globe-canvas h-full w-full"
      />

      {geoStatus === 'loading' && (
        <div
          role="status"
          aria-live="polite"
          className="travel-geo-status lp-glass-pill pointer-events-none"
        >
          <span className="travel-geo-dot" aria-hidden="true" />
          <span>Loading Earth geography…</span>
        </div>
      )}

      {geoStatus === 'error' && (
        <div role="alert" className="travel-geo-error lp-glass-panel">
          <p className="text-sm font-medium text-[var(--travel-ink)]">
            Earth geography could not be loaded.
          </p>
          <button
            type="button"
            onClick={onRetryGeography}
            className="lp-glass-pill mt-3 inline-flex min-h-11 items-center justify-center rounded-full px-4 text-xs font-semibold hover:bg-[var(--lp-glass-bg-hover)]"
          >
            Retry geography
          </button>
        </div>
      )}
    </div>
  );
}
