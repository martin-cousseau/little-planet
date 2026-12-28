'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { loadAnalyticsFeed } from '@/lib/supabase/analytics';
import { isNotConfigured, RequestError } from '@/lib/supabase/client';
import type {
  AnalyticsScope,
  DataSource,
  SharedCreditMetric,
  SharedGiftMetric,
  SharedGoalMetric,
  SharedSessionMetric,
  SharedTaskMetric,
} from './contracts';

export type DigestFeedKey =
  | 'roomSessions'
  | 'roomCredits'
  | 'roomGifts'
  | 'roomTasks'
  | 'roomGoals';

export interface RoomDigestData {
  sessions: DataSource<SharedSessionMetric[]>;
  credits: DataSource<SharedCreditMetric[]>;
  gifts: DataSource<SharedGiftMetric[]>;
  tasks: DataSource<SharedTaskMetric[]>;
  goals: DataSource<SharedGoalMetric[]>;
  revoked: boolean;
  notConfigured: boolean;
  refresh: () => void;
  retryFeed: (feed: DigestFeedKey) => void;
}

interface FeedSlot<T> {
  requestKey: string | null;
  source: DataSource<T>;
}

interface DigestRemoteState {
  scopeKey: string;
  sessions: FeedSlot<SharedSessionMetric[]>;
  credits: FeedSlot<SharedCreditMetric[]>;
  gifts: FeedSlot<SharedGiftMetric[]>;
  tasks: FeedSlot<SharedTaskMetric[]>;
  goals: FeedSlot<SharedGoalMetric[]>;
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
  if (isRevokedError(error)) return { status: 'revoked' };
  if (error instanceof RequestError && error.code === 'ANALYTICS_NOT_MIGRATED') {
    return {
      status: 'error',
      retryable: false,
      code: error.code,
      message: 'Shared room activity requires an updated database schema.',
    };
  }
  if (isNotConfigured(error)) {
    return {
      status: 'error',
      retryable: false,
      code: 'SUPABASE_NOT_CONFIGURED',
      message: 'Signed-in room recaps require a configured Supabase account.',
    };
  }
  return {
    status: 'error',
    retryable: true,
    message: 'Could not load shared room activity right now.',
  };
}

function emptySlot<T>(): FeedSlot<T> {
  return { requestKey: null, source: { status: 'idle' } };
}

function createInitialState(scopeKey: string): DigestRemoteState {
  return {
    scopeKey,
    sessions: emptySlot(),
    credits: emptySlot(),
    gifts: emptySlot(),
    tasks: emptySlot(),
    goals: emptySlot(),
    revoked: false,
    notConfigured: false,
  };
}

