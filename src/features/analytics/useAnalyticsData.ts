'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  loadAnalyticsFeed,
  loadJournalWordCounts,
} from '@/lib/supabase/analytics';
import { isNotConfigured, RequestError } from '@/lib/supabase/client';
import { isDayInWindow, resolveWindow } from './calendar';
import type {
  AnalyticsClock,
  AnalyticsScope,
  AnalyticsSection,
  CheckinMetric,
  DataSource,
  GoalMetric,
  Horizon,
  JournalMetric,
  JournalWordCount,
  SetMetric,
  TaskMetric,
  WorkoutMetric,
} from './contracts';
import { buildLiftSeries, joinWorkoutSets, type LiftSeries, type TrainingSession } from './gym';
import { findEarliestProductivityDay } from './productivity';
import { findEarliestPersonalDay } from './selectors';

export type PersonalFeedKey =
  | 'checkins'
  | 'journal'
  | 'workouts'
  | 'sets'
  | 'tasks'
  | 'goals'
  | 'wordCounts';
type TableFeedKey = 'checkins' | 'journal' | 'workouts' | 'sets' | 'tasks' | 'goals';

export interface PersonalAnalyticsData {
  checkins: DataSource<CheckinMetric[]>;
  journal: DataSource<JournalMetric[]>;
  workouts: DataSource<WorkoutMetric[]>;
  sets: DataSource<SetMetric[]>;
  tasks: DataSource<TaskMetric[]>;
  goals: DataSource<GoalMetric[]>;
  wordCounts: ReadonlyMap<string, JournalWordCount>;
  wordCountStatus: 'idle' | 'loading' | 'ready' | 'error';
  wordCountError: string | null;
  trainingSessions: readonly TrainingSession[];
  allLiftSeries: readonly LiftSeries[];
  revoked: boolean;
  notConfigured: boolean;
  refresh: () => void;
  retryFeed: (feed: PersonalFeedKey) => void;
}

interface FeedSlot<T> {
  requestKey: string | null;
  source: DataSource<T>;
}

