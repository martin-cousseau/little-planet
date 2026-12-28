// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { metadata as travelPageMetadata } from '../../../../app/travel/page';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { notifyAuthChange } from '@/lib/supabase/client';
import {
  travelTripSchema,
  travelTripSummarySchema,
  type TravelApi,
  type TravelScope,
} from '../contracts';
import { TravelPlanetScreen } from '../TravelPlanetScreen';
import { TRAVEL_PREFS_KEY } from '../travelPreferences';
import { createTravelStore } from '../travelStore';
import { clearTravelGeographyCache } from '../useTravelGlobe';
import {
  makeSyntheticUuid,
  makeTravelScope,
  makeTravelTrip,
  makeTravelTripSummary,
  SYNTHETIC_ALT_SPACE_ID,
  SYNTHETIC_JOURNEY_REF,
  SYNTHETIC_OTHER_USER_ID,
} from './fixtures';

const TODAY = '2026-12-28';

beforeEach(() => {
  clearTravelGeographyCache();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Travel Planet privacy and storage guarantees', () => {
  it('never writes trip data to localStorage or sessionStorage, saving only approved presentation preferences', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      // Ensure no external geographic API requests include coordinates
      expect(url.startsWith('/assets/travel/geo/')).toBe(true);
      expect(url).not.toMatch(/lat=|lng=|64\.1466|-21\.9426/);
      return {
        ok: true,
        json: async () => ({
          type: 'Topology',
          objects: { countries: { type: 'GeometryCollection', geometries: [] } },
          arcs: [],
        }),
      } as Response;
    });
    vi.stubGlobal('fetch', fetchSpy);

    const scope = makeTravelScope();
    const privateTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      owner_id: scope.userId,
      space_id: scope.spaceId,
      country_code: 'IS',
      city: 'Confidential Harbor',
      lat: 64.1466,
      lng: -21.9426,
      start_date: '2026-06-01',
      end_date: '2026-06-10',
    });

    const api: TravelApi = {
      scope: vi.fn(async () => scope),
      version: vi.fn(async () => 1),
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: [privateTrip],
        nextAfterId: null,
      })),
      detail: vi.fn(async () =>
        makeTravelTrip({
          ...privateTrip,
          notes: 'Ultra private note text',
        }),
      ),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      archiveCompleted: vi.fn(),
      unarchive: vi.fn(),
    };

    const store = createTravelStore({ api, getToday: () => TODAY });
    await store.getState().hydrate(scope);

    // Notes MUST NOT be fetched during hydration or summary display
    expect(api.detail).not.toHaveBeenCalled();

    const view = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: TODAY,
        viewportMode: 'desktop',
        initialFocusedCountryCode: 'IS',
      }),
    );

    try {
      // Notes still not fetched until user explicitly opens details
      expect(api.detail).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toContain('Ultra private note text');

      // Toggle a presentation preference -> writes ONLY TRAVEL_PREFS_KEY
      await click(byLabel('Hide travel statistics'));
      await click(byLabel('Show travel statistics'));

      expect(window.sessionStorage.length).toBe(0);
      expect(window.localStorage.length).toBe(1);
      expect(window.localStorage.key(0)).toBe(TRAVEL_PREFS_KEY);

      const storedRaw = window.localStorage.getItem(TRAVEL_PREFS_KEY) ?? '';
      for (const forbidden of [
        privateTrip.id,
        scope.userId,
        scope.spaceId,
        'Confidential Harbor',
        'Ultra private note text',
        '2026-06-01',
        '64.1466',
        '-21.9426',
        'IS',
      ]) {
        expect(storedRaw).not.toContain(forbidden);
      }

      // Open details -> notes fetched on demand once
      await click(byLabel('Open Travel menu'));
      await click(button('Manage trips'));
      await click(byLabel('Inspect Confidential Harbor, Iceland'));
      await vi.waitFor(() => {
        expect(api.detail).toHaveBeenCalledTimes(1);
        expect(document.body.textContent).toContain('Ultra private note text');
      });

      // Verify URL and metadata contain zero travel records
      expect(window.location.href).not.toContain(privateTrip.id);
      expect(window.location.href).not.toContain('Confidential');
      const metaSerialized = JSON.stringify(travelPageMetadata);
      expect(metaSerialized).not.toContain('Confidential');
      expect(travelPageMetadata.robots).toEqual({ index: false, follow: false });
    } finally {
      await view.unmount();
    }
  });

  it('rejects restricted source_fields and external_ref columns from reaching browser state', () => {
    const summary = makeTravelTripSummary();
    expect(
      travelTripSummarySchema.safeParse({
        ...summary,
        source_fields: { imported: true },
      }).success,
    ).toBe(false);
    expect(
      travelTripSummarySchema.safeParse({
        ...summary,
        external_ref: SYNTHETIC_JOURNEY_REF,
      }).success,
    ).toBe(false);

    const detail = makeTravelTrip();
    expect(
      travelTripSchema.safeParse({
        ...detail,
        source_fields: { raw: 'secret' },
      }).success,
    ).toBe(false);
    expect(
      travelTripSchema.safeParse({
        ...detail,
        external_ref: SYNTHETIC_JOURNEY_REF,
      }).success,
    ).toBe(false);
  });

  it('clears all rendered private data immediately when switching accounts', async () => {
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

    const scopeA = makeTravelScope();
    const scopeB: TravelScope = {
      userId: SYNTHETIC_OTHER_USER_ID,
      spaceId: SYNTHETIC_ALT_SPACE_ID,
    };

    const tripA = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      owner_id: scopeA.userId,
      space_id: scopeA.spaceId,
      country_code: 'IS',
      city: 'Account A Harbor',
    });
    const tripB = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      owner_id: scopeB.userId,
      space_id: scopeB.spaceId,
      country_code: 'NZ',
      city: 'Account B Cove',
    });

    let activeScope = scopeA;
    const api: TravelApi = {
      scope: vi.fn(async () => activeScope),
      version: vi.fn(async () => 1),
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: s.userId === scopeA.userId ? [tripA] : [tripB],
        nextAfterId: null,
      })),
      detail: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      archiveCompleted: vi.fn(),
      unarchive: vi.fn(),
    };

    const view = await mount(
      createElement(TravelPlanetScreen, {
        api,
        disableRealtime: true,
        today: TODAY,
        viewportMode: 'desktop',
        initialFocusedCountryCode: 'IS',
      }),
    );

    try {
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('Account A Harbor');
      });

      // Switch account -> Account A private city vanishes immediately
      activeScope = scopeB;
      await act(async () => {
        notifyAuthChange();
      });

      await vi.waitFor(() => {
        expect(document.body.textContent).not.toContain('Account A Harbor');
      });
    } finally {
      await view.unmount();
    }
  });
});
