// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COUNTRY_DWELL_MS,
  createCountryFocusState,
  OCEAN_DWELL_MS,
  stepCountryFocus,
} from '@/engine/globe';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import type { TravelApi } from '../contracts';
import { TravelPlanetScreen } from '../TravelPlanetScreen';
import { readTravelPreferences, TRAVEL_PREFS_KEY } from '../travelPreferences';
import { createTravelStore } from '../travelStore';
import { clearTravelGeographyCache } from '../useTravelGlobe';
import { makeSyntheticUuid, makeTravelScope, makeTravelTripSummary } from './fixtures';

const TODAY = '2026-12-28';

function stubGeoFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        type: 'Topology',
        objects: { countries: { type: 'GeometryCollection', geometries: [] } },
        arcs: [],
      }),
    })),
  );
}

function makeSeededTrips() {
  const scope = makeTravelScope();
  return [
    makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      owner_id: scope.userId,
      space_id: scope.spaceId,
      country_code: 'IS',
      country_name: 'Iceland',
      city: 'Harbor North',
      lat: 64.1466,
      lng: -21.9426,
      start_date: '2024-06-01',
      end_date: '2024-06-10',
    }),
    makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      owner_id: scope.userId,
      space_id: scope.spaceId,
      country_code: 'NO',
      country_name: 'Norway',
      city: 'Fjord Point',
      lat: 59.9139,
      lng: 10.7522,
      start_date: '2025-07-01',
      end_date: '2025-07-15',
    }),
    makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      owner_id: scope.userId,
      space_id: scope.spaceId,
      country_code: 'VC',
      country_name: 'Saint Vincent and the Grenadines',
      city: 'South Harbor',
      lat: 13.1587,
      lng: -61.2248,
      start_date: '2026-08-01',
      end_date: '2026-08-12',
    }),
  ];
}

function makeApi(rows = makeSeededTrips()): TravelApi {
  const scope = makeTravelScope();
  return {
    scope: vi.fn(async () => scope),
    version: vi.fn(async () => 1),
    page: vi.fn(async (s) => ({
      viewerId: s.userId,
      spaceId: s.spaceId,
      rows,
      nextAfterId: null,
    })),
    detail: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    archiveCompleted: vi.fn(),
    unarchive: vi.fn(),
  };
}

