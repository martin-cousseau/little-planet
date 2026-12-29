'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AuthGate } from '@/hud/AuthGate';
import { loadCoupleSession } from '@/lib/coupleSession';
import {
  consumeMagicLinkHash,
  getCurrentUser,
  isNotConfigured,
  onAuthChange,
} from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { WorldStage } from './WorldStage';
import { WorldStatusScreen } from './WorldStatusScreen';

type Phase =
  | { name: 'loading' | 'signed-out' | 'preview' | 'error' }
  | { name: 'ready'; userId: string; outfitRev: number };

const QUIET_MS = 150;

/** Whether the world has been opened since the page was loaded. Only ever set in the browser. */
let openedBefore = false;

/**
 * True for a moment when the player comes back from another page. By then everything
 * is in the browser cache, and a loading message would only flash.
 */
function useQuietReturn(): boolean {
  const [quiet, setQuiet] = useState(openedBefore);
  useEffect(() => {
    openedBefore = true;
    const timer = setTimeout(() => setQuiet(false), QUIET_MS);
    return () => clearTimeout(timer);
  }, []);
  return quiet;
}

/** Decides between sign-in, the local preview and the shared world. */
export function LittlePlanetWorld() {
  const quiet = useQuietReturn();
  const [phase, setPhase] = useState<Phase>({ name: 'loading' });
  const latestRun = useRef(0);

  const load = useCallback(async () => {
    const run = ++latestRun.current;
    let next: Phase;
    try {
      // A sign-in email link can land straight on / with the session in the
      // fragment. Store it before asking who is signed in.
      await consumeMagicLinkHash().catch(() => false);
      if (await getCurrentUser()) {
        const { session, outfitRev } = await loadCoupleSession();
        if (run !== latestRun.current) return;
        useWorldStore.getState().hydrateSession(session);
        next = { name: 'ready', userId: session.userId, outfitRev };
      } else {
        next = { name: 'signed-out' };
      }
    } catch (error) {
      next = { name: isNotConfigured(error) ? 'preview' : 'error' };
    }
    if (run !== latestRun.current) return;
    if (next.name !== 'ready') useWorldStore.getState().resetStore();
    setPhase(next);
  }, []);

  useEffect(() => {
    const runs = latestRun;
    void load();
    const unsubscribe = onAuthChange(() => {
      useWorldStore.getState().clearBubbles();
      setPhase({ name: 'loading' });
      void load();
    });
    return () => {
      runs.current++;
      unsubscribe();
    };
  }, [load]);

  const retry = useCallback(() => {
    setPhase({ name: 'loading' });
    void load();
  }, [load]);

  if (phase.name === 'signed-out') return <AuthGate />;
  if (phase.name === 'preview') return <WorldStage key="preview" quietLoading={quiet} />;
  if (phase.name === 'ready') {
    return (
      <WorldStage
        key={phase.userId}
        quietLoading={quiet}
        outfitRev={phase.outfitRev}
        onSessionExpired={load}
      />
    );
  }
  return (
    <main className="fixed inset-0">
      <WorldStatusScreen
        error={
          phase.name === 'error'
            ? 'We couldn’t reach Little Planet. Check your connection and try again.'
            : undefined
        }
        onRetry={retry}
        quiet={quiet}
      />
    </main>
  );
}
