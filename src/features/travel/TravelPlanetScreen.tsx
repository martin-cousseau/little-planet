'use client';

import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import type { GlobeScene } from '@/engine/globe';
import { countryLabel } from './countries';
import { TravelBackdrop } from './TravelBackdrop';
import { TravelGlobe } from './TravelGlobe';
import { useTravelGlobe } from './useTravelGlobe';
import './travel.css';

export interface TravelPlanetScreenProps {
  /** Optional scene injected by Phase 3 trip state or tests. Defaults to empty neutral Earth. */
  scene?: GlobeScene;
}

const EMPTY_VISITED = new Set<string>();
const EMPTY_PLANNED = new Set<string>();

function ChevronLeftIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14M12 5v14" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14" />
    </svg>
  );
}

function ResetViewIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg
      aria-hidden="true"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg
      aria-hidden="true"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polygon points="6 4 20 12 6 20 6 4" />
    </svg>
  );
}

export function TravelPlanetScreen({ scene: externalScene }: TravelPlanetScreenProps) {
  const [focusedCountryCode, setFocusedCountryCode] = useState<string | null>(null);
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);

  const scene = useMemo<GlobeScene>(() => {
    if (externalScene) {
      return {
        ...externalScene,
        focusedCountryCode: externalScene.focusedCountryCode ?? focusedCountryCode,
        selectedTripId: externalScene.selectedTripId ?? selectedTripId,
      };
    }
    return {
      visitedCountries: EMPTY_VISITED,
      plannedCountries: EMPTY_PLANNED,
      markers: [],
      arcs: [],
      focusedCountryCode,
      selectedTripId,
    };
  }, [externalScene, focusedCountryCode, selectedTripId]);

  const handleMarkerSelect = useCallback((ids: readonly string[]) => {
    setSelectedTripId(ids[0] ?? null);
  }, []);

  const globe = useTravelGlobe({
    scene,
    onCountryFocus: setFocusedCountryCode,
    onMarkerSelect: handleMarkerSelect,
  });

  const focusedCountryName = focusedCountryCode ? countryLabel(focusedCountryCode) : null;

  return (
    <main className="travel-planet" aria-label="Travel Planet">
      <TravelBackdrop reducedMotion={globe.reducedMotion} />

      <TravelGlobe
        containerRef={globe.containerRef}
        canvasRef={globe.canvasRef}
        geoStatus={globe.geoStatus}
        onRetryGeography={globe.retryGeography}
        focusedCountryName={focusedCountryName}
      />

      <header className="travel-hud travel-header">
        <Link
          href="/"
          replace
          prefetch={false}
          aria-label="Return to Sunlit Conservatory"
          className="travel-pill inline-flex min-h-11 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold tracking-[-0.01em]"
        >
          <ChevronLeftIcon />
          <span>Sunlit</span>
        </Link>

        <h1 className="pointer-events-none select-none text-[14px] font-semibold tracking-[-0.01em] text-[var(--travel-ink)]/90">
          Travel Planet
        </h1>

        <button
          type="button"
          onClick={globe.toggleAutoRotate}
          disabled={globe.reducedMotion}
          aria-pressed={globe.autoRotate}
          aria-label={
            globe.reducedMotion
              ? 'Automatic rotation disabled by reduced motion preference'
              : globe.autoRotate
                ? 'Pause automatic rotation'
                : 'Resume automatic rotation'
          }
          title={
            globe.reducedMotion
              ? 'Reduced motion enabled'
              : globe.autoRotate
                ? 'Pause rotation'
                : 'Resume rotation'
          }
          className="travel-pill inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-[12px] font-semibold disabled:cursor-default disabled:opacity-50"
        >
          {globe.autoRotate ? <PauseIcon /> : <PlayIcon />}
          <span className="hidden sm:inline">{globe.autoRotate ? 'Pause' : 'Spin'}</span>
        </button>
      </header>

      <footer className="travel-hud travel-footer">
        <div
          aria-live="polite"
          data-testid="travel-focused-country"
          className={`travel-pill inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-[13px] transition-opacity ${
            focusedCountryName ? 'opacity-100' : 'opacity-75'
          }`}
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full"
            style={{
              backgroundColor: focusedCountryName ? 'var(--travel-sage)' : 'var(--travel-muted)',
            }}
          />
          <span className="font-medium tracking-[-0.01em]">
            {focusedCountryName ?? 'Open Ocean'}
          </span>
          {focusedCountryCode && (
            <span className="lp-tabular font-mono text-[11px] text-[var(--travel-muted)]">
              {focusedCountryCode}
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label="Globe controls"
          className="travel-pill inline-flex items-center gap-0.5 rounded-full p-1"
        >
          <button
            type="button"
            onClick={globe.zoomOut}
            aria-label="Zoom out"
            title="Zoom out"
            className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--travel-ink)] transition-colors hover:bg-white/10"
          >
            <MinusIcon />
          </button>
          <button
            type="button"
            onClick={globe.zoomIn}
            aria-label="Zoom in"
            title="Zoom in"
            className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--travel-ink)] transition-colors hover:bg-white/10"
          >
            <PlusIcon />
          </button>
          <button
            type="button"
            onClick={globe.resetView}
            aria-label="Reset globe view"
            title="Reset view"
            className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--travel-ink)] transition-colors hover:bg-white/10"
          >
            <ResetViewIcon />
          </button>
        </div>
      </footer>
    </main>
  );
}