beforeEach(() => {
  clearTravelGeographyCache();
  window.localStorage.clear();
  window.sessionStorage.clear();
  stubGeoFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TravelStatsHud & TravelStatsSheet — viewport stats, hysteresis, persistence, and responsive layouts', () => {
  it('renders accurate global metrics, focused country card, accessible long country names, and collapses card over ocean', async () => {
    const scope = makeTravelScope();
    const api = makeApi();
    const store = createTravelStore({ api, getToday: () => TODAY });
    await store.getState().hydrate(scope);

    // 1. Focused on a long-named visited country (Saint Vincent and the Grenadines)
    const viewFocused = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: TODAY,
        viewportMode: 'desktop',
        initialFocusedCountryCode: 'VC',
      }),
    );

    try {
      const globalCard = document.querySelector('[data-testid="travel-global-summary"]');
      expect(globalCard).not.toBeNull();
      expect(globalCard!.textContent).toContain('3'); // 3 countries, 3 cities, 3 trips
      expect(globalCard!.textContent).toContain('km');

      const focusCard = document.querySelector('[data-testid="travel-country-focus-card"]');
      expect(focusCard).not.toBeNull();
      expect(focusCard!.getAttribute('aria-label')).toContain(
        'Saint Vincent and the Grenadines',
      );
      expect(focusCard!.textContent).toContain('Saint Vincent and the Grenadines');
      expect(focusCard!.textContent).toContain('12'); // 12 days in VC
    } finally {
      await viewFocused.unmount();
    }

    // 2. Open ocean collapses the focused country card cleanly
    const viewOcean = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: TODAY,
        viewportMode: 'desktop',
        initialFocusedCountryCode: null,
      }),
    );
    try {
      expect(document.querySelector('[data-testid="travel-country-focus-card"]')).toBeNull();
      expect(document.querySelector('[data-testid="travel-global-summary"]')).not.toBeNull();
    } finally {
      await viewOcean.unmount();
    }
  });

  it('enforces hysteresis before switching focused country or collapsing to ocean', () => {
    let focus = createCountryFocusState(null);

    // First sample of IS starts candidate dwell (must not immediately switch)
    focus = stepCountryFocus(focus, { code: 'IS', confidence: 0.8 }, 1000);
    expect(focus.currentCode).toBeNull();

    // Still under COUNTRY_DWELL_MS -> remains null
    focus = stepCountryFocus(focus, { code: 'IS', confidence: 0.8 }, 1000 + COUNTRY_DWELL_MS - 50);
    expect(focus.currentCode).toBeNull();

    // Reaches COUNTRY_DWELL_MS -> switches to IS
    focus = stepCountryFocus(focus, { code: 'IS', confidence: 0.8 }, 1000 + COUNTRY_DWELL_MS);
    expect(focus.currentCode).toBe('IS');

    // Brief ocean gap shorter than OCEAN_DWELL_MS preserves IS
    focus = stepCountryFocus(focus, { code: null, confidence: 0 }, 2000);
    focus = stepCountryFocus(focus, { code: null, confidence: 0 }, 2000 + OCEAN_DWELL_MS - 100);
    expect(focus.currentCode).toBe('IS');

    // Sustained ocean dwell collapses focus to null
    focus = stepCountryFocus(focus, { code: null, confidence: 0 }, 2000 + OCEAN_DWELL_MS);
    expect(focus.currentCode).toBeNull();
  });

  it('persists hidden statistics across remount using approved presentation preferences', async () => {
    const scope = makeTravelScope();
    const api = makeApi();
    const store = createTravelStore({ api, getToday: () => TODAY });
    await store.getState().hydrate(scope);

    const first = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: TODAY,
        viewportMode: 'desktop',
      }),
    );

    try {
      expect(document.querySelector('[data-testid="travel-global-summary"]')).not.toBeNull();
      await click(byLabel('Hide travel statistics'));
      expect(document.querySelector('[data-testid="travel-global-summary"]')).toBeNull();
      expect(document.querySelector('[data-testid="travel-restore-stats"]')).not.toBeNull();
      expect(readTravelPreferences().statsVisibility).toBe('hidden');
      expect(window.localStorage.getItem(TRAVEL_PREFS_KEY)).not.toBeNull();
    } finally {
      await first.unmount();
    }

    // Remount -> statistics stay hidden
    const second = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: TODAY,
        viewportMode: 'desktop',
      }),
    );

    try {
      expect(document.querySelector('[data-testid="travel-global-summary"]')).toBeNull();
      expect(document.querySelector('[data-testid="travel-restore-stats"]')).not.toBeNull();
    } finally {
      await second.unmount();
    }
  });

  it('expands and collapses the compact mobile summary and supports year & multi-year selection', async () => {
    const scope = makeTravelScope();
    const api = makeApi();
    const store = createTravelStore({ api, getToday: () => TODAY });
    await store.getState().hydrate(scope);

    const view = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: TODAY,
        viewportMode: 'compact',
      }),
    );

    try {
      // Compact mode hides desktop side cards and shows bottom summary bar
      expect(document.querySelector('[data-testid="travel-global-summary"]')).toBeNull();
      const mobileBar = document.querySelector('[data-testid="travel-mobile-summary-bar"]');
      expect(mobileBar).not.toBeNull();
      expect(mobileBar!.textContent).toContain('3 countries');

      // Expand statistics sheet
      await click(byLabel('Expand travel statistics'));
      const sheet = document.querySelector('[data-testid="travel-stats-sheet"]');
      expect(sheet).not.toBeNull();
      expect(sheet!.textContent).toContain('Schengen estimate');

      // Single year selection: 2025 (only Norway, 15 days)
      await click(button('2025'));
      expect(sheet!.textContent).toContain('Norway');
      expect(sheet!.textContent).toContain('15d');

      // Multi-year selection: 2024 to 2025 (Iceland + Norway)
      await click(button('Multi-year'));
      const fromSelect = byLabel('From year') as HTMLSelectElement | null;
      const toSelect = byLabel('To year') as HTMLSelectElement | null;
      expect(fromSelect).not.toBeNull();
      expect(toSelect).not.toBeNull();

      await act(async () => {
        fromSelect!.value = '2024';
        fromSelect!.dispatchEvent(new Event('change', { bubbles: true }));
        toSelect!.value = '2025';
        toSelect!.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(sheet!.textContent).toContain('2024–2025');
      expect(sheet!.textContent).toContain('Iceland');
      expect(sheet!.textContent).toContain('Norway');

      // Collapse sheet back to compact summary
      await click(byLabel('Close travel statistics'));
      expect(document.querySelector('[data-testid="travel-stats-sheet"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
