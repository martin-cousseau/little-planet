import { describe, expect, it, vi } from 'vitest';
import { RequestError } from '@/lib/supabase/client';
import type { TravelApi, TravelScope, TravelTrip, TravelTripSummary } from '../contracts';
import { createTravelStore } from '../travelStore';
import {
  makeSyntheticTripBatch,
  makeSyntheticUuid,
  makeTravelScope,
  makeTravelTrip,
  makeTravelTripInput,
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

function makeMockApi(overrides: Partial<TravelApi> = {}): TravelApi {
  return {
    scope: vi.fn(async () => makeTravelScope()),
    version: vi.fn(async () => 1),
    page: vi.fn(async (scope) => ({
      viewerId: scope.userId,
      spaceId: scope.spaceId,
      rows: [],
      nextAfterId: null,
    })),
    detail: vi.fn(async (scope, id) =>
      makeTravelTrip({ id, owner_id: scope.userId, space_id: scope.spaceId }),
    ),
    create: vi.fn(async (scope, id, input) =>
      makeTravelTrip({
        id,
        owner_id: scope.userId,
        space_id: scope.spaceId,
        country_code: input.country_code,
        city: input.city,
        lat: input.lat,
        lng: input.lng,
        start_date: input.start_date,
        end_date: input.end_date,
        status: input.status,
        notes: input.notes,
        schengen_override: input.schengen_override,
        revision: 1,
      }),
    ),
    update: vi.fn(async (scope, target, input) =>
      makeTravelTrip({
        id: target.id,
        owner_id: scope.userId,
        space_id: scope.spaceId,
        country_code: input.country_code,
        city: input.city,
        lat: input.lat,
        lng: input.lng,
        start_date: input.start_date,
        end_date: input.end_date,
        status: input.status,
        notes: input.notes,
        schengen_override: input.schengen_override,
        revision: target.revision + 1,
      }),
    ),
    remove: vi.fn(async () => undefined),
    archiveCompleted: vi.fn(async (_scope, targets) => ({ count: targets.length })),
    unarchive: vi.fn(async (scope, target) =>
      makeTravelTripSummary({
        id: target.id,
        owner_id: scope.userId,
        space_id: scope.spaceId,
        status: 'completed',
        archived_at: null,
        revision: target.revision + 1,
      }),
    ),
    ...overrides,
  };
}

describe('travelStore — hydration, scope isolation, optimistic mutations, and archive', () => {
  it('hydrates all pages beyond a single page boundary', async () => {
    const scope = makeTravelScope();
    const batch = makeSyntheticTripBatch(5, scope);
    const api = makeMockApi({
      version: vi.fn(async () => 4),
      page: vi.fn(async (s, afterId) => {
        if (!afterId) {
          return {
            viewerId: s.userId,
            spaceId: s.spaceId,
            rows: batch.slice(0, 3),
            nextAfterId: batch[2]!.id,
          };
        }
        return {
          viewerId: s.userId,
          spaceId: s.spaceId,
          rows: batch.slice(3),
          nextAfterId: null,
        };
      }),
    });

    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);

    expect(store.getState().loadState).toBe('ready');
    expect(store.getState().serverRevision).toBe(4);
    expect(Object.keys(store.getState().byId)).toHaveLength(5);
    expect(api.page).toHaveBeenCalledTimes(2);
  });

  it('prevents a late hydration response from overwriting a newer account scope', async () => {
    const scopeA: TravelScope = makeTravelScope();
    const scopeB: TravelScope = {
      userId: SYNTHETIC_OTHER_USER_ID,
      spaceId: SYNTHETIC_ALT_SPACE_ID,
    };

    const tripA = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      owner_id: scopeA.userId,
      space_id: scopeA.spaceId,
      country_code: 'IS',
    });
    const tripB = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      owner_id: scopeB.userId,
      space_id: scopeB.spaceId,
      country_code: 'NZ',
    });

    const slowPageA = deferred<{
      viewerId: string;
      spaceId: string;
      rows: TravelTripSummary[];
      nextAfterId: string | null;
    }>();

    const api = makeMockApi({
      version: vi.fn(async () => 2),
      page: vi.fn(async (scope) => {
        if (scope.userId === scopeA.userId) {
          return slowPageA.promise;
        }
        return {
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [tripB],
          nextAfterId: null,
        };
      }),
    });

    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    const hydrateA = store.getState().hydrate(scopeA);
    await store.getState().hydrate(scopeB);

    slowPageA.resolve({
      viewerId: scopeA.userId,
      spaceId: scopeA.spaceId,
      rows: [tripA],
      nextAfterId: null,
    });
    await hydrateA;

    expect(store.getState().scope).toEqual(scopeB);
    expect(Object.keys(store.getState().byId)).toEqual([tripB.id]);
  });

  it('shows optimistic create immediately and replaces it with canonical server summary without storing notes', async () => {
    const scope = makeTravelScope();
    const createDeferred = deferred<TravelTrip>();
    const generatedId = makeSyntheticUuid(42);
    const api = makeMockApi({
      create: vi.fn(() => createDeferred.promise),
    });

    const store = createTravelStore({
      api,
      createId: () => generatedId,
      getToday: () => '2026-12-28',
    });
    await store.getState().hydrate(scope);

    const pendingCreate = store.getState().createTrip(
      makeTravelTripInput({
        country_code: 'NO',
        city: 'Fjord Point',
        notes: 'Private note never stored in summary cache',
      }),
    );

    // Appears optimistically before network resolves
    expect(store.getState().byId[generatedId]?.country_code).toBe('NO');
    expect(store.getState().pendingById[generatedId]?.kind).toBe('create');

    const canonical = makeTravelTrip({
      id: generatedId,
      country_code: 'NO',
      country_name: 'Norway',
      city: 'Fjord Point',
      notes: 'Private note never stored in summary cache',
      revision: 1,
      updated_at: '2026-12-28T12:00:00Z',
    });
    createDeferred.resolve(canonical);
    const result = await pendingCreate;

    expect(result).toEqual(canonical);
    expect(store.getState().pendingById[generatedId]).toBeUndefined();
    expect(store.getState().byId[generatedId]?.updated_at).toBe('2026-12-28T12:00:00Z');
    // Notes are strictly omitted from normalized summary cache
    expect('notes' in (store.getState().byId[generatedId] as unknown as Record<string, unknown>)).toBe(false);
  });

  it('rolls back a failed edit to the previous record while leaving unrelated changes intact', async () => {
    const scope = makeTravelScope();
    const trip1 = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      city: 'Original City',
      revision: 1,
    });
    const trip2 = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'NZ',
      city: 'Unrelated City',
      revision: 1,
    });

    const edit1Deferred = deferred<TravelTrip>();
    const api = makeMockApi({
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: [trip1, trip2],
        nextAfterId: null,
      })),
      update: vi.fn(async (s, target, input) => {
        if (target.id === trip1.id) return edit1Deferred.promise;
        return makeTravelTrip({
          ...trip2,
          owner_id: s.userId,
          space_id: s.spaceId,
          city: input.city,
          revision: target.revision + 1,
        });
      }),
    });

    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);

    const p1 = store
      .getState()
      .updateTrip({ id: trip1.id, revision: 1 }, makeTravelTripInput({ city: 'Failing Edit' }));

    // Independent concurrent update on trip2 succeeds while trip1 is pending
    const ok2 = await store.getState().updateTrip(
      { id: trip2.id, revision: 1 },
      makeTravelTripInput({ country_code: 'NZ', city: 'Updated Unrelated' }),
    );
    expect(ok2).toBe(true);
    expect(store.getState().byId[trip2.id]?.city).toBe('Updated Unrelated');

    // Now fail trip1
    edit1Deferred.reject(new RequestError(400, 'Rejected by validation', 'INVALID_TRAVEL_INPUT'));
    const ok1 = await p1;

    expect(ok1).toBe(false);
    expect(store.getState().byId[trip1.id]?.city).toBe('Original City');
    expect(store.getState().byId[trip2.id]?.city).toBe('Updated Unrelated');
    expect(store.getState().pendingById[trip1.id]).toBeUndefined();
  });

  it('refreshes authoritative data on delete conflict and prevents duplicate concurrent mutations', async () => {
    const scope = makeTravelScope();
    const trip = makeTravelTripSummary({ id: makeSyntheticUuid(1), city: 'Old Name', revision: 1 });
    const updatedServerTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      city: 'Server Updated Name',
      revision: 2,
    });

    const deleteDeferred = deferred<void>();
    let currentRows = [trip];
    let currentVersion = 1;

    const api = makeMockApi({
      version: vi.fn(async () => currentVersion),
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: currentRows,
        nextAfterId: null,
      })),
      remove: vi.fn(() => deleteDeferred.promise),
    });

    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);

    const firstDelete = store.getState().deleteTrip({ id: trip.id, revision: 1 });
    // Duplicate submission while first delete is pending is immediately prevented
    const duplicateDelete = await store.getState().deleteTrip({ id: trip.id, revision: 1 });
    expect(duplicateDelete).toBe(false);
    expect(api.remove).toHaveBeenCalledTimes(1);

    currentRows = [updatedServerTrip];
    currentVersion = 2;
    deleteDeferred.reject(new RequestError(409, 'Conflict', 'TRAVEL_CONFLICT'));
    const deleted = await firstDelete;

    expect(deleted).toBe(false);
    expect(store.getState().byId[trip.id]?.city).toBe('Server Updated Name');
    expect(store.getState().byId[trip.id]?.revision).toBe(2);
  });

  it('archives exactly the confirmed completed targets, excludes planned/active records, restores on failure, and unarchives preserving completion', async () => {
    const scope = makeTravelScope();
    const completed1 = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      status: 'completed',
      end_date: '2026-05-10',
      archived_at: null,
      revision: 1,
    });
    const completed2 = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      status: 'completed',
      end_date: '2026-06-10',
      archived_at: null,
      revision: 1,
    });
    const activeTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      status: 'active',
      end_date: null,
      archived_at: null,
      revision: 1,
    });
    const plannedTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(4),
      status: 'planned',
      start_date: '2027-02-01',
      end_date: '2027-02-05',
      archived_at: null,
      revision: 1,
    });

    let serverRows = [completed1, completed2, activeTrip, plannedTrip];
    let serverVersion = 1;
    let shouldFailArchive = true;

    const api = makeMockApi({
      version: vi.fn(async () => serverVersion),
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: serverRows,
        nextAfterId: null,
      })),
      archiveCompleted: vi.fn(async (_s, targets) => {
        if (shouldFailArchive) {
          throw new RequestError(500, 'Archive failed', 'TRAVEL_UNAVAILABLE');
        }
        const archivedIds = new Set(targets.map((t: { id: string }) => t.id));
        serverVersion += 1;
        serverRows = serverRows.map((row) =>
          archivedIds.has(row.id)
            ? { ...row, archived_at: '2026-12-28T15:00:00Z', revision: row.revision + 1 }
            : row,
        );
        return { count: targets.length };
      }),
      unarchive: vi.fn(async (_s, target) => {
        const row = serverRows.find((r) => r.id === target.id)!;
        const restored: TravelTripSummary = {
          ...row,
          archived_at: null,
          revision: row.revision + 1,
        };
        serverVersion += 1;
        serverRows = serverRows.map((r) => (r.id === target.id ? restored : r));
        return restored;
      }),
    });

    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);

    // 1. Failed archive restores affected records
    const failedOk = await store
      .getState()
      .archiveCompleted([{ id: completed1.id, revision: 1 }]);
    expect(failedOk).toBe(false);
    expect(store.getState().byId[completed1.id]?.archived_at).toBeNull();

    // 2. Successful archive moves ONLY confirmed completed target and excludes active & planned
    shouldFailArchive = false;
    const ok = await store.getState().archiveCompleted([
      { id: completed1.id, revision: 1 },
      { id: activeTrip.id, revision: 1 },
      { id: plannedTrip.id, revision: 1 },
    ]);
    expect(ok).toBe(true);
    expect(api.archiveCompleted).toHaveBeenLastCalledWith(scope, [
      { id: completed1.id, revision: 1 },
    ]);
    expect(store.getState().byId[completed1.id]?.archived_at).toBe('2026-12-28T15:00:00Z');
    expect(store.getState().byId[completed2.id]?.archived_at).toBeNull();
    expect(store.getState().byId[activeTrip.id]?.archived_at).toBeNull();
    expect(store.getState().byId[plannedTrip.id]?.archived_at).toBeNull();

    // 3. Unarchive preserves completion status and end_date
    const unarchived = await store.getState().unarchiveTrip({
      id: completed1.id,
      revision: store.getState().byId[completed1.id]!.revision,
    });
    expect(unarchived).toBe(true);
    expect(store.getState().byId[completed1.id]?.archived_at).toBeNull();
    expect(store.getState().byId[completed1.id]?.status).toBe('completed');
    expect(store.getState().byId[completed1.id]?.end_date).toBe('2026-05-10');
  });

  it('preserves pending writes during Realtime refresh, never resurrects deleted trips from older snapshots, and clears private state on reset', async () => {
    const scope = makeTravelScope();
    const trip1 = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      city: 'Initial One',
      revision: 1,
    });
    const trip2 = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      city: 'To Delete',
      revision: 1,
    });

    const pendingEdit = deferred<TravelTrip>();
    let snapshotRevision = 3;
    let snapshotRows: TravelTripSummary[] = [trip1, trip2];

    const api = makeMockApi({
      version: vi.fn(async () => snapshotRevision),
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: snapshotRows,
        nextAfterId: null,
      })),
      update: vi.fn(() => pendingEdit.promise),
      remove: vi.fn(async () => undefined),
    });

    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);

    // Start optimistic edit on trip1 (still pending)
    const editPromise = store.getState().updateTrip(
      { id: trip1.id, revision: 1 },
      makeTravelTripInput({ city: 'Optimistic City' }),
    );
    expect(store.getState().byId[trip1.id]?.city).toBe('Optimistic City');

    // Concurrent Realtime refresh arrives with server revision 4
    snapshotRevision = 4;
    snapshotRows = [trip1, trip2];
    store.getState().applyRemoteRevision(4);
    await vi.waitFor(() => {
      expect(store.getState().serverRevision).toBe(4);
    });

    // Pending optimistic edit was preserved across the refresh
    expect(store.getState().byId[trip1.id]?.city).toBe('Optimistic City');
    expect(store.getState().pendingById[trip1.id]).toBeDefined();

    // Resolve edit
    pendingEdit.resolve(
      makeTravelTrip({ ...trip1, city: 'Optimistic City', revision: 2 }),
    );
    await editPromise;

    // Delete trip2 locally
    const deleted = await store.getState().deleteTrip({ id: trip2.id, revision: 1 });
    expect(deleted).toBe(true);
    expect(store.getState().byId[trip2.id]).toBeUndefined();

    // An older snapshot (revision 3 or same revision 4 containing trip2) cannot resurrect trip2
    snapshotRevision = 4;
    snapshotRows = [trip1, trip2];
    await store.getState().refresh();
    expect(store.getState().byId[trip2.id]).toBeUndefined();

    // Reset clears all private state
    store.getState().reset();
    expect(store.getState().scope).toBeNull();
    expect(store.getState().byId).toEqual({});
    expect(store.getState().pendingById).toEqual({});
    expect(store.getState().serverRevision).toBe(0);
    expect(store.getState().notice).toBeNull();
  });

  it('preserves existing notes when marking an active trip completed', async () => {
    const scope = makeTravelScope();
    const activeTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(9),
      status: 'active',
      start_date: '2026-12-01',
      end_date: null,
      revision: 2,
    });

    const api = makeMockApi({
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: [activeTrip],
        nextAfterId: null,
      })),
      detail: vi.fn(async () =>
        makeTravelTrip({
          ...activeTrip,
          notes: 'Keep this private note intact',
        }),
      ),
    });

    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);

    const ok = await store.getState().completeTrip({ id: activeTrip.id, revision: 2 }, '2026-12-20');
    expect(ok).toBe(true);
    expect(api.detail).toHaveBeenCalledWith(scope, activeTrip.id);
    expect(api.update).toHaveBeenCalledWith(
      scope,
      { id: activeTrip.id, revision: 2 },
      expect.objectContaining({
        status: 'completed',
        end_date: '2026-12-20',
        notes: 'Keep this private note intact',
      }),
      expect.any(String),
    );
  });
});
