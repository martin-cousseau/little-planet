import { create } from 'zustand';
import {
  awardDailyCheckin as awardDailyCheckinRpc,
  awardGoalCreated as awardGoalCreatedRpc,
  getSpaceCoinBalance,
  isNotConfigured,
} from '@/lib/supabase/client';
import type { FeatureScope } from '@/lib/supabase/features';
import { deviceStorage, GUEST, loadCachedState, ownerStorage } from '../gym/offlineQueue';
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

export const GOAL_CREATED_COIN_REWARD = 5;
export const GOAL_CREATED_REASON = 'goal_created';
export const GOAL_CREATED_TOAST_MESSAGE = `+${GOAL_CREATED_COIN_REWARD} Sunlit Coins added to Planet Balance`;

/** Stable idempotency key for the reward earned by adding one goal: `goal_created:<goal_id>`. */
export function goalCreatedSourceRef(goalId: string): string {
  const cleanGoal = goalId.trim();
  if (!cleanGoal) {
    throw new Error('goalId is required for goalCreatedSourceRef');
  }
  return `${GOAL_CREATED_REASON}:${cleanGoal}`;
}

/**
 * Pure in-memory ledger apply function for the new-goal reward.
 * Awards `GOAL_CREATED_COIN_REWARD` (5) once per `(spaceId, goalId)`.
 * Re-applying for the same goal leaves the ledger and balance unchanged.
 */
export function applyGoalCreatedReward(
  ledger: readonly SharedCoinLedgerEntry[],
  {
    spaceId,
    userId,
    goalId,
    amount = GOAL_CREATED_COIN_REWARD,
    createdAt,
  }: {
    spaceId: string;
    userId: string;
    goalId: string;
    amount?: number;
    createdAt?: string;
  },
): ApplyDailyCheckinRewardResult {
  const cleanSpace = spaceId.trim();
  if (!cleanSpace) {
    throw new Error('spaceId is required for applyGoalCreatedReward');
  }
  const sourceRef = goalCreatedSourceRef(goalId);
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
    reason: GOAL_CREATED_REASON,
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
  /** Independent guest-only Gym balance shown additively in genuine unscoped local preview. */
  localGymBalance: number;
  mode: 'local' | 'remote';
  status: 'idle' | 'loading' | 'ready';
  /** True once a real balance is known (always true in local preview; true after first remote read/award). */
  hasBalance: boolean;
  /** True when the most recent remote balance read failed. */
  balanceError: boolean;
  /** Confirmed calendar-day reward claims (`YYYY-MM-DD -> true`) for the active user/space. */
  confirmedClaims: Readonly<Record<string, boolean>>;
  localLedger: readonly SharedCoinLedgerEntry[];
  toast: PlanetRewardToast | null;
}

export interface PlanetRewardsActions {
  setScope: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => void;
  hydrate: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => Promise<void>;
  refresh: () => Promise<void>;
  awardDailyCheckin: (checkinDate: string) => Promise<DailyCheckinRewardResult>;
  awardGoalCreated: (goalId: string) => Promise<DailyCheckinRewardResult>;
  recordConfirmedClaim: (checkinDate: string, claimed: boolean) => void;
  syncLocalGymBalance: () => void;
  dismissToast: () => void;
  reset: () => void;
}

export type PlanetRewardsStore = PlanetRewardsState & PlanetRewardsActions;

/**
 * Returns the displayed balance for the world HUD and rewards popover.
 * In genuine unscoped local preview, combines guest Gym earnings with local check-in earnings.
 * In remote/scoped modes, always returns the canonical shared ledger balance (never double-counted).
 */
export function selectDisplayedPlanetBalance(
  state: Pick<PlanetRewardsState, 'balance' | 'localGymBalance' | 'mode' | 'spaceId' | 'userId'>,
): number {
  if (state.mode === 'local' && state.spaceId === null && state.userId === null) {
    return state.balance + state.localGymBalance;
  }
  return state.balance;
}

