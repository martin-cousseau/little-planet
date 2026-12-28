import { createStore, type StoreApi } from 'zustand/vanilla';
import { isValidDayKey } from '@/features/analytics/calendar';
import { newId } from '@/features/shared/sync';
import { deviceTimeZone, localDateInTimeZone } from '@/lib/localDate';
import { isNotConfigured, RequestError } from '@/lib/supabase/client';
import { loadAllTravelTrips } from '@/lib/supabase/travel';
import {
  travelTripInputSchema,
  validateTravelTripDates,
  type TravelApi,
  type TravelListMode,
  type TravelMutationTarget,
  type TravelScope,
  type TravelTrip,
  type TravelTripInput,
  type TravelTripSummary,
} from './contracts';
import { canonicalCountryName } from './countries';

export type TravelLoadState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'refreshing'
  | 'offline'
  | 'signed-out'
  | 'preview'
  | 'error';

export interface TravelPendingMutation {
  operationId: string;
  kind: 'create' | 'update' | 'delete' | 'archive' | 'unarchive';
  previous: TravelTripSummary | null;
  expectedRevision: number | null;
}

export interface TravelState {
  scope: TravelScope | null;

  byId: Record<string, TravelTripSummary>;
  pendingById: Record<string, TravelPendingMutation>;

  loadState: TravelLoadState;
  listMode: TravelListMode;

  serverRevision: number;
  requestedRevision: number;

  notice: string | null;
  lastSyncedAt: number | null;
}

export interface TravelActions {
  hydrate(scope: TravelScope): Promise<void>;
  refresh(): Promise<void>;

  createTrip(input: TravelTripInput, retryId?: string): Promise<TravelTrip | null>;

  updateTrip(target: TravelMutationTarget, input: TravelTripInput): Promise<boolean>;

  completeTrip(target: TravelMutationTarget, endDate: string): Promise<boolean>;

  deleteTrip(target: TravelMutationTarget): Promise<boolean>;

  archiveCompleted(targets: readonly TravelMutationTarget[]): Promise<boolean>;

  unarchiveTrip(target: TravelMutationTarget): Promise<boolean>;

  applyRemoteRevision(revision: number): void;
  setListMode(mode: TravelListMode): void;
  dismissNotice(): void;
  reset(): void;
}

export interface TravelStoreDeps {
  api: TravelApi;
  now?: () => number;
  createId?: () => string;
  getTimeZone?: () => string;
  getToday?: () => string;
  onAuthExpired?: () => void;
}

export type TravelStore = TravelState & TravelActions;

function stripNotes(trip: TravelTrip): TravelTripSummary {
  const { notes: _notes, ...summary } = trip;
  void _notes;
  return summary;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function isAuthError(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    (error.status === 401 || error.code === 'AUTH_REQUIRED')
  );
}

function isSpaceForbiddenError(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    (error.status === 403 || error.code === 'SPACE_FORBIDDEN')
  );
}

function isConflictError(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    (error.status === 409 ||
      error.code === 'TRAVEL_CONFLICT' ||
      error.code === 'TRAVEL_ARCHIVE_CONFLICT')
  );
}

function isNotFoundError(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    (error.status === 404 || error.code === 'TRAVEL_NOT_FOUND')
  );
}

function isNetworkOrTransientError(error: unknown): boolean {
  if (error instanceof RequestError) {
    return error.status >= 500 || error.status === 0 || error.code === 'TRAVEL_UNAVAILABLE';
  }
  return error instanceof TypeError || !isBrowserOnline();
}

function isBrowserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function initialState(listMode: TravelListMode = 'active'): TravelState {
  return {
    scope: null,
    byId: {},
    pendingById: {},
    loadState: 'idle',
    listMode,
    serverRevision: 0,
    requestedRevision: 0,
    notice: null,
    lastSyncedAt: null,
  };
}

/**
 * Dependency-injectable Zustand vanilla store for Travel Planet (spec Sections 8.4 & 8.5).
 *
 * Guarantees:
 * - Scope & session-generation isolation (late responses can never overwrite another account).
 * - Paginated full-history hydration via `loadAllTravelTrips`.
 * - Optimistic create/update/complete/delete/archive/unarchive with surgical per-operation rollback.
 * - Duplicate concurrent mutation prevention per trip ID.
 * - Pending writes preserved across concurrent Realtime refreshes.
 * - Monotonic snapshot protection so older snapshots can never resurrect deleted trips.
 * - Zero `notes` stored in the normalized summary cache.
 */
