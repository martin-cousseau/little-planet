'use client';

import './phase23.css';

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { WalkGrid } from '@/engine/pathfinding';
import type { HubStation } from '@/engine/sunlitHubLevel';
import { useWorldStore } from '@/store/worldStore';
import { BuildModeDrawer } from './build/BuildModeDrawer';
import { BuildModeOverlay } from './build/BuildModeOverlay';
import { useBuildStore } from './build/buildStore';
import { levelIdAt } from './build/layoutWorld';
import { GymTrackerModal } from './gym';
import { DailyCheckInPrompt } from './life/DailyCheckInPrompt';
import { useLifeStore } from './life/lifeStore';
import { LifeModulesDrawer } from './life/LifeModulesDrawer';
import { useMoodStore } from './mood/moodStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { PetsDrawer } from './pets/PetsDrawer';
import { usePetStore } from './pets/petStore';
import { MapPinsOverlay, PinPlacementUi, usePinStore } from './pins';
import { usePlanetRewardsStore } from './rewards/checkinRewards';
import { requestScopedBalanceRefresh } from './rewards/rewardsSync';
import { useFeatureUi, type FeaturePanel } from './shared/featureUi';
import { ArmchairIcon, DumbbellIcon, PawIcon, SproutIcon, type IconProps } from './shared/icons';
import type { WorldView } from './shared/worldView';
import { nearestStation, STATION_ACTIONS } from './stations';

const DOCK: { panel: Exclude<FeaturePanel, 'none'>; label: string; icon: (props: IconProps) => ReactNode }[] = [
  { panel: 'build', label: 'Build', icon: ArmchairIcon },
  { panel: 'pets', label: 'Pets', icon: PawIcon },
  { panel: 'life', label: 'Life Hub', icon: SproutIcon },
];

const NO_STATIONS: readonly HubStation[] = [];

/** Low-frequency foreground fallback refresh covering missed hints or standalone Gym sessions. */
const REWARDS_FOREGROUND_REFRESH_MS = 60_000;

/** Loads everything for whoever is signed in, and forgets it when they leave. */
function useFeatureData(grid: WalkGrid | null) {
  const spaceId = useWorldStore((state) => state.spaceId);
  const userId = useWorldStore((state) => state.userId);
  const worldId = useWorldStore((state) => state.worldId);

  useEffect(() => {
    if (grid) useBuildStore.getState().setGrid(grid);
  }, [grid]);

  useEffect(() => {
    const scope = { spaceId, userId, worldId };
    void useBuildStore.getState().hydrate(scope);
    void usePetStore.getState().hydrate(scope, { sweepStale: true });
    void useLifeStore.getState().hydrate(scope);
    void useMoodStore.getState().hydrate({ spaceId, userId });
    void useTasksStore.getState().hydrate({ spaceId, userId });
    void usePinStore.getState().hydrate({ spaceId, userId });
    usePetStore.getState().registerPetInteractionHook((petId, eventId) => {
      void useMoodStore.getState().recordPet(petId, eventId);
    });
    usePlanetRewardsStore.getState().syncLocalGymBalance();
    // The partner may have been busy while this tab was away.
    function onVisible() {
      if (document.visibilityState !== 'visible') return;
      void useBuildStore.getState().refresh();
      void usePetStore.getState().sweepStaleAndRefresh();
      void useLifeStore.getState().refresh();
      void useMoodStore.getState().refresh();
      void useTasksStore.getState().refresh();
      usePinStore.getState().pruneExpired();
      void usePinStore.getState().refresh();
    }
    function onFocus() {
      if (document.visibilityState !== 'visible') return;
      if (spaceId && userId) {
        requestScopedBalanceRefresh(spaceId);
        void usePetStore.getState().sweepStaleAndRefresh();
      }
    }
    function onOnline() {
      if (spaceId && userId) {
        requestScopedBalanceRefresh(spaceId);
        void useBuildStore.getState().refresh();
        void usePetStore.getState().sweepStaleAndRefresh();
        void useMoodStore.getState().refresh();
        void usePinStore.getState().refresh();
      }
    }
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    const fallbackTimer =
      spaceId && userId
        ? window.setInterval(() => {
            if (document.visibilityState !== 'visible') return;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
            requestScopedBalanceRefresh(spaceId);
            void usePetStore.getState().sweepStaleAndRefresh();
            // Recover pins from every space member if a Realtime packet was missed.
            void usePinStore.getState().refresh();
          }, REWARDS_FOREGROUND_REFRESH_MS)
        : undefined;
    return () => {
      usePetStore.getState().registerPetInteractionHook(null);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      if (fallbackTimer !== undefined) window.clearInterval(fallbackTimer);
    };
  }, [spaceId, userId, worldId]);

  // The journal of one player must never be there for the next.
  useEffect(() => () => {
    useBuildStore.getState().reset();
    usePetStore.getState().reset();
    useLifeStore.getState().reset();
    useMoodStore.getState().reset();
    useTasksStore.getState().reset();
    usePinStore.getState().reset();
    useFeatureUi.getState().close();
  }, []);
}

