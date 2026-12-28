'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AtriumArt } from '@/engine/atriumWorld';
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

type Phase =
  | { name: 'loading' | 'signed-out' | 'preview' | 'error' }
  | { name: 'ready'; userId: string; outfitRev: number };

export interface LittlePlanetWorldProps {
  art?: AtriumArt;
}

/** Decides between sign-in, the local preview and the shared world. */
export function LittlePlanetWorld({ art }: LittlePlanetWorldProps) {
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

  if (phase.name === 'signed-out') return <AuthGate />;
  if (phase.name === 'preview') return <WorldStage key="preview" art={art} />;
  if (phase.name === 'ready') {
    return (
      <WorldStage
        key={phase.userId}
        art={art}
        outfitRev={phase.outfitRev}
        onSessionExpired={load}
      />
    );
  }
  return (
    <main className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-[radial-gradient(circle_at_50%_18%,#4a352a_0%,#2a1f1a_45%,#1d1613_100%)] px-6 text-center">
      {phase.name === 'loading' ? (
        <p role="status" className="lp-glass-pill rounded-full px-4 py-2 text-sm font-medium">
          Opening Little Planet…
        </p>
      ) : (
        <>
          <p role="alert" className="max-w-xs text-sm">
            We couldn’t reach Little Planet. Check your connection and try again.
          </p>
          <button
            type="button"
            onClick={() => {
              setPhase({ name: 'loading' });
              void load();
            }}
            className="min-h-11 rounded-full bg-[var(--lp-accent-sage)] px-5 text-sm font-semibold text-[var(--lp-outline-plum)]"
          >
            Try again
          </button>
        </>
      )}
    </main>
  );
}