export function createTravelStore(deps: TravelStoreDeps): StoreApi<TravelStore> {
  const now = deps.now ?? (() => Date.now());
  const createId = deps.createId ?? newId;
  const getTimeZone = deps.getTimeZone ?? deviceTimeZone;
  const getToday =
    deps.getToday ?? (() => localDateInTimeZone(getTimeZone(), new Date(now())));

  let generation = 0;
  let snapshotAbort: AbortController | null = null;
  let activeRefreshPromise: Promise<void> | null = null;
  let localMutationEpoch = 0;
  /** Tracks trip IDs deleted locally along with the `serverRevision` known at deletion time. */
  const deletedRevisionFloor = new Map<string, number>();

  function abortInFlightSnapshot(): void {
    if (snapshotAbort) {
      snapshotAbort.abort();
      snapshotAbort = null;
    }
  }

  return createStore<TravelStore>()((set, get) => {
    function handleAuthExpired(myGen: number): void {
      if (myGen !== generation) return;
      generation += 1;
      abortInFlightSnapshot();
      deletedRevisionFloor.clear();
      set({
        ...initialState(get().listMode),
        loadState: 'signed-out',
        notice: 'Your session expired. Please sign in again.',
      });
      deps.onAuthExpired?.();
    }

    function applySnapshot(
      myGen: number,
      snapshot: { revision: number; trips: TravelTripSummary[] },
      startedAtEpoch: number,
    ): void {
      if (myGen !== generation) return;

      const current = get();

      // Reject strictly older snapshots.
      if (snapshot.revision < current.serverRevision) {
        if (current.loadState === 'refreshing') {
          set({ loadState: 'ready' });
        }
        return;
      }

      // If a local mutation committed while this snapshot was in flight and the
      // snapshot did not observe a newer server revision, do not overwrite local state.
      if (startedAtEpoch < localMutationEpoch && snapshot.revision <= current.serverRevision) {
        if (current.loadState === 'refreshing') {
          set({ loadState: 'ready' });
        }
        return;
      }

      const nextById: Record<string, TravelTripSummary> = {};
      for (const trip of snapshot.trips) {
        const floor = deletedRevisionFloor.get(trip.id);
        if (floor !== undefined && snapshot.revision <= floor) {
          continue;
        }
        nextById[trip.id] = trip;
      }

      // Clear deletion tombstones once the server revision advances past them.
      for (const [id, floor] of deletedRevisionFloor) {
        if (snapshot.revision > floor) {
          deletedRevisionFloor.delete(id);
        }
      }

      // Preserve any locally pending optimistic writes across concurrent refreshes.
      for (const [id, pending] of Object.entries(current.pendingById)) {
        if (pending.kind === 'delete') {
          delete nextById[id];
        } else {
          const optimisticRow = current.byId[id];
          if (optimisticRow) {
            nextById[id] = optimisticRow;
          }
        }
      }

      const nextServerRevision = Math.max(current.serverRevision, snapshot.revision);
      set({
        byId: nextById,
        serverRevision: nextServerRevision,
        requestedRevision: Math.max(current.requestedRevision, nextServerRevision),
        loadState: 'ready',
        lastSyncedAt: now(),
      });
    }

    async function runRefreshLoop(): Promise<void> {
      const startScope = get().scope;
      if (!startScope) return;

      const myGen = generation;
      abortInFlightSnapshot();

      const controller = new AbortController();
      snapshotAbort = controller;

      const beforeState = get();
      if (beforeState.loadState === 'ready' || beforeState.loadState === 'offline') {
        set({ loadState: 'refreshing' });
      }

      const startedAtEpoch = localMutationEpoch;

      try {
        const snapshot = await loadAllTravelTrips(startScope, {
          api: deps.api,
          signal: controller.signal,
        });
        if (myGen !== generation || controller.signal.aborted) return;
        applySnapshot(myGen, snapshot, startedAtEpoch);
      } catch (error) {
        if (myGen !== generation || isAbortError(error)) return;
        if (isAuthError(error)) {
          handleAuthExpired(myGen);
          return;
        }
        if (isSpaceForbiddenError(error)) {
          generation += 1;
          abortInFlightSnapshot();
          deletedRevisionFloor.clear();
          set({
            ...initialState(get().listMode),
            loadState: 'error',
            notice: 'Access to this Travel Planet space changed. Reload to continue.',
          });
          return;
        }
        if (isNotConfigured(error)) {
          set({ loadState: 'preview', notice: null });
          return;
        }
        const hasData = Object.keys(get().byId).length > 0 || get().lastSyncedAt !== null;
        if (isNetworkOrTransientError(error) && hasData) {
          set({
            loadState: 'offline',
            notice: 'Unable to reach Travel Planet. Showing your loaded trips.',
          });
          return;
        }
        set({
          loadState: hasData ? 'ready' : 'error',
          notice: 'Could not refresh trips. Please try again.',
        });
      } finally {
        if (snapshotAbort === controller) {
          snapshotAbort = null;
        }
      }
    }

    return {
      ...initialState(),

      async hydrate(scope) {
        const myGen = ++generation;
        abortInFlightSnapshot();
        deletedRevisionFloor.clear();
        localMutationEpoch = 0;

        const controller = new AbortController();
        snapshotAbort = controller;

        set({
          scope: { userId: scope.userId, spaceId: scope.spaceId },
          byId: {},
          pendingById: {},
          loadState: 'loading',
          serverRevision: 0,
          requestedRevision: 0,
          notice: null,
          lastSyncedAt: null,
        });

        try {
          const snapshot = await loadAllTravelTrips(scope, {
            api: deps.api,
            signal: controller.signal,
          });
          if (myGen !== generation || controller.signal.aborted) return;
          applySnapshot(myGen, snapshot, 0);
        } catch (error) {
          if (myGen !== generation || isAbortError(error)) return;
          if (isAuthError(error)) {
            handleAuthExpired(myGen);
            return;
          }
          if (isNotConfigured(error)) {
            set({
              scope: null,
              byId: {},
              pendingById: {},
              loadState: 'preview',
              notice: null,
            });
            return;
          }
          if (isSpaceForbiddenError(error)) {
            set({
              scope: null,
              byId: {},
              pendingById: {},
              loadState: 'error',
              notice: 'You no longer have access to this space.',
            });
            return;
          }
          set({
            loadState: isBrowserOnline() ? 'error' : 'offline',
            notice: 'Unable to load your trips. Check your connection and try again.',
          });
        } finally {
          if (snapshotAbort === controller) {
            snapshotAbort = null;
          }
        }
      },

      async refresh() {
        const state = get();
        if (!state.scope) return;

        if (activeRefreshPromise) {
          await activeRefreshPromise;
          if (get().requestedRevision > get().serverRevision && get().scope) {
            return get().refresh();
          }
          return;
        }

        const task = runRefreshLoop();
        activeRefreshPromise = task;
        try {
          await task;
        } finally {
          if (activeRefreshPromise === task) {
            activeRefreshPromise = null;
          }
        }

        // If a higher remote revision arrived while we were refreshing, converge with one follow-up.
        if (get().scope && get().requestedRevision > get().serverRevision) {
          await get().refresh();
        }
      },

      async createTrip(input, retryId) {
        const state = get();
        if (!state.scope) return null;

        const parsed = travelTripInputSchema.safeParse(input);
        if (!parsed.success) {
          set({ notice: parsed.error.issues[0]?.message ?? 'Please check the trip details.' });
          return null;
        }
        const dateCheck = validateTravelTripDates(parsed.data, getToday());
        if (!dateCheck.valid) {
          set({ notice: dateCheck.errors[0]?.message ?? 'Please check the trip dates.' });
          return null;
        }

        const id = retryId ?? createId();
        if (state.pendingById[id]) {
          return null;
        }

        const myGen = generation;
        const scope = state.scope;
        const operationId = createId();
        const nowIso = new Date(now()).toISOString();
        const validInput = parsed.data;

        const optimistic: TravelTripSummary = {
          id,
          space_id: scope.spaceId,
          owner_id: scope.userId,
          country_code: validInput.country_code,
          country_name: canonicalCountryName(validInput.country_code),
          city: validInput.city,
          lat: validInput.lat,
          lng: validInput.lng,
          start_date: validInput.start_date,
          end_date: validInput.end_date,
          status: validInput.status,
          archived_at: null,
          source: 'manual',
          journey_ref: null,
          schengen_override: validInput.schengen_override,
          revision: 1,
          created_at: nowIso,
          updated_at: nowIso,
        };

        deletedRevisionFloor.delete(id);

        set((current) => ({
          byId: { ...current.byId, [id]: optimistic },
          pendingById: {
            ...current.pendingById,
            [id]: {
              operationId,
              kind: 'create',
              previous: null,
              expectedRevision: null,
            },
          },
          notice: null,
        }));

        try {
          const created = await deps.api.create(scope, id, validInput, getTimeZone());
          if (myGen !== generation) return null;

          localMutationEpoch += 1;
          const summary = stripNotes(created);

          set((current) => {
            const nextPending = { ...current.pendingById };
            if (nextPending[id]?.operationId === operationId) {
              delete nextPending[id];
            }
            return {
              byId: { ...current.byId, [id]: summary },
              pendingById: nextPending,
              lastSyncedAt: now(),
            };
          });

          return created;
        } catch (error) {
          if (myGen !== generation) return null;
          if (isAuthError(error)) {
            handleAuthExpired(myGen);
            return null;
          }

          set((current) => {
            const pending = current.pendingById[id];
            if (pending?.operationId !== operationId) return current;
            const nextById = { ...current.byId };
            delete nextById[id];
            const nextPending = { ...current.pendingById };
            delete nextPending[id];
            return {
              byId: nextById,
              pendingById: nextPending,
              loadState: isNetworkOrTransientError(error) ? 'offline' : current.loadState,
              notice: isNetworkOrTransientError(error)
                ? 'Could not confirm trip creation. Refreshing your history before retrying.'
                : error instanceof RequestError
                  ? error.message
                  : 'Could not save the new trip. Please try again.',
            };
          });

          if (isNetworkOrTransientError(error)) {
            void get().refresh();
          }
          return null;
        }
      },

      async updateTrip(target, input) {
        const state = get();
        if (!state.scope) return false;
        if (state.pendingById[target.id]) return false;

        const previous = state.byId[target.id];
        if (!previous || previous.archived_at !== null) {
          return false;
        }

        const parsed = travelTripInputSchema.safeParse(input);
        if (!parsed.success) {
          set({ notice: parsed.error.issues[0]?.message ?? 'Please check the trip details.' });
          return false;
        }
        const dateCheck = validateTravelTripDates(parsed.data, getToday());
        if (!dateCheck.valid) {
          set({ notice: dateCheck.errors[0]?.message ?? 'Please check the trip dates.' });
          return false;
        }

        const myGen = generation;
        const scope = state.scope;
        const operationId = createId();
        const validInput = parsed.data;
        const nowIso = new Date(now()).toISOString();

        const optimistic: TravelTripSummary = {
          ...previous,
          country_code: validInput.country_code,
          country_name: canonicalCountryName(validInput.country_code),
          city: validInput.city,
          lat: validInput.lat,
          lng: validInput.lng,
          start_date: validInput.start_date,
          end_date: validInput.end_date,
          status: validInput.status,
          schengen_override: validInput.schengen_override,
          updated_at: nowIso,
        };

        set((current) => ({
          byId: { ...current.byId, [target.id]: optimistic },
          pendingById: {
            ...current.pendingById,
            [target.id]: {
              operationId,
              kind: 'update',
              previous,
              expectedRevision: target.revision,
            },
          },
          notice: null,
        }));

        try {
          const updated = await deps.api.update(scope, target, validInput, getTimeZone());
          if (myGen !== generation) return false;

          localMutationEpoch += 1;
          const summary = stripNotes(updated);

          set((current) => {
            const nextPending = { ...current.pendingById };
            if (nextPending[target.id]?.operationId === operationId) {
              delete nextPending[target.id];
            }
            return {
              byId: { ...current.byId, [target.id]: summary },
              pendingById: nextPending,
              lastSyncedAt: now(),
            };
          });
          return true;
        } catch (error) {
          if (myGen !== generation) return false;
          if (isAuthError(error)) {
            handleAuthExpired(myGen);
            return false;
          }

          const conflict = isConflictError(error);
          const notFound = isNotFoundError(error);
          const transient = isNetworkOrTransientError(error);

          set((current) => {
            const pending = current.pendingById[target.id];
            if (pending?.operationId !== operationId) return current;
            const nextById = { ...current.byId };
            if (notFound) {
              delete nextById[target.id];
            } else {
              nextById[target.id] = previous;
            }
            const nextPending = { ...current.pendingById };
            delete nextPending[target.id];
            return {
              byId: nextById,
              pendingById: nextPending,
              loadState: transient ? 'offline' : current.loadState,
              notice: conflict
                ? 'This trip was updated elsewhere. Refreshing the latest saved version.'
                : notFound
                  ? 'This trip is no longer available.'
                  : transient
                    ? 'Could not confirm changes. Refreshing your history.'
                    : error instanceof RequestError
                      ? error.message
                      : 'Could not update the trip. Changes were reverted.',
            };
          });

          if (conflict || notFound || transient) {
            await get().refresh();
          }
          return false;
        }
      },

      async completeTrip(target, endDate) {
        const state = get();
        if (!state.scope) return false;
        if (state.pendingById[target.id]) return false;

        const previous = state.byId[target.id];
        if (!previous || previous.archived_at !== null) return false;

        if (!isValidDayKey(endDate) || endDate < previous.start_date) {
          set({ notice: 'Departure must be a valid date on or after arrival.' });
          return false;
        }

        const dateCheck = validateTravelTripDates(
          { start_date: previous.start_date, end_date: endDate, status: 'completed' },
          getToday(),
        );
        if (!dateCheck.valid) {
          set({ notice: dateCheck.errors[0]?.message ?? 'Completed stays cannot end in the future.' });
          return false;
        }

        const myGen = generation;
        const scope = state.scope;
        const operationId = createId();
        const nowIso = new Date(now()).toISOString();

        const optimistic: TravelTripSummary = {
          ...previous,
          status: 'completed',
          end_date: endDate,
          updated_at: nowIso,
        };

        set((current) => ({
          byId: { ...current.byId, [target.id]: optimistic },
          pendingById: {
            ...current.pendingById,
            [target.id]: {
              operationId,
              kind: 'update',
              previous,
              expectedRevision: target.revision,
            },
          },
          notice: null,
        }));

        try {
          // Fetch current detail first so completing a stay never overwrites existing notes.
          const detail = await deps.api.detail(scope, target.id);
          if (myGen !== generation) return false;

          if (detail.archived_at !== null || detail.revision !== target.revision) {
            throw new RequestError(409, 'Trip changed concurrently.', 'TRAVEL_CONFLICT');
          }

          const input: TravelTripInput = {
            country_code: detail.country_code,
            city: detail.city,
            lat: detail.lat,
            lng: detail.lng,
            start_date: detail.start_date,
            end_date: endDate,
            status: 'completed',
            notes: detail.notes,
            schengen_override: detail.schengen_override,
          };

          const updated = await deps.api.update(
            scope,
            { id: target.id, revision: detail.revision },
            input,
            getTimeZone(),
          );
          if (myGen !== generation) return false;

          localMutationEpoch += 1;
          const summary = stripNotes(updated);

          set((current) => {
            const nextPending = { ...current.pendingById };
            if (nextPending[target.id]?.operationId === operationId) {
              delete nextPending[target.id];
            }
            return {
              byId: { ...current.byId, [target.id]: summary },
              pendingById: nextPending,
              lastSyncedAt: now(),
            };
          });
          return true;
        } catch (error) {
          if (myGen !== generation) return false;
          if (isAuthError(error)) {
            handleAuthExpired(myGen);
            return false;
          }

          const conflict = isConflictError(error);
          const notFound = isNotFoundError(error);

          set((current) => {
            const pending = current.pendingById[target.id];
            if (pending?.operationId !== operationId) return current;
            const nextById = { ...current.byId };
            if (notFound) {
              delete nextById[target.id];
            } else {
              nextById[target.id] = previous;
            }
            const nextPending = { ...current.pendingById };
            delete nextPending[target.id];
            return {
              byId: nextById,
              pendingById: nextPending,
              notice: conflict
                ? 'This trip changed elsewhere. Refreshing the latest saved version.'
                : 'Could not mark the trip completed. Please try again.',
            };
          });

          if (conflict || notFound || isNetworkOrTransientError(error)) {
            await get().refresh();
          }
          return false;
        }
      },

      async deleteTrip(target) {
        const state = get();
        if (!state.scope) return false;
        if (state.pendingById[target.id]) return false;

        const previous = state.byId[target.id];
        if (!previous) return false;

        const myGen = generation;
        const scope = state.scope;
        const operationId = createId();

        set((current) => {
          const nextById = { ...current.byId };
          delete nextById[target.id];
          return {
            byId: nextById,
            pendingById: {
              ...current.pendingById,
              [target.id]: {
                operationId,
                kind: 'delete',
                previous,
                expectedRevision: target.revision,
              },
            },
            notice: null,
          };
        });

        try {
          await deps.api.remove(scope, target);
          if (myGen !== generation) return false;

          localMutationEpoch += 1;
          deletedRevisionFloor.set(target.id, get().serverRevision);

          set((current) => {
            const nextPending = { ...current.pendingById };
            if (nextPending[target.id]?.operationId === operationId) {
              delete nextPending[target.id];
            }
            return {
              pendingById: nextPending,
              lastSyncedAt: now(),
            };
          });
          return true;
        } catch (error) {
          if (myGen !== generation) return false;
          if (isAuthError(error)) {
            handleAuthExpired(myGen);
            return false;
          }

          const conflict = isConflictError(error);
          const notFound = isNotFoundError(error);
          const transient = isNetworkOrTransientError(error);

          set((current) => {
            const pending = current.pendingById[target.id];
            if (pending?.operationId !== operationId) return current;
            const nextById = { ...current.byId };
            if (!notFound) {
              nextById[target.id] = previous;
            }
            const nextPending = { ...current.pendingById };
            delete nextPending[target.id];
            return {
              byId: nextById,
              pendingById: nextPending,
              loadState: transient ? 'offline' : current.loadState,
              notice: conflict
                ? 'This trip changed before deletion. Refreshing authoritative records.'
                : notFound
                  ? 'This trip was already removed.'
                  : transient
                    ? 'Could not confirm deletion. Refreshing your history.'
                    : 'Could not delete the trip. It has been restored.',
            };
          });

          if (conflict || notFound || transient) {
            await get().refresh();
          }
          return false;
        }
      },

      async archiveCompleted(targets) {
        const state = get();
        if (!state.scope || targets.length === 0) return false;

        // Deduplicate and retain strictly eligible completed unarchived stays not already pending.
        const seen = new Set<string>();
        const confirmedTargets: TravelMutationTarget[] = [];
        const previousById = new Map<string, TravelTripSummary>();

        for (const target of targets) {
          const normalizedId = target.id.toLowerCase();
          if (seen.has(normalizedId)) continue;
          seen.add(normalizedId);

          if (state.pendingById[target.id]) {
            return false;
          }
          const row = state.byId[target.id];
          if (!row) continue;
          if (row.status !== 'completed' || row.archived_at !== null) {
            continue;
          }
          confirmedTargets.push({ id: row.id, revision: target.revision });
          previousById.set(row.id, row);
        }

        if (confirmedTargets.length === 0) {
          return false;
        }

        const myGen = generation;
        const scope = state.scope;
        const operationId = createId();
        const optimisticArchivedAt = new Date(now()).toISOString();

        set((current) => {
          const nextById = { ...current.byId };
          const nextPending = { ...current.pendingById };

          for (const target of confirmedTargets) {
            const prev = previousById.get(target.id)!;
            nextById[target.id] = {
              ...prev,
              archived_at: optimisticArchivedAt,
            };
            nextPending[target.id] = {
              operationId,
              kind: 'archive',
              previous: prev,
              expectedRevision: target.revision,
            };
          }

          return {
            byId: nextById,
            pendingById: nextPending,
            notice: null,
          };
        });

        try {
          await deps.api.archiveCompleted(scope, confirmedTargets);
          if (myGen !== generation) return false;

          localMutationEpoch += 1;

          set((current) => {
            const nextPending = { ...current.pendingById };
            for (const target of confirmedTargets) {
              if (nextPending[target.id]?.operationId === operationId) {
                delete nextPending[target.id];
              }
            }
            return {
              pendingById: nextPending,
              lastSyncedAt: now(),
            };
          });

          // Fetch authoritative server archive timestamps and bumped revisions.
          await get().refresh();
          return true;
        } catch (error) {
          if (myGen !== generation) return false;
          if (isAuthError(error)) {
            handleAuthExpired(myGen);
            return false;
          }

          const conflict = isConflictError(error);
          const transient = isNetworkOrTransientError(error);

          // Roll back ONLY participating stays belonging to this operation.
          set((current) => {
            const nextById = { ...current.byId };
            const nextPending = { ...current.pendingById };
            for (const target of confirmedTargets) {
              if (nextPending[target.id]?.operationId !== operationId) continue;
              const prev = previousById.get(target.id);
              if (prev) {
                nextById[target.id] = prev;
              }
              delete nextPending[target.id];
            }
            return {
              byId: nextById,
              pendingById: nextPending,
              loadState: transient ? 'offline' : current.loadState,
              notice: conflict
                ? 'Some completed trips changed before archiving. Please review the updated count.'
                : 'Could not archive completed trips. Changes were reverted.',
            };
          });

          if (conflict || transient) {
            await get().refresh();
          }
          return false;
        }
      },

      async unarchiveTrip(target) {
        const state = get();
        if (!state.scope) return false;
        if (state.pendingById[target.id]) return false;

        const previous = state.byId[target.id];
        if (!previous || previous.archived_at === null) return false;

        const myGen = generation;
        const scope = state.scope;
        const operationId = createId();

        set((current) => ({
          byId: {
            ...current.byId,
            [target.id]: {
              ...previous,
              archived_at: null,
            },
          },
          pendingById: {
            ...current.pendingById,
            [target.id]: {
              operationId,
              kind: 'unarchive',
              previous,
              expectedRevision: target.revision,
            },
          },
          notice: null,
        }));

        try {
          const restored = await deps.api.unarchive(scope, target);
          if (myGen !== generation) return false;

          localMutationEpoch += 1;

          set((current) => {
            const nextPending = { ...current.pendingById };
            if (nextPending[target.id]?.operationId === operationId) {
              delete nextPending[target.id];
            }
            return {
              byId: { ...current.byId, [target.id]: restored },
              pendingById: nextPending,
              lastSyncedAt: now(),
            };
          });
          return true;
        } catch (error) {
          if (myGen !== generation) return false;
          if (isAuthError(error)) {
            handleAuthExpired(myGen);
            return false;
          }

          const conflict = isConflictError(error);
          const notFound = isNotFoundError(error);
          const transient = isNetworkOrTransientError(error);

          set((current) => {
            const pending = current.pendingById[target.id];
            if (pending?.operationId !== operationId) return current;
            const nextById = { ...current.byId };
            if (notFound) {
              delete nextById[target.id];
            } else {
              nextById[target.id] = previous;
            }
            const nextPending = { ...current.pendingById };
            delete nextPending[target.id];
            return {
              byId: nextById,
              pendingById: nextPending,
              loadState: transient ? 'offline' : current.loadState,
              notice: conflict
                ? 'This archived trip changed elsewhere. Refreshing your trips.'
                : 'Could not restore the trip from Archived.',
            };
          });

          if (conflict || notFound || transient) {
            await get().refresh();
          }
          return false;
        }
      },

      applyRemoteRevision(revision) {
        if (!Number.isInteger(revision) || revision <= 0) return;
        const state = get();
        if (!state.scope) return;
        if (revision <= Math.max(state.serverRevision, state.requestedRevision)) {
          return;
        }
        set({ requestedRevision: revision });
        void get().refresh();
      },

      setListMode(mode) {
        set({ listMode: mode });
      },

      dismissNotice() {
        set({ notice: null });
      },

      reset() {
        generation += 1;
        abortInFlightSnapshot();
        deletedRevisionFloor.clear();
        localMutationEpoch = 0;
        activeRefreshPromise = null;
        set(initialState('active'));
      },
    };
  });
}
