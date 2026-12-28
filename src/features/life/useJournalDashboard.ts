'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RequestError } from '@/lib/supabase/client';
import { journalApi } from '@/lib/supabase/features';
import { aggregateOwnJournal, mergeJournalEntries, sortJournalEntries } from './journalCalendar';
import { useLifeStore } from './lifeStore';
import type { JournalEntry, JournalMode, JournalOverview } from './types';

export const JOURNAL_HISTORY_PAGE_SIZE = 25;
const MAX_SEARCH_LOAD_PAGES = 200;

export type DashboardLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface JournalDashboardState {
  overview: JournalOverview | null;
  entries: JournalEntry[];
  overviewStatus: DashboardLoadStatus;
  historyStatus: DashboardLoadStatus;
  loadingMore: boolean;
  loadingAllForSearch: boolean;
  hasMore: boolean;
  overviewError: string | null;
  historyError: string | null;
  error: string | null;
  revoked: boolean;
  refresh: () => void;
  retryOverview: () => void;
  retryHistory: () => void;
  loadMore: () => Promise<void>;
  ensureAllLoaded: () => Promise<void>;
}

interface UseJournalDashboardParams {
  mode: JournalMode;
  viewerId: string | null;
  spaceId: string | null;
  targetUserId: string | null;
  selectedDay: string | null;
  selectedMonth: string | null;
}

interface RemoteState {
  scopeKey: string;
  overviewRequestKey: string | null;
  historyRequestKey: string | null;
  overview: JournalOverview | null;
  entries: JournalEntry[];
  overviewStatus: DashboardLoadStatus;
  historyStatus: DashboardLoadStatus;
  loadingMore: boolean;
  loadingAllForSearch: boolean;
  loadedOffset: number;
  lastPageCount: number;
  overviewError: string | null;
  historyError: string | null;
  revoked: boolean;
}

const GENERIC_LOAD_ERROR = 'We couldn’t load this journal. Please try again.';
const ACCESS_REVOKED_ERROR = 'This journal is no longer available.';

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isRevokedError(error: unknown): boolean {
  return error instanceof RequestError && (error.status === 401 || error.status === 403);
}

function createEmptyRemoteState(scopeKey: string): RemoteState {
  return {
    scopeKey,
    overviewRequestKey: null,
    historyRequestKey: null,
    overview: null,
    entries: [],
    overviewStatus: 'loading',
    historyStatus: 'loading',
    loadingMore: false,
    loadingAllForSearch: false,
    loadedOffset: 0,
    lastPageCount: 0,
    overviewError: null,
    historyError: null,
    revoked: false,
  };
}

/**
 * Loads safe calendar overview + paginated read-only history for either 'self' or 'partner'.
 *
 * Isolation guarantees:
 * - Partner rows never enter `useLifeStore.journal`.
 * - Every request is bound to `(scopeKey, requestKey, generation)` and aborted on close/change.
 * - Changing scope synchronously hides previous target data before replacement data arrives.
 * - Authorization failures (401/403) immediately clear partner content.
 */
