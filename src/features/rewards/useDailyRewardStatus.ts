'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getDailyCheckinRewardStatus, isNotConfigured } from '@/lib/supabase/client';
import { useLifeStore } from '../life/lifeStore';
import { today } from '../life/panelKit';
import { LOCAL_OWNER } from '../shared/sync';
import { checkinSourceRef, usePlanetRewardsStore } from './checkinRewards';

export type DailyRewardStatus =
  | 'loading'
  | 'available'
  | 'claimed'
  | 'unconfirmed'
  | 'unavailable';

export interface DailyRewardState {
  date: string;
  status: DailyRewardStatus;
  checkedIn: boolean;
  refresh: () => Promise<void>;
}

/** Milliseconds until the next local calendar midnight (+1s buffer). */
function msUntilNextLocalMidnight(): number {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
  return Math.max(1_000, next.getTime() - now.getTime());
}

/**
 * Determines the current member's personal daily check-in reward status within the shared space.
 * Never uses the partner's check-ins or exposes private partner data.
 * In local preview, verifies directly against the local ledger.
 * In signed-in worlds, uses the restricted read-only daily claim lookup so deleted check-ins
 * and failed award RPCs are represented accurately.
 */
export function useDailyRewardStatus(enabled = true): DailyRewardState {
  const [date, setDate] = useState(() => today());
  const mode = usePlanetRewardsStore((state) => state.mode);
  const spaceId = usePlanetRewardsStore((state) => state.spaceId);
  const userId = usePlanetRewardsStore((state) => state.userId);
  const localLedger = usePlanetRewardsStore((state) => state.localLedger);
  const confirmedForDay = usePlanetRewardsStore((state) => state.confirmedClaims[date]);

  const checkins = useLifeStore((state) => state.checkins);
  const ownerId = useLifeStore((state) => state.ownerId);

  const checkedIn = checkins.some(
    (row) => row.user_id === ownerId && row.checkin_date === date,
  );

  const scopeKey = `${mode}:${spaceId ?? ''}:${userId ?? ''}:${date}`;

  const [lookup, setLookup] = useState<{
    scopeKey: string;
    state: 'idle' | 'loading' | 'claimed' | 'unclaimed' | 'unavailable';
  }>({ scopeKey, state: 'idle' });

  const seqRef = useRef(0);

  // Sync the local calendar day when enabled, on foreground restoration, and across local midnight.
  useEffect(() => {
    if (!enabled) return;
    const syncDate = () => {
      const current = today();
      setDate((prev) => (prev === current ? prev : current));
    };
    syncDate();

    const onVisible = () => {
      if (document.visibilityState === 'visible') syncDate();
    };
    document.addEventListener('visibilitychange', onVisible);

    const midnightTimer = window.setTimeout(syncDate, msUntilNextLocalMidnight());
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearTimeout(midnightTimer);
    };
  }, [enabled, date]);

  const refresh = useCallback(async () => {
    const currentDay = today();
    if (currentDay !== date) {
      setDate(currentDay);
      return;
    }

    if (mode !== 'remote' || !spaceId || !userId) {
      return;
    }

    const mine = ++seqRef.current;
    const currentKey = `${mode}:${spaceId}:${userId}:${currentDay}`;
    setLookup({ scopeKey: currentKey, state: 'loading' });

    try {
      const { claimed } = await getDailyCheckinRewardStatus(spaceId, currentDay);
      if (mine !== seqRef.current) return;
      if (claimed) {
        usePlanetRewardsStore.getState().recordConfirmedClaim(currentDay, true);
      }
      setLookup({ scopeKey: currentKey, state: claimed ? 'claimed' : 'unclaimed' });
    } catch (error) {
      if (mine !== seqRef.current) return;
      if (isNotConfigured(error)) {
        const ref = checkinSourceRef(userId, currentDay);
        const claimed = usePlanetRewardsStore
          .getState()
          .localLedger.some((entry) => entry.spaceId === spaceId && entry.sourceRef === ref);
        setLookup({ scopeKey: currentKey, state: claimed ? 'claimed' : 'unclaimed' });
        return;
      }
      setLookup({ scopeKey: currentKey, state: 'unavailable' });
    }
  }, [date, mode, spaceId, userId]);

  useEffect(() => {
    if (!enabled) return;
    if (mode !== 'remote' || !spaceId || !userId) return;
    if (confirmedForDay === true) return;
    void refresh();
  }, [enabled, mode, spaceId, userId, date, confirmedForDay, refresh]);

  // Local mode: authoritative check against the local ledger.
  if (mode === 'local' || !spaceId || !userId) {
    const effectiveSpace = spaceId ?? LOCAL_OWNER;
    const effectiveUser = userId ?? ownerId ?? LOCAL_OWNER;
    const sourceRef = checkinSourceRef(effectiveUser, date);
    const localClaimed = localLedger.some(
      (entry) => entry.spaceId === effectiveSpace && entry.sourceRef === sourceRef,
    );
    const status: DailyRewardStatus = localClaimed
      ? 'claimed'
      : checkedIn
        ? 'unconfirmed'
        : 'available';
    return { date, status, checkedIn, refresh };
  }

  // Remote mode: immediate recognition of newly confirmed claim in store.
  if (confirmedForDay === true) {
    return { date, status: 'claimed', checkedIn, refresh };
  }

  const activeLookup = lookup.scopeKey === scopeKey ? lookup.state : 'loading';
  let status: DailyRewardStatus;
  if (activeLookup === 'claimed') {
    status = 'claimed';
  } else if (activeLookup === 'unclaimed') {
    status = checkedIn ? 'unconfirmed' : 'available';
  } else if (activeLookup === 'unavailable') {
    status = 'unavailable';
  } else {
    status = 'loading';
  }

  return { date, status, checkedIn, refresh };
}