/** Opens the module that belongs to the place where the player stands. */
function StationPill({ stations }: { stations: readonly HubStation[] }) {
  const station = useWorldStore((state) => nearestStation(stations, state.localPlayer));
  const open = useFeatureUi((state) => state.open);
  if (!station) return null;
  const { label, panel, tab } = STATION_ACTIONS[station];
  return (
    <button
      key={station}
      type="button"
      onClick={() => open(panel, tab)}
      className="lp-glass-pill lp-arrive pointer-events-auto absolute left-1/2 z-10 flex h-11 -translate-x-1/2 items-center rounded-full px-4 text-[13px] font-semibold hover:bg-[var(--lp-glass-bg-hover)] sm:h-10"
      // Above the chat bar and the status line on its left.
      style={{ bottom: 'calc(var(--safe-bottom) + 108px)' }}
    >
      {label}
    </button>
  );
}

export interface Phase23LayerProps {
  /** Null until the stage has mounted its renderer. */
  rendererRef: RefObject<WorldView | null>;
  /** Null until it is known how the space has arranged its room. */
  grid: WalkGrid | null;
  /** The places in the room that open a module. */
  stations?: readonly HubStation[];
  /** True while the character inspector card is open in WorldStage. */
  inspectorOpen?: boolean;
  /** True while the loading or retry screen covers the room. */
  roomCovered?: boolean;
}

/**
 * Build mode, pets, life modules and the full-screen gym tracker, in one piece.
 * Mount it inside the element that takes the camera gestures, after the canvas
 * and the touch stick.
 */
