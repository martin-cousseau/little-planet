'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { audioEngine } from '@/lib/audio';
import { onAuthChange } from '@/lib/supabase/client';
import { onReconnect } from '@/lib/supabase/gym';
import { usePlanetRewardsStore } from '../rewards/checkinRewards';
import { useStandaloneRewardsSync } from '../rewards/useStandaloneRewardsSync';
import { CelebrationOverlay } from './CelebrationOverlay';
import { primeChime } from './chime';
import { plural } from './format';
import { HistoryView } from './HistoryView';
import { useHydrated } from './hooks';
import {
  BackIcon,
  CloseIcon,
  CloudIcon,
  CloudOffIcon,
  CoinIcon,
  DumbbellIcon,
  GiftIcon,
  HistoryIcon,
  ListIcon,
  PhoneIcon,
} from './icons';
import { ProgramBuilder } from './ProgramBuilder';
import { RewardsView, selectGymDisplayedBalance } from './RewardsView';
import { createGymStore } from './store';
import { TrainView } from './TrainView';
import type { RewardSummary, SyncStatus } from './types';
import { Button, ICON_BUTTON, IconButton } from './ui';
import { finishWorkout, startWorkout } from './workout';
import { WorkoutRunner } from './WorkoutRunner';

export interface GymTrackerScreenProps {
  /** Closes the screen. Without it, the back button is a link to the planet. */
  onClose?: () => void;
  /** The signed-in player, if known. Otherwise the server tells. */
  userId?: string;
  /** The space that earns the rewards. Defaults to the player's active one. */
  spaceId?: string;
}

type Tab = 'train' | 'programs' | 'history' | 'rewards';

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'train', label: 'Train', icon: <DumbbellIcon size={24} /> },
  { id: 'programs', label: 'Programs', icon: <ListIcon size={24} /> },
  { id: 'history', label: 'History', icon: <HistoryIcon size={24} /> },
  { id: 'rewards', label: 'Rewards', icon: <GiftIcon size={24} /> },
];

/** How often waiting writes are tried again while the server is out of reach. */
const RETRY_MS = 30_000;

const SYNC: Record<SyncStatus, { label: string; hint: string; icon: ReactNode; look: string }> = {
  syncing: {
    label: 'Syncing',
    hint: 'Talking to the server',
    icon: <CloudIcon size={17} />,
    look: 'text-[#BBAA9C]',
  },
  synced: {
    label: 'Synced',
    hint: 'Everything is saved',
    icon: <CloudIcon size={17} />,
    look: 'text-[#34D399]',
  },
  offline: {
    label: 'Offline',
    hint: 'Saved on this device. It syncs once you are online.',
    icon: <CloudOffIcon size={17} />,
    look: 'text-[#F59E0B]',
  },
  'signed-out': {
    label: 'Signed out',
    hint: 'Saved on this device. It syncs once you sign in.',
    icon: <PhoneIcon size={17} />,
    look: 'text-[#F59E0B]',
  },
  local: {
    label: 'On device',
    hint: 'Saved on this device only',
    icon: <PhoneIcon size={17} />,
    look: 'text-[#BBAA9C]',
  },
};

function SyncPill({
  status,
  pending,
  onSync,
}: {
  status: SyncStatus;
  pending: number;
  onSync: () => void;
}) {
  const { label, hint, icon, look } = SYNC[status];
  const waiting = pending > 0 && (status === 'offline' || status === 'signed-out');
  return (
    <button
      type="button"
      onClick={onSync}
      title={hint}
      aria-label={`${label}. ${hint}.${waiting ? ` ${plural(pending, 'change')} waiting.` : ''}`}
      className={`inline-flex h-11 items-center gap-1.5 rounded-xl px-1.5 text-[13px] font-semibold whitespace-nowrap hover:bg-[#2A201B] ${look}`}
    >
      {icon}
      {label}
      {waiting && <span className="font-mono tabular-nums">{pending}</span>}
    </button>
  );
}