export function useJournalDashboard({
  mode,
  viewerId,
  spaceId,
  targetUserId,
  selectedDay,
  selectedMonth,
}: UseJournalDashboardParams): JournalDashboardState {
  const localJournal = useLifeStore((state) => state.journal);
  const isLocalPreview = !viewerId || !spaceId;
  const resolvedTargetId = mode === 'self' ? viewerId : targetUserId;
  const hasLiveTarget = !isLocalPreview && Boolean(resolvedTargetId);

  const scopeKey = `${mode}:${viewerId ?? ''}:${spaceId ?? ''}:${resolvedTargetId ?? ''}`;
  const filterKey = `${selectedDay ?? ''}|${selectedMonth ?? ''}`;

  const [overviewNonce, setOverviewNonce] = useState(0);
  const [historyNonce, setHistoryNonce] = useState(0);
  const overviewRequestKey = `${scopeKey}#${overviewNonce}`;
  const historyRequestKey = `${scopeKey}|${filterKey}#${historyNonce}`;

  const [remote, setRemote] = useState<RemoteState>(() => createEmptyRemoteState(scopeKey));

  const scopeKeyRef = useRef(scopeKey);
  const historyRequestKeyRef = useRef(historyRequestKey);
  const overviewGenRef = useRef(0);
  const historyGenRef = useRef(0);
  const loadedOffsetRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const loadingAllRef = useRef(false);
  const overviewAbortRef = useRef<AbortController | null>(null);
  const historyAbortRef = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    scopeKeyRef.current = scopeKey;
    historyRequestKeyRef.current = historyRequestKey;
  }, [scopeKey, historyRequestKey]);

  // Fetch safe calendar overview when scope or overviewNonce changes.
  useEffect(() => {
    overviewAbortRef.current?.abort();
    overviewAbortRef.current = null;
    overviewGenRef.current += 1;

    if (!hasLiveTarget || !spaceId || !viewerId || !resolvedTargetId) {
      return;
    }

    const myGen = overviewGenRef.current;
    const myScopeKey = scopeKey;
    const myRequestKey = overviewRequestKey;
    const controller = new AbortController();
    overviewAbortRef.current = controller;

    void journalApi
      .overview({ spaceId, userId: viewerId }, resolvedTargetId, { signal: controller.signal })
      .then((overview) => {
        if (
          controller.signal.aborted ||
          overviewGenRef.current !== myGen ||
          scopeKeyRef.current !== myScopeKey
        ) {
          return;
        }
        setRemote((prev) => {
          const base = prev.scopeKey === myScopeKey ? prev : createEmptyRemoteState(myScopeKey);
          return {
            ...base,
            overviewRequestKey: myRequestKey,
            overview,
            overviewStatus: 'ready',
            overviewError: null,
            revoked: false,
          };
        });
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          isAbortError(error) ||
          overviewGenRef.current !== myGen ||
          scopeKeyRef.current !== myScopeKey
        ) {
          return;
        }
        const revoked = isRevokedError(error);
        const message = revoked ? ACCESS_REVOKED_ERROR : GENERIC_LOAD_ERROR;
        setRemote((prev) => {
          const base = prev.scopeKey === myScopeKey ? prev : createEmptyRemoteState(myScopeKey);
          return {
            ...base,
            overviewRequestKey: myRequestKey,
            overview: null,
            ...(revoked
              ? {
                  entries: [],
                  historyRequestKey: historyRequestKeyRef.current,
                  historyStatus: 'error' as const,
                  historyError: message,
                }
              : {}),
            overviewStatus: 'error',
            overviewError: message,
            revoked,
          };
        });
      });

    return () => {
      controller.abort();
      if (overviewAbortRef.current === controller) overviewAbortRef.current = null;
    };
  }, [hasLiveTarget, overviewRequestKey, resolvedTargetId, scopeKey, spaceId, viewerId]);

  const activeRemote = remote.scopeKey === scopeKey ? remote : createEmptyRemoteState(scopeKey);
  const currentOverviewReady =
    activeRemote.overviewRequestKey === overviewRequestKey &&
    activeRemote.overviewStatus === 'ready';
  const currentOverviewStatus: DashboardLoadStatus =
    activeRemote.overviewRequestKey === overviewRequestKey ? activeRemote.overviewStatus : 'loading';
  const currentOverview =
    activeRemote.overviewRequestKey === overviewRequestKey ? activeRemote.overview : null;
  const currentOverviewError =
    activeRemote.overviewRequestKey === overviewRequestKey ? activeRemote.overviewError : null;

  const partnerPrivateOnlyDay =
    mode === 'partner' &&
    Boolean(selectedDay) &&
    currentOverviewReady &&
    currentOverview?.days.get(selectedDay!) === 'private';

  // Fetch initial page of read-only history when scope, filter, or historyNonce changes.
  useEffect(() => {
    historyAbortRef.current?.abort();
    historyAbortRef.current = null;
    historyGenRef.current += 1;
    loadingMoreRef.current = false;
    loadingAllRef.current = false;
    loadedOffsetRef.current = 0;

    if (!hasLiveTarget || !spaceId || !viewerId || !resolvedTargetId || partnerPrivateOnlyDay) {
      return;
    }

    const myGen = historyGenRef.current;
    const myScopeKey = scopeKey;
    const myRequestKey = historyRequestKey;
    const controller = new AbortController();
    historyAbortRef.current = controller;

    void journalApi
      .historyPage(
        { spaceId, userId: viewerId },
        resolvedTargetId,
        {
          offset: 0,
          limit: JOURNAL_HISTORY_PAGE_SIZE,
          ...(selectedDay ? { day: selectedDay } : {}),
          ...(!selectedDay && selectedMonth ? { month: selectedMonth } : {}),
          signal: controller.signal,
        },
      )
      .then((page) => {
        if (
          controller.signal.aborted ||
          historyGenRef.current !== myGen ||
          scopeKeyRef.current !== myScopeKey ||
          historyRequestKeyRef.current !== myRequestKey
        ) {
          return;
        }
        loadedOffsetRef.current = page.length;
        setRemote((prev) => {
          const base = prev.scopeKey === myScopeKey ? prev : createEmptyRemoteState(myScopeKey);
          return {
            ...base,
            historyRequestKey: myRequestKey,
            entries: mergeJournalEntries([], page),
            historyStatus: 'ready',
            loadingMore: false,
            loadingAllForSearch: false,
            loadedOffset: page.length,
            lastPageCount: page.length,
            historyError: null,
          };
        });
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          isAbortError(error) ||
          historyGenRef.current !== myGen ||
          scopeKeyRef.current !== myScopeKey ||
          historyRequestKeyRef.current !== myRequestKey
        ) {
          return;
        }
        const revoked = isRevokedError(error);
        const message = revoked ? ACCESS_REVOKED_ERROR : GENERIC_LOAD_ERROR;
        setRemote((prev) => {
          const base = prev.scopeKey === myScopeKey ? prev : createEmptyRemoteState(myScopeKey);
          return {
            ...base,
            historyRequestKey: myRequestKey,
            entries: [],
            ...(revoked && mode === 'partner'
              ? {
                  overview: null,
                  overviewRequestKey,
                  overviewStatus: 'error' as const,
                  overviewError: message,
                }
              : {}),
            historyStatus: 'error',
            loadingMore: false,
            loadingAllForSearch: false,
            loadedOffset: 0,
            lastPageCount: 0,
            historyError: message,
            revoked: prev.revoked || revoked,
          };
        });
      });

    return () => {
      controller.abort();
      if (historyAbortRef.current === controller) historyAbortRef.current = null;
    };
  }, [
    hasLiveTarget,
    historyRequestKey,
    mode,
    overviewRequestKey,
    partnerPrivateOnlyDay,
    resolvedTargetId,
    scopeKey,
    selectedDay,
    selectedMonth,
    spaceId,
    viewerId,
  ]);

  // Refresh both datasets when an open live dashboard regains foreground visibility.
  useEffect(() => {
    if (!hasLiveTarget) return;
    function onVisibilityChange() {
      if (document.visibilityState !== 'visible') return;
      setOverviewNonce((n) => n + 1);
      setHistoryNonce((n) => n + 1);
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [hasLiveTarget]);

  const refresh = useCallback(() => {
    setOverviewNonce((n) => n + 1);
    setHistoryNonce((n) => n + 1);
  }, []);

  const retryOverview = useCallback(() => {
    setOverviewNonce((n) => n + 1);
  }, []);

  const retryHistory = useCallback(() => {
    setHistoryNonce((n) => n + 1);
  }, []);

  const currentHistoryMatches = activeRemote.historyRequestKey === historyRequestKey;
  const currentEntries = partnerPrivateOnlyDay
    ? []
    : currentHistoryMatches
      ? activeRemote.entries
      : [];
  const currentHistoryStatus: DashboardLoadStatus = partnerPrivateOnlyDay
    ? 'ready'
    : currentHistoryMatches
      ? activeRemote.historyStatus
      : 'loading';
  const currentHistoryError =
    partnerPrivateOnlyDay || !currentHistoryMatches ? null : activeRemote.historyError;

  const hasMoreRemote = useMemo(() => {
    if (!hasLiveTarget || partnerPrivateOnlyDay) return false;
    if (!currentHistoryMatches || activeRemote.historyStatus !== 'ready') return false;
    const isUnfiltered = !selectedDay && !selectedMonth;
    if (isUnfiltered && currentOverviewReady && currentOverview) {
      const expected = mode === 'self' ? currentOverview.totalEntries : currentOverview.sharedCount;
      if (expected !== null) {
        return activeRemote.lastPageCount > 0 && activeRemote.entries.length < expected;
      }
    }
    return activeRemote.lastPageCount >= JOURNAL_HISTORY_PAGE_SIZE;
  }, [
    activeRemote.entries.length,
    activeRemote.historyStatus,
    activeRemote.lastPageCount,
    currentHistoryMatches,
    currentOverview,
    currentOverviewReady,
    hasLiveTarget,
    mode,
    partnerPrivateOnlyDay,
    selectedDay,
    selectedMonth,
  ]);

  const loadMore = useCallback(async () => {
    if (!hasLiveTarget || !spaceId || !viewerId || !resolvedTargetId) return;
    if (!hasMoreRemote || loadingMoreRef.current || partnerPrivateOnlyDay) return;

    const myGen = historyGenRef.current;
    const myScopeKey = scopeKeyRef.current;
    const myRequestKey = historyRequestKeyRef.current;
    const offset = loadedOffsetRef.current;
    loadingMoreRef.current = true;
    setRemote((prev) => (prev.scopeKey === myScopeKey ? { ...prev, loadingMore: true } : prev));

    try {
      const page = await journalApi.historyPage(
        { spaceId, userId: viewerId },
        resolvedTargetId,
        {
          offset,
          limit: JOURNAL_HISTORY_PAGE_SIZE,
          ...(selectedDay ? { day: selectedDay } : {}),
          ...(!selectedDay && selectedMonth ? { month: selectedMonth } : {}),
          signal: historyAbortRef.current?.signal,
        },
      );
      if (
        historyGenRef.current !== myGen ||
        scopeKeyRef.current !== myScopeKey ||
        historyRequestKeyRef.current !== myRequestKey
      ) {
        return;
      }
      loadedOffsetRef.current = offset + page.length;
      setRemote((prev) => {
        if (prev.scopeKey !== myScopeKey || prev.historyRequestKey !== myRequestKey) return prev;
        return {
          ...prev,
          entries: mergeJournalEntries(prev.entries, page),
          loadingMore: false,
          loadedOffset: offset + page.length,
          lastPageCount: page.length,
          historyError: null,
        };
      });
    } catch (error: unknown) {
      if (
        isAbortError(error) ||
        historyGenRef.current !== myGen ||
        scopeKeyRef.current !== myScopeKey ||
        historyRequestKeyRef.current !== myRequestKey
      ) {
        return;
      }
      const revoked = isRevokedError(error);
      const message = revoked ? ACCESS_REVOKED_ERROR : GENERIC_LOAD_ERROR;
      setRemote((prev) => {
        if (prev.scopeKey !== myScopeKey) return prev;
        return {
          ...prev,
          loadingMore: false,
          historyError: message,
          ...(revoked && mode === 'partner'
            ? {
                entries: [],
                overview: null,
                overviewRequestKey,
                overviewStatus: 'error' as const,
                historyStatus: 'error' as const,
                overviewError: message,
                revoked: true,
              }
            : {}),
        };
      });
    } finally {
      if (historyGenRef.current === myGen) {
        loadingMoreRef.current = false;
      }
    }
  }, [
    hasLiveTarget,
    hasMoreRemote,
    mode,
    overviewRequestKey,
    partnerPrivateOnlyDay,
    resolvedTargetId,
    selectedDay,
    selectedMonth,
    spaceId,
    viewerId,
  ]);

  const ensureAllLoaded = useCallback(async () => {
    if (mode !== 'self' || !hasLiveTarget || !spaceId || !viewerId || !resolvedTargetId) return;
    if (!hasMoreRemote || loadingAllRef.current) return;

    const myGen = historyGenRef.current;
    const myScopeKey = scopeKeyRef.current;
    const myRequestKey = historyRequestKeyRef.current;
    loadingAllRef.current = true;
    setRemote((prev) =>
      prev.scopeKey === myScopeKey ? { ...prev, loadingAllForSearch: true } : prev,
    );

    try {
      for (let step = 0; step < MAX_SEARCH_LOAD_PAGES; step++) {
        if (
          historyGenRef.current !== myGen ||
          scopeKeyRef.current !== myScopeKey ||
          historyRequestKeyRef.current !== myRequestKey
        ) {
          return;
        }
        const offset = loadedOffsetRef.current;
        const page = await journalApi.historyPage(
          { spaceId, userId: viewerId },
          resolvedTargetId,
          {
            offset,
            limit: JOURNAL_HISTORY_PAGE_SIZE,
            ...(selectedDay ? { day: selectedDay } : {}),
            ...(!selectedDay && selectedMonth ? { month: selectedMonth } : {}),
            signal: historyAbortRef.current?.signal,
          },
        );
        if (
          historyGenRef.current !== myGen ||
          scopeKeyRef.current !== myScopeKey ||
          historyRequestKeyRef.current !== myRequestKey
        ) {
          return;
        }
        loadedOffsetRef.current = offset + page.length;
        setRemote((prev) => {
          if (prev.scopeKey !== myScopeKey || prev.historyRequestKey !== myRequestKey) return prev;
          return {
            ...prev,
            entries: mergeJournalEntries(prev.entries, page),
            loadedOffset: offset + page.length,
            lastPageCount: page.length,
          };
        });
        if (page.length < JOURNAL_HISTORY_PAGE_SIZE) break;
      }
    } catch (error: unknown) {
      if (
        !isAbortError(error) &&
        historyGenRef.current === myGen &&
        scopeKeyRef.current === myScopeKey
      ) {
        setRemote((prev) =>
          prev.scopeKey === myScopeKey ? { ...prev, historyError: GENERIC_LOAD_ERROR } : prev,
        );
      }
    } finally {
      if (historyGenRef.current === myGen) {
        loadingAllRef.current = false;
        setRemote((prev) =>
          prev.scopeKey === myScopeKey ? { ...prev, loadingAllForSearch: false } : prev,
        );
      }
    }
  }, [hasLiveTarget, hasMoreRemote, mode, resolvedTargetId, selectedDay, selectedMonth, spaceId, viewerId]);

  // Local preview self mode derives everything from in-memory owner entries without remote calls.
  const localOverview = useMemo(
    () => (isLocalPreview && mode === 'self' ? aggregateOwnJournal(localJournal) : null),
    [isLocalPreview, localJournal, mode],
  );

  const localFilteredEntries = useMemo(() => {
    if (!isLocalPreview || mode !== 'self') return [];
    const sorted = sortJournalEntries(localJournal);
    if (selectedDay) return sorted.filter((entry) => entry.entry_date === selectedDay);
    if (selectedMonth) {
      return sorted.filter((entry) => entry.entry_date.startsWith(`${selectedMonth}-`));
    }
    return sorted;
  }, [isLocalPreview, localJournal, mode, selectedDay, selectedMonth]);

  if (isLocalPreview) {
    if (mode === 'self') {
      return {
        overview: localOverview,
        entries: localFilteredEntries,
        overviewStatus: 'ready',
        historyStatus: 'ready',
        loadingMore: false,
        loadingAllForSearch: false,
        hasMore: false,
        overviewError: null,
        historyError: null,
        error: null,
        revoked: false,
        refresh,
        retryOverview,
        retryHistory,
        loadMore,
        ensureAllLoaded,
      };
    }
    return {
      overview: null,
      entries: [],
      overviewStatus: 'error',
      historyStatus: 'error',
      loadingMore: false,
      loadingAllForSearch: false,
      hasMore: false,
      overviewError: ACCESS_REVOKED_ERROR,
      historyError: ACCESS_REVOKED_ERROR,
      error: ACCESS_REVOKED_ERROR,
      revoked: true,
      refresh,
      retryOverview,
      retryHistory,
      loadMore,
      ensureAllLoaded,
    };
  }

  if (!hasLiveTarget) {
    return {
      overview: null,
      entries: [],
      overviewStatus: 'error',
      historyStatus: 'error',
      loadingMore: false,
      loadingAllForSearch: false,
      hasMore: false,
      overviewError: ACCESS_REVOKED_ERROR,
      historyError: ACCESS_REVOKED_ERROR,
      error: ACCESS_REVOKED_ERROR,
      revoked: true,
      refresh,
      retryOverview,
      retryHistory,
      loadMore,
      ensureAllLoaded,
    };
  }

  return {
    overview: currentOverview,
    entries: currentEntries,
    overviewStatus: currentOverviewStatus,
    historyStatus: currentHistoryStatus,
    loadingMore: partnerPrivateOnlyDay || !currentHistoryMatches ? false : activeRemote.loadingMore,
    loadingAllForSearch:
      partnerPrivateOnlyDay || !currentHistoryMatches ? false : activeRemote.loadingAllForSearch,
    hasMore: hasMoreRemote,
    overviewError: currentOverviewError,
    historyError: currentHistoryError,
    error: currentOverviewError ?? currentHistoryError,
    revoked: activeRemote.revoked,
    refresh,
    retryOverview,
    retryHistory,
    loadMore,
    ensureAllLoaded,
  };
}
