// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { metadata as travelPageMetadata } from '../../../../app/travel/page';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { RequestError } from '@/lib/supabase/client';
import type { TravelApi } from '../contracts';
import { TravelPlanetScreen } from '../TravelPlanetScreen';
import { createTravelStore } from '../travelStore';
import { clearTravelGeographyCache } from '../useTravelGlobe';
import { makeSyntheticUuid, makeTravelScope, makeTravelTripSummary } from './fixtures';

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

function makeApi(overrides: Partial<TravelApi> = {}): TravelApi {
  const scope = makeTravelScope();
  return {
    scope: vi.fn(async () => scope),
    version: vi.fn(async () => 1),
    page: vi.fn(async (s) => ({
      viewerId: s.userId,
      spaceId: s.spaceId,
      rows: [
        makeTravelTripSummary({
          id: makeSyntheticUuid(1),
          owner_id: s.userId,
          space_id: s.spaceId,
          country_code: 'IS',
          city: 'Harbor North',
        }),
      ],
      nextAfterId: null,
    })),
    detail: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    archiveCompleted: vi.fn(),
    unarchive: vi.fn(),
    ...overrides,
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

describe('TravelPlanetScreen — fullscreen route, renderer lifecycle, accessibility, and boundaries', () => {
  it('renders dedicated fullscreen route with one active Earth renderer and zero social/recommendation/profile surfaces', async () => {
    expect(travelPageMetadata.robots).toEqual({ index: false, follow: false });

    const scope = makeTravelScope();
    const api = makeApi();
    const view = await mount(
      createElement(TravelPlanetScreen, {
        api,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: '2026-12-28',
        viewportMode: 'desktop',
      }),
    );

    try {
      const main = document.querySelector('main.travel-planet');
      expect(main).not.toBeNull();

      // Exactly one Earth globe canvas renderer
      const globeCanvases = document.querySelectorAll('[data-testid="travel-globe-canvas"]');
      expect(globeCanvases).toHaveLength(1);

      // Explicitly excludes social, recommendation, community, and public profile bloat
      const allText = (document.body.textContent ?? '').toLowerCase();
      for (const forbidden of [
        'recommended places',
        'social feed',
        'followers',
        'meetups',
        'leaderboard',
        'public profile',
      ]) {
        expect(allText).not.toContain(forbidden);
      }

      // Open menu and verify menu also contains zero excluded surfaces
      await click(byLabel('Open Travel menu'));
      const menuText = (document.querySelector('[data-testid="travel-menu"]')?.textContent ?? '').toLowerCase();
      expect(menuText).not.toContain('recommended');
      expect(menuText).not.toContain('community');
      expect(menuText).not.toContain('followers');
    } finally {
      await view.unmount();
    }
  });

  it('keeps loading and error states accessible with retry controls', async () => {
    let fail = true;
    const api = makeApi({
      scope: vi.fn(async () => {
        if (fail) throw new RequestError(503, 'Service unavailable', 'TRAVEL_UNAVAILABLE');
        return makeTravelScope();
      }),
    });

    const view = await mount(
      createElement(TravelPlanetScreen, { api, disableRealtime: true, today: '2026-12-28' }),
    );
    try {
      await vi.waitFor(() => {
        expect(document.querySelector('[data-testid="travel-session-error"]')).not.toBeNull();
      });
      const alert = document.querySelector('[data-testid="travel-session-error"]');
      expect(alert!.getAttribute('role')).toBe('alert');

      fail = false;
      await click(button('Try again'));

      await vi.waitFor(() => {
        expect(document.querySelector('[data-testid="travel-session-error"]')).toBeNull();
      });
    } finally {
      await view.unmount();
    }
  });

  it('supports keyboard controls on the globe and stops globe gestures when a modal surface is open', async () => {
    const scope = makeTravelScope();
    const api = makeApi();
    const view = await mount(
      createElement(TravelPlanetScreen, {
        api,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: '2026-12-28',
        viewportMode: 'desktop',
      }),
    );

    try {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="travel-globe-canvas"]')!;
      expect(canvas.tabIndex).toBe(0);

      // Keyboard controls execute without throwing
      await act(async () => {
        canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
        canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      });

      // Open modal surface -> native dialog mounts and stops key/pointer propagation to the globe
      await click(byLabel('Open Travel menu'));
      const dialog = document.querySelector<HTMLDialogElement>('[data-testid="travel-modal-dialog"]');
      expect(dialog).not.toBeNull();

      const canvasKeySpy = vi.fn();
      canvas.addEventListener('keydown', canvasKeySpy);
      await act(async () => {
        dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      });
      expect(canvasKeySpy).not.toHaveBeenCalled();

      // Escape closes the modal surface cleanly
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(document.querySelector('[data-testid="travel-modal-dialog"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('honors prefers-reduced-motion and destroys all resources on unmount', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
        onchange: null,
      })),
    );

    const scope = makeTravelScope();
    const api = makeApi();
    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);

    const view = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: '2026-12-28',
      }),
    );

    const rotateBtn = byLabel(
      'Automatic rotation disabled by reduced motion preference',
    ) as HTMLButtonElement | null;
    expect(rotateBtn).not.toBeNull();
    expect(rotateBtn!.disabled).toBe(true);

    await view.unmount();
    expect(document.querySelector('[data-testid="travel-globe-canvas"]')).toBeNull();
    expect(document.querySelector('main.travel-planet')).toBeNull();
  });
});
