// @vitest-environment happy-dom
import { RouterContext } from 'next/dist/shared/lib/router-context.shared-runtime';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { buildWalkGrid } from '@/engine/pathfinding';
import { STATION_ACTIONS } from '@/features/stations';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { useFeatureUi } from '@/features/shared/featureUi';
import {
  clearSunlitReturnPosition,
  consumeSunlitReturnPosition,
  peekSunlitReturnPosition,
  rememberSunlitReturnPosition,
  SUNLIT_RETURN_TTL_MS,
} from '@/features/travel/travelNavigation';
import { TravelPlanetScreen } from '@/features/travel/TravelPlanetScreen';
import { clearTravelGeographyCache } from '@/features/travel/useTravelGlobe';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { EspressoHud } from '../EspressoHud';

function makeMockRouter() {
  return {
    basePath: '',
    pathname: '/',
    route: '/',
    asPath: '/',
    query: {},
    push: vi.fn().mockResolvedValue(true),
    replace: vi.fn().mockResolvedValue(true),
    reload: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn().mockResolvedValue(undefined),
    beforePopState: vi.fn(),
    events: {
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
    },
    isFallback: false,
    isLocaleDomain: false,
    isReady: true,
    isPreview: false,
  };
}

function makeSimpleGrid() {
  const heightmap = [
    [0, 0, 0, 0],
    [0, 1, 1, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const grid = buildWalkGrid(4, 4, heightmap);
  grid.tiles[3]![3]!.walkable = false;
  return grid;
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
  useFeatureUi.getState().close();
  useTasksStore.getState().setQuickAddOpen(false);
  clearSunlitReturnPosition();
  clearTravelGeographyCache();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearSunlitReturnPosition();
});

describe('Travel Planet Hub Switcher navigation and return lifecycle', () => {
  it('renders Travel Planet as a Next.js /travel link with its NB3 emblem while keeping existing hubs intact', async () => {
    const router = makeMockRouter();
    useFeatureUi.getState().open('life', 'trips');
    useTasksStore.getState().setQuickAddOpen(true);

    const view = await mount(
      createElement(
        RouterContext.Provider,
        { value: router as never },
        createElement(EspressoHud),
      ),
    );

    try {
      const hubTrigger = byLabel('Switch world hub: Sunlit Conservatory');
      expect(hubTrigger).not.toBeNull();
      await click(hubTrigger);

      const dialog = byLabel('Switch world hub');
      expect(dialog).not.toBeNull();

      // Travel Planet renders as an anchor link to /travel with crisp <img> emblem.
      const travelLink = dialog!.querySelector<HTMLAnchorElement>('a[href="/travel"]');
      expect(travelLink).not.toBeNull();
      expect(travelLink!.textContent).toContain('Travel Planet');
      expect(travelLink!.textContent).toContain('Your journeys around Earth');

      const emblem = travelLink!.querySelector<HTMLImageElement>('img');
      expect(emblem).not.toBeNull();
      expect(emblem!.getAttribute('src')).toBe('/assets/travel/ui/travel-planet.png');

      // Existing hubs keep emoji icons and disabled coming-soon state.
      const buttons = [...dialog!.querySelectorAll('button')];
      const sunlitBtn = buttons.find((btn) => btn.textContent?.includes('Sunlit Conservatory'));
      const loftBtn = buttons.find((btn) => btn.textContent?.includes('Our Loft'));
      expect(sunlitBtn).toBeDefined();
      expect(sunlitBtn!.getAttribute('aria-current')).toBe('location');
      expect(sunlitBtn!.querySelector('img')).toBeNull();
      expect(loftBtn).toBeDefined();
      expect(loftBtn!.disabled).toBe(true);

      // Clicking Travel Planet triggers onNavigate: captures return snapshot, closes overlays,
      // and keeps Sunlit Conservatory as the active isometric hub ID.
      await click(travelLink);

      expect(router.push).toHaveBeenCalledWith(
        '/travel',
        '/travel',
        expect.objectContaining({ scroll: true }),
      );
      expect(useWorldStore.getState().currentHubId).toBe('university-atrium');
      expect(useWorldStore.getState().activeSheet).toBe('none');
      expect(useFeatureUi.getState().panel).toBe('none');
      expect(useTasksStore.getState().isQuickAddOpen).toBe(false);
      expect(peekSunlitReturnPosition()).not.toBeNull();

      // Never writes return snapshot to localStorage or sessionStorage.
      expect(window.localStorage.length).toBe(0);
      expect(window.sessionStorage.length).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  it('brings a player back to the floor below the mezzanine, not on top of it', () => {
    const { grid } = createAtriumWorld();
    const context = { userId: 'user-a', spaceId: 'space-a', worldId: 'world-a' };
    for (const z of [0, 4.899]) {
      rememberSunlitReturnPosition({ ...context, x: 12.5, y: 13.5, z, capturedAt: 1000 });
      expect(consumeSunlitReturnPosition({ ...context, grid, nowMs: 2000 }))
        .toEqual({ x: 12.5, y: 13.5, z: expect.closeTo(z, 3) });
    }
  });

  it('validates and consumes the one-use Sunlit return position snapshot strictly', () => {
    const grid = makeSimpleGrid();
    const baseTime = 1_700_000_000_000;

    // Valid snapshot consumes once with exact tile elevation, then returns null.
    rememberSunlitReturnPosition({
      userId: 'user-a',
      spaceId: 'space-a',
      worldId: 'world-a',
      x: 1.5,
      y: 1.5,
      capturedAt: baseTime,
    });
    expect(
      consumeSunlitReturnPosition({
        userId: 'user-a',
        spaceId: 'space-a',
        worldId: 'world-a',
        grid,
        nowMs: baseTime + 5000,
      }),
    ).toEqual({ x: 1.5, y: 1.5, z: 1 });
    expect(
      consumeSunlitReturnPosition({
        userId: 'user-a',
        spaceId: 'space-a',
        worldId: 'world-a',
        grid,
        nowMs: baseTime + 6000,
      }),
    ).toBeNull();

    // Rejects wrong user, wrong space, and wrong world.
    for (const mismatch of [
      { userId: 'user-other', spaceId: 'space-a', worldId: 'world-a' },
      { userId: 'user-a', spaceId: 'space-other', worldId: 'world-a' },
      { userId: 'user-a', spaceId: 'space-a', worldId: 'world-other' },
    ]) {
      rememberSunlitReturnPosition({
        userId: 'user-a',
        spaceId: 'space-a',
        worldId: 'world-a',
        x: 1.5,
        y: 1.5,
        capturedAt: baseTime,
      });
      expect(
        consumeSunlitReturnPosition({ ...mismatch, grid, nowMs: baseTime + 1000 }),
      ).toBeNull();
      // Cleared after rejected consumption so stale state cannot linger.
      expect(peekSunlitReturnPosition()).toBeNull();
    }

    // Rejects expired snapshot.
    rememberSunlitReturnPosition({
      userId: 'user-a',
      spaceId: 'space-a',
      worldId: 'world-a',
      x: 1.5,
      y: 1.5,
      capturedAt: baseTime,
    });
    expect(
      consumeSunlitReturnPosition({
        userId: 'user-a',
        spaceId: 'space-a',
        worldId: 'world-a',
        grid,
        nowMs: baseTime + SUNLIT_RETURN_TTL_MS + 1,
      }),
    ).toBeNull();

    // Rejects unwalkable destination tile.
    rememberSunlitReturnPosition({
      userId: 'user-a',
      spaceId: 'space-a',
      worldId: 'world-a',
      x: 3.5,
      y: 3.5,
      capturedAt: baseTime,
    });
    expect(
      consumeSunlitReturnPosition({
        userId: 'user-a',
        spaceId: 'space-a',
        worldId: 'world-a',
        grid,
        nowMs: baseTime + 1000,
      }),
    ).toBeNull();
  });

  it('mounts TravelPlanetScreen with direct return link to Sunlit and cleans up cleanly on unmount', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          type: 'Topology',
          objects: {
            countries: {
              type: 'GeometryCollection',
              geometries: [],
            },
          },
          arcs: [],
        }),
      }),
    );

    const view = await mount(createElement(TravelPlanetScreen));
    try {
      const backLink = byLabel('Return to Sunlit Conservatory') as HTMLAnchorElement | null;
      expect(backLink).not.toBeNull();
      expect(backLink!.getAttribute('href')).toBe('/');

      expect(document.querySelector('[data-testid="travel-globe-canvas"]')).not.toBeNull();
      expect(byLabel('Zoom in')).not.toBeNull();
      expect(byLabel('Zoom out')).not.toBeNull();
      expect(byLabel('Reset globe view')).not.toBeNull();
    } finally {
      await view.unmount();
    }

    expect(document.querySelector('[data-testid="travel-globe-canvas"]')).toBeNull();
  });

  it('keeps the existing Life Hub Trips planner intact and avoids duplicate canvas simulations across mount/unmount', async () => {
    // Existing world_portal station still opens the shared Life Hub Trips planner (spec Section 1.4).
    expect(STATION_ACTIONS.world_portal).toBeDefined();
    expect(STATION_ACTIONS.world_portal.panel).toBe('life');
    expect(STATION_ACTIONS.world_portal.tab).toBe('trips');

    // Opening Life Hub Trips remains functional independently of Travel Planet.
    useFeatureUi.getState().open('life', 'trips');
    expect(useFeatureUi.getState().panel).toBe('life');
    expect(useFeatureUi.getState().lifeTab).toBe('trips');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          type: 'Topology',
          objects: { countries: { type: 'GeometryCollection', geometries: [] } },
          arcs: [],
        }),
      }),
    );

    // Sequential mount/unmount leaves zero orphaned globe canvases.
    const first = await mount(createElement(TravelPlanetScreen, { disableRealtime: true }));
    expect(document.querySelectorAll('[data-testid="travel-globe-canvas"]')).toHaveLength(1);
    await first.unmount();
    expect(document.querySelectorAll('[data-testid="travel-globe-canvas"]')).toHaveLength(0);

    const second = await mount(createElement(TravelPlanetScreen, { disableRealtime: true }));
    expect(document.querySelectorAll('[data-testid="travel-globe-canvas"]')).toHaveLength(1);
    await second.unmount();
    expect(document.querySelectorAll('[data-testid="travel-globe-canvas"]')).toHaveLength(0);
  });
});
