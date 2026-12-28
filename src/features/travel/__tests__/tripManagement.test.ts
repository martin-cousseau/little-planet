// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { RequestError } from '@/lib/supabase/client';
import type { TravelApi, TravelTripSummary } from '../contracts';
import { canonicalCountryName } from '../countries';
import { TravelPlanetScreen } from '../TravelPlanetScreen';
import { createTravelStore } from '../travelStore';
import { clearTravelGeographyCache } from '../useTravelGlobe';
import { makeSyntheticUuid, makeTravelScope, makeTravelTrip, makeTravelTripSummary } from './fixtures';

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

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function createStatefulApi(initialRows: TravelTripSummary[], notesById: Record<string, string | null> = {}) {
  let rows = [...initialRows];
  const notes = { ...notesById };
  let revision = 1;
  let failNextCreate = false;

  const api: TravelApi = {
    scope: vi.fn(async () => makeTravelScope()),
    version: vi.fn(async () => revision),
    page: vi.fn(async (s) => ({
      viewerId: s.userId,
      spaceId: s.spaceId,
      rows: [...rows],
      nextAfterId: null,
    })),
    detail: vi.fn(async (_s, id) => {
      const found = rows.find((r) => r.id === id);
      if (!found) throw new RequestError(404, 'Not found', 'TRAVEL_NOT_FOUND');
      return makeTravelTrip({ ...found, notes: notes[id] ?? null });
    }),
    create: vi.fn(async (s, id, input) => {
      if (failNextCreate) {
        failNextCreate = false;
        throw new RequestError(503, 'Temporary network error', 'TRAVEL_UNAVAILABLE');
      }
      revision += 1;
      const created = makeTravelTrip({
        id,
        owner_id: s.userId,
        space_id: s.spaceId,
        country_code: input.country_code,
        country_name: canonicalCountryName(input.country_code),
        city: input.city,
        lat: input.lat,
        lng: input.lng,
        start_date: input.start_date,
        end_date: input.end_date,
        status: input.status,
        notes: input.notes,
        schengen_override: input.schengen_override,
        revision: 1,
      });
      const { notes: tripNotes, ...summary } = created;
      rows = [...rows, summary];
      notes[id] = tripNotes;
      return created;
    }),
    update: vi.fn(async (_s, target, input) => {
      const idx = rows.findIndex((r) => r.id === target.id);
      if (idx === -1) throw new RequestError(404, 'Not found', 'TRAVEL_NOT_FOUND');
      revision += 1;
      const existing = rows[idx]!;
      const updated = makeTravelTrip({
        ...existing,
        country_code: input.country_code,
        country_name: canonicalCountryName(input.country_code),
        city: input.city,
        lat: input.lat,
        lng: input.lng,
        start_date: input.start_date,
        end_date: input.end_date,
        status: input.status,
        notes: input.notes,
        schengen_override: input.schengen_override,
        revision: existing.revision + 1,
      });
      const { notes: tripNotes, ...summary } = updated;
      rows[idx] = summary;
      notes[target.id] = tripNotes;
      return updated;
    }),
    remove: vi.fn(async (_s, target) => {
      revision += 1;
      rows = rows.filter((r) => r.id !== target.id);
      delete notes[target.id];
    }),
    archiveCompleted: vi.fn(async (_s, targets) => {
      revision += 1;
      const ids = new Set(targets.map((t: { id: string }) => t.id));
      rows = rows.map((r) =>
        ids.has(r.id)
          ? { ...r, archived_at: '2026-12-28T16:00:00Z', revision: r.revision + 1 }
          : r,
      );
      return { count: targets.length };
    }),
    unarchive: vi.fn(async (_s, target) => {
      revision += 1;
      const idx = rows.findIndex((r) => r.id === target.id);
      const updated: TravelTripSummary = {
        ...rows[idx]!,
        archived_at: null,
        revision: rows[idx]!.revision + 1,
      };
      rows[idx] = updated;
      return updated;
    }),
  };

  return {
    api,
    setFailNextCreate(next: boolean) {
      failNextCreate = next;
    },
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

describe('Trip CRUD, validation, completion, and Archive completed trips UX', () => {
  it('validates invalid dates & unpaired coordinates, keeps unsaved editor drafts on failure, never auto-focuses inputs, and creates/inspects/edits/deletes trips', async () => {
    const scope = makeTravelScope();
    const { api, setFailNextCreate } = createStatefulApi([]);
    const store = createTravelStore({ api, getToday: () => TODAY });
    await store.getState().hydrate(scope);

    const view = await mount(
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
      // Open menu -> verify "Archive completed trips" exact label is disabled with 0 eligible records
      await click(byLabel('Open Travel menu'));
      const archiveBtn = [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Archive completed trips',
      );
      expect(archiveBtn).toBeDefined();
      expect(archiveBtn!.disabled).toBe(true);

      // Open Add trip editor
      await click(button('Add trip'));
      expect(document.querySelector('[data-testid="travel-trip-editor"]')).not.toBeNull();

      // Mobile keyboard rule: no text input is auto-focused on open
      expect(document.activeElement?.tagName).not.toBe('INPUT');
      expect(document.activeElement?.tagName).not.toBe('TEXTAREA');

      const countrySelect = byLabel('Country') as HTMLSelectElement;
      const cityInput = byLabel('City') as HTMLInputElement;
      const arrivalInput = byLabel('Arrival') as HTMLInputElement;
      const departureInput = byLabel('Departure') as HTMLInputElement;
      const latInput = byLabel('Latitude') as HTMLInputElement;
      const lngInput = byLabel('Longitude') as HTMLInputElement;
      const notesInput = byLabel('Notes') as HTMLTextAreaElement;

      // 1. Invalid date sequence rejected (departure before arrival)
      await act(async () => {
        setInputValue(countrySelect, 'IS');
        setInputValue(cityInput, 'Harbor North');
        setInputValue(arrivalInput, '2026-06-10');
        setInputValue(departureInput, '2026-06-05');
      });
      await click(button('Save trip'));
      expect(document.querySelector('[data-testid="travel-editor-error"]')?.textContent).toContain(
        'Departure must be on or after arrival',
      );
      expect(api.create).not.toHaveBeenCalled();

      // 2. Unpaired coordinates rejected (latitude without longitude)
      await act(async () => {
        setInputValue(departureInput, '2026-06-15');
        setInputValue(latInput, '64.1466');
        setInputValue(lngInput, '');
      });
      await click(button('Save trip'));
      expect(document.querySelector('[data-testid="travel-editor-error"]')?.textContent).toContain(
        'both coordinates',
      );
      expect(api.create).not.toHaveBeenCalled();

      // 3. Recoverable create failure preserves unsaved form draft in memory
      setFailNextCreate(true);
      await act(async () => {
        setInputValue(lngInput, '-21.9426');
        setInputValue(notesInput, 'Draft note surviving error');
      });
      await click(button('Save trip'));
      await vi.waitFor(() => {
        expect(api.create).toHaveBeenCalledTimes(1);
      });
      // Editor remains open with user's draft intact
      expect(document.querySelector('[data-testid="travel-trip-editor"]')).not.toBeNull();
      expect((byLabel('City') as HTMLInputElement).value).toBe('Harbor North');
      expect((byLabel('Notes') as HTMLTextAreaElement).value).toBe('Draft note surviving error');

      // 4. Retry succeeds and creates trip
      await click(button('Save trip'));
      await vi.waitFor(() => {
        expect(Object.keys(store.getState().byId)).toHaveLength(1);
      });

      // 5. Inspect created trip details (fetches notes on demand)
      await click(button('Manage trips'));
      await click(byLabel('Inspect Harbor North, Iceland'));
      await vi.waitFor(() => {
        expect(document.querySelector('[data-testid="travel-trip-details"]')?.textContent).toContain(
          'Draft note surviving error',
        );
      });

      // 6. Edit trip
      await click(button('Edit trip'));
      await act(async () => {
        setInputValue(byLabel('City') as HTMLInputElement, 'Harbor South');
      });
      await click(button('Save changes'));
      await vi.waitFor(() => {
        expect(Object.values(store.getState().byId)[0]?.city).toBe('Harbor South');
      });

      // 7. Delete trip with explicit confirmation
      await click(button('Delete'));
      expect(document.querySelector('[data-testid="travel-delete-confirmation"]')).not.toBeNull();
      await click(button('Delete permanently'));
      await vi.waitFor(() => {
        expect(Object.keys(store.getState().byId)).toHaveLength(0);
      });
    } finally {
      await view.unmount();
    }
  });

  it('completes an active stay, archives completed trips keeping stats unchanged, toggles Active/Archived, and restores individually', async () => {
    const scope = makeTravelScope();
    const activeStay = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'NO',
      country_name: 'Norway',
      city: 'Fjord Point',
      start_date: '2026-12-10',
      end_date: null,
      status: 'active',
      revision: 1,
    });
    const completed1 = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'IS',
      country_name: 'Iceland',
      city: 'Harbor North',
      start_date: '2026-06-01',
      end_date: '2026-06-10',
      status: 'completed',
      revision: 1,
    });
    const completed2 = makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      country_code: 'NZ',
      country_name: 'New Zealand',
      city: 'South Bay',
      start_date: '2026-08-01',
      end_date: '2026-08-05',
      status: 'completed',
      revision: 1,
    });

    const { api } = createStatefulApi([activeStay, completed1, completed2], {
      [activeStay.id]: 'Active trip note',
    });
    const store = createTravelStore({ api, getToday: () => TODAY });
    await store.getState().hydrate(scope);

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
      // Snapshot global & country stats BEFORE archiving
      const globalBefore = document.querySelector('[data-testid="travel-global-summary"]')!.textContent;
      const countryBefore = document.querySelector('[data-testid="travel-country-focus-card"]')!.textContent;
      expect(globalBefore).toContain('3');
      expect(countryBefore).toContain('10');

      // 1. Mark active stay completed with valid departure date
      await click(byLabel('Open Travel menu'));
      await click(button('Manage trips'));
      await click(byLabel('Inspect Fjord Point, Norway'));
      await click(button('Mark completed'));
      const depInput = byLabel('Completion departure date') as HTMLInputElement;
      await act(async () => {
        setInputValue(depInput, '2026-12-20');
      });
      await click(button('Confirm completion'));
      await vi.waitFor(() => {
        expect(store.getState().byId[activeStay.id]?.status).toBe('completed');
        expect(store.getState().byId[activeStay.id]?.end_date).toBe('2026-12-20');
      });

      // 2. Open menu -> "Archive completed trips" shows 3 eligible stays
      await click(byLabel('Back'));
      await click(byLabel('Close trip manager'));
      await click(byLabel('Open Travel menu'));
      const archiveMenuButton = [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Archive completed trips'),
      );
      expect(archiveMenuButton).toBeDefined();
      expect(archiveMenuButton!.disabled).toBe(false);
      await click(archiveMenuButton!);

      // Confirmation shows exact count (3)
      const confirmCard = document.querySelector('[data-testid="travel-archive-confirmation"]');
      expect(confirmCard).not.toBeNull();
      expect(confirmCard!.textContent).toContain('Move 3 completed stays to Archived');

      await click(button('Archive'));
      await vi.waitFor(() => {
        expect(Object.values(store.getState().byId).every((r) => r.archived_at !== null)).toBe(
          true,
        );
      });

      // 3. Verify Active / Archived toggle works and Archived shows the 3 trips
      expect(document.querySelector('[data-testid="travel-trip-list"]')?.textContent).toContain(
        'Archived (3)',
      );
      expect(document.querySelector('[data-testid="travel-trip-list"]')?.textContent).toContain(
        'Active (0)',
      );

      // 4. Restore one stay back to Active
      await click(byLabel('Restore Harbor North, Iceland'));
      await vi.waitFor(() => {
        expect(store.getState().byId[completed1.id]?.archived_at).toBeNull();
        expect(store.getState().byId[completed1.id]?.status).toBe('completed');
      });

      // Switch to Active tab and verify Harbor North is back
      const activeTab = [...document.querySelectorAll('[role="tab"]')].find((t) =>
        t.textContent?.startsWith('Active'),
      ) as HTMLElement;
      await click(activeTab);
      expect(document.querySelector('[data-testid="travel-trip-list"]')?.textContent).toContain(
        'Harbor North, Iceland',
      );

      // 5. Close modal and confirm global & country statistics remained completely unchanged by archiving
      await click(byLabel('Close trip manager'));
      expect(document.querySelector('[data-testid="travel-global-summary"]')!.textContent).toContain(
        '3',
      );
      expect(
        document.querySelector('[data-testid="travel-country-focus-card"]')!.textContent,
      ).toContain('10');
    } finally {
      await view.unmount();
    }
  });
});
