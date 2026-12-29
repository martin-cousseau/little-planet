'use client';

import {
  DAILY_CHECKIN_COIN_REWARD,
  usePlanetRewardsStore,
  type PlanetRewardsState,
} from '../rewards/checkinRewards';
import { formatDay, plural } from './format';
import { CoinIcon, GiftArt } from './icons';
import { BASE_COINS, COINS_PER_PR, COINS_PER_SET, GIFT_MILESTONES } from './rewards';
import type { GymVerifiedScope } from './store';
import type { GymState, SyncStatus } from './types';
import { CARD, MUTED } from './ui';

export interface GymDisplayedBalanceInput {
  gym: Pick<GymState, 'spaceId' | 'coinBalance'>;
  status?: SyncStatus;
  verifiedScope?: GymVerifiedScope | null;
  serverCoinBalance?: number | null;
  propSpaceId?: string;
  planet: Pick<PlanetRewardsState, 'balance' | 'mode' | 'spaceId' | 'userId' | 'hasBalance'>;
}

/**
 * Resolves one canonical spendable coin balance for both the Gym header and
 * Rewards view. Never uses `Math.max` (so decreases show immediately), keeps
 * unconfirmed/rejected queued credits out of spendable funds, and returns
 * `null` while a remote identity or balance is unresolved.
 */
export function selectGymDisplayedBalance({
  gym,
  status,
  verifiedScope,
  serverCoinBalance,
  propSpaceId,
  planet,
}: GymDisplayedBalanceInput): number | null {
  const effectiveSpaceId = propSpaceId ?? verifiedScope?.spaceId ?? gym.spaceId ?? null;

  if (!effectiveSpaceId) {
    if (status === 'syncing') return null;
    if (planet.mode === 'local' && planet.spaceId === null && planet.userId === null) {
      return gym.coinBalance + planet.balance;
    }
    if (typeof serverCoinBalance === 'number') {
      return serverCoinBalance;
    }
    return gym.coinBalance;
  }

  if (
    planet.mode === 'remote' &&
    planet.spaceId === effectiveSpaceId &&
    planet.hasBalance
  ) {
    return planet.balance;
  }

  if (
    verifiedScope &&
    verifiedScope.spaceId === effectiveSpaceId &&
    typeof serverCoinBalance === 'number'
  ) {
    return serverCoinBalance;
  }

  if (
    status === undefined &&
    verifiedScope === undefined &&
    serverCoinBalance === undefined
  ) {
    return gym.coinBalance;
  }

  return null;
}

export interface RewardsViewProps {
  gym: GymState;
  /** Optional precomputed balance from GymTrackerScreen; computed via selector when omitted. */
  displayBalance?: number | null;
  /** Queued unconfirmed workout coins kept separate from spendable balance. */
  pendingCoins?: number;
}

export function RewardsView({
  gym,
  displayBalance: providedBalance,
  pendingCoins = 0,
}: RewardsViewProps) {
  const planetBalance = usePlanetRewardsStore((state) => state.balance);
  const planetMode = usePlanetRewardsStore((state) => state.mode);
  const planetSpaceId = usePlanetRewardsStore((state) => state.spaceId);
  const planetUserId = usePlanetRewardsStore((state) => state.userId);
  const planetHasBalance = usePlanetRewardsStore((state) => state.hasBalance);

  const displayBalance =
    providedBalance !== undefined
      ? providedBalance
      : selectGymDisplayedBalance({
          gym,
          planet: {
            balance: planetBalance,
            mode: planetMode,
            spaceId: planetSpaceId,
            userId: planetUserId,
            hasBalance: planetHasBalance,
          },
        });

  const formattedBalance =
    displayBalance !== null ? displayBalance.toLocaleString('en-US') : '—';
  const balanceAriaLabel =
    displayBalance !== null
      ? `Shared Planet Balance: ${formattedBalance} Sunlit Coins`
      : 'Shared Planet Balance: loading Sunlit Coins';

  const mine = gym.gifts.filter((gift) => gift.mine);
  const next = GIFT_MILESTONES.find((gift) => !mine.some((item) => item.key === gift.key));
  const left = next ? Math.max(1, next.sessions - gym.totalWorkouts) : 0;
  return (
    <div className="space-y-5">
      <section aria-label="Sunlit Coins" className="px-1">
        <h2 className="text-2xl font-bold tracking-tight">Sunlit Coins</h2>
        <p
          aria-label={balanceAriaLabel}
          className="mt-2 flex items-center gap-3 font-mono text-5xl font-semibold tabular-nums text-[#F59E0B]"
        >
          <CoinIcon size={38} />
          <span aria-hidden="true">{formattedBalance}</span>
        </p>
        {pendingCoins > 0 && (
          <p role="status" className={`mt-1.5 text-sm ${MUTED}`}>
            +{pendingCoins.toLocaleString('en-US')} Sunlit Coins pending sync
          </p>
        )}
        <p className={`mt-3 text-[15px] ${MUTED}`}>
          Your first daily check-in earns {DAILY_CHECKIN_COIN_REWARD} Sunlit Coins. Each workout
          earns {BASE_COINS}, plus {COINS_PER_SET} per set and {COINS_PER_PR} per personal
          record.{gym.spaceId && ' You and your partner share the balance.'}
        </p>
      </section>

      <section aria-label="Room gifts" className="space-y-3">
        <h2 className="px-1 text-2xl font-bold tracking-tight">Room gifts</h2>
        {next && (
          <div className="px-1">
            <p className="text-[15px]">
              {plural(left, 'more workout')} until the {next.label}
            </p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#2A201B]">
              <div
                className="h-full rounded-full bg-[#F59E0B]"
                style={{ width: `${Math.min(100, (gym.totalWorkouts / next.sessions) * 100)}%` }}
              />
            </div>
          </div>
        )}
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {GIFT_MILESTONES.map((gift) => {
            const own = mine.find((item) => item.key === gift.key);
            const partner = gym.gifts.find((item) => !item.mine && item.key === gift.key);
            return (
              <li key={gift.key} className={`${CARD} flex flex-col items-center p-4 text-center`}>
                <GiftArt gift={gift.key} size={68} locked={!own && !partner} />
                <h3 className="mt-3 font-semibold leading-snug">{gift.label}</h3>
                <p className={`mt-1 text-sm ${own ? 'text-[#34D399]' : MUTED}`}>
                  {own
                    ? `Unlocked ${formatDay(own.unlockedAt)}`
                    : partner
                      ? 'Unlocked by your partner'
                      : plural(gift.sessions, 'workout')}
                </p>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
