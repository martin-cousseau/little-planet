import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SYNTHETIC_JOURNEY_REF,
  SYNTHETIC_OTHER_USER_ID,
  SYNTHETIC_TIME_ZONE,
  SYNTHETIC_TRIP_ID,
  SYNTHETIC_TRIP_ID_2,
  makeSyntheticTripBatch,
  makeTravelScope,
  makeTravelTrip,
  makeTravelTripInput,
  makeTravelTripSummary,
} from '@/features/travel/__tests__/fixtures';
import { RequestError } from '../client';
import { loadAllTravelTrips, travelApi } from '../travel';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('travel client API — pagination > 1,000 rows, CRUD, archive/restore & 409 conflicts', () => {
  it('paginates beyond 1,000 records across multiple 500-row pages until empty with version consistency', async () => {
    const scope = makeTravelScope();
    const allRows = makeSyntheticTripBatch(1250, scope);
    const page1 = allRows.slice(0, 500);
    const page2 = allRows.slice(500, 1000);
    const page3 = allRows.slice(1000, 1250);

    const seenAfterIds: Array<string | undefined> = [];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        action: string;
        afterId?: string;
      };

      if (body.action === 'version') {
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          revision: 12,
        });
      }

      if (body.action === 'page') {
        seenAfterIds.push(body.afterId);
        if (!body.afterId) {
          return Response.json({
            viewerId: scope.userId,
            spaceId: scope.spaceId,
            rows: page1,
            nextAfterId: page1[page1.length - 1]!.id,
          });
        }
        if (body.afterId === page1[page1.length - 1]!.id) {
          return Response.json({
            viewerId: scope.userId,
            spaceId: scope.spaceId,
            rows: page2,
            nextAfterId: page2[page2.length - 1]!.id,
          });
        }
        if (body.afterId === page2[page2.length - 1]!.id) {
          return Response.json({
            viewerId: scope.userId,
            spaceId: scope.spaceId,
            rows: page3,
            nextAfterId: page3[page3.length - 1]!.id,
          });
        }
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [],
          nextAfterId: null,
        });
      }

      throw new Error(`Unexpected action ${body.action}`);
    });

    vi.stubGlobal('fetch', fetchMock);

    const snapshot = await loadAllTravelTrips(scope);
    expect(snapshot.revision).toBe(12);
    expect(snapshot.trips).toHaveLength(1250);
    expect(snapshot.trips[0]!.id).toBe(allRows[0]!.id);
    expect(snapshot.trips[1249]!.id).toBe(allRows[1249]!.id);
    expect(seenAfterIds).toEqual([
      undefined,
      page1[499]!.id,
      page2[499]!.id,
      page3[249]!.id,
    ]);
    // 2 version checks (before + after) + 4 page calls (500 + 500 + 250 + 0)
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('retries cleanly when the sync version changes mid-snapshot and throws if retries exhaust', async () => {
    const scope = makeTravelScope();
    const row1 = makeTravelTripSummary({ id: makeSyntheticTripBatch(1, scope)[0]!.id });
    const row2 = makeTravelTripSummary({ id: makeSyntheticTripBatch(2, scope)[1]!.id });

    let versionCalls = 0;
    const versionSequence = [3, 4, 4, 4]; // attempt 0 drifts (3 -> 4), attempt 1 stabilizes (4 -> 4)
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { action: string; afterId?: string };
      if (body.action === 'version') {
        const rev = versionSequence[versionCalls++] ?? 4;
        return Response.json({ viewerId: scope.userId, spaceId: scope.spaceId, revision: rev });
      }
      if (!body.afterId) {
        const rows = versionCalls <= 2 ? [row1] : [row1, row2];
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows,
          nextAfterId: rows[rows.length - 1]!.id,
        });
      }
      return Response.json({
        viewerId: scope.userId,
        spaceId: scope.spaceId,
        rows: [],
        nextAfterId: null,
      });
    });

    vi.stubGlobal('fetch', fetchMock);

    const snapshot = await loadAllTravelTrips(scope);
    expect(snapshot.revision).toBe(4);
    expect(snapshot.trips).toHaveLength(2);

    // Exhausted retries throw
    let driftRev = 1;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { action: string };
        if (body.action === 'version') {
          return Response.json({
            viewerId: scope.userId,
            spaceId: scope.spaceId,
            revision: driftRev++,
          });
        }
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [],
          nextAfterId: null,
        });
      }),
    );

    await expect(
      loadAllTravelTrips(scope, { maxSnapshotRetries: 1 }),
    ).rejects.toThrow(/changed repeatedly/i);
  });

  it('rejects non-advancing cursors, scope mismatches, leaked import columns, and already-aborted signals', async () => {
    const scope = makeTravelScope();
    const row = makeTravelTripSummary();

    // Repeated cursor
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { action: string };
        if (body.action === 'version') {
          return Response.json({ viewerId: scope.userId, spaceId: scope.spaceId, revision: 1 });
        }
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [row],
          nextAfterId: row.id, // never advances
        });
      }),
    );
    await expect(loadAllTravelTrips(scope)).rejects.toThrow(/cursor/i);

    // Scope mismatch on viewerId
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        Response.json({
          viewerId: SYNTHETIC_OTHER_USER_ID,
          spaceId: scope.spaceId,
          rows: [],
          nextAfterId: null,
        }),
      ),
    );
    await expect(travelApi.page(scope)).rejects.toThrow(/scope mismatch/i);

    // Leaked source_fields rejected by strict schema
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [{ ...row, source_fields: { leak: true } }],
          nextAfterId: null,
        }),
      ),
    );
    await expect(travelApi.page(scope)).rejects.toThrow(/malformed/i);

    // Leaked external_ref on detail rejected by strict schema
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          trip: { ...makeTravelTrip(), external_ref: SYNTHETIC_JOURNEY_REF },
        }),
      ),
    );
    await expect(travelApi.detail(scope, SYNTHETIC_TRIP_ID)).rejects.toThrow(/malformed/i);

    // Aborted signal short-circuits before fetch
    const controller = new AbortController();
    controller.abort();
    const neverCalled = vi.fn();
    vi.stubGlobal('fetch', neverCalled);
    await expect(loadAllTravelTrips(scope, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(neverCalled).not.toHaveBeenCalled();
  });

  it('performs full CRUD, detail fetch, archiveCompleted, and unarchive through /api/travel', async () => {
    const scope = makeTravelScope();
    const input = makeTravelTripInput();
    const created = makeTravelTrip({ revision: 1 });
    const updated = makeTravelTrip({ revision: 2, city: 'Glacier Port' });
    const restored = makeTravelTripSummary({ revision: 4, archived_at: null });

    const fetchMock = vi
      .fn()
      // scope
      .mockResolvedValueOnce(Response.json({ scope }))
      // create
      .mockResolvedValueOnce(
        Response.json({ viewerId: scope.userId, spaceId: scope.spaceId, trip: created }),
      )
      // detail
      .mockResolvedValueOnce(
        Response.json({ viewerId: scope.userId, spaceId: scope.spaceId, trip: created }),
      )
      // update
      .mockResolvedValueOnce(
        Response.json({ viewerId: scope.userId, spaceId: scope.spaceId, trip: updated }),
      )
      // archiveCompleted
      .mockResolvedValueOnce(
        Response.json({ viewerId: scope.userId, spaceId: scope.spaceId, count: 2 }),
      )
      // unarchive
      .mockResolvedValueOnce(
        Response.json({ viewerId: scope.userId, spaceId: scope.spaceId, trip: restored }),
      )
      // remove
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          deletedId: SYNTHETIC_TRIP_ID,
        }),
      );

    vi.stubGlobal('fetch', fetchMock);

    expect(await travelApi.scope()).toEqual(scope);
    expect(await travelApi.create(scope, created.id, input, SYNTHETIC_TIME_ZONE)).toEqual(created);
    expect(await travelApi.detail(scope, created.id)).toEqual(created);
    expect(
      await travelApi.update(
        scope,
        { id: created.id, revision: 1 },
        { ...input, city: 'Glacier Port' },
        SYNTHETIC_TIME_ZONE,
      ),
    ).toEqual(updated);
    expect(
      await travelApi.archiveCompleted(scope, [
        { id: SYNTHETIC_TRIP_ID, revision: 2 },
        { id: SYNTHETIC_TRIP_ID_2, revision: 1 },
      ]),
    ).toEqual({ count: 2 });
    expect(
      await travelApi.unarchive(scope, { id: SYNTHETIC_TRIP_ID, revision: 3 }),
    ).toEqual(restored);
    await expect(
      travelApi.remove(scope, { id: SYNTHETIC_TRIP_ID, revision: 4 }),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(7);
    for (const [url] of fetchMock.mock.calls) {
      expect(url).toBe('/api/travel');
    }
  });

  it('surfaces HTTP 409 conflicts as RequestError with exact conflict codes', async () => {
    const scope = makeTravelScope();
    const input = makeTravelTripInput();

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: { message: 'Trip modified elsewhere.', code: 'TRAVEL_CONFLICT' } },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { message: 'Archive targets changed.', code: 'TRAVEL_ARCHIVE_CONFLICT' } },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { message: 'Trip modified elsewhere.', code: 'TRAVEL_CONFLICT' } },
          { status: 409 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      travelApi.update(scope, { id: SYNTHETIC_TRIP_ID, revision: 1 }, input, SYNTHETIC_TIME_ZONE),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RequestError && err.status === 409 && err.code === 'TRAVEL_CONFLICT',
    );

    await expect(
      travelApi.archiveCompleted(scope, [{ id: SYNTHETIC_TRIP_ID, revision: 1 }]),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RequestError &&
        err.status === 409 &&
        err.code === 'TRAVEL_ARCHIVE_CONFLICT',
    );

    await expect(
      travelApi.remove(scope, { id: SYNTHETIC_TRIP_ID, revision: 1 }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RequestError && err.status === 409 && err.code === 'TRAVEL_CONFLICT',
    );
  });
});
