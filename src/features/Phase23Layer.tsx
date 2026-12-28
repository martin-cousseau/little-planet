'use client';

import './phase23.css';

import { useCallback, useEffect, useState, type ReactNode, type RefObject } from 'react';
import type { WalkGrid } from '@/engine/pathfinding';
import { useWorldStore } from '@/store/worldStore';
import { BuildModeDrawer } from './build/BuildModeDrawer';
import { BuildModeOverlay } from './build/BuildModeOverlay';
import { useBuildStore } from './build/buildStore';
import { GymTrackerModal } from './gym';
import { useLifeStore } from './life/lifeStore';
import { LifeModulesDrawer } from './life/LifeModulesDrawer';
import { PetsDrawer } from './pets/PetsDrawer';
import { PetsLayer } from './pets/PetsLayer';
import { usePetStore } from './pets/petStore';
import { useFeatureUi, type FeaturePanel } from './shared/featureUi';
import { ArmchairIcon, DumbbellIcon, PawIcon, SproutIcon, type IconProps } from './shared/icons';
import type { WorldView } from './shared/worldView';
import { nearestStation, STATION_ACTIONS } from './stations';

const DOCK: { panel: Exclude<FeaturePanel, 'none'>; label: string; icon: (props: IconProps) => ReactNode }[] = [
  { panel: 'build', label: 'Build', icon: ArmchairIcon },
  { panel: 'pets', label: 'Pets', icon: PawIcon },
  { panel: 'life', label: 'Life Hub', icon: SproutIcon },
];

/** Loads everything for whoever is signed in, and forgets it when they leave. */
function useFeatureData(grid: WalkGrid) {
  const spaceId = useWorldStore((state) => state.spaceId);
  const userId = useWorldStore((state) => state.userId);
  const worldId = useWorldStore((state) => state.worldId);

  useEffect(() => {
    useBuildStore.getState().setGrid(grid);
  }, [grid]);

  useEffect(() => {
    const scope = { spaceId, userId, worldId };
    const stores = [useBuildStore.getState(), usePetStore.getState(), useLifeStore.getState()];
    for (const store of stores) void store.hydrate(scope);
    // The partner may have been busy while this tab was away.
    function onVisible() {
      if (document.visibilityState !== 'visible') return;
      for (const store of stores) void store.refresh();
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [spaceId, userId, worldId]);

  // The journal of one player must never be there for the next.
  useEffect(() => () => {
    useBuildStore.getState().reset();
    usePetStore.getState().reset();
    useLifeStore.getState().reset();
    useFeatureUi.getState().close();
  }, []);
}

/** Opens the module that belongs to the place where the player stands. */
function StationPill() {
  const station = useWorldStore((state) => nearestStation(state.localPlayer));
  const open = useFeatureUi((state) => state.open);
  if (!station) return null;
  const { label, panel, tab } = STATION_ACTIONS[station];
  return (
    <button
      key={station}
      type="button"
      onClick={() => open(panel, tab)}
      className="lp-glass-pill lp-arrive pointer-events-auto absolute left-1/2 z-10 flex h-10 -translate-x-1/2 items-center rounded-full px-4 text-[13px] font-semibold hover:bg-[var(--lp-glass-bg-hover)]"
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
  grid: WalkGrid;
}

/**
 * Build mode, pets, life modules and the full-screen gym tracker, in one piece.
 * Mount it inside the element that takes the camera gestures, after the canvas
 * and the touch stick.
 */
export function Phase23Layer({ rendererRef, grid }: Phase23LayerProps) {
  const panel = useFeatureUi((state) => state.panel);
  const open = useFeatureUi((state) => state.open);
  const close = useFeatureUi((state) => state.close);
  const [gymOpen, setGymOpen] = useState(false);
  const spaceId = useWorldStore((state) => state.spaceId);
  const userId = useWorldStore((state) => state.userId);
  // Chat is the one HUD sheet that leaves room for the rest.
  const hudSheetOpen = useWorldStore(
    (state) => state.activeSheet !== 'none' && state.activeSheet !== 'chat',
  );
  useFeatureData(grid);

  // The HUD has sheets of its own. The one that was opened last stays.
  useEffect(() => {
    if (hudSheetOpen) {
      close();
      setGymOpen(false);
    }
  }, [close, hudSheetOpen]);
  useEffect(() => {
    if (panel !== 'none') {
      setGymOpen(false);
      useWorldStore.getState().setActiveSheet('none');
    }
  }, [panel]);
  useEffect(() => {
    if (gymOpen) {
      close();
      useWorldStore.getState().setActiveSheet('none');
    }
  }, [close, gymOpen]);

  useEffect(() => {
    if (panel !== 'build') return;
    useBuildStore.getState().enter();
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

  return (
    <>
      <div className="pointer-events-none absolute inset-0 isolate z-[1] overflow-hidden">
        <BuildModeOverlay view={rendererRef} grid={grid}>
          <PetsLayer grid={grid} interactive={panel !== 'build'} />
        </BuildModeOverlay>
      </div>

      {!hudSheetOpen && (
        <nav
          aria-label="World tools"
          className="lp-glass-pill absolute top-1/2 z-10 flex -translate-y-1/2 flex-col gap-0.5 rounded-full p-1"
          style={{ left: 'calc(var(--safe-left) + 14px)' }}
        >
          {DOCK.map(({ panel: target, label, icon: Icon }) => (
            <button
              key={target}
              type="button"
              onClick={() => toggle(target)}
              aria-expanded={panel === target}
              aria-label={label}
              title={label}
              className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] aria-expanded:bg-[var(--lp-cream)] aria-expanded:text-[var(--lp-espresso)]"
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
            className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] aria-expanded:bg-[var(--lp-cream)] aria-expanded:text-[var(--lp-espresso)]"
          >
            <DumbbellIcon />
          </button>
        </nav>
      )}
      {panel === 'none' && !hudSheetOpen && !gymOpen && <StationPill />}

      {panel === 'build' && <BuildModeDrawer onClose={close} />}
      {panel === 'pets' && <PetsDrawer onClose={close} />}
      {panel === 'life' && <LifeModulesDrawer onClose={close} />}
      <GymTrackerModal
        isOpen={gymOpen}
        onClose={() => setGymOpen(false)}
        userId={userId ?? undefined}
        spaceId={spaceId ?? undefined}
      />
    </>
  );
}
