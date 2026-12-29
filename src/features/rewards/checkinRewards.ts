import { create } from 'zustand';
import {
  awardDailyCheckin as awardDailyCheckinRpc,
  awardGoalCreated as awardGoalCreatedRpc,
  awardPinCreated as awardPinCreatedRpc,
  getSpaceCoinBalance,
  isNotConfigured,
} from '@/lib/supabase/client';
import type { FeatureScope } from '@/lib/supabase/features';
import { deviceStorage, GUEST, loadCachedState, ownerStorage } from '../gym/offlineQueue';
import { LOCAL_OWNER } from '../shared/sync';
import { buildTaskToggleRewardToast } from './rewardReasons';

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

export const MAP_PIN_CREATED_COIN_REWARD = 1;
export const MAP_PIN_CREATED_REASON = 'map_pin_created';
export const MAP_PIN_CREATED_TOAST_MESSAGE = `+${MAP_PIN_CREATED_COIN_REWARD} Sunlit Coin — Note pinned`;

export const TASK_COMPLETED_COIN_REWARD = 3;
export const TASK_COMPLETED_REASON = 'task_completed';
export const TASK_COMPLETED_DAILY_CAP = 10;

export const DAILY_TASKS_CLEAR_COIN_REWARD = 10;
export const DAILY_TASKS_CLEAR_REASON = 'daily_tasks_clear';

export const GOAL_COMPLETED_COIN_REWARD = 20;
export const GOAL_COMPLETED_REASON = 'goal_completed';
export const GOAL_COMPLETED_DAILY_CAP = 3;

/** Stable idempotency key for a task completion reward: `task_completed:<task_id>`. */
export function taskCompletedSourceRef(taskId: string): string {
  const cleanTask = taskId.trim();
  if (!cleanTask) {
    throw new Error('taskId is required for taskCompletedSourceRef');
  }
  return `${TASK_COMPLETED_REASON}:${cleanTask}`;
}

/** Stable idempotency key for a goal completion reward: `goal_completed:<goal_id>`. */
export function goalCompletedSourceRef(goalId: string): string {
  const cleanGoal = goalId.trim();
  if (!cleanGoal) {
    throw new Error('goalId is required for goalCompletedSourceRef');
  }
  return `${GOAL_COMPLETED_REASON}:${cleanGoal}`;
}

/** Stable idempotency key for a daily all-clear bonus: `daily_tasks_clear:<user_id>:<YYYY-MM-DD>`. */
export function dailyTasksClearSourceRef(userId: string, localDate: string): string {
  const cleanUser = userId.trim();
  if (!cleanUser) {
    throw new Error('userId is required for dailyTasksClearSourceRef');
  }
  return `${DAILY_TASKS_CLEAR_REASON}:${cleanUser}:${normalizeCheckinDate(localDate)}`;
}

function utcDayKey(isoTimestamp?: string): string {
  const parsed = isoTimestamp ? new Date(isoTimestamp) : new Date();
  const safe = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return safe.toISOString().slice(0, 10);
}

/**
 * Pure in-memory ledger apply function for `task_completed` (+3 coins).
 * Enforces once-per-task idempotency and max 10 rewarded task completions per user per UTC day.
 */
