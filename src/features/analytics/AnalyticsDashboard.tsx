'use client';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { createPortal } from 'react-dom';
import { onAuthChange } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { AnalyticsNavigation } from './AnalyticsNavigation';
import { CheckinsJournalSection } from './CheckinsJournalSection';
import type { AnalyticsScope, AnalyticsSection, Horizon } from './contracts';
import { FocusSection } from './FocusSection';
import { formatHorizonRangeLabel } from './format';
import { GymSection } from './GymSection';
import { OverviewSection } from './OverviewSection';
import { selectPersonalAnalytics } from './selectors';
import { useAnalyticsClock } from './useAnalyticsClock';
import { useAnalyticsData } from './useAnalyticsData';
import { useRoomDigest } from './useRoomDigest';
import { WeeklyDigestSection } from './WeeklyDigestSection';
import './analytics.css';

export interface AnalyticsDashboardProps {
  onClose: () => void;
}

function BackArrowIcon({ size = 20 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="shrink-0"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

function RefreshIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="shrink-0"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

/**
 * Fullscreen Sunlit Conservatory Multi-Horizon Analytics Dashboard.
 * Reads ONLY `userId` and `spaceId` from `useWorldStore` and mounts via body portal
 * inside a native modal `<dialog>` for clean focus and canvas gesture isolation.
 */
export function AnalyticsDashboard({ onClose }: AnalyticsDashboardProps) {
  const userId = useWorldStore((state) => state.userId);
  const spaceId = useWorldStore((state) => state.spaceId);

  const scope = useMemo<AnalyticsScope | null>(
    () => (userId && spaceId ? { userId, spaceId } : null),
    [userId, spaceId],
  );
  const isPreview = scope === null;

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const backButtonRef = useRef<HTMLButtonElement | null>(null);
  const handledEscapeRef = useRef(false);
  const hadLiveScopeRef = useRef(Boolean(scope));
  const titleId = useId();

  const [horizon, setHorizon] = useState<Horizon>('30D');
  const [section, setSection] = useState<AnalyticsSection>('overview');
  const [selectedExercise, setSelectedExercise] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const clock = useAnalyticsClock();

  const personalData = useAnalyticsData({
    scope,
    activeSection: section,
    horizon,
    clock,
  });

  const digestData = useRoomDigest({
    scope,
    enabled: section === 'digest',
  });

  // Close immediately if an authenticated scope disappears mid-session (sign-out).
  useEffect(() => {
    if (scope) {
      hadLiveScopeRef.current = true;
    } else if (hadLiveScopeRef.current) {
      onClose();
    }
  }, [scope, onClose]);

  useEffect(() => {
    return onAuthChange(() => {
      const current = useWorldStore.getState();
      if (!current.userId || !current.spaceId) {
        onClose();
      }
    });
  }, [onClose]);

  // Native modal dialog mount + opener focus restoration.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    if (dialog) {
      if (typeof dialog.showModal === 'function') {
        try {
          if (!dialog.open) dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    backButtonRef.current?.focus({ preventScroll: true });

    return () => {
      if (dialog) {
        if (typeof dialog.close === 'function') {
          try {
            if (dialog.open) dialog.close();
          } catch {
            dialog.removeAttribute('open');
          }
        } else {
          dialog.removeAttribute('open');
        }
      }
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  // Capture Escape so Analytics closes first without closing GlassDrawer underneath.
  useEffect(() => {
    function onWindowKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      handledEscapeRef.current = true;
      queueMicrotask(() => {
        handledEscapeRef.current = false;
      });
      onClose();
    }
    window.addEventListener('keydown', onWindowKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onWindowKeyDown, { capture: true });
  }, [onClose]);

  const readyCheckins = useMemo(
    () => (personalData.checkins.status === 'ready' ? personalData.checkins.data : []),
    [personalData.checkins],
  );
  const readyJournal = useMemo(
    () => (personalData.journal.status === 'ready' ? personalData.journal.data : []),
    [personalData.journal],
  );
  const readyTasks = useMemo(
    () => (personalData.tasks.status === 'ready' ? personalData.tasks.data : []),
    [personalData.tasks],
  );
  const readyGoals = useMemo(
    () => (personalData.goals.status === 'ready' ? personalData.goals.data : []),
    [personalData.goals],
  );

  const selection = useMemo(
    () =>
      selectPersonalAnalytics({
        horizon,
        clock,
        checkins: readyCheckins,
        journal: readyJournal,
        wordCounts: personalData.wordCounts,
        sessions: personalData.trainingSessions,
        allLiftSeries: personalData.allLiftSeries,
        tasks: readyTasks,
        goals: readyGoals,
        viewerId: scope?.userId,
      }),
    [
      horizon,
      clock,
      readyCheckins,
      readyJournal,
      personalData.wordCounts,
      personalData.trainingSessions,
      personalData.allLiftSeries,
      readyTasks,
      readyGoals,
      scope?.userId,
    ],
  );

  const dateRangeSubtitle = useMemo(
    () => formatHorizonRangeLabel(horizon, selection.window, clock.today),
    [horizon, selection.window, clock.today],
  );

  const handleHorizonChange = useCallback((next: Horizon) => {
    startTransition(() => setHorizon(next));
  }, []);

  const handleSectionChange = useCallback((next: AnalyticsSection) => {
    startTransition(() => setSection(next));
  }, []);

  const handleRefresh = useCallback(() => {
    if (section === 'digest') {
      digestData.refresh();
    } else {
      personalData.refresh();
    }
  }, [section, digestData, personalData]);

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      data-testid="analytics-dashboard"
      onCancel={(event) => {
        event.preventDefault();
        if (handledEscapeRef.current) return;
        onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      className="lp-analytics-dialog"
    >
      <div className="lp-analytics-layout">
        <header className="lp-glass-panel lp-analytics-header">
          <div className="lp-analytics-container flex items-center gap-2">
            <button
              ref={backButtonRef}
              type="button"
              onClick={onClose}
              aria-label="Back to Life Hub"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-wash)]"
            >
              <BackArrowIcon size={20} />
            </button>

            <div className="min-w-0 flex-1">
              <h1
                id={titleId}
                className="truncate text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[var(--lp-glass-ink)] sm:text-[24px]"
              >
                Analytics
              </h1>
              <p className="lp-tabular truncate text-xs text-[var(--lp-glass-muted)]">
                {dateRangeSubtitle}
              </p>
            </div>

            <button
              type="button"
              onClick={handleRefresh}
              disabled={isPreview}
              aria-label="Refresh analytics"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-wash)] disabled:opacity-40"
            >
              <RefreshIcon size={18} />
            </button>
          </div>
        </header>

        <div className="lp-analytics-main">
          <AnalyticsNavigation
            horizon={horizon}
            section={section}
            onHorizonChange={handleHorizonChange}
            onSectionChange={handleSectionChange}
          />

          <div className="lp-analytics-scroll">
            <div
              role="tabpanel"
              id={`lp-analytics-panel-${section}`}
              aria-labelledby={`lp-analytics-tab-${section}`}
              className="lp-analytics-container space-y-4"
            >
              {isPreview && (
                <div
                  role="status"
                  className="lp-analytics-subcard px-4 py-3 text-xs leading-relaxed text-[var(--lp-sheet-muted)]"
                >
                  <strong className="font-semibold text-[var(--lp-sheet-ink)]">Local preview:</strong>{' '}
                  Sign in with a configured Supabase account to load your personal analytics and
                  shared room digests. No cached or demo records are shown here.
                </div>
              )}

              {section === 'overview' && (
                <OverviewSection
                  selection={selection}
                  data={personalData}
                  isPreview={isPreview}
                  onRetryFeed={personalData.retryFeed}
                />
              )}

              {section === 'journal' && (
                <CheckinsJournalSection
                  selection={selection}
                  data={personalData}
                  isPreview={isPreview}
                  onRetryFeed={personalData.retryFeed}
                />
              )}

              {section === 'gym' && (
                <GymSection
                  selection={selection}
                  data={personalData}
                  horizon={horizon}
                  isPreview={isPreview}
                  selectedExercise={selectedExercise}
                  onSelectExercise={setSelectedExercise}
                  onRetryFeed={personalData.retryFeed}
                />
              )}

              {section === 'focus' && (
                <FocusSection
                  window={selection.window}
                  horizon={horizon}
                  buckets={selection.buckets}
                  tasksGoals={selection.tasksGoals}
                  tasksSource={personalData.tasks}
                  goalsSource={personalData.goals}
                  isPreview={isPreview}
                  onRetryFeed={personalData.retryFeed}
                />
              )}

              {section === 'digest' && (
                <WeeklyDigestSection
                  digestData={digestData}
                  clock={clock}
                  horizon={horizon}
                  isPreview={isPreview}
                  onRetryFeed={digestData.retryFeed}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
