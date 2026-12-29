'use client';

import { useEffect, useRef, useState } from 'react';

export const DEFAULT_BALANCE_ANIMATION_MS = 420;

export interface AnimatedBalanceOptions {
  value: number;
  scopeKey: string;
  ready: boolean;
  durationMs?: number;
}

export interface AnimatedBalanceResult {
  displayedValue: number;
  increasing: boolean;
}

/** SSR- and test-safe check for `prefers-reduced-motion: reduce`. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Smoothly counts up the displayed HUD coin balance when coins are earned.
 * - Initial hydration shows the confirmed balance immediately (no zero-to-balance sweep).
 * - Scope changes reset immediately without animating across accounts/spaces.
 * - Decreases snap immediately to the authoritative balance.
 * - Rapid increases interrupt smoothly from the currently displayed value.
 * - Respects `prefers-reduced-motion: reduce` and cancels frames on unmount.
 */
export function useAnimatedBalance({
  value,
  scopeKey,
  ready,
  durationMs = DEFAULT_BALANCE_ANIMATION_MS,
}: AnimatedBalanceOptions): AnimatedBalanceResult {
  const [displayedValue, setDisplayedValue] = useState(value);
  const [increasing, setIncreasing] = useState(false);

  const displayedRef = useRef(value);
  const targetRef = useRef(value);
  const initializedRef = useRef(ready);
  const scopeRef = useRef(scopeKey);
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    const cancelFrame = () => {
      if (frameRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frameRef.current);
      }
      frameRef.current = null;
    };

    // Scope switch resets immediately.
    if (scopeRef.current !== scopeKey) {
      cancelFrame();
      scopeRef.current = scopeKey;
      initializedRef.current = ready;
      displayedRef.current = value;
      targetRef.current = value;
      setDisplayedValue(value);
      setIncreasing(false);
      return;
    }

    // Wait until the first real balance is ready, then snap to it with no count-up from zero.
    if (!ready) {
      cancelFrame();
      initializedRef.current = false;
      displayedRef.current = value;
      targetRef.current = value;
      setDisplayedValue(value);
      setIncreasing(false);
      return;
    }

    if (!initializedRef.current) {
      cancelFrame();
      initializedRef.current = true;
      displayedRef.current = value;
      targetRef.current = value;
      setDisplayedValue(value);
      setIncreasing(false);
      return;
    }

    const from = displayedRef.current;
    const previousTarget = targetRef.current;
    targetRef.current = value;

    if (from === value) {
      cancelFrame();
      setIncreasing(false);
      return;
    }

    // Any decrease (relative to the prior confirmed target OR the currently displayed frame),
    // zero duration, reduced motion, or environments without rAF snaps immediately.
    if (
      value < previousTarget ||
      value < from ||
      durationMs <= 0 ||
      prefersReducedMotion() ||
      typeof requestAnimationFrame !== 'function'
    ) {
      cancelFrame();
      displayedRef.current = value;
      setDisplayedValue(value);
      setIncreasing(false);
      return;
    }

    cancelFrame();
    setIncreasing(true);

    let startTime: number | null = null;
    const step = (now: number) => {
      if (startTime === null) startTime = now;
      const elapsed = Math.max(0, now - startTime);
      const progress = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = progress >= 1 ? value : Math.round(from + (value - from) * eased);

      displayedRef.current = next;
      setDisplayedValue(next);

      if (progress < 1) {
        frameRef.current = requestAnimationFrame(step);
      } else {
        frameRef.current = null;
        setIncreasing(false);
      }
    };

    frameRef.current = requestAnimationFrame(step);
    return cancelFrame;
  }, [value, scopeKey, ready, durationMs]);

  return { displayedValue, increasing };
}
