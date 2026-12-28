'use client';

import { useEffect, useState } from 'react';
import { deviceTimeZone, localDateInTimeZone } from '@/lib/localDate';
import { nextLocalMidnightMs, normalizeTimeZone } from './calendar';
import type { AnalyticsClock } from './contracts';

function readClock(): AnalyticsClock {
  const nowMs = Date.now();
  const timeZone = normalizeTimeZone(deviceTimeZone());
  const today = localDateInTimeZone(timeZone, new Date(nowMs));
  return { today, timeZone, nowMs };
}

/**
 * Provides the current local calendar day and IANA timezone for analytics aggregation.
 * Re-evaluates right after local midnight (DST-aware) and when returning to foreground.
 */
export function useAnalyticsClock(): AnalyticsClock {
  const [clock, setClock] = useState<AnalyticsClock>(readClock);

  useEffect(() => {
    const syncClock = () => {
      const next = readClock();
      setClock((prev) =>
        prev.today === next.today && prev.timeZone === next.timeZone
          ? prev
          : next,
      );
    };

    const nextMidnight = nextLocalMidnightMs(Date.now(), clock.timeZone);
    const delayMs = Math.max(1000, Math.min(24 * 3600_000, nextMidnight - Date.now() + 250));
    const timer = window.setTimeout(() => {
      setClock(readClock());
    }, delayMs);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        setClock(readClock());
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', syncClock);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', syncClock);
    };
  }, [clock.today, clock.timeZone]);

  return clock;
}
