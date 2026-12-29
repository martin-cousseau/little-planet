import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { PET_ADOPTION_COST } from '@/lib/petAdoptionCost';
import {
  awardDailyCheckin as awardDailyCheckinRpc,
  awardGoalCreated as awardGoalCreatedRpc,
  awardPinCreated as awardPinCreatedRpc,
  getSpaceCoinBalance,
  RequestError,
} from '@/lib/supabase/client';
import type { FeatureScope } from '@/lib/supabase/features';
import { deviceStorage, GUEST, loadCachedState, ownerStorage } from '../gym/offlineQueue';
import { LOCAL_OWNER } from '../shared/sync';
import { buildTaskToggleRewardToast } from './rewardReasons';

export const DAILY_CHECKIN_COIN_REWARD = 25;
export const DAILY_CHECKIN_REASON = 'daily_checkin';
export const DAILY_CHECKIN_TOAST_MESSAGE = `+${DAILY_CHECKIN_COIN_REWARD} Sunlit Coins added to Planet Balance`;

export const PET_ADOPT_REASON = 'pet_adopt';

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

/** Stable idempotency key for a pet adoption debit: `pet_adopt:<pet_id>`. */
export function petAdoptSourceRef(petId: string): string {
  const cleanPet = petId.trim();
  if (!cleanPet) {
    throw new Error('petId is required for petAdoptSourceRef');
  }
  return `${PET_ADOPT_REASON}:${cleanPet}`;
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
 * Pure in-memory ledger debit for local preview pet adoption (`pet_adopt:<pet_id>`).
 * Deduplicates by `(spaceId, sourceRef)` and checks available funds (`ledger + availableExtra >= cost`).
 */
export function applyPetAdoptionSpend(
  ledger: readonly SharedCoinLedgerEntry[],
  {
    spaceId,
    userId,
    petId,
    cost = PET_ADOPTION_COST,
    availableExtra = 0,
    createdAt,
  }: {
    spaceId: string;
    userId: string;
    petId: string;
    cost?: number;
    availableExtra?: number;
    createdAt?: string;
  },
): {
  ok: boolean;
  charged: boolean;
  balance: number;
  ledger: readonly SharedCoinLedgerEntry[];
  sourceRef: string;
} {
  const cleanSpace = spaceId.trim();
  if (!cleanSpace) {
    throw new Error('spaceId is required for applyPetAdoptionSpend');
  }
  if (!Number.isSafeInteger(cost) || cost <= 0) {
    throw new Error('cost must be a positive integer');
  }
  const sourceRef = petAdoptSourceRef(petId);
  const currentBalance = getSpaceBalance(ledger, cleanSpace);
  const exists = ledger.some(
    (entry) => entry.spaceId === cleanSpace && entry.sourceRef === sourceRef,
  );
  if (exists) {
    return {
      ok: true,
      charged: false,
      balance: currentBalance,
      ledger,
      sourceRef,
    };
  }
  const extra = Number.isFinite(availableExtra) ? availableExtra : 0;
  if (currentBalance + extra < cost) {
    return {
      ok: false,
      charged: false,
      balance: currentBalance,
      ledger,
      sourceRef,
    };
  }
  const nextEntry: SharedCoinLedgerEntry = {
    spaceId: cleanSpace,
    userId: userId.trim(),
    delta: -cost,
    reason: PET_ADOPT_REASON,
    sourceRef,
    ...(createdAt ? { createdAt } : {}),
  };
  const nextLedger: readonly SharedCoinLedgerEntry[] = [...ledger, nextEntry];
  return {
    ok: true,
    charged: true,
    balance: getSpaceBalance(nextLedger, cleanSpace),
    ledger: nextLedger,
    sourceRef,
  };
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

// --- Client wiring (local preview + canonical remote RPC) -------------------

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
  /** True once a real balance is known (always true in local preview; true after first remote read). */
  hasBalance: boolean;
  /** True when the most recent remote balance read failed. */
  balanceError: boolean;
  /** True when `hasBalance` holds a last-known remote value after a failed refresh. */
  balanceStale: boolean;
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
  /** Captured space scope of the initiating task/goal write. */
  spaceId?: string | null;
  /** Optional updated local preview ledger when running offline / preview mode. */
  localLedger?: readonly SharedCoinLedgerEntry[];
  /** Explicit mode override when syncing preview vs remote writes. */
  mode?: 'local' | 'remote';
  /** Defaults to false per Section 3.1 (task +3 uses inline micro-float; milestones use RewardToast). */
  showTaskBannerToast?: boolean;
}

export interface GuestPetSpendResult {
  ok: boolean;
  charged: boolean;
  balance: number;
}

export type RemoteAwardListener = (spaceId: string) => void;

export interface PlanetRewardsActions {
  setScope: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => void;
  hydrate: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => Promise<void>;
  refresh: () => Promise<void>;
  /** Marks the active remote scope dirty and triggers/drains one canonical server balance read. */
  invalidate: (targetSpaceId?: string) => Promise<void>;
  /** Signals a committed remote mutation in `targetSpaceId`: notifies listeners and reconciles balance. */
  notifyRemoteBalanceMutated: (targetSpaceId: string) => Promise<void>;
  awardDailyCheckin: (checkinDate: string) => Promise<DailyCheckinRewardResult>;
  awardGoalCreated: (goalId: string) => Promise<DailyCheckinRewardResult>;
  awardPinCreated: (pinId: string) => Promise<DailyCheckinRewardResult>;
  syncTaskToggleRewards: (input: SyncTaskToggleRewardsInput) => void;
  /** Synchronous guest-only debit for local preview pet adoption. Never usable when scoped. */
  spendGuestPetAdoption: (petId: string, cost?: number) => GuestPetSpendResult;
  recordConfirmedClaim: (checkinDate: string, claimed: boolean) => void;
  syncLocalGymBalance: () => void;
  /** Subscribes a per-store-instance listener for committed remote balance mutations. */
  onRemoteAwarded: (listener: RemoteAwardListener) => () => void;
  dismissToast: () => void;
  reset: () => void;
}

export type PlanetRewardsStore = PlanetRewardsState & PlanetRewardsActions;

export interface PlanetRewardsStoreDeps {
  getSpaceCoinBalance?: (spaceId: string) => Promise<number>;
  awardDailyCheckin?: (spaceId: string, checkinDate: string) => Promise<DailyCheckinRewardResult>;
  awardGoalCreated?: (spaceId: string, goalId: string) => Promise<DailyCheckinRewardResult>;
  awardPinCreated?: (spaceId: string, pinId: string) => Promise<DailyCheckinRewardResult>;
  readGuestGymBalance?: () => number;
  now?: () => number;
}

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

const NO_SCOPE: Pick<FeatureScope, 'spaceId' | 'userId'> = { spaceId: null, userId: null };

interface GenerationState {
  id: number;
  spaceId: string;
  userId: string;
  invalidationSeq: number;
  dirty: boolean;
  inFlight: Promise<void> | null;
}

function isAuthLossError(error: unknown): boolean {
  if (!(error instanceof RequestError)) return false;
  return (
    error.status === 401 ||
    error.status === 403 ||
    error.code === 'AUTH_REQUIRED' ||
    error.code === 'FORBIDDEN'
  );
}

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
    balanceStale: false,
    confirmedClaims: {},
    localLedger: [],
    toast: null,
  };
}