export function Phase23Layer({
  rendererRef,
  grid,
  stations = NO_STATIONS,
  inspectorOpen = false,
  roomCovered = false,
}: Phase23LayerProps) {
  const panel = useFeatureUi((state) => state.panel);
  const open = useFeatureUi((state) => state.open);
  const close = useFeatureUi((state) => state.close);
  const [gymOpen, setGymOpen] = useState(false);
  const wasGymOpenRef = useRef(false);
  const lifeHubButtonRef = useRef<HTMLButtonElement | null>(null);
  const buildButtonRef = useRef<HTMLButtonElement | null>(null);
  const pinPlacementMode = usePinStore((state) => state.placementMode);
  const spaceId = useWorldStore((state) => state.spaceId);
  const userId = useWorldStore((state) => state.userId);
  // Chat is the one HUD sheet that leaves room for the rest.
  const hudSheetOpen = useWorldStore(
    (state) => state.activeSheet !== 'none' && state.activeSheet !== 'chat',
  );
  useFeatureData(grid);

  // Refresh the shared or guest-preview coin balance whenever the Gym modal closes.
  useEffect(() => {
    if (wasGymOpenRef.current && !gymOpen) {
      const rewards = usePlanetRewardsStore.getState();
      if (rewards.mode === 'remote') {
        void rewards.refresh();
      } else {
        rewards.syncLocalGymBalance();
      }
    }
    wasGymOpenRef.current = gymOpen;
  }, [gymOpen]);

  // Gives way to whatever opens after it.
  const gymCovered = hudSheetOpen || panel !== 'none';
  const [wasGymCovered, setWasGymCovered] = useState(gymCovered);
  if (gymCovered !== wasGymCovered) {
    setWasGymCovered(gymCovered);
    if (gymCovered) setGymOpen(false);
  }

  // The HUD has sheets of its own. The one that was opened last stays.
  useEffect(() => {
    if (hudSheetOpen) {
      close();
      usePinStore.getState().exitPlacementMode();
    }
  }, [close, hudSheetOpen]);
  useEffect(() => {
    if (panel !== 'none') {
      usePinStore.getState().exitPlacementMode();
      useWorldStore.getState().setActiveSheet('none');
      useTasksStore.getState().setQuickAddOpen(false);
    }
  }, [panel]);
  useEffect(() => {
    if (gymOpen) {
      close();
      usePinStore.getState().exitPlacementMode();
      useWorldStore.getState().setActiveSheet('none');
      useTasksStore.getState().setQuickAddOpen(false);
    }
  }, [close, gymOpen]);

  useEffect(() => {
    if (panel !== 'build') return;
    // The floor that the player stands on comes first.
    useBuildStore.getState().enter(levelIdAt(useWorldStore.getState().localPlayer.z));
    void useBuildStore.getState().refresh();
    return () => useBuildStore.getState().done();
  }, [panel]);

  const toggle = useCallback(
    (next: Exclude<FeaturePanel, 'none'>) => (panel === next ? close() : open(next)),
    [close, open, panel],
  );

  const toggleGym = useCallback(() => {
    setGymOpen((wasOpen) => !wasOpen);
  }, []);

  const closeLife = useCallback(() => {
    if (useFeatureUi.getState().panel === 'life') close();
  }, [close]);

  return (
    <>
      <div className="pointer-events-none absolute inset-0 isolate z-[1] overflow-hidden">
        {grid && <BuildModeOverlay view={rendererRef} grid={grid} />}
        {grid && <MapPinsOverlay view={rendererRef} grid={grid} />}
      </div>

      {!hudSheetOpen && (
        <nav
          aria-label="World tools"
          // Build mode needs the whole map, and has a way out of its own.
          className={`lp-glass-pill absolute top-1/2 z-10 flex -translate-y-1/2 flex-col gap-0.5 rounded-full p-1 ${
            panel === 'build' ? 'invisible' : ''}`}
          style={{ left: 'calc(var(--safe-left) + 14px)' }}
        >
          {DOCK.map(({ panel: target, label, icon: Icon }) => (
            <button
              key={target}
              ref={target === 'life' ? lifeHubButtonRef : target === 'build' ? buildButtonRef : undefined}
              type="button"
              onClick={() => toggle(target)}
              aria-expanded={panel === target}
              aria-label={label}
              title={label}
              className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] aria-expanded:bg-[var(--lp-cream)] aria-expanded:text-[var(--lp-espresso)] sm:h-10 sm:w-10"
            >
              <Icon />
            </button>
          ))}
          <button
            type="button"
            onClick={toggleGym}
            aria-expanded={gymOpen}
            aria-label="Gym"
            title="Gym"
            className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] aria-expanded:bg-[var(--lp-cream)] aria-expanded:text-[var(--lp-espresso)] sm:h-10 sm:w-10"
          >
            <DumbbellIcon />
          </button>
        </nav>
      )}
      {panel === 'none' && !hudSheetOpen && !gymOpen && !pinPlacementMode && <StationPill stations={stations} />}

      {grid && <PinPlacementUi view={rendererRef} grid={grid} />}

      {panel === 'build' && <BuildModeDrawer view={rendererRef} openerRef={buildButtonRef} onClose={close} />}
      {panel === 'pets' && <PetsDrawer onClose={close} />}
      {panel === 'life' && (
        <LifeModulesDrawer onClose={closeLife} fallbackFocusRef={lifeHubButtonRef} />
      )}
      {/* A modal here would hide what went wrong with the room, and the way to try again. */}
      <DailyCheckInPrompt blocked={gymOpen || inspectorOpen || roomCovered} />
      <GymTrackerModal
        isOpen={gymOpen}
        onClose={() => setGymOpen(false)}
        userId={userId ?? undefined}
        spaceId={spaceId ?? undefined}
      />
    </>
  );
}
