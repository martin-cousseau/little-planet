'use client';

import { useRef, type KeyboardEvent } from 'react';
import {
  ANALYTICS_SECTIONS,
  HORIZONS,
  type AnalyticsSection,
  type Horizon,
} from './contracts';

export interface AnalyticsNavigationProps {
  horizon: Horizon;
  section: AnalyticsSection;
  onHorizonChange: (value: Horizon) => void;
  onSectionChange: (value: AnalyticsSection) => void;
}

export const SECTION_LABELS: Record<AnalyticsSection, string> = {
  overview: 'Overview',
  journal: 'Check-ins & Journal',
  gym: 'Gym',
  focus: 'Focus & Top-3',
  digest: 'Weekly Digest',
};

export function AnalyticsNavigation({
  horizon,
  section,
  onHorizonChange,
  onSectionChange,
}: AnalyticsNavigationProps) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % ANALYTICS_SECTIONS.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + ANALYTICS_SECTIONS.length) % ANALYTICS_SECTIONS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = ANALYTICS_SECTIONS.length - 1;

    if (nextIndex !== null) {
      event.preventDefault();
      const target = ANALYTICS_SECTIONS[nextIndex]!;
      onSectionChange(target);
      tabRefs.current[nextIndex]?.focus({ preventScroll: true });
    }
  }

  return (
    <>
      <div className="lp-analytics-nav-horizon">
        <div className="lp-analytics-container">
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
            <div
              role="group"
              aria-label="Time horizon"
              className="grid w-full grid-cols-5 gap-1.5 sm:max-w-[380px]"
            >
              {HORIZONS.map((item) => {
                const active = item === horizon;
                return (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onHorizonChange(item)}
                    className={`lp-analytics-chip lp-tabular min-h-11 px-1 text-xs font-semibold ${
                      active ? '' : 'hover:bg-[var(--lp-sheet-card)]'
                    }`}
                  >
                    {item}
                  </button>
                );
              })}
            </div>

            {section === 'digest' && (
              <span className="inline-flex items-center self-start rounded-full border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--lp-sheet-muted)] sm:self-auto">
                Weekly recap
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="lp-analytics-nav-tabs">
        <div className="lp-analytics-container">
          <div
            role="tablist"
            aria-label="Analytics sections"
            className="lp-analytics-tabs"
          >
            {ANALYTICS_SECTIONS.map((item, index) => {
              const selected = item === section;
              return (
                <button
                  key={item}
                  ref={(node) => {
                    tabRefs.current[index] = node;
                  }}
                  id={`lp-analytics-tab-${item}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`lp-analytics-panel-${item}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => onSectionChange(item)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  className={`min-h-11 rounded-2xl border px-2 py-1.5 text-center text-xs font-semibold leading-tight transition-colors ${
                    selected
                      ? 'border-[var(--lp-accent-sage)] bg-[var(--lp-accent-sage)]/14 text-[var(--lp-sheet-ink)]'
                      : 'border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-raised)] text-[var(--lp-sheet-muted)] hover:bg-[var(--lp-sheet-card)] hover:text-[var(--lp-sheet-ink)]'
                  }`}
                >
                  {SECTION_LABELS[item]}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
