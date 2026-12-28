'use client';

import { DAILY_CHECKIN_COIN_REWARD, usePlanetRewardsStore } from '../rewards/checkinRewards';
import { PlanetBalanceBadge } from '../rewards/PlanetBalanceBadge';
import { formatDay, plural } from './format';
import { CoinIcon, GiftArt } from './icons';
import { BASE_COINS, COINS_PER_PR, COINS_PER_SET, GIFT_MILESTONES } from './rewards';
import type { GymState } from './types';
import { CARD, MUTED } from './ui';

export function RewardsView({ gym }: { gym: GymState }) {
  const planetBalance = usePlanetRewardsStore((state) => state.balance);
  const planetMode = usePlanetRewardsStore((state) => state.mode);
  const planetSpaceId = usePlanetRewardsStore((state) => state.spaceId);
  const displayBalance =
    !gym.spaceId && planetMode === 'local'
      ? gym.coinBalance + planetBalance
      : gym.spaceId && planetMode === 'remote' && planetSpaceId === gym.spaceId
        ? Math.max(gym.coinBalance, planetBalance)
        : gym.coinBalance;
  const mine = gym.gifts.filter((gift) => gift.mine);
  const next = GIFT_MILESTONES.find((gift) => !mine.some((item) => item.key === gift.key));
  const left = next ? Math.max(1, next.sessions - gym.totalWorkouts) : 0;
  return (
    <div className="space-y-5">
      <section aria-label="Sunlit Coins" className="px-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-2xl font-bold tracking-tight">Sunlit Coins</h2>
          <PlanetBalanceBadge balance={displayBalance} compact />
        </div>
        <p className="mt-2 flex items-center gap-3 font-mono text-5xl font-semibold tabular-nums text-[#F59E0B]">
          <CoinIcon size={38} />
          {displayBalance.toLocaleString('en-US')}
        </p>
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