function createRevokedState(scopeKey: string): DigestRemoteState {
  return {
    scopeKey,
    sessions: { requestKey: null, source: { status: 'revoked' } },
    credits: { requestKey: null, source: { status: 'revoked' } },
    gifts: { requestKey: null, source: { status: 'revoked' } },
    tasks: { requestKey: null, source: { status: 'revoked' } },
    goals: { requestKey: null, source: { status: 'revoked' } },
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
  return { status: 'loading' };
}

const FEED_TO_PROP: Record<DigestFeedKey, 'sessions' | 'credits' | 'gifts' | 'tasks' | 'goals'> = {
  roomSessions: 'sessions',
  roomCredits: 'credits',
  roomGifts: 'gifts',
  roomTasks: 'tasks',
  roomGoals: 'goals',
};

/**
 * Isolated loader for the Weekly Room Digest.
 * Queries ONLY authorized shared space feeds (`roomSessions`, `roomCredits`, `roomGifts`,
 * `roomTasks`, `roomGoals`) and never accesses personal journal, check-in, private task,
 * private goal, private workout, or cycle data.
 */
export function useRoomDigest(params: {
  scope: AnalyticsScope | null;
  enabled: boolean;
}): RoomDigestData {
  const { scope, enabled } = params;
  const scopeKey = scope ? `${scope.userId}:${scope.spaceId}` : '';

  const [activated, setActivated] = useState(enabled);
  const [state, setState] = useState<DigestRemoteState>(() => createInitialState(scopeKey));
  const [nonces, setNonces] = useState<Record<DigestFeedKey, number>>({
    roomSessions: 0,
    roomCredits: 0,
    roomGifts: 0,
    roomTasks: 0,
    roomGoals: 0,
  });

  if (enabled && !activated) {
    setActivated(true);
  }

  const scopeKeyRef = useRef(scopeKey);
  const controllersRef = useRef<Partial<Record<DigestFeedKey, AbortController>>>({});
  const gensRef = useRef<Record<DigestFeedKey, number>>({
    roomSessions: 0,
    roomCredits: 0,
    roomGifts: 0,
    roomTasks: 0,
    roomGoals: 0,
  });

  useLayoutEffect(() => {
    scopeKeyRef.current = scopeKey;
  }, [scopeKey]);

  const activeState = state.scopeKey === scopeKey ? state : createInitialState(scopeKey);

  const sessionsReqKey = scope && activated ? `${scopeKey}#${nonces.roomSessions}` : null;
  const creditsReqKey = scope && activated ? `${scopeKey}#${nonces.roomCredits}` : null;
  const giftsReqKey = scope && activated ? `${scopeKey}#${nonces.roomGifts}` : null;
  const tasksReqKey = scope && activated ? `${scopeKey}#${nonces.roomTasks}` : null;
  const goalsReqKey = scope && activated ? `${scopeKey}#${nonces.roomGoals}` : null;

  const startFeedLoad = useCallback(
    (feed: DigestFeedKey, targetScope: AnalyticsScope, requestKey: string) => {
      const targetKey = `${targetScope.userId}:${targetScope.spaceId}`;
      const prop = FEED_TO_PROP[feed];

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
            return { ...base, [prop]: { requestKey, source: { status: 'ready', data: rows } } };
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
            setState(createRevokedState(targetKey));
            return;
          }
          const notConfigured = isNotConfigured(error);
          setState((prev) => {
            const base = prev.scopeKey === targetKey ? prev : createInitialState(targetKey);
            if (base.revoked) return base;
            return {
              ...base,
              [prop]: { requestKey, source: toErrorSource(error) },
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

  useEffect(() => {
    if (!scope || !sessionsReqKey) {
      controllersRef.current.roomSessions?.abort();
      return;
    }
    return startFeedLoad('roomSessions', scope, sessionsReqKey);
  }, [scope, sessionsReqKey, startFeedLoad]);

  useEffect(() => {
    if (!scope || !creditsReqKey) {
      controllersRef.current.roomCredits?.abort();
      return;
    }
    return startFeedLoad('roomCredits', scope, creditsReqKey);
  }, [scope, creditsReqKey, startFeedLoad]);

  useEffect(() => {
    if (!scope || !giftsReqKey) {
      controllersRef.current.roomGifts?.abort();
      return;
    }
    return startFeedLoad('roomGifts', scope, giftsReqKey);
  }, [scope, giftsReqKey, startFeedLoad]);

  useEffect(() => {
    if (!scope || !tasksReqKey) {
      controllersRef.current.roomTasks?.abort();
      return;
    }
    return startFeedLoad('roomTasks', scope, tasksReqKey);
  }, [scope, tasksReqKey, startFeedLoad]);

  useEffect(() => {
    if (!scope || !goalsReqKey) {
      controllersRef.current.roomGoals?.abort();
      return;
    }
    return startFeedLoad('roomGoals', scope, goalsReqKey);
  }, [scope, goalsReqKey, startFeedLoad]);

  const refresh = useCallback(() => {
    if (!activated) return;
    setNonces((prev) => ({
      roomSessions: prev.roomSessions + 1,
      roomCredits: prev.roomCredits + 1,
      roomGifts: prev.roomGifts + 1,
      roomTasks: prev.roomTasks + 1,
      roomGoals: prev.roomGoals + 1,
    }));
  }, [activated]);

  const retryFeed = useCallback((feed: DigestFeedKey) => {
    setNonces((prev) => ({ ...prev, [feed]: prev[feed] + 1 }));
  }, []);

  useEffect(() => {
    if (!scope || !activated) return;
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
  }, [scope, activated, refresh]);

  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const ctrl of Object.values(controllers)) {
        ctrl?.abort();
      }
    };
  }, []);

  return {
    sessions: resolveSlot(activeState.sessions, sessionsReqKey, activeState.revoked),
    credits: resolveSlot(activeState.credits, creditsReqKey, activeState.revoked),
    gifts: resolveSlot(activeState.gifts, giftsReqKey, activeState.revoked),
    tasks: resolveSlot(activeState.tasks, tasksReqKey, activeState.revoked),
    goals: resolveSlot(activeState.goals, goalsReqKey, activeState.revoked),
    revoked: activeState.revoked,
    notConfigured: activeState.notConfigured,
    refresh,
    retryFeed,
  };
}
