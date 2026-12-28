'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  consumeMagicLinkHash,
  isNotConfigured,
  onAuthChange,
  RequestError,
} from '@/lib/supabase/client';
import { fetchTravelScope } from '@/lib/supabase/travel';
import type { TravelScope } from './contracts';

export type TravelSession =
  | { phase: 'loading' }
  | { phase: 'signed-out' }
  | { phase: 'preview' }
  | { phase: 'no-space' }
  | { phase: 'error' }
  | { phase: 'ready'; scope: TravelScope };

export interface UseTravelSessionOptions {
  resolveScope?: (signal?: AbortSignal) => Promise<TravelScope | null>;
  consumeMagicLink?: () => Promise<boolean>;
  subscribeAuthChange?: (listener: () => void) => () => void;
  onInvalidate?: () => void;
  /** Optional pre-resolved session (used in tests or read-only harnesses). */
  initialSession?: TravelSession;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function isAuthRequiredError(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    (error.status === 401 || error.code === 'AUTH_REQUIRED')
  );
}

/**
 * Resolves the authenticated Travel Planet scope on direct `/travel` visits,
 * auth transitions, session expiry, and PWA foreground restoration (spec Section 9.4).
 */
export function useTravelSession(options: UseTravelSessionOptions = {}): {
  session: TravelSession;
  retry: () => void;
  handleAuthExpired: () => void;
} {
  const {
    resolveScope = fetchTravelScope,
    consumeMagicLink = consumeMagicLinkHash,
    subscribeAuthChange = onAuthChange,
    onInvalidate,
    initialSession,
  } = options;

  const [session, setSession] = useState<TravelSession>(
    () => initialSession ?? { phase: 'loading' },
  );

  const latestRunRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const sessionRef = useRef<TravelSession>(session);
  const onInvalidateRef = useRef(onInvalidate);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    onInvalidateRef.current = onInvalidate;
  }, [onInvalidate]);

  const runBootstrap = useCallback(
    async (mode: 'full' | 'background') => {
      const run = ++latestRunRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        if (mode === 'full') {
          await consumeMagicLink().catch(() => false);
          if (run !== latestRunRef.current || controller.signal.aborted) return;
        }

        const scope = await resolveScope(controller.signal);
        if (run !== latestRunRef.current || controller.signal.aborted) return;

        if (!scope) {
          if (sessionRef.current.phase === 'ready') {
            onInvalidateRef.current?.();
          }
          setSession({ phase: 'no-space' });
          return;
        }

        const prev = sessionRef.current;
        if (
          prev.phase === 'ready' &&
          (prev.scope.userId !== scope.userId || prev.scope.spaceId !== scope.spaceId)
        ) {
          onInvalidateRef.current?.();
        }

        setSession({ phase: 'ready', scope });
      } catch (error) {
        if (run !== latestRunRef.current || controller.signal.aborted || isAbortError(error)) {
          return;
        }

        if (isNotConfigured(error)) {
          onInvalidateRef.current?.();
          setSession({ phase: 'preview' });
          return;
        }

        if (isAuthRequiredError(error)) {
          onInvalidateRef.current?.();
          setSession({ phase: 'signed-out' });
          return;
        }

        // During silent foreground checks, preserve an existing ready session on transient network hiccups.
        if (mode === 'background' && sessionRef.current.phase === 'ready') {
          return;
        }

        setSession({ phase: 'error' });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [consumeMagicLink, resolveScope],
  );

  const handleAuthExpired = useCallback(() => {
    latestRunRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    onInvalidateRef.current?.();
    setSession({ phase: 'signed-out' });
  }, []);

  const retry = useCallback(() => {
    setSession({ phase: 'loading' });
    void runBootstrap('full');
  }, [runBootstrap]);

  useEffect(() => {
    if (initialSession !== undefined) {
      return;
    }

    let disposed = false;
    void Promise.resolve().then(() => {
      if (!disposed) {
        void runBootstrap('full');
      }
    });

    const unsubscribeAuth = subscribeAuthChange(() => {
      latestRunRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      onInvalidateRef.current?.();
      setSession({ phase: 'loading' });
      void runBootstrap('full');
    });

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runBootstrap('background');
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      disposed = true;
      latestRunRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      unsubscribeAuth();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [initialSession, runBootstrap, subscribeAuthChange]);

  return {
    session,
    retry,
    handleAuthExpired,
  };
}
