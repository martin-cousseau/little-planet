// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { metadata as travelPageMetadata } from '../../../../app/travel/page';
import { button, byLabel, click, mockFrames, mount } from '@/features/shared/__tests__/dom';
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

  it('does not highlight countries while auto-spinning on phone/desktop and restores selection on deliberate targeting', async () => {
    const advanceFrame = mockFrames();
    // Cover the default camera orientation (lat 18, lng 12) with a synthetic visited country (IS).
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              id: '352',
              properties: { name: 'Synthetic Land' },
              geometry: {
                type: 'Polygon',
                coordinates: [
                  [
                    [-30, -10],
                    [-30, 45],
                    [45, 45],
                    [45, -10],
                    [-30, -10],
                  ],
                ],
              },
            },
          ],
        }),
      })),
    );

    const scope = makeTravelScope();
    const api = makeApi();
    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);

    // 1. Compact (iPhone) layout with default auto-spin: summary stays on global count, no highlight flicker.
    const mobileView = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: '2026-12-28',
        viewportMode: 'compact',
      }),
    );

    try {
      const stage = document.querySelector<HTMLDivElement>('.travel-globe-stage')!;
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="travel-globe-canvas"]')!;
      const mobileRect = {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 390,
        height: 844,
        right: 390,
        bottom: 844,
        toJSON: () => ({}),
      } as DOMRect;
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(mobileRect);
      vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(mobileRect);
      await act(async () => {
        window.dispatchEvent(new Event('resize'));
      });

      // Wait for 110m geography fetch to finish loading.
      await vi.waitFor(() => {
        expect(document.querySelector('.travel-geo-status')).toBeNull();
      });

      // Step multiple auto-spin frames across the country: zero country highlight flicker.
      await advanceFrame(100);
      await advanceFrame(500);
      await advanceFrame(500);

      const mobileSummary = document.querySelector('[data-testid="travel-focused-country"]');
      expect(mobileSummary?.textContent).toContain('1 country');
      expect(mobileSummary?.textContent).not.toContain('Iceland');

      // Deliberate touch tap on the country pauses spin and selects Iceland.
      await act(async () => {
        canvas.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 1,
            clientX: 195,
            clientY: 422,
            pointerType: 'touch',
            button: 0,
            buttons: 1,
          }),
        );
        canvas.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 1,
            clientX: 195,
            clientY: 422,
            pointerType: 'touch',
            button: 0,
            buttons: 0,
          }),
        );
      });

      expect(mobileSummary?.textContent).toContain('Iceland');

      // Dragging clears the country selection immediately and does not restore it on release.
      await act(async () => {
        canvas.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 2,
            clientX: 195,
            clientY: 422,
            pointerType: 'touch',
            button: 0,
            buttons: 1,
          }),
        );
        canvas.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 2,
            clientX: 245,
            clientY: 422,
            pointerType: 'touch',
            button: 0,
            buttons: 1,
          }),
        );
        canvas.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 2,
            clientX: 245,
            clientY: 422,
            pointerType: 'touch',
            button: 0,
            buttons: 0,
          }),
        );
      });

      expect(mobileSummary?.textContent).not.toContain('Iceland');
      expect(mobileSummary?.textContent).toContain('1 country');
    } finally {
      await mobileView.unmount();
    }

    // 2. Desktop layout: no focus card while auto-spinning or immediately on pause; deliberate mouse hover restores it.
    const desktopView = await mount(
      createElement(TravelPlanetScreen, {
        api,
        store,
        initialSession: { phase: 'ready', scope },
        disableRealtime: true,
        today: '2026-12-28',
        viewportMode: 'desktop',
      }),
    );

    try {
      const stage = document.querySelector<HTMLDivElement>('.travel-globe-stage')!;
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="travel-globe-canvas"]')!;
      const desktopRect = {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 1200,
        height: 800,
        right: 1200,
        bottom: 800,
        toJSON: () => ({}),
      } as DOMRect;
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(desktopRect);
      vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(desktopRect);
      await act(async () => {
        window.dispatchEvent(new Event('resize'));
      });

      await advanceFrame(100);
      await advanceFrame(500);

      // Hovering while auto-spinning must not open the country focus card.
      await act(async () => {
        canvas.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 3,
            clientX: 600,
            clientY: 400,
            pointerType: 'mouse',
            buttons: 0,
          }),
        );
      });
      expect(document.querySelector('[data-testid="travel-country-focus-card"]')).toBeNull();

      // Pausing rotation does not auto-highlight the centered country.
      await click(byLabel('Pause automatic rotation'));
      expect(document.querySelector('[data-testid="travel-country-focus-card"]')).toBeNull();

      // Deliberate mouse hover at rest highlights Iceland and reveals its focus card once the coalesced hover frame runs.
      await act(async () => {
        canvas.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 3,
            clientX: 600,
            clientY: 400,
            pointerType: 'mouse',
            buttons: 0,
          }),
        );
      });
      await advanceFrame(16);
      const focusCard = document.querySelector('[data-testid="travel-country-focus-card"]');
      expect(focusCard).not.toBeNull();
      expect(focusCard?.textContent).toContain('Iceland');

      // Resuming rotation clears the highlight and dismisses the focus card immediately.
      await click(byLabel('Resume automatic rotation'));
      expect(document.querySelector('[data-testid="travel-country-focus-card"]')).toBeNull();

      // Selecting Iceland from the statistics sheet hides HUD during camera animation and reveals it on arrival.
      let mockNow = 5000;
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow);
      await click(button('View breakdown'));
      const statsSheet = document.querySelector('[data-testid="travel-stats-sheet"]')!;
      const icelandRowBtn = [...statsSheet.querySelectorAll('button')].find((node) =>
        node.textContent?.includes('Iceland'),
      ) ?? null;
      await click(icelandRowBtn);
      expect(document.querySelector('[data-testid="travel-country-focus-card"]')).toBeNull();

      // Advance past the 650ms programmatic focus animation -> focus card appears consistently with canvas highlight.
      mockNow = 5700;
      await advanceFrame(5700);
      const arrivedCard = document.querySelector('[data-testid="travel-country-focus-card"]');
      expect(arrivedCard).not.toBeNull();
      expect(arrivedCard?.textContent).toContain('Iceland');
    } finally {
      await desktopView.unmount();
    }
  });
});