interface PersonalRemoteState {
  scopeKey: string;
  checkins: FeedSlot<CheckinMetric[]>;
  journal: FeedSlot<JournalMetric[]>;
  workouts: FeedSlot<WorkoutMetric[]>;
  sets: FeedSlot<SetMetric[]>;
  tasks: FeedSlot<TaskMetric[]>;
  goals: FeedSlot<GoalMetric[]>;
  wordCounts: Map<string, JournalWordCount>;
  wordRequestKey: string | null;
  wordCountError: string | null;
  revoked: boolean;
  notConfigured: boolean;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isRevokedError(error: unknown): boolean {
  return error instanceof RequestError && (error.status === 401 || error.status === 403);
}

function toErrorSource(error: unknown): DataSource<never> {
  if (isRevokedError(error)) {
    return { status: 'revoked' };
  }
  if (error instanceof RequestError && error.code === 'ANALYTICS_NOT_MIGRATED') {
    return {
      status: 'error',
      retryable: false,
      code: error.code,
      message: 'This section requires an updated database schema before it can load.',
    };
  }
  if (isNotConfigured(error)) {
    return {
      status: 'error',
      retryable: false,
      code: 'SUPABASE_NOT_CONFIGURED',
      message: 'Signed-in analytics require a configured Supabase account.',
    };
  }
  return {
    status: 'error',
    retryable: true,
    message: 'Could not load this metric right now. Please try again.',
  };
}

function emptySlot<T>(): FeedSlot<T> {
  return { requestKey: null, source: { status: 'idle' } };
}

function createInitialState(scopeKey: string): PersonalRemoteState {
  return {
    scopeKey,
    checkins: emptySlot(),
    journal: emptySlot(),
    workouts: emptySlot(),
    sets: emptySlot(),
    tasks: emptySlot(),
    goals: emptySlot(),
    wordCounts: new Map(),
    wordRequestKey: null,
    wordCountError: null,
    revoked: false,
    notConfigured: false,
  };
}

function clearAllRevoked(scopeKey: string): PersonalRemoteState {
  return {
    scopeKey,
    checkins: { requestKey: null, source: { status: 'revoked' } },
    journal: { requestKey: null, source: { status: 'revoked' } },
    workouts: { requestKey: null, source: { status: 'revoked' } },
    sets: { requestKey: null, source: { status: 'revoked' } },
    tasks: { requestKey: null, source: { status: 'revoked' } },
    goals: { requestKey: null, source: { status: 'revoked' } },
    wordCounts: new Map(),
    wordRequestKey: null,
    wordCountError: null,
    revoked: true,
    notConfigured: false,
  };
}

function resolveSlot<T>(
  slot: FeedSlot<T>,
  expectedKey: string | null,
  revoked: boolean,
): DataSource<T> {
  if (revoked) return { status: 'revoked' };
  if (expectedKey === null) return { status: 'idle' };
  if (slot.requestKey === expectedKey) return slot.source;
  // Keep previous ready data visible only? No: on retry/refresh show loading cleanly,
  // and on scope change `activeState` is already reset synchronously.
  return { status: 'loading' };
}

/**
 * Loads authenticated owner-only analytics feeds with strict scope isolation,
 * request generations, abort cancellation, deferred sets & word-count loading,
 * and immediate clearing on 401/403 or scope transitions.
 */
export function useAnalyticsData(params: {
  scope: AnalyticsScope | null;
  activeSection: AnalyticsSection;
  horizon: Horizon;
  clock: AnalyticsClock;
}): PersonalAnalyticsData {
  const { scope, activeSection, horizon, clock } = params;
  const scopeKey = scope ? `${scope.userId}:${scope.spaceId}` : '';

  const [state, setState] = useState<PersonalRemoteState>(() => createInitialState(scopeKey));
  const [nonces, setNonces] = useState({
    checkins: 0,
    journal: 0,
    workouts: 0,
    sets: 0,
    tasks: 0,
    goals: 0,
    wordCounts: 0,
  });
  const [visitedGym, setVisitedGym] = useState(activeSection === 'gym');
  const [visitedJournal, setVisitedJournal] = useState(activeSection === 'journal');

  const scopeKeyRef = useRef(scopeKey);
  const wordMetadataRetryRef = useRef(0);
  const controllersRef = useRef<Partial<Record<PersonalFeedKey, AbortController>>>({});
  const gensRef = useRef<Record<PersonalFeedKey, number>>({
    checkins: 0,
    journal: 0,
    workouts: 0,
    sets: 0,
    tasks: 0,
    goals: 0,
    wordCounts: 0,
  });

  if (activeSection === 'gym' && !visitedGym) {
    setVisitedGym(true);
  }
  if (activeSection === 'journal' && !visitedJournal) {
    setVisitedJournal(true);
  }

  // Synchronously hide old-scope data before replacement requests resolve.
  const activeState = state.scopeKey === scopeKey ? state : createInitialState(scopeKey);

  useLayoutEffect(() => {
    scopeKeyRef.current = scopeKey;
    wordMetadataRetryRef.current = 0;
  }, [scopeKey]);

  const checkinsReqKey = scope ? `${scopeKey}#${nonces.checkins}` : null;
  const journalReqKey = scope ? `${scopeKey}#${nonces.journal}` : null;
  const workoutsReqKey = scope ? `${scopeKey}#${nonces.workouts}` : null;
  const setsReqKey = scope && visitedGym ? `${scopeKey}#${nonces.sets}` : null;
  const tasksReqKey = scope ? `${scopeKey}#${nonces.tasks}` : null;
  const goalsReqKey = scope ? `${scopeKey}#${nonces.goals}` : null;

  const startFeedLoad = useCallback(
    (feed: TableFeedKey, targetScope: AnalyticsScope, requestKey: string) => {
      const targetKey = `${targetScope.userId}:${targetScope.spaceId}`;
      controllersRef.current[feed]?.abort();
      const controller = new AbortController();
      controllersRef.current[feed] = controller;
      const gen = ++gensRef.current[feed];

      void loadAnalyticsFeed(targetScope, feed, controller.signal)
        .then((rows) => {
          if (
            controller.signal.aborted ||
            gensRef.current[feed] !== gen ||
            scopeKeyRef.current !== targetKey
          ) {
            return;
          }
          setState((prev) => {
            const base = prev.scopeKey === targetKey ? prev : createInitialState(targetKey);
            if (base.revoked) return base;
            return {
              ...base,
              [feed]: { requestKey, source: { status: 'ready', data: rows } },
            };
          });
        })
        .catch((error: unknown) => {
          if (
            controller.signal.aborted ||
            isAbortError(error) ||
            gensRef.current[feed] !== gen ||
            scopeKeyRef.current !== targetKey
          ) {
            return;
          }
          if (isRevokedError(error)) {
            for (const ctrl of Object.values(controllersRef.current)) {
              ctrl?.abort();
            }
            setState(clearAllRevoked(targetKey));
            return;
          }
          const notConfigured = isNotConfigured(error);
          setState((prev) => {
            const base = prev.scopeKey === targetKey ? prev : createInitialState(targetKey);
            if (base.revoked) return base;
            return {
              ...base,
              [feed]: { requestKey, source: toErrorSource(error) },
              notConfigured: base.notConfigured || notConfigured,
            };
          });
        });

      return () => {
        controller.abort();
        if (controllersRef.current[feed] === controller) {
          delete controllersRef.current[feed];
        }
      };
    },
    [],
  );

  // Initial personal feeds: checkins, journal, workouts.
  useEffect(() => {
    if (!scope || !checkinsReqKey) {
      controllersRef.current.checkins?.abort();
      return;
    }
    return startFeedLoad('checkins', scope, checkinsReqKey);
  }, [scope, checkinsReqKey, startFeedLoad]);

  useEffect(() => {
    if (!scope || !journalReqKey) {
      controllersRef.current.journal?.abort();
      return;
    }
    return startFeedLoad('journal', scope, journalReqKey);
  }, [scope, journalReqKey, startFeedLoad]);

  useEffect(() => {
    if (!scope || !workoutsReqKey) {
      controllersRef.current.workouts?.abort();
      return;
    }
    return startFeedLoad('workouts', scope, workoutsReqKey);
  }, [scope, workoutsReqKey, startFeedLoad]);

  // Deferred sets load on first Gym visit.
  useEffect(() => {
    if (!scope || !setsReqKey) {
      controllersRef.current.sets?.abort();
      return;
    }
    return startFeedLoad('sets', scope, setsReqKey);
  }, [scope, setsReqKey, startFeedLoad]);

  // Personal + shared-via-RLS daily tasks and project goals feeds.
  useEffect(() => {
    if (!scope || !tasksReqKey) {
      controllersRef.current.tasks?.abort();
      return;
    }
    return startFeedLoad('tasks', scope, tasksReqKey);
  }, [scope, tasksReqKey, startFeedLoad]);

  useEffect(() => {
    if (!scope || !goalsReqKey) {
      controllersRef.current.goals?.abort();
      return;
    }
    return startFeedLoad('goals', scope, goalsReqKey);
  }, [scope, goalsReqKey, startFeedLoad]);

  const checkinsSource = resolveSlot(activeState.checkins, checkinsReqKey, activeState.revoked);
  const journalSource = resolveSlot(activeState.journal, journalReqKey, activeState.revoked);
  const workoutsSource = resolveSlot(activeState.workouts, workoutsReqKey, activeState.revoked);
  const setsSource = resolveSlot(activeState.sets, setsReqKey, activeState.revoked);
  const tasksSource = resolveSlot(activeState.tasks, tasksReqKey, activeState.revoked);
  const goalsSource = resolveSlot(activeState.goals, goalsReqKey, activeState.revoked);

  const readyWorkouts = useMemo(
    () => (workoutsSource.status === 'ready' ? workoutsSource.data : []),
    [workoutsSource],
  );
  const readySets = useMemo(
    () => (setsSource.status === 'ready' ? setsSource.data : []),
    [setsSource],
  );
  const readyCheckins = useMemo(
    () => (checkinsSource.status === 'ready' ? checkinsSource.data : []),
    [checkinsSource],
  );
  const readyJournal = useMemo(
    () => (journalSource.status === 'ready' ? journalSource.data : []),
    [journalSource],
  );
  const readyTasks = useMemo(
    () => (tasksSource.status === 'ready' ? tasksSource.data : []),
    [tasksSource],
  );
  const readyGoals = useMemo(
    () => (goalsSource.status === 'ready' ? goalsSource.data : []),
    [goalsSource],
  );

  const trainingSessions = useMemo(
    () => joinWorkoutSets(readyWorkouts, readySets, clock),
    [readyWorkouts, readySets, clock],
  );

  const allLiftSeries = useMemo(() => buildLiftSeries(trainingSessions), [trainingSessions]);

  // Journal entries inside the active horizon that still need word counts.
  const windowEntriesNeedingWords = useMemo(() => {
    if (!visitedJournal || journalSource.status !== 'ready' || activeState.revoked) {
      return [];
    }
    const earliestProductivity = findEarliestProductivityDay(readyTasks, readyGoals, clock, {
      viewerId: scope?.userId,
    });
    const earliest = findEarliestPersonalDay(
      readyCheckins,
      readyJournal,
      trainingSessions,
      clock.today,
      [earliestProductivity],
    );
    const window = resolveWindow(horizon, clock.today, earliest);
    return readyJournal.filter((entry) => {
      if (!isDayInWindow(entry.day, window)) return false;
      const cached = activeState.wordCounts.get(entry.id);
      return !cached || cached.updatedAt !== entry.updatedAt;
    });
  }, [
    visitedJournal,
    journalSource.status,
    activeState.revoked,
    activeState.wordCounts,
    readyCheckins,
    readyJournal,
    readyTasks,
    readyGoals,
    trainingSessions,
    clock,
    scope?.userId,
    horizon,
  ]);

  const missingWordKey = useMemo(
    () =>
      windowEntriesNeedingWords
        .map((entry) => `${entry.id}@${entry.updatedAt}`)
        .sort()
        .join('|'),
    [windowEntriesNeedingWords],
  );

  const wordRequestKey =
    scope && visitedJournal && journalSource.status === 'ready' && !activeState.revoked && missingWordKey
      ? `${scopeKey}|${missingWordKey}#${nonces.wordCounts}`
      : null;

  // Deferred word-count loader for journal entries inside the selected horizon.
  useEffect(() => {
    if (!scope || !wordRequestKey || windowEntriesNeedingWords.length === 0) {
      return;
    }

    const controllers = controllersRef.current;
    controllers.wordCounts?.abort();
    const controller = new AbortController();
    controllers.wordCounts = controller;
    const gen = ++gensRef.current.wordCounts;
    const targetKey = scopeKey;
    const requested = windowEntriesNeedingWords;

    void loadJournalWordCounts(scope, requested, controller.signal)
      .then((counts) => {
        if (
          controller.signal.aborted ||
          gensRef.current.wordCounts !== gen ||
          scopeKeyRef.current !== targetKey
        ) {
          return;
        }

        const returnedById = new Map(counts.map((item) => [item.id, item]));
        let drifted = false;

        setState((prev) => {
          if (prev.scopeKey !== targetKey || prev.revoked) return prev;
          const nextMap = new Map(prev.wordCounts);

          for (const req of requested) {
            const matched = returnedById.get(req.id);
            if (!matched || matched.updatedAt !== req.updatedAt) {
              nextMap.delete(req.id);
              drifted = true;
            } else {
              nextMap.set(matched.id, matched);
            }
          }

          return {
            ...prev,
            wordCounts: nextMap,
            wordRequestKey,
            wordCountError: null,
          };
        });

        // Refresh journal metadata once if an entry changed or disappeared between reads.
        if (drifted && wordMetadataRetryRef.current < 1) {
          wordMetadataRetryRef.current += 1;
          setNonces((prev) => ({ ...prev, journal: prev.journal + 1 }));
        } else if (drifted) {
          setState((prev) =>
            prev.scopeKey === targetKey
              ? {
                  ...prev,
                  wordRequestKey,
                  wordCountError: 'Some word counts could not be confirmed after recent edits.',
                }
              : prev,
          );
        }
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          isAbortError(error) ||
          gensRef.current.wordCounts !== gen ||
          scopeKeyRef.current !== targetKey
        ) {
          return;
        }
        if (isRevokedError(error)) {
          for (const ctrl of Object.values(controllersRef.current)) {
            ctrl?.abort();
          }
          setState(clearAllRevoked(targetKey));
          return;
        }
        setState((prev) => {
          if (prev.scopeKey !== targetKey || prev.revoked) return prev;
          return {
            ...prev,
            wordRequestKey,
            wordCountError: 'Word counts are temporarily unavailable. Entry cadence is still shown.',
          };
        });
      });

    return () => {
      controller.abort();
      if (controllers.wordCounts === controller) {
        delete controllers.wordCounts;
      }
    };
    // Keyed strictly by `wordRequestKey` so only genuinely missing entries or retries fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, scopeKey, wordRequestKey]);

  const wordCountStatus: PersonalAnalyticsData['wordCountStatus'] = useMemo(() => {
    if (!scope || !visitedJournal || activeState.revoked) return 'idle';
    if (journalSource.status !== 'ready') return 'idle';
    if (windowEntriesNeedingWords.length === 0) return 'ready';
    if (activeState.wordRequestKey === wordRequestKey && activeState.wordCountError) {
      return 'error';
    }
    return 'loading';
  }, [
    scope,
    visitedJournal,
    activeState.revoked,
    activeState.wordRequestKey,
    activeState.wordCountError,
    journalSource.status,
    windowEntriesNeedingWords.length,
    wordRequestKey,
  ]);

  const refresh = useCallback(() => {
    wordMetadataRetryRef.current = 0;
    setNonces((prev) => ({
      checkins: prev.checkins + 1,
      journal: prev.journal + 1,
      workouts: prev.workouts + 1,
      sets: visitedGym ? prev.sets + 1 : prev.sets,
      tasks: prev.tasks + 1,
      goals: prev.goals + 1,
      wordCounts: visitedJournal ? prev.wordCounts + 1 : prev.wordCounts,
    }));
  }, [visitedGym, visitedJournal]);

  const retryFeed = useCallback((feed: PersonalFeedKey) => {
    if (feed === 'wordCounts') {
      wordMetadataRetryRef.current = 0;
    }
    setNonces((prev) => ({ ...prev, [feed]: prev[feed] + 1 }));
  }, []);

  // Revalidate on returning to foreground or regaining network connectivity.
  useEffect(() => {
    if (!scope) return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const onOnline = () => refresh();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [scope, refresh]);

  // Abort all outstanding requests on unmount.
  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of Object.values(controllers)) {
        controller?.abort();
      }
    };
  }, []);

  return {
    checkins: checkinsSource,
    journal: journalSource,
    workouts: workoutsSource,
    sets: setsSource,
    tasks: tasksSource,
    goals: goalsSource,
    wordCounts: activeState.wordCounts,
    wordCountStatus,
    wordCountError:
      activeState.wordRequestKey === wordRequestKey ? activeState.wordCountError : null,
    trainingSessions,
    allLiftSeries,
    revoked: activeState.revoked,
    notConfigured: activeState.notConfigured,
    refresh,
    retryFeed,
  };
}