function GymTracker({ onClose, userId, spaceId }: GymTrackerScreenProps) {
  const [store] = useState(() => createGymStore({ userId, spaceId }));
  const { gym, draft, status, pending, rejected, verifiedScope, serverCoinBalance, pendingCoins } =
    useStore(store.state);
  const planetBalance = usePlanetRewardsStore((state) => state.balance);
  const planetMode = usePlanetRewardsStore((state) => state.mode);
  const planetSpaceId = usePlanetRewardsStore((state) => state.spaceId);
  const planetUserId = usePlanetRewardsStore((state) => state.userId);
  const planetHasBalance = usePlanetRewardsStore((state) => state.hasBalance);
  const [tab, setTab] = useState<Tab>('train');
  const [celebration, setCelebration] = useState<RewardSummary | null>(null);

  // Mount standalone rewards Realtime sync ONLY outside the world modal so we never
  // create a duplicate subscription alongside useCoupleRealtime.
  const standaloneScope =
    !onClose && verifiedScope?.userId && verifiedScope.spaceId
      ? { userId: verifiedScope.userId, spaceId: verifiedScope.spaceId }
      : null;
  useStandaloneRewardsSync({
    scope: standaloneScope,
    enabled: standaloneScope !== null,
  });

  useEffect(() => audioEngine.installUnlockListeners(), []);

  useEffect(() => {
    const sync = () => void store.sync();
    const retry = () => {
      const snapshot = store.state.getState();
      if (snapshot.status === 'offline' && document.visibilityState === 'visible') sync();
    };
    sync();
    const timer = window.setInterval(retry, RETRY_MS);
    document.addEventListener('visibilitychange', retry);
    const stopReconnect = onReconnect(sync);
    const stopAuth = onAuthChange(sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', retry);
      stopReconnect();
      stopAuth();
    };
  }, [store]);

  const exit = onClose ? (
    <IconButton label="Close the gym" onClick={onClose}>
      <CloseIcon />
    </IconButton>
  ) : (
    <Link href="/" aria-label="Back to your planet" className={ICON_BUTTON}>
      <BackIcon />
    </Link>
  );

  if (draft) {
    return (
      <WorkoutRunner
        key={draft.id}
        workout={draft}
        exit={exit}
        update={(change) => {
          const current = store.state.getState().draft;
          if (current) store.setDraft(change(current));
        }}
        onDiscard={() => store.setDraft(null)}
        onFinish={() => {
          const snapshot = store.state.getState();
          const current = snapshot.draft;
          if (!current) return;
          const activeSpaceId = spaceId ?? snapshot.verifiedScope?.spaceId ?? null;
          const { write, summary } = finishWorkout(current, snapshot.gym, Date.now(), activeSpaceId);
          // Store the log first. If the page dies in between, nothing is lost.
          store.write(write);
          store.setDraft(null);
          setTab('history');
          setCelebration(summary);
        }}
      />
    );
  }

  const gifts = new Set(gym.gifts.map((gift) => gift.key)).size;
  const headerCoinBalance = selectGymDisplayedBalance({
    gym,
    status,
    verifiedScope,
    serverCoinBalance,
    propSpaceId: spaceId,
    planet: {
      balance: planetBalance,
      mode: planetMode,
      spaceId: planetSpaceId,
      userId: planetUserId,
      hasBalance: planetHasBalance,
    },
  });
  const formattedHeaderCoins =
    headerCoinBalance !== null ? headerCoinBalance.toLocaleString('en-US') : '—';
  const headerCoinsLabel =
    headerCoinBalance !== null
      ? `${formattedHeaderCoins} Sunlit Coins, ${plural(gifts, 'gift')} unlocked`
      : `Loading Sunlit Coins, ${plural(gifts, 'gift')} unlocked`;
  const effectiveSpaceId = spaceId ?? verifiedScope?.spaceId ?? gym.spaceId;
  const remotePendingCoins = effectiveSpaceId ? pendingCoins : 0;
  return (
    <>
      <div inert={celebration !== null} className="flex h-full flex-col">
        <header className="shrink-0 border-b border-[rgba(255,246,232,0.08)] bg-[#1D1613] pt-[env(safe-area-inset-top,0px)]">
          <div className="mx-auto flex max-w-2xl items-center gap-0.5 px-2 py-1.5">
            {exit}
            <h1 className="mr-auto truncate pl-1 text-[17px] font-semibold">Gym</h1>
            <SyncPill status={status} pending={pending} onSync={() => void store.sync()} />
            <button
              type="button"
              onClick={() => setTab('rewards')}
              aria-label={headerCoinsLabel}
              className="inline-flex h-11 items-center gap-3 rounded-xl px-2 font-mono text-[15px] font-semibold tabular-nums hover:bg-[#2A201B]"
            >
              <span className="inline-flex items-center gap-1.5">
                <CoinIcon />
                {formattedHeaderCoins}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <GiftIcon size={18} />
                {gifts}
              </span>
            </button>
          </div>
          {rejected > 0 && status !== 'syncing' && (
            <div
              role="alert"
              className="mx-auto flex max-w-2xl flex-wrap items-center gap-2 px-4 pb-3 text-[15px]"
            >
              <p className="mr-auto">
                The server refused {plural(rejected, 'change')}. It is still saved here.
              </p>
              <Button onClick={() => void store.sync()}>Try again</Button>
              <Button tone="danger" onClick={() => void store.discardRejected()}>
                Discard
              </Button>
            </div>
          )}
        </header>

        <main key={tab} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto max-w-2xl px-4 pt-5 pb-8">
            {tab === 'train' && (
              <TrainView
                gym={gym}
                write={store.write}
                onOpenPrograms={() => setTab('programs')}
                onStart={(session) => {
                  primeChime();
                  store.setDraft(startWorkout(session, gym));
                }}
              />
            )}
            {tab === 'programs' && <ProgramBuilder gym={gym} write={store.write} />}
            {tab === 'history' && <HistoryView gym={gym} write={store.write} />}
            {tab === 'rewards' && (
              <RewardsView
                gym={gym}
                displayBalance={headerCoinBalance}
                pendingCoins={remotePendingCoins}
              />
            )}
          </div>
        </main>

        <nav
          aria-label="Gym"
          className="shrink-0 border-t border-[rgba(255,246,232,0.08)] bg-[#1D1613] pb-[env(safe-area-inset-bottom,0px)]"
        >
          <div className="mx-auto grid max-w-2xl grid-cols-4">
            {TABS.map(({ id, label, icon }) => (
              <button
                key={id}
                type="button"
                aria-current={tab === id ? 'page' : undefined}
                onClick={() => setTab(id)}
                className={`flex min-h-15 flex-col items-center justify-center gap-0.5 text-[13px] font-semibold transition-colors ${
                  tab === id ? 'text-[#F59E0B]' : 'text-[#BBAA9C] hover:text-[#FAF5EE]'
                }`}
              >
                {icon}
                {label}
              </button>
            ))}
          </div>
        </nav>
      </div>
      {celebration && (
        <CelebrationOverlay summary={celebration} onClose={() => setCelebration(null)} />
      )}
    </>
  );
}

/** The whole gym, as tall as the screen. */
export function GymTrackerScreen(props: GymTrackerScreenProps) {
  const hydrated = useHydrated();
  return (
    <div className="relative h-dvh w-full overflow-hidden bg-[#14100E] font-sans text-[#FAF5EE] [color-scheme:dark]">
      {hydrated && <GymTracker key={`${props.userId}:${props.spaceId}`} {...props} />}
    </div>
  );
}