export function applyTaskCompletedReward(
  ledger: readonly SharedCoinLedgerEntry[],
  {
    spaceId,
    userId,
    taskId,
    amount = TASK_COMPLETED_COIN_REWARD,
    dailyCap = TASK_COMPLETED_DAILY_CAP,
    createdAt = new Date().toISOString(),
  }: {
    spaceId: string;
    userId: string;
    taskId: string;
    amount?: number;
    dailyCap?: number;
    createdAt?: string;
  },
): {
  awarded: boolean;
  delta: number;
  capReached: boolean;
  balance: number;
  ledger: readonly SharedCoinLedgerEntry[];
  sourceRef: string;
  reason: 'awarded' | 'already_claimed' | 'daily_cap_reached';
} {
  const cleanSpace = spaceId.trim();
  const cleanUser = userId.trim();
  if (!cleanSpace) throw new Error('spaceId is required for applyTaskCompletedReward');

  const sourceRef = taskCompletedSourceRef(taskId);
  const currentBalance = getSpaceBalance(ledger, cleanSpace);

  const day = utcDayKey(createdAt);
  let dailyCount = 0;
  for (const entry of ledger) {
    if (
      entry.spaceId === cleanSpace &&
      entry.userId === cleanUser &&
      entry.reason === TASK_COMPLETED_REASON &&
      utcDayKey(entry.createdAt) === day
    ) {
      dailyCount += 1;
    }
  }
  if (dailyCount >= dailyCap) {
    return {
      awarded: false,
      delta: 0,
      capReached: true,
      balance: currentBalance,
      ledger,
      sourceRef,
      reason: 'daily_cap_reached',
    };
  }

  const exists = ledger.some(
    (entry) => entry.spaceId === cleanSpace && entry.sourceRef === sourceRef,
  );
  if (exists) {
    return {
      awarded: false,
      delta: 0,
      capReached: false,
      balance: currentBalance,
      ledger,
      sourceRef,
      reason: 'already_claimed',
    };
  }

  const nextLedger: readonly SharedCoinLedgerEntry[] = [
    ...ledger,
    {
      spaceId: cleanSpace,
      userId: cleanUser,
      delta: amount,
      reason: TASK_COMPLETED_REASON,
      sourceRef,
      createdAt,
    },
  ];
  return {
    awarded: true,
    delta: amount,
    capReached: false,
    balance: getSpaceBalance(nextLedger, cleanSpace),
    ledger: nextLedger,
    sourceRef,
    reason: 'awarded',
  };
}

/**
 * Pure in-memory ledger apply function for `goal_completed` (+20 coins).
 * Enforces work-proof eligibility, once-per-goal idempotency, and max 3/space/UTC day.
 */
export function applyGoalCompletedReward(
  ledger: readonly SharedCoinLedgerEntry[],
  {
    spaceId,
    userId,
    goalId,
    eligible,
    amount = GOAL_COMPLETED_COIN_REWARD,
    dailyCap = GOAL_COMPLETED_DAILY_CAP,
    createdAt = new Date().toISOString(),
  }: {
    spaceId: string;
    userId: string;
    goalId: string;
    eligible: boolean;
    amount?: number;
    dailyCap?: number;
    createdAt?: string;
  },
): {
  awarded: boolean;
  delta: number;
  eligible: boolean;
  balance: number;
  ledger: readonly SharedCoinLedgerEntry[];
  sourceRef: string;
  reason: 'awarded' | 'ineligible' | 'already_claimed';
} {
  const cleanSpace = spaceId.trim();
  const cleanUser = userId.trim();
  if (!cleanSpace) throw new Error('spaceId is required for applyGoalCompletedReward');

  const sourceRef = goalCompletedSourceRef(goalId);
  const currentBalance = getSpaceBalance(ledger, cleanSpace);

  const day = utcDayKey(createdAt);
  let dailyGoalAwards = 0;
  for (const entry of ledger) {
    if (
      entry.spaceId === cleanSpace &&
      entry.reason === GOAL_COMPLETED_REASON &&
      utcDayKey(entry.createdAt) === day
    ) {
      dailyGoalAwards += 1;
    }
  }

  const effectiveEligible = eligible && dailyGoalAwards < dailyCap;
  if (!effectiveEligible) {
    return {
      awarded: false,
      delta: 0,
      eligible: false,
      balance: currentBalance,
      ledger,
      sourceRef,
      reason: 'ineligible',
    };
  }

  const exists = ledger.some(
    (entry) => entry.spaceId === cleanSpace && entry.sourceRef === sourceRef,
  );
  if (exists) {
    return {
      awarded: false,
      delta: 0,
      eligible: true,
      balance: currentBalance,
      ledger,
      sourceRef,
      reason: 'already_claimed',
    };
  }

  const nextLedger: readonly SharedCoinLedgerEntry[] = [
    ...ledger,
    {
      spaceId: cleanSpace,
      userId: cleanUser,
      delta: amount,
      reason: GOAL_COMPLETED_REASON,
      sourceRef,
      createdAt,
    },
  ];
  return {
    awarded: true,
    delta: amount,
    eligible: true,
    balance: getSpaceBalance(nextLedger, cleanSpace),
    ledger: nextLedger,
    sourceRef,
    reason: 'awarded',
  };
}

