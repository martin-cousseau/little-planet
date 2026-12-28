'use client';

import { useEffect, useState } from 'react';

export const RELATIVE_TIME_TICK_MS = 60_000;

/**
 * Returns a reactive wall-clock timestamp (`Date.now()`) that ticks every
 * `intervalMs` (default 60s) and refreshes immediately when the tab becomes
 * visible while `enabled` is true.
 */
export function useNowTick(enabled: boolean, intervalMs = RELATIVE_TIME_TICK_MS): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;

    const refresh = () => setNow(Date.now());
    const syncTimer = setTimeout(refresh, 0);
    const interval = setInterval(refresh, intervalMs);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      clearTimeout(syncTimer);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, intervalMs]);

  return now;
}
