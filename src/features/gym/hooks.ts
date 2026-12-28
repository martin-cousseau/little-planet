import { useEffect, useState, useSyncExternalStore } from 'react';
import { playChime, playRestTick } from './chime';
import type { RestTimerState } from './types';
import { keepScreenAwake } from './wakeLock';

const never = () => () => {};

/** False on the server and while hydrating, because the gym lives in localStorage. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
}

/** The wall clock. Also updates at once when the phone is unlocked. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('pageshow', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('pageshow', tick);
    };
  }, [intervalMs]);
  return now;
}

/** How late a chime still makes sense, after the phone was locked for example. */
const CHIME_GRACE_MS = 2000;
/** A countdown tick that is later than this (the page slept) is skipped, never replayed. */
const TICK_GRACE_MS = 350;
const COUNTDOWN_SECONDS = [3, 2, 1];

export function useRestChime(timer: RestTimerState | null): void {
  const endTimeMs = timer?.endTimeMs ?? null;
  useEffect(() => {
    if (endTimeMs === null) return;
    const now = Date.now();
    const ticks = COUNTDOWN_SECONDS.flatMap((secondsLeft) => {
      const at = endTimeMs - secondsLeft * 1000;
      if (at < now) return [];
      // Foreground only: a tick that fires late after a background wake stays silent.
      const tick = () => {
        if (document.visibilityState === 'visible' && Date.now() - at < TICK_GRACE_MS) playRestTick(secondsLeft);
      };
      return [window.setTimeout(tick, at - now)];
    });
    const ring = () => {
      if (Date.now() - endTimeMs < CHIME_GRACE_MS) playChime();
    };
    const timeout = window.setTimeout(ring, Math.max(0, endTimeMs - now));
    return () => {
      window.clearTimeout(timeout);
      ticks.forEach((id) => window.clearTimeout(id));
    };
  }, [endTimeMs]);
}

/** Keeps the screen on while mounted. Returns whether the browser agreed. */
export function useWakeLock(): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const lock = keepScreenAwake(setActive);
    return () => lock.release();
  }, []);
  return active;
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Counts from 0 to `target` once. Shows the target right away with reduced motion. */
export function useCountUp(target: number, durationMs = 900): number {
  const [progress, setProgress] = useState(() => (prefersReducedMotion() ? 1 : 0));
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const start = performance.now();
    let frame = requestAnimationFrame(function step(time) {
      const share = Math.min(1, Math.max(0, (time - start) / durationMs));
      setProgress(1 - (1 - share) ** 3);
      if (share < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [durationMs]);
  return Math.round(target * progress);
}
