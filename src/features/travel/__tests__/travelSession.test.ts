// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, click, mount } from '@/features/shared/__tests__/dom';
import { notifyAuthChange, RequestError } from '@/lib/supabase/client';
import type { TravelApi, TravelScope, TravelTripSummary } from '../contracts';
import { TravelPlanetScreen } from '../TravelPlanetScreen';
import { clearTravelGeographyCache } from '../useTravelGlobe';
import {
  makeSyntheticUuid,
  makeTravelScope,
  makeTravelTrip,
  makeTravelTripSummary,
  SYNTHETIC_ALT_SPACE_ID,
  SYNTHETIC_OTHER_USER_ID,
} from './fixtures';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function stubGeoFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/assets/travel/geo/')) {
        return {
          ok: true,
          json: async () => ({
            type: 'Topology',
            objects: { countries: { type: 'GeometryCollection', geometries: [] } },
            arcs: [],
          }),
        } as Response;
      }
      // AuthGate passkey check fallback
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: { message: 'Not found' } }),
      } as Response;
    }),
  );
}

function makeApi(overrides: Partial<TravelApi> = {}): TravelApi {
  return {
    scope: vi.fn(async () => makeTravelScope()),
    version: vi.fn(async () => 1),
    page: vi.fn(async (s) => ({
      viewerId: s.userId,
      spaceId: s.spaceId,
      rows: [],
      nextAfterId: null,
    })),
    detail: vi.fn(async (s, id) =>
      makeTravelTrip({ id, owner_id: s.userId, space_id: s.spaceId }),
    ),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    archiveCompleted: vi.fn(),
    unarchive: vi.fn(),
    ...overrides,
  };
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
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
  setVisibility('visible');
});

describe('travelSession — direct route authentication, preview, membership, and race safety', () => {
  it('shows AuthGate when visiting /travel directly while signed out', async () => {
    const api = makeApi({
      scope: vi.fn(async () => {
        throw new RequestError(401, 'Authentication required.', 'AUTH_REQUIRED');
      }),
    });

    const view = await mount(
      createElement(TravelPlanetScreen, { api, disableRealtime: true, today: '2026-12-28' }),
    );
    try {
      expect(document.querySelector('#auth-gate-title')).not.toBeNull();
      expect(document.querySelector('[data-testid="travel-globe-canvas"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('shows a read-only globe preview when Supabase is not configured', async () => {
    const api = makeApi({
      scope: vi.fn(async () => {
        throw new RequestError(503, 'Not configured', 'SUPABASE_NOT_CONFIGURED');
      }),
    });

    const view = await mount(
      createElement(TravelPlanetScreen, { api, disableRealtime: true, today: '2026-12-28' }),
    );
    try {
      const banner = document.querySelector('[data-testid="travel-preview-banner"]');
      expect(banner).not.toBeNull();
      expect(banner!.textContent).toContain('Read-only globe preview');
      expect(document.querySelector('[data-testid="travel-globe-canvas"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('shows a setup action linking to / when the signed-in user has no space membership', async () => {
    const api = makeApi({
      scope: vi.fn(async () => null),
    });

    const view = await mount(
      createElement(TravelPlanetScreen, { api, disableRealtime: true, today: '2026-12-28' }),
    );
    try {
      const card = document.querySelector('[data-testid="travel-no-space-card"]');
      expect(card).not.toBeNull();
      const setupLink = card!.querySelector<HTMLAnchorElement>('a[href="/"]');
      expect(setupLink).not.toBeNull();
      expect(setupLink!.textContent).toContain('Set up your planet');
    } finally {
      await view.unmount();
    }
  });

  it('immediately invalidates old private state on auth change and clears rendered private data on session expiration', async () => {
    const scopeA = makeTravelScope();
    const tripA = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      owner_id: scopeA.userId,
      space_id: scopeA.spaceId,
      country_code: 'IS',
      city: 'Secret Fjord Town',
    });

    let signedOut = false;
    const api = makeApi({
      scope: vi.fn(async () => {
        if (signedOut) {
          throw new RequestError(401, 'Session expired', 'AUTH_REQUIRED');
        }
        return scopeA;
      }),
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: [tripA],
        nextAfterId: null,
      })),
    });

    const view = await mount(
      createElement(TravelPlanetScreen, {
        api,
        disableRealtime: true,
        today: '2026-12-28',
        viewportMode: 'desktop',
        initialFocusedCountryCode: 'IS',
      }),
    );

    try {
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('Secret Fjord Town');
      });

      // Trigger auth change -> signed out
      signedOut = true;
      await act(async () => {
        notifyAuthChange();
      });

      await vi.waitFor(() => {
        expect(document.querySelector('#auth-gate-title')).not.toBeNull();
      });
      expect(document.body.textContent).not.toContain('Secret Fjord Town');
    } finally {
      await view.unmount();
    }
  });

  it('refreshes scope on visibility restoration and prevents previous auth requests from winning a race', async () => {
    const scopeA = makeTravelScope();
    const scopeB: TravelScope = {
      userId: SYNTHETIC_OTHER_USER_ID,
      spaceId: SYNTHETIC_ALT_SPACE_ID,
    };

    const tripA: TravelTripSummary = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      owner_id: scopeA.userId,
      space_id: scopeA.spaceId,
      country_code: 'IS',
      city: 'Alpha City',
    });
    const tripB: TravelTripSummary = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      owner_id: scopeB.userId,
      space_id: scopeB.spaceId,
      country_code: 'IS',
      city: 'Beta City',
    });

    const firstScopeReq = deferred<TravelScope | null>();
    let callCount = 0;

    const api = makeApi({
      scope: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) return firstScopeReq.promise;
        return scopeB;
      }),
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: s.userId === scopeA.userId ? [tripA] : [tripB],
        nextAfterId: null,
      })),
    });

    const view = await mount(
      createElement(TravelPlanetScreen, {
        api,
        disableRealtime: true,
        today: '2026-12-28',
        viewportMode: 'desktop',
        initialFocusedCountryCode: 'IS',
      }),
    );

    try {
      // Trigger an auth change while the first scope request is still slow/pending
      await act(async () => {
        notifyAuthChange();
      });

      // Open breakdown to inspect loaded trip list (focusedCountryCode is cleared on auth change)
      await vi.waitFor(() => {
        expect(button('View breakdown')).not.toBeNull();
      });
      await click(button('View breakdown'));

      await vi.waitFor(() => {
        expect(document.body.textContent).toContain('Beta City');
      });

      // Now resolve the stale earlier scope request -> must NOT overwrite current session B
      await act(async () => {
        firstScopeReq.resolve(scopeA);
        await Promise.resolve();
      });

      expect(document.body.textContent).toContain('Beta City');
      expect(document.body.textContent).not.toContain('Alpha City');

      // Visibility restoration re-checks scope
      const callsBeforeRestore = (api.scope as ReturnType<typeof vi.fn>).mock.calls.length;
      await act(async () => {
        setVisibility('hidden');
        setVisibility('visible');
      });
      await vi.waitFor(() => {
        expect((api.scope as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(
          callsBeforeRestore,
        );
      });

      // Error retry surface check
      expect(button('Try again')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
