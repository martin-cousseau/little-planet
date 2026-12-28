import { create } from 'zustand';
import {
  awardDailyCheckin as awardDailyCheckinRpc,
  getSpaceCoinBalance,
  isNotConfigured,
} from '@/lib/supabase/client';
import type { FeatureScope } from '@/lib/supabase/features';
import { LOCAL_OWNER } from '../shared/sync';

export const DAILY_CHECKIN_COIN_REWARD = 25;
export const DAILY_CHECKIN_REASON = 'daily_checkin';
export const DAILY_CHECKIN_TOAST_MESSAGE = `+${DAILY_CHECKIN_COIN_REWARD} Sunlit Coins added to Planet Balance`;

export interface SharedCoinLedgerEntry {
  spaceId: string;
  userId: string;
  delta: number;
  reason: string;
  sourceRef: string | null;
  createdAt?: string;
}

export interface DailyCheckinRewardResult {
  awarded: boolean;
  balance: number;
}

export interface ApplyDailyCheckinRewardParams {
  spaceId: string;
  userId: string;
  date: string;
  amount?: number;
  createdAt?: string;
}

export interface ApplyDailyCheckinRewardResult extends DailyCheckinRewardResult {
  ledger: readonly SharedCoinLedgerEntry[];
  sourceRef: string;
}

const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;

/** Normalizes a YYYY-MM-DD or ISO timestamp string to its calendar date. */
export function normalizeCheckinDate(date: string): string {
  const match = DATE_PREFIX.exec(date.trim());
  if (!match) {
    throw new Error(`Invalid check-in date: expected YYYY-MM-DD, received "${date}"`);
  }
  return match[1]!;
}

/**
 * Stable idempotency key for a user's daily check-in reward on a calendar day:
 * `daily_checkin:<user_id>:<YYYY-MM-DD>`.
 */
export function checkinSourceRef(userId: string, date: string): string {
  const cleanUser = userId.trim();
  if (!cleanUser) {
    throw new Error('userId is required for checkinSourceRef');
  }
  return `${DAILY_CHECKIN_REASON}:${cleanUser}:${normalizeCheckinDate(date)}`;
}

/** Sums the shared Sunlit Coin balance for a single `spaceId`. */
export function getSpaceBalance(
  ledger: readonly SharedCoinLedgerEntry[],
  spaceId: string,
): number {
  let total = 0;
  for (const entry of ledger) {
    if (entry.spaceId === spaceId) total += entry.delta;
  }
  return total;
}

/**
 * Pure in-memory ledger apply function for the daily check-in reward.
 * Awards `DAILY_CHECKIN_COIN_REWARD` (25) to the shared `spaceId` balance once
 * per `(spaceId, userId, date)`. Re-applying for the same user, space, and
 * calendar day leaves the ledger and balance unchanged and returns `awarded: false`.
 */
export function applyDailyCheckinReward(
  ledger: readonly SharedCoinLedgerEntry[],
  {
    spaceId,
    userId,
    date,
    amount = DAILY_CHECKIN_COIN_REWARD,
    createdAt,
  }: ApplyDailyCheckinRewardParams,
): ApplyDailyCheckinRewardResult {
  const cleanSpace = spaceId.trim();
  if (!cleanSpace) {
    throw new Error('spaceId is required for applyDailyCheckinReward');
  }
  const sourceRef = checkinSourceRef(userId, date);
  const exists = ledger.some(
    (entry) => entry.spaceId === cleanSpace && entry.sourceRef === sourceRef,
  );
  if (exists) {
    return {
      awarded: false,
      balance: getSpaceBalance(ledger, cleanSpace),
      ledger,
      sourceRef,
    };
  }
  const nextEntry: SharedCoinLedgerEntry = {
    spaceId: cleanSpace,
    userId: userId.trim(),
    delta: amount,
    reason: DAILY_CHECKIN_REASON,
    sourceRef,
    ...(createdAt ? { createdAt } : {}),
  };
  const nextLedger: readonly SharedCoinLedgerEntry[] = [...ledger, nextEntry];
  return {
    awarded: true,
    balance: getSpaceBalance(nextLedger, cleanSpace),
    ledger: nextLedger,
    sourceRef,
  };
}

// --- Client wiring (local fallback + Supabase RPC) --------------------------

export interface PlanetRewardToast {
  id: number;
  message: string;
  amount: number;
  balance: number;
  date: string;
}

export interface PlanetRewardsState {
  spaceId: string | null;
  userId: string | null;
  balance: number;
  mode: 'local' | 'remote';
  status: 'idle' | 'loading' | 'ready';
  localLedger: readonly SharedCoinLedgerEntry[];
  toast: PlanetRewardToast | null;
}