/** Reads only the guest-scoped Gym cache; never exposes a previously signed-in player's balance. */
export function readGuestGymCoinBalance(): number {
  const cached = loadCachedState(ownerStorage(deviceStorage(), GUEST));
  const value = cached?.coinBalance;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

type RemoteAwardListener = (spaceId: string) => void;
const remoteAwardListeners = new Set<RemoteAwardListener>();

/** Registers a listener notified after a confirmed remote daily check-in award. */
export function onRemoteRewardAwarded(listener: RemoteAwardListener): () => void {
  remoteAwardListeners.add(listener);
  return () => {
    remoteAwardListeners.delete(listener);
  };
}

function notifyRemoteAwardListeners(spaceId: string): void {
  for (const listener of remoteAwardListeners) {
    try {
      listener(spaceId);
    } catch {
      // Synchronization hints must never disrupt the award flow.
    }
  }
}

const NO_SCOPE: Pick<FeatureScope, 'spaceId' | 'userId'> = { spaceId: null, userId: null };

function initialState(): PlanetRewardsState {
  return {
    spaceId: null,
    userId: null,
    balance: 0,
    localGymBalance: 0,
    mode: 'local',
    status: 'idle',
    hasBalance: true,
    balanceError: false,
    confirmedClaims: {},
    localLedger: [],
    toast: null,
  };
}

export const usePlanetRewardsStore = create<PlanetRewardsStore>()((set, get) => {
  let scope = NO_SCOPE;
  let session = 0;
  let revision = 0;
  let pendingAwards = 0;
  let toastSeq = 0;

  function applyLocalAward(
    spaceId: string,
    userId: string,
    checkinDate: string,
  ): DailyCheckinRewardResult {
    const day = normalizeCheckinDate(checkinDate);
    const applied = applyDailyCheckinReward(get().localLedger, {
      spaceId,
      userId,
      date: day,
      createdAt: new Date().toISOString(),
    });
    set({
      localLedger: applied.ledger,
      balance: applied.balance,
      mode: 'local',
      status: 'ready',
      hasBalance: true,
      balanceError: false,
      confirmedClaims: { ...get().confirmedClaims, [day]: true },
      toast: applied.awarded
        ? {
            id: ++toastSeq,
            message: DAILY_CHECKIN_TOAST_MESSAGE,
            amount: DAILY_CHECKIN_COIN_REWARD,
            balance: applied.balance,
            date: day,
          }
        : null,
    });
    return { awarded: applied.awarded, balance: applied.balance };
  }


  function applyLocalGoalAward(
    spaceId: string,
    userId: string,
    goalId: string,
  ): DailyCheckinRewardResult {
    const applied = applyGoalCreatedReward(get().localLedger, {
      spaceId,
      userId,
      goalId,
      createdAt: new Date().toISOString(),
    });
    set({
      localLedger: applied.ledger,
      balance: applied.balance,
      mode: 'local',
      status: 'ready',
      hasBalance: true,
      balanceError: false,
      toast: applied.awarded
        ? {
            id: ++toastSeq,
            message: GOAL_CREATED_TOAST_MESSAGE,
            amount: GOAL_CREATED_COIN_REWARD,
            balance: applied.balance,
            date: goalId,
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
      revision++;
      pendingAwards = 0;
      scope = { spaceId: next.spaceId, userId: next.userId };
      const isRemote = Boolean(next.spaceId && next.userId);
      const effectiveSpace = next.spaceId ?? LOCAL_OWNER;
      set({
        spaceId: next.spaceId,
        userId: next.userId,
        balance: isRemote ? 0 : getSpaceBalance(get().localLedger, effectiveSpace),
        localGymBalance: !next.spaceId && !next.userId ? readGuestGymCoinBalance() : 0,
        mode: isRemote ? 'remote' : 'local',
        status: 'idle',
        hasBalance: !isRemote,
        balanceError: false,
        confirmedClaims: {},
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
          localGymBalance: !target.spaceId && !target.userId ? readGuestGymCoinBalance() : 0,
          mode: 'local',
          status: 'ready',
          hasBalance: true,
          balanceError: false,
        });
        return;
      }

      const mine = session;
      const before = revision;
      if (pendingAwards > 0) return;
      if (!get().hasBalance && get().status === 'idle') set({ status: 'loading' });
      try {
        const balance = await getSpaceCoinBalance(target.spaceId);
        if (mine !== session || before !== revision || pendingAwards > 0) return;
        set({
          balance,
          localGymBalance: 0,
          mode: 'remote',
          status: 'ready',
          hasBalance: true,
          balanceError: false,
        });
      } catch (error) {
        if (mine !== session) return;
        if (isNotConfigured(error)) {
          if (before !== revision || pendingAwards > 0) return;
          set({
            balance: getSpaceBalance(get().localLedger, target.spaceId),
            localGymBalance: 0,
            mode: 'local',
            status: 'ready',
            hasBalance: true,
            balanceError: false,
          });
          return;
        }
        if (before !== revision || pendingAwards > 0) return;
        set({ status: 'ready', balanceError: true });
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

      pendingAwards++;
      try {
        const result = await awardDailyCheckinRpc(target.spaceId, day);
        if (mine !== session) return { awarded: false, balance: get().balance };
        revision++;
        set({
          balance: result.balance,
          localGymBalance: 0,
          mode: 'remote',
          status: 'ready',
          hasBalance: true,
          balanceError: false,
          confirmedClaims: result.awarded
            ? { ...get().confirmedClaims, [day]: true }
            : get().confirmedClaims,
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
        if (result.awarded) {
          notifyRemoteAwardListeners(target.spaceId);
        }
        return result;
      } catch (error) {
        if (mine !== session) return { awarded: false, balance: get().balance };
        if (isNotConfigured(error)) {
          return applyLocalAward(target.spaceId, target.userId, day);
        }
        // Keep the saved check-in intact even if the reward RPC is unreachable or not migrated yet.
        return { awarded: false, balance: get().balance };
      } finally {
        if (mine === session && pendingAwards > 0) {
          pendingAwards--;
        }
      }
    },


    async awardGoalCreated(goalId) {
      const cleanGoal = goalId.trim();
      const target = scope;
      const mine = session;
      revision++;

      if (!cleanGoal) return { awarded: false, balance: get().balance };

      if (!target.spaceId || !target.userId) {
        return applyLocalGoalAward(target.spaceId ?? LOCAL_OWNER, target.userId ?? LOCAL_OWNER, cleanGoal);
      }

      pendingAwards++;
      try {
        const result = await awardGoalCreatedRpc(target.spaceId, cleanGoal);
        if (mine !== session) return { awarded: false, balance: get().balance };
        revision++;
        set({
          balance: result.balance,
          localGymBalance: 0,
          mode: 'remote',
          status: 'ready',
          hasBalance: true,
          balanceError: false,
          toast: result.awarded
            ? {
                id: ++toastSeq,
                message: GOAL_CREATED_TOAST_MESSAGE,
                amount: GOAL_CREATED_COIN_REWARD,
                balance: result.balance,
                date: cleanGoal,
              }
            : null,
        });
        if (result.awarded) {
          notifyRemoteAwardListeners(target.spaceId);
        }
        return result;
      } catch (error) {
        if (mine !== session) return { awarded: false, balance: get().balance };
        if (isNotConfigured(error)) {
          return applyLocalGoalAward(target.spaceId, target.userId, cleanGoal);
        }
        // Keep the saved goal intact even if the reward RPC is unreachable or not migrated yet.
        return { awarded: false, balance: get().balance };
      } finally {
        if (mine === session && pendingAwards > 0) {
          pendingAwards--;
        }
      }
    },

    recordConfirmedClaim(checkinDate, claimed) {

      const day = normalizeCheckinDate(checkinDate);
      if (get().confirmedClaims[day] === claimed) return;
      set((state) => ({
        confirmedClaims: { ...state.confirmedClaims, [day]: claimed },
      }));
    },

    syncLocalGymBalance() {
      const state = get();
      if (state.mode !== 'local' || state.spaceId !== null || state.userId !== null) return;
      const next = readGuestGymCoinBalance();
      if (next !== state.localGymBalance) {
        set({ localGymBalance: next });
      }
    },

    dismissToast: () => set({ toast: null }),

    reset() {
      session++;
      revision++;
      pendingAwards = 0;
      scope = NO_SCOPE;
      set(initialState());
    },
  };
});