/**
 * Pure in-memory ledger apply function for `daily_tasks_clear` (+10 coins).
 * Enforces once-per-user-per-date idempotency and criteria check.
 */
export function applyDailyTasksClearReward(
  ledger: readonly SharedCoinLedgerEntry[],
  {
    spaceId,
    userId,
    localDate,
    criteriaMet,
    amount = DAILY_TASKS_CLEAR_COIN_REWARD,
    createdAt = new Date().toISOString(),
  }: {
    spaceId: string;
    userId: string;
    localDate: string;
    criteriaMet: boolean;
    amount?: number;
    createdAt?: string;
  },
): {
  awarded: boolean;
  delta: number;
  balance: number;
  ledger: readonly SharedCoinLedgerEntry[];
  sourceRef: string;
  reason: 'awarded' | 'criteria_not_met' | 'already_claimed';
} {
  const cleanSpace = spaceId.trim();
  const cleanUser = userId.trim();
  if (!cleanSpace) throw new Error('spaceId is required for applyDailyTasksClearReward');

  const sourceRef = dailyTasksClearSourceRef(cleanUser, localDate);
  const currentBalance = getSpaceBalance(ledger, cleanSpace);

  if (!criteriaMet) {
    return {
      awarded: false,
      delta: 0,
      balance: currentBalance,
      ledger,
      sourceRef,
      reason: 'criteria_not_met',
    };
  }

  const exists = ledger.some(
    (entry) => entry.spaceId === cleanSpace && entry.sourceRef === sourceRef,
  );
  if (exists) {
    return {
      awarded: false,
      delta: 0,
      balance: currentBalance,
      ledger,
      sourceRef,
      reason: 'already_claimed',
    };
  }

  const nextLedger: readonly SharedCoinLedgerEntry[] = [
    ...ledger,
    {
      spaceId: cleanSpace,
      userId: cleanUser,
      delta: amount,
      reason: DAILY_TASKS_CLEAR_REASON,
      sourceRef,
      createdAt,
    },
  ];
  return {
    awarded: true,
    delta: amount,
    balance: getSpaceBalance(nextLedger, cleanSpace),
    ledger: nextLedger,
    sourceRef,
    reason: 'awarded',
  };
}

/** Stable idempotency key for the reward earned by adding one goal: `goal_created:<goal_id>`. */
export function goalCreatedSourceRef(goalId: string): string {
  const cleanGoal = goalId.trim();
  if (!cleanGoal) {
    throw new Error('goalId is required for goalCreatedSourceRef');
  }
  return `${GOAL_CREATED_REASON}:${cleanGoal}`;
}

/** Stable idempotency key for the reward earned by pinning one 24h map note: `map_pin_created:<pin_id>`. */
export function mapPinCreatedSourceRef(pinId: string): string {
  const cleanPin = pinId.trim();
  if (!cleanPin) {
    throw new Error('pinId is required for mapPinCreatedSourceRef');
  }
  return `${MAP_PIN_CREATED_REASON}:${cleanPin}`;
}

/**
 * Pure in-memory ledger apply function for the new map pin reward.
 * Awards `MAP_PIN_CREATED_COIN_REWARD` (1) once per `(spaceId, pinId)`.
 * Re-applying for the same pin leaves the ledger and balance unchanged.
 */