export interface PlanetRewardsActions {
  setScope: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => void;
  hydrate: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => Promise<void>;
  refresh: () => Promise<void>;
  awardDailyCheckin: (checkinDate: string) => Promise<DailyCheckinRewardResult>;
  dismissToast: () => void;
  reset: () => void;
}

export type PlanetRewardsStore = PlanetRewardsState & PlanetRewardsActions;

const NO_SCOPE: Pick<FeatureScope, 'spaceId' | 'userId'> = { spaceId: null, userId: null };

function initialState(): PlanetRewardsState {
  return {
    spaceId: null,
    userId: null,
    balance: 0,
    mode: 'local',
    status: 'idle',
    localLedger: [],
    toast: null,
  };
}

export const usePlanetRewardsStore = create<PlanetRewardsStore>()((set, get) => {
  let scope = NO_SCOPE;
  let session = 0;
  let revision = 0;
  let toastSeq = 0;

  function applyLocalAward(
    spaceId: string,
    userId: string,
    checkinDate: string,
  ): DailyCheckinRewardResult {
    const applied = applyDailyCheckinReward(get().localLedger, {
      spaceId,
      userId,
      date: checkinDate,
      createdAt: new Date().toISOString(),
    });
    set({
      localLedger: applied.ledger,
      balance: applied.balance,
      mode: 'local',
      status: 'ready',
      toast: applied.awarded
        ? {
            id: ++toastSeq,
            message: DAILY_CHECKIN_TOAST_MESSAGE,
            amount: DAILY_CHECKIN_COIN_REWARD,
            balance: applied.balance,
            date: normalizeCheckinDate(checkinDate),
          }
        : null,
    });
    return { awarded: applied.awarded, balance: applied.balance };
  }

  return {
    ...initialState(),

    setScope(next) {
      if (next.spaceId === scope.spaceId && next.userId === scope.userId) return;
      session++;
      scope = { spaceId: next.spaceId, userId: next.userId };
      const effectiveSpace = next.spaceId ?? LOCAL_OWNER;
      set({
        spaceId: next.spaceId,
        userId: next.userId,
        balance: getSpaceBalance(get().localLedger, effectiveSpace),
        mode: next.spaceId && next.userId ? 'remote' : 'local',
        status: 'idle',
        toast: null,
      });
    },

    async hydrate(next) {
      get().setScope(next);
      await get().refresh();
    },

    async refresh() {
      const target = scope;
      const effectiveSpace = target.spaceId ?? LOCAL_OWNER;
      if (!target.spaceId || !target.userId) {
        set({
          balance: getSpaceBalance(get().localLedger, effectiveSpace),
          mode: 'local',
          status: 'ready',
        });
        return;
      }

      const mine = session;
      const before = revision;
      if (get().status === 'idle') set({ status: 'loading' });
      try {
        const balance = await getSpaceCoinBalance(target.spaceId);
        if (mine !== session || before !== revision) return;
        set({ balance, mode: 'remote', status: 'ready' });
      } catch (error) {
        if (mine !== session) return;
        if (isNotConfigured(error)) {
          if (before !== revision) return;
          set({
            balance: getSpaceBalance(get().localLedger, target.spaceId),
            mode: 'local',
            status: 'ready',
          });
          return;
        }
        set({ status: 'ready' });
      }
    },

    async awardDailyCheckin(checkinDate) {
      const day = normalizeCheckinDate(checkinDate);
      const target = scope;
      const mine = session;
      revision++;

      if (!target.spaceId || !target.userId) {
        return applyLocalAward(target.spaceId ?? LOCAL_OWNER, target.userId ?? LOCAL_OWNER, day);
      }

      try {
        const result = await awardDailyCheckinRpc(target.spaceId, day);
        if (mine !== session) return { awarded: false, balance: get().balance };
        set({
          balance: result.balance,
          mode: 'remote',
          status: 'ready',
          toast: result.awarded
            ? {
                id: ++toastSeq,
                message: DAILY_CHECKIN_TOAST_MESSAGE,
                amount: DAILY_CHECKIN_COIN_REWARD,
                balance: result.balance,
                date: day,
              }
            : null,
        });
        return result;
      } catch (error) {
        if (mine !== session) return { awarded: false, balance: get().balance };
        if (isNotConfigured(error)) {
          return applyLocalAward(target.spaceId, target.userId, day);
        }
        // Keep the saved check-in intact even if the reward RPC is unreachable or not migrated yet.
        return { awarded: false, balance: get().balance };
      }
    },

    dismissToast: () => set({ toast: null }),

    reset() {
      session++;
      revision++;
      scope = NO_SCOPE;
      set(initialState());
    },
  };
});