export function createPlanetRewardsStore(
  deps: PlanetRewardsStoreDeps = {},
): UseBoundStore<StoreApi<PlanetRewardsStore>> {
  const readBalance = deps.getSpaceCoinBalance ?? getSpaceCoinBalance;
  const runDailyCheckinAward = deps.awardDailyCheckin ?? awardDailyCheckinRpc;
  const runGoalCreatedAward = deps.awardGoalCreated ?? awardGoalCreatedRpc;
  const runPinCreatedAward = deps.awardPinCreated ?? awardPinCreatedRpc;
  const readGuestGym = deps.readGuestGymBalance ?? readGuestGymCoinBalance;
  const now = deps.now ?? (() => Date.now());

  return create<PlanetRewardsStore>()((set, get) => {
    let scope = NO_SCOPE;
    let generationCounter = 0;
    let currentGen: GenerationState | null = null;
    let toastSeq = 0;
    const remoteListeners = new Set<RemoteAwardListener>();

    const isUnscopedGuest = () => scope.spaceId === null && scope.userId === null;

    function notifyRemoteListeners(spaceId: string): void {
      for (const listener of [...remoteListeners]) {
        try {
          listener(spaceId);
        } catch {
          // Synchronization hints must never disrupt mutations.
        }
      }
    }

    function runGenerationRefresh(gen: GenerationState): Promise<void> {
      if (currentGen !== gen) return Promise.resolve();
      if (gen.inFlight) {
        gen.dirty = true;
        return gen.inFlight;
      }

      const runner = (async () => {
        do {
          gen.dirty = false;
          const startedSeq = gen.invalidationSeq;
          if (!get().hasBalance && get().status === 'idle') {
            set({ status: 'loading' });
          }

          try {
            const balance = await readBalance(gen.spaceId);
            if (currentGen !== gen) return;
            if (gen.invalidationSeq === startedSeq && !gen.dirty) {
              set({
                balance,
                localGymBalance: 0,
                mode: 'remote',
                status: 'ready',
                hasBalance: true,
                balanceError: false,
                balanceStale: false,
              });
            } else {
              // Invalidated while this read was in flight — discard stale observation and drain one trailing read.
              gen.dirty = true;
            }
          } catch (error) {
            if (currentGen !== gen) return;
            if (isAuthLossError(error)) {
              set({
                balance: 0,
                localGymBalance: 0,
                mode: 'remote',
                status: 'ready',
                hasBalance: false,
                balanceError: true,
                balanceStale: false,
                confirmedClaims: {},
                toast: null,
              });
              gen.dirty = false;
              break;
            }
            if (gen.invalidationSeq === startedSeq && !gen.dirty) {
              set((state) => ({
                mode: 'remote',
                status: 'ready',
                balanceError: true,
                balanceStale: state.hasBalance,
              }));
            } else {
              gen.dirty = true;
            }
          }
        } while (currentGen === gen && gen.dirty);
      })().finally(() => {
        if (gen.inFlight === runner) {
          gen.inFlight = null;
        }
      });

      gen.inFlight = runner;
      return runner;
    }

    function invalidateGeneration(gen: GenerationState): Promise<void> {
      if (currentGen !== gen) return Promise.resolve();
      gen.invalidationSeq += 1;
      gen.dirty = true;
      return runGenerationRefresh(gen);
    }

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
        createdAt: new Date(now()).toISOString(),
      });
      set({
        localLedger: applied.ledger,
        balance: applied.balance,
        mode: 'local',
        status: 'ready',
        hasBalance: true,
        balanceError: false,
        balanceStale: false,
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
        createdAt: new Date(now()).toISOString(),
      });
      set({
        localLedger: applied.ledger,
        balance: applied.balance,
        mode: 'local',
        status: 'ready',
        hasBalance: true,
        balanceError: false,
        balanceStale: false,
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
        createdAt: new Date(now()).toISOString(),
      });
      set({
        localLedger: applied.ledger,
        balance: applied.balance,
        mode: 'local',
        status: 'ready',
        hasBalance: true,
        balanceError: false,
        balanceStale: false,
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
        scope = { spaceId: next.spaceId, userId: next.userId };
        generationCounter += 1;

        const isGuest = next.spaceId === null && next.userId === null;
        const isLiveRemote = Boolean(next.spaceId && next.userId);

        currentGen = isLiveRemote
          ? {
              id: generationCounter,
              spaceId: next.spaceId!,
              userId: next.userId!,
              invalidationSeq: 0,
              dirty: false,
              inFlight: null,
            }
          : null;

        set({
          spaceId: next.spaceId,
          userId: next.userId,
          balance: isGuest ? getSpaceBalance(get().localLedger, LOCAL_OWNER) : 0,
          localGymBalance: isGuest ? readGuestGym() : 0,
          mode: isGuest ? 'local' : 'remote',
          status: 'idle',
          hasBalance: isGuest,
          balanceError: false,
          balanceStale: false,
          confirmedClaims: {},
          toast: null,
        });
      },

      async hydrate(next) {
        get().setScope(next);
        await get().refresh();
      },

      async refresh() {
        if (isUnscopedGuest()) {
          set({
            balance: getSpaceBalance(get().localLedger, LOCAL_OWNER),
            localGymBalance: readGuestGym(),
            mode: 'local',
            status: 'ready',
            hasBalance: true,
            balanceError: false,
            balanceStale: false,
          });
          return;
        }

        const gen = currentGen;
        if (!gen) {
          // Partial/mismatched scope (only one of spaceId/userId set): unavailable, never guest.
          set({
            mode: 'remote',
            status: 'ready',
            hasBalance: false,
            balanceError: true,
            balanceStale: false,
          });
          return;
        }

        await runGenerationRefresh(gen);
      },

      async invalidate(targetSpaceId) {
        const gen = currentGen;
        if (!gen) return;
        if (targetSpaceId !== undefined && gen.spaceId !== targetSpaceId) return;
        await invalidateGeneration(gen);
      },

      async notifyRemoteBalanceMutated(targetSpaceId) {
        if (!targetSpaceId) return;
        const gen = currentGen;
        if (gen && gen.spaceId === targetSpaceId) {
          notifyRemoteListeners(targetSpaceId);
          await invalidateGeneration(gen);
        }
      },

      async awardDailyCheckin(checkinDate) {
        const day = normalizeCheckinDate(checkinDate);
        if (isUnscopedGuest()) {
          return applyLocalAward(LOCAL_OWNER, LOCAL_OWNER, day);
        }

        const gen = currentGen;
        if (!gen) return { awarded: false, balance: get().balance };

        let result: DailyCheckinRewardResult = { awarded: false, balance: get().balance };
        let shouldNotify = false;

        try {
          const rpcResult = await runDailyCheckinAward(gen.spaceId, day);
          if (currentGen !== gen) return { awarded: false, balance: get().balance };
          result = rpcResult;
          shouldNotify = rpcResult.awarded;
          if (rpcResult.awarded) {
            set((state) => ({
              confirmedClaims: { ...state.confirmedClaims, [day]: true },
              toast: {
                id: ++toastSeq,
                message: DAILY_CHECKIN_TOAST_MESSAGE,
                amount: DAILY_CHECKIN_COIN_REWARD,
                balance: rpcResult.balance,
                date: day,
              },
            }));
          } else {
            set({ toast: null });
          }
        } catch {
          if (currentGen !== gen) return { awarded: false, balance: get().balance };
          // Keep the saved check-in intact and still reconcile via get_space_coin_balance below,
          // because migration 017's trigger may have already minted +25.
        }

        if (currentGen === gen) {
          if (shouldNotify) {
            notifyRemoteListeners(gen.spaceId);
          }
          await invalidateGeneration(gen);
        }
        return result;
      },

      async awardGoalCreated(goalId) {
        const cleanGoal = goalId.trim();
        if (!cleanGoal) return { awarded: false, balance: get().balance };

        if (isUnscopedGuest()) {
          return applyLocalGoalAward(LOCAL_OWNER, LOCAL_OWNER, cleanGoal);
        }

        const gen = currentGen;
        if (!gen) return { awarded: false, balance: get().balance };

        let result: DailyCheckinRewardResult = { awarded: false, balance: get().balance };
        let shouldNotify = false;

        try {
          const rpcResult = await runGoalCreatedAward(gen.spaceId, cleanGoal);
          if (currentGen !== gen) return { awarded: false, balance: get().balance };
          result = rpcResult;
          shouldNotify = rpcResult.awarded;
          if (rpcResult.awarded) {
            set({
              toast: {
                id: ++toastSeq,
                message: GOAL_CREATED_TOAST_MESSAGE,
                amount: GOAL_CREATED_COIN_REWARD,
                balance: rpcResult.balance,
                date: cleanGoal,
              },
            });
          } else {
            set({ toast: null });
          }
        } catch {
          if (currentGen !== gen) return { awarded: false, balance: get().balance };
        }

        if (currentGen === gen) {
          if (shouldNotify) {
            notifyRemoteListeners(gen.spaceId);
          }
          await invalidateGeneration(gen);
        }
        return result;
      },

      async awardPinCreated(pinId) {
        const cleanPin = pinId.trim();
        if (!cleanPin) return { awarded: false, balance: get().balance };

        if (isUnscopedGuest()) {
          return applyLocalPinAward(LOCAL_OWNER, LOCAL_OWNER, cleanPin);
        }

        const gen = currentGen;
        if (!gen) return { awarded: false, balance: get().balance };

        let result: DailyCheckinRewardResult = { awarded: false, balance: get().balance };
        let shouldNotify = false;

        try {
          const rpcResult = await runPinCreatedAward(gen.spaceId, cleanPin);
          if (currentGen !== gen) return { awarded: false, balance: get().balance };
          result = rpcResult;
          shouldNotify = rpcResult.awarded;
          if (rpcResult.awarded) {
            set({
              toast: {
                id: ++toastSeq,
                message: MAP_PIN_CREATED_TOAST_MESSAGE,
                amount: MAP_PIN_CREATED_COIN_REWARD,
                balance: rpcResult.balance,
                date: cleanPin,
              },
            });
          } else {
            set({ toast: null });
          }
        } catch {
          if (currentGen !== gen) return { awarded: false, balance: get().balance };
        }

        if (currentGen === gen) {
          if (shouldNotify) {
            notifyRemoteListeners(gen.spaceId);
          }
          await invalidateGeneration(gen);
        }
        return result;
      },

      syncTaskToggleRewards(input) {
        const toastInfo = buildTaskToggleRewardToast(
          {
            taskCoins: input.taskCoins,
            goalCoins: input.goalCoins,
            allClearCoins: input.allClearCoins,
          },
          { includeTaskOnly: input.showTaskBannerToast },
        );

        // Local preview only when truly unscoped and not a remote write.
        if (isUnscopedGuest() && input.mode !== 'remote') {
          set((state) => ({
            balance: input.newBalance,
            localGymBalance: state.localGymBalance,
            mode: 'local',
            status: 'ready',
            hasBalance: true,
            balanceError: false,
            balanceStale: false,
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
          return;
        }

        const gen = currentGen;
        if (!gen) return;
        if (input.spaceId !== undefined && input.spaceId !== null && input.spaceId !== gen.spaceId) {
          return;
        }

        if (toastInfo) {
          set({
            toast: {
              id: ++toastSeq,
              message: toastInfo.message,
              amount: toastInfo.amount,
              balance: input.newBalance,
              date: input.localDate,
            },
          });
        }

        if (input.totalDelta !== 0) {
          notifyRemoteListeners(gen.spaceId);
        }
        void invalidateGeneration(gen);
      },

      spendGuestPetAdoption(petId, cost = PET_ADOPTION_COST) {
        const state = get();
        if (!isUnscopedGuest() || state.mode !== 'local') {
          return { ok: false, charged: false, balance: state.balance };
        }
        const gymCoins = readGuestGym();
        const applied = applyPetAdoptionSpend(state.localLedger, {
          spaceId: LOCAL_OWNER,
          userId: LOCAL_OWNER,
          petId,
          cost,
          availableExtra: gymCoins,
          createdAt: new Date(now()).toISOString(),
        });
        if (!applied.ok) {
          if (gymCoins !== state.localGymBalance) {
            set({ localGymBalance: gymCoins });
          }
          return {
            ok: false,
            charged: false,
            balance: applied.balance + gymCoins,
          };
        }
        if (applied.charged || gymCoins !== state.localGymBalance) {
          set({
            localLedger: applied.ledger,
            balance: applied.balance,
            localGymBalance: gymCoins,
            mode: 'local',
            status: 'ready',
            hasBalance: true,
            balanceError: false,
            balanceStale: false,
          });
        }
        return {
          ok: true,
          charged: applied.charged,
          balance: applied.balance + gymCoins,
        };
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
        if (state.mode !== 'local' || !isUnscopedGuest()) return;
        const next = readGuestGym();
        if (next !== state.localGymBalance) {
          set({ localGymBalance: next });
        }
      },

      onRemoteAwarded(listener) {
        remoteListeners.add(listener);
        return () => {
          remoteListeners.delete(listener);
        };
      },

      dismissToast: () => set({ toast: null }),

      reset() {
        generationCounter += 1;
        currentGen = null;
        scope = NO_SCOPE;
        set(initialState());
      },
    };
  });
}

export const usePlanetRewardsStore = createPlanetRewardsStore();

/** Registers a listener notified after a confirmed remote balance mutation on the default store. */
export function onRemoteRewardAwarded(listener: RemoteAwardListener): () => void {
  return usePlanetRewardsStore.getState().onRemoteAwarded(listener);
}