export function applyMapPinCreatedReward(
  ledger: readonly SharedCoinLedgerEntry[],
  {
    spaceId,
    userId,
    pinId,
    amount = MAP_PIN_CREATED_COIN_REWARD,
    createdAt,
  }: {
    spaceId: string;
    userId: string;
    pinId: string;
    amount?: number;
    createdAt?: string;
  },
): ApplyDailyCheckinRewardResult {
  const cleanSpace = spaceId.trim();
  if (!cleanSpace) {
    throw new Error('spaceId is required for applyMapPinCreatedReward');
  }
  const sourceRef = mapPinCreatedSourceRef(pinId);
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
    reason: MAP_PIN_CREATED_REASON,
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
 * per `(userId, date)` across all spaces (matching migration 017's global
 * per-user daily check-in uniqueness). Re-applying for the same user and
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
  const cleanUser = userId.trim();
  const sourceRef = checkinSourceRef(cleanUser, date);
  const exists = ledger.some(
    (entry) =>
      entry.sourceRef === sourceRef &&
      (entry.spaceId === cleanSpace ||
        (entry.reason === DAILY_CHECKIN_REASON && entry.userId === cleanUser)),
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
    userId: cleanUser,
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

export interface SyncTaskToggleRewardsInput {
  totalDelta: number;
  taskCoins: number;
  goalCoins: number;
  allClearCoins: number;
  newBalance: number;
  localDate: string;
  /** Optional updated local preview ledger when running offline / preview mode. */
  localLedger?: readonly SharedCoinLedgerEntry[];
  /** Explicit mode override when syncing offline fallback inside a scoped session. */
  mode?: 'local' | 'remote';
  /** Defaults to false per Section 3.1 (task +3 uses inline micro-float; milestones use RewardToast). */
  showTaskBannerToast?: boolean;
}

export interface PlanetRewardsActions {
  setScope: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => void;
  hydrate: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => Promise<void>;
  refresh: () => Promise<void>;
  awardDailyCheckin: (checkinDate: string) => Promise<DailyCheckinRewardResult>;
  awardGoalCreated: (goalId: string) => Promise<DailyCheckinRewardResult>;
  awardPinCreated: (pinId: string) => Promise<DailyCheckinRewardResult>;
  syncTaskToggleRewards: (input: SyncTaskToggleRewardsInput) => void;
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

  function applyLocalPinAward(
    spaceId: string,
    userId: string,
    pinId: string,
  ): DailyCheckinRewardResult {
    const applied = applyMapPinCreatedReward(get().localLedger, {
      spaceId,
      userId,
      pinId,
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
            message: MAP_PIN_CREATED_TOAST_MESSAGE,
            amount: MAP_PIN_CREATED_COIN_REWARD,
            balance: applied.balance,
            date: pinId,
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

    async awardPinCreated(pinId) {
      const cleanPin = pinId.trim();
      const target = scope;
      const mine = session;
      revision++;

      if (!cleanPin) return { awarded: false, balance: get().balance };

      if (!target.spaceId || !target.userId) {
        return applyLocalPinAward(target.spaceId ?? LOCAL_OWNER, target.userId ?? LOCAL_OWNER, cleanPin);
      }

      pendingAwards++;
      try {
        const result = await awardPinCreatedRpc(target.spaceId, cleanPin);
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
                message: MAP_PIN_CREATED_TOAST_MESSAGE,
                amount: MAP_PIN_CREATED_COIN_REWARD,
                balance: result.balance,
                date: cleanPin,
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
          return applyLocalPinAward(target.spaceId, target.userId, cleanPin);
        }
        // Keep the saved pin intact even if the reward RPC is unreachable or not migrated yet.
        return { awarded: false, balance: get().balance };
      } finally {
        if (mine === session && pendingAwards > 0) {
          pendingAwards--;
        }
      }
    },

    syncTaskToggleRewards(input) {
      revision++;
      const target = scope;
      const effectiveMode =
        input.mode ?? (target.spaceId && target.userId ? 'remote' : 'local');
      const toastInfo = buildTaskToggleRewardToast(
        {
          taskCoins: input.taskCoins,
          goalCoins: input.goalCoins,
          allClearCoins: input.allClearCoins,
        },
        { includeTaskOnly: input.showTaskBannerToast },
      );

      set((state) => ({
        balance: input.newBalance,
        localGymBalance: effectiveMode === 'remote' ? 0 : state.localGymBalance,
        mode: effectiveMode,
        status: 'ready',
        hasBalance: true,
        balanceError: false,
        ...(input.localLedger ? { localLedger: input.localLedger } : {}),
        ...(toastInfo
          ? {
              toast: {
                id: ++toastSeq,
                message: toastInfo.message,
                amount: toastInfo.amount,
                balance: input.newBalance,
                date: input.localDate,
              },
            }
          : {}),
      }));

      if (effectiveMode === 'remote' && input.totalDelta > 0 && target.spaceId) {
        notifyRemoteAwardListeners(target.spaceId);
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
