'use client';

import Link from 'next/link';

export interface TravelHeaderProps {
  autoRotate: boolean;
  reducedMotion: boolean;
  statsHidden: boolean;
  onToggleAutoRotate: () => void;
  onToggleStatsVisibility: () => void;
  onOpenMenu: () => void;
}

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

function EyeOffIcon() {
  return (
    <svg
      aria-hidden="true"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" x2="22" y1="2" y2="22" />
    </svg>
  );
}

function EyeIcon() {
  return (
    <svg
      aria-hidden="true"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function MoreHorizontalIcon() {
  return (
    <svg
      aria-hidden="true"
      width={17}
      height={17}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function TravelHeader({
  autoRotate,
  reducedMotion,
  statsHidden,
  onToggleAutoRotate,
  onToggleStatsVisibility,
  onOpenMenu,
}: TravelHeaderProps) {
  return (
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

      <h1 className="pointer-events-none select-none truncate text-[14px] font-semibold tracking-[-0.01em] text-[var(--travel-ink)]/92">
        Travel Planet
      </h1>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleAutoRotate}
          disabled={reducedMotion}
          aria-pressed={autoRotate}
          aria-label={
            reducedMotion
              ? 'Automatic rotation disabled by reduced motion preference'
              : autoRotate
                ? 'Pause automatic rotation'
                : 'Resume automatic rotation'
          }
          title={
            reducedMotion
              ? 'Reduced motion enabled'
              : autoRotate
                ? 'Pause rotation'
                : 'Resume rotation'
          }
          className="travel-pill inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-[12px] font-semibold disabled:cursor-default disabled:opacity-50"
        >
          {autoRotate ? <PauseIcon /> : <PlayIcon />}
          <span className="hidden md:inline">{autoRotate ? 'Pause' : 'Spin'}</span>
        </button>

        <button
          type="button"
          onClick={onToggleStatsVisibility}
          aria-pressed={statsHidden}
          aria-label={statsHidden ? 'Show travel statistics' : 'Hide travel statistics'}
          title={statsHidden ? 'Show statistics' : 'Hide statistics'}
          className="travel-pill inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-[12px] font-semibold"
        >
          {statsHidden ? <EyeIcon /> : <EyeOffIcon />}
          <span className="hidden md:inline">{statsHidden ? 'Show' : 'Hide'}</span>
        </button>

        <button
          type="button"
          onClick={onOpenMenu}
          aria-haspopup="dialog"
          aria-label="Open Travel menu"
          title="Menu"
          className="travel-pill inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-[var(--travel-ink)]"
        >
          <MoreHorizontalIcon />
        </button>
      </div>
    </header>
  );
}
