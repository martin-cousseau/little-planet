import { create } from 'zustand';
import {
  checkinsApi, cycleApi, goalsApi, journalApi, tripsApi, type FeatureApi, type FeatureScope,
} from '@/lib/supabase/features';
import { usePlanetRewardsStore } from '../rewards/checkinRewards';
import type { LifeTab } from '../shared/featureUi';
import { createSyncQueue, LOCAL_OWNER, newId, patchRow, revertRow, syncMessage } from '../shared/sync';
import {
  LIMITS,
  type CheckinInput, type CheckinMood, type CycleInput, type CycleLog, type DailyCheckin, type GoalInput,
  type JournalEntry, type JournalInput, type ProjectGoal,
  type Trip, type TripInput,
} from './types';

/** Ordered lowest-to-highest mood ladder for gentle, clamped mood boosts. */
export const MOOD_LADDER: readonly CheckinMood[] = [
  'stressed',
  'low',
  'tired',
  'calm',
  'good',
  'radiant',
];

/** Nudges a check-in mood up by one level, clamped at `'radiant'`. Unknown moods pass through unchanged. */
export function nudgeMoodLevel(current: CheckinMood): CheckinMood {
  const index = MOOD_LADDER.indexOf(current);
  if (index < 0 || index >= MOOD_LADDER.length - 1) return current;
  return MOOD_LADDER[index + 1]!;
}

interface Collections {
  checkins: DailyCheckin[];
  goals: ProjectGoal[];
  trips: Trip[];
  /** Owner-only in-memory collection for local preview and optimistic writes. Dropped on sign-out. */
  journal: JournalEntry[];
  /** Never shared either. The partner may see two dates of it, if the player says so. */
  cycleLogs: CycleLog[];
}

type Kind = keyof Collections;
type RowOf<K extends Kind> = Collections[K][number];

const APIS: { [K in Kind]: FeatureApi<RowOf<K>> } = {
  checkins: checkinsApi,
  goals: goalsApi,
  trips: tripsApi,
  journal: journalApi,
  cycleLogs: cycleApi,
};
const KINDS = Object.keys(APIS) as Kind[];
/** Journal entries are fetched on demand inside the Journal dashboard rather than on every Life refresh. */
const REFRESH_KINDS = KINDS.filter((kind) => kind !== 'journal');

export type CheckinsLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface LifeState extends Collections {
  /** Who "me" is in the rows: the user, or a stand-in for the local preview. */
  ownerId: string;
  /** The live space currently scoped into this store, or null in local preview. */
  scopeSpaceId: string | null;
  status: 'idle' | 'loading' | 'ready';
  /** Dedicated load status for `daily_checkins`, published atomically with accepted rows. */
  checkinsStatus: CheckinsLoadStatus;
  partnerCycle: Pick<CycleLog, 'start_date' | 'end_date'> | null;
  notice: string | null;
  /** Unsent forms, so that closing the drawer loses nothing. In memory only. */
  drafts: Partial<Record<LifeTab, unknown>>;
}

/** Writes show at once. They resolve to false if they were refused or taken back. */
interface LifeActions {
  hydrate: (scope: FeatureScope) => Promise<void>;
  refresh: () => Promise<void>;
  /** One a day: saving the same day again replaces it. */
  saveCheckin: (input: CheckinInput) => Promise<boolean>;
  updateCheckin: (id: string, patch: Partial<CheckinInput>) => Promise<boolean>;
  /** Gently nudges the local player's existing today check-in mood up 1 level, clamped at max. Never creates rows. */
  nudgeTodayCheckinMood: (todayDate: string) => Promise<boolean>;
  deleteCheckin: (id: string) => Promise<boolean>;
  createGoal: (input: GoalInput) => Promise<boolean>;
  updateGoal: (id: string, patch: Partial<GoalInput>) => Promise<boolean>;
  deleteGoal: (id: string) => Promise<boolean>;
  createTrip: (input: TripInput) => Promise<boolean>;
  updateTrip: (id: string, patch: Partial<TripInput>) => Promise<boolean>;
  deleteTrip: (id: string) => Promise<boolean>;
  addChecklistItem: (tripId: string, text: string) => Promise<boolean>;
  toggleChecklistItem: (tripId: string, itemId: string) => Promise<boolean>;
  removeChecklistItem: (tripId: string, itemId: string) => Promise<boolean>;
  createJournalEntry: (input: JournalInput) => Promise<boolean>;
  updateJournalEntry: (id: string, patch: Partial<JournalInput>) => Promise<boolean>;
  deleteJournalEntry: (id: string) => Promise<boolean>;
  createCycleLog: (input: CycleInput) => Promise<boolean>;
  updateCycleLog: (id: string, patch: Partial<CycleInput>) => Promise<boolean>;
  deleteCycleLog: (id: string) => Promise<boolean>;
  /** Lets the partner see the dates of the latest period. Off until switched on. */
  setCycleSharing: (shared: boolean) => Promise<boolean>;
  setDraft: (tab: LifeTab, draft: unknown) => void;
  setNotice: (notice: string | null) => void;
  reset: () => void;
}

export type LifeStore = LifeState & LifeActions;

const NO_SCOPE: FeatureScope = { spaceId: null, userId: null, worldId: null };

function initialState(): LifeState {
  return {
    checkins: [], goals: [], trips: [], journal: [], cycleLogs: [],
    ownerId: LOCAL_OWNER, scopeSpaceId: null, status: 'idle', checkinsStatus: 'idle',
    partnerCycle: null, notice: null, drafts: {},
  };
}

/** Newest first, as the server sends them. */
const SORT_DATE: { [K in Kind]: (row: RowOf<K>) => string } = {
  checkins: (row) => row.checkin_date,
  goals: (row) => row.created_at,
  trips: (row) => row.created_at,
  journal: (row) => row.entry_date,
  cycleLogs: (row) => row.start_date,
};

function sorted<K extends Kind>(kind: K, rows: RowOf<K>[]): RowOf<K>[] {
  const date = SORT_DATE[kind] as (row: RowOf<K>) => string;
  return [...rows].sort(
    (a, b) =>
      date(b).localeCompare(date(a)) ||
      b.created_at.localeCompare(a.created_at) ||
      b.id.localeCompare(a.id),
  );
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value)));

/** Trimmed, and null rather than blank. */
function textOrNull(value: string | null, max: number): string | null {
  return value?.trim().slice(0, max) || null;
}

/** Tidies the text fields that are present, and leaves the rest alone. */
function tidy<T extends object>(patch: T, limits: Partial<Record<keyof T, [max: number, blank: 'null' | 'keep']>>): T {
  const result = { ...patch };
  for (const key of Object.keys(limits) as (keyof T)[]) {
    const value = result[key];
    const [max, blank] = limits[key]!;
    if (typeof value !== 'string') continue;
    result[key] = (blank === 'null' ? textOrNull(value, max) : value.trim().slice(0, max)) as T[keyof T];
  }
  return result;
}

const tidyCheckin = <T extends Partial<CheckinInput>>(input: T): T => {
  const result = tidy(input, { note: [LIMITS.notes, 'null'] } as never);
  if (result.energy !== undefined) result.energy = clamp(result.energy, 1, 5);
  if (typeof result.sleep_hours === 'number') {
    result.sleep_hours = Math.min(24, Math.max(0, Math.round(result.sleep_hours * 100) / 100));
  }
  return result;
};

const tidyGoal = <T extends Partial<GoalInput>>(input: T): T => {
  const result = tidy(input, { title: [LIMITS.title, 'keep'] } as never);
  if (result.category !== undefined) result.category = result.category.trim().slice(0, LIMITS.category) || 'general';
  if (result.progress_pct !== undefined) result.progress_pct = clamp(result.progress_pct, 0, 100);
  if (typeof result.target_date === 'string') result.target_date = result.target_date.trim() || null;
  return result;
};

const tidyTrip = <T extends Partial<TripInput>>(input: T): T =>
  tidy(input, {
    title: [LIMITS.title, 'keep'], destination: [LIMITS.title, 'keep'], notes: [LIMITS.tripNotes, 'null'],
  } as never);

const tidyJournal = <T extends Partial<JournalInput>>(input: T): T => {
  const result = tidy(input, {
    title: [LIMITS.journalTitle, 'keep'], body: [LIMITS.journalBody, 'keep'],
  } as never);
  if (result.tags) {
    const tags = result.tags.map((tag) => tag.trim().replace(/^#/, '').toLowerCase().slice(0, 30));
    result.tags = [...new Set(tags.filter(Boolean))].slice(0, 12);
  }
  return result;
};

const tidyCycle = <T extends Partial<CycleInput>>(input: T): T =>
  tidy(input, { notes: [LIMITS.notes, 'null'] } as never);

export const useLifeStore = create<LifeStore>()((set, get) => {
  let scope = NO_SCOPE;
  let queue = createSyncQueue();
  /** Goes up when the player changes. Answers to an earlier player are dropped. */
  let session = 0;
  /** Goes up with every local change, so that a slow list never overwrites one. */
  let revision = 0;
  let inFlightRefresh: { promise: Promise<void>; session: number; revision: number } | null = null;
  const MAX_STALE_CHECKINS_RETRIES = 3;

  function setRows<K extends Kind>(kind: K, change: (rows: RowOf<K>[]) => RowOf<K>[]) {
    set((state) => ({ [kind]: sorted(kind, change(state[kind] as RowOf<K>[])) }) as Partial<LifeStore>);
  }

  function refuse(notice: string) {
    set({ notice });
    return Promise.resolve(false);
  }

  /** Sends a write after all earlier ones, and takes it back if it fails. */
  async function send<T>(
    request: (target: FeatureScope) => Promise<T>,
    rollback: () => void,
    onSaved?: (result: T) => void,
  ): Promise<boolean> {
    const mine = session;
    const target = scope;
    revision++;
    set({ notice: null });
    try {
      const result = await queue.run(() => request(target));
      if (mine === session) onSaved?.(result);
      return mine === session;
    } catch (error) {
      if (mine === session) {
        rollback();
        set({ notice: syncMessage(error, 'That wasn’t saved.') });
      }
      return false;
    }
  }

  function createRow<K extends Kind>(kind: K, row: RowOf<K>): Promise<boolean> {
    const api = APIS[kind] as FeatureApi<RowOf<K>>;
    setRows(kind, (rows) => [...rows, row]);
    return send(
      (target) => api.insert(target, row),
      () => setRows(kind, (rows) => rows.filter((item) => item.id !== row.id)),
      // A check-in from another device keeps the id that it already had.
      ({ id }) => {
        if (id !== row.id) setRows(kind, (rows) => patchRow<RowOf<K>>(rows, row.id, { id } as never));
      },
    );
  }

  function updateRow<K extends Kind>(kind: K, id: string, patch: Partial<RowOf<K>>): Promise<boolean> {
    const api = APIS[kind] as FeatureApi<RowOf<K>>;
    const before = (get()[kind] as RowOf<K>[]).find((row) => row.id === id);
    if (!before || !canEdit(before)) return Promise.resolve(false);
    setRows(kind, (rows) => patchRow<RowOf<K>>(rows, id, patch));
    return send(
      (target) => api.update(target, id, patch),
      () => setRows(kind, (rows) => revertRow<RowOf<K>>(rows, id, patch, before)),
    );
  }

  function removeRow<K extends Kind>(kind: K, id: string): Promise<boolean> {
    const api = APIS[kind] as FeatureApi<RowOf<K>>;
    const before = (get()[kind] as RowOf<K>[]).find((row) => row.id === id);
    if (!before || !canEdit(before)) return Promise.resolve(false);
    setRows(kind, (rows) => rows.filter((row) => row.id !== id));
    return send(
      (target) => api.remove(target, id),
      () => setRows(kind, (rows) => [...rows, before]),
    );
  }

  /** Trips belong to both. Everything else only to whoever wrote it. */
  const canEdit = (row: object) => !('user_id' in row) || row.user_id === get().ownerId;

  function stamp() {
    const now = new Date().toISOString();
    return { id: newId(), created_at: now, updated_at: now };
  }
  const owned = () => ({
    ...stamp(), user_id: get().ownerId, space_id: scope.spaceId ?? LOCAL_OWNER,
  });

  function tripDatesProblem(start: string | null, end: string | null) {
    return start && end && end < start ? 'The trip can’t end before it starts.' : null;
  }

  function cycleProblem(id: string | null, start: string, end: string | null) {
    if (!start) return 'Pick the day it started.';
    if (end && end < start) return 'The period can’t end before it starts.';
    return get().cycleLogs.some((log) => log.id !== id && log.start_date === start)
      ? 'There’s already a period starting that day.'
      : null;
  }

  function changeChecklist(tripId: string, change: (list: Trip['checklist']) => Trip['checklist']) {
    const trip = get().trips.find((row) => row.id === tripId);
    return trip
      ? updateRow('trips', tripId, { checklist: change(trip.checklist) })
      : Promise.resolve(false);
  }

  return {
    ...initialState(),

    async hydrate(next) {
      if (next.spaceId !== scope.spaceId || next.userId !== scope.userId) {
        session++;
        queue = createSyncQueue();
        inFlightRefresh = null;
        set({
          ...initialState(),
          ownerId: next.userId ?? LOCAL_OWNER,
          scopeSpaceId: next.spaceId && next.userId ? next.spaceId : null,
        });
      }
      scope = next;
      usePlanetRewardsStore.getState().setScope(next);
      await get().refresh();
    },

    async refresh() {
      if (!scope.spaceId || !scope.userId) {
        set({ status: 'ready', checkinsStatus: 'idle', scopeSpaceId: null });
        await usePlanetRewardsStore.getState().refresh();
        return;
      }

      if (
        inFlightRefresh &&
        inFlightRefresh.session === session &&
        inFlightRefresh.revision === revision
      ) {
        return inFlightRefresh.promise;
      }

      const mine = session;
      const startedRevision = revision;

      const runRefresh = async (attempt: number): Promise<void> => {
        if (mine !== session) return;
        set((state) => {
          const nextStatus = state.status === 'idle' ? 'loading' : state.status;
          const nextCheckinsStatus =
            state.checkinsStatus === 'idle' || state.checkinsStatus === 'error'
              ? 'loading'
              : state.checkinsStatus;
          if (nextStatus === state.status && nextCheckinsStatus === state.checkinsStatus) {
            return state;
          }
          return { status: nextStatus, checkinsStatus: nextCheckinsStatus };
        });
        await queue.idle();
        if (mine !== session) return;
        const before = revision;
        const target = scope;
        const [lists, partner] = await Promise.all([
          Promise.allSettled(REFRESH_KINDS.map((kind) => APIS[kind].list(target))),
          cycleApi.partnerSummary(target).catch(() => null),
          usePlanetRewardsStore.getState().refresh(),
        ]);
        if (mine !== session) return;
        const failed = lists.find((result) => result.status === 'rejected');
        const checkinsIndex = REFRESH_KINDS.indexOf('checkins');
        const checkinsResult = lists[checkinsIndex];
        const nextPatch: Partial<LifeState> = {
          status: 'ready',
          partnerCycle: partner,
          ...(failed && { notice: syncMessage(failed.reason, 'Some of this couldn’t be loaded.') }),
        };
        let retryStaleCheckins = false;
        if (before === revision) {
          lists.forEach((result, i) => {
            if (result.status === 'fulfilled') {
              const kind = REFRESH_KINDS[i]!;
              nextPatch[kind] = sorted(kind, result.value as never) as never;
            }
          });
          nextPatch.checkinsStatus =
            checkinsResult?.status === 'fulfilled' ? 'ready' : 'error';
        } else if (checkinsResult?.status === 'rejected') {
          nextPatch.checkinsStatus = 'error';
        } else {
          // Stale read discarded because a local mutation landed in flight.
          // Retry once queued writes finish; never decide on a new visit from stale data.
          if (attempt < MAX_STALE_CHECKINS_RETRIES) {
            retryStaleCheckins = true;
          } else {
            nextPatch.checkinsStatus = 'idle';
          }
        }
        set(nextPatch);
        if (retryStaleCheckins && mine === session) {
          return runRefresh(attempt + 1);
        }
      };

      const entry = {
        session: mine,
        revision: startedRevision,
        promise: Promise.resolve(),
      };
      entry.promise = runRefresh(0).finally(() => {
        if (inFlightRefresh === entry) inFlightRefresh = null;
      });
      inFlightRefresh = entry;
      return entry.promise;
    },

    // --- Daily check-in -----------------------------------------------------
    saveCheckin(input) {
      const row = tidyCheckin(input);
      const { checkins, ownerId } = get();
      const same = checkins.find((item) =>
        item.user_id === ownerId && item.checkin_date === row.checkin_date);
      const mine = session;
      if (same) {
        usePlanetRewardsStore.getState().dismissToast();
        const alreadyClaimed =
          usePlanetRewardsStore.getState().confirmedClaims[row.checkin_date] === true;
        return updateRow('checkins', same.id, row).then(async (saved) => {
          // If an existing check-in for today wasn't previously rewarded, the DB trigger
          // grants the missing reward on update and this RPC acknowledges it once for UI feedback.
          if (saved && mine === session && !alreadyClaimed && scope.spaceId && scope.userId) {
            await usePlanetRewardsStore.getState().awardDailyCheckin(row.checkin_date);
          }
          return saved;
        });
      }
      return createRow('checkins', { ...owned(), ...row }).then(async (saved) => {
        if (saved && mine === session) {
          await usePlanetRewardsStore.getState().awardDailyCheckin(row.checkin_date);
        }
        return saved;
      });
    },
    updateCheckin: (id, patch) => updateRow('checkins', id, tidyCheckin(patch)),
    nudgeTodayCheckinMood(todayDate) {
      const { checkins, ownerId } = get();
      const row = checkins.find(
        (item) => item.user_id === ownerId && item.checkin_date === todayDate,
      );
      if (!row) return Promise.resolve(false);
      const current = row.mood as CheckinMood;
      const next = nudgeMoodLevel(current);
      if (next === current) return Promise.resolve(false);
      return updateRow('checkins', row.id, { mood: next });
    },
    deleteCheckin: (id) => removeRow('checkins', id),

    // --- Goals --------------------------------------------------------------
    createGoal(input) {
      const row = tidyGoal(input);
      if (!row.title) return refuse('Give the goal a title.');
      const mine = session;
      const created = { ...owned(), ...row };
      return createRow('goals', created).then(async (saved) => {
        if (saved && mine === session) {
          // Goal inserts keep the client-generated id (unlike same-day check-in replacement).
          await usePlanetRewardsStore.getState().awardGoalCreated(created.id);
        }
        return saved;
      });
    },
    updateGoal(id, patch) {
      const row = tidyGoal(patch);
      return row.title === '' ? refuse('Give the goal a title.') : updateRow('goals', id, row);
    },
    deleteGoal: (id) => removeRow('goals', id),

    // --- Trips --------------------------------------------------------------
    createTrip(input) {
      const row = tidyTrip(input);
      const problem = !row.title || !row.destination
        ? 'A trip needs a title and a destination.'
        : tripDatesProblem(row.start_date, row.end_date);
      if (problem) return refuse(problem);
      return createRow('trips', {
        ...stamp(), space_id: scope.spaceId ?? LOCAL_OWNER, created_by: scope.userId, ...row,
      });
    },
    updateTrip(id, patch) {
      const row = tidyTrip(patch);
      const trip = get().trips.find((item) => item.id === id);
      if (!trip) return Promise.resolve(false);
      const next = { ...trip, ...row };
      const problem = !next.title || !next.destination
        ? 'A trip needs a title and a destination.'
        : tripDatesProblem(next.start_date, next.end_date);
      return problem ? refuse(problem) : updateRow('trips', id, row);
    },
    deleteTrip: (id) => removeRow('trips', id),
    addChecklistItem(tripId, input) {
      const text = input.trim().slice(0, 160);
      return text
        ? changeChecklist(tripId, (list) => [...list, { id: newId(), text, done: false }])
        : Promise.resolve(false);
    },
    toggleChecklistItem: (tripId, itemId) =>
      changeChecklist(tripId, (list) =>
        list.map((item) => (item.id === itemId ? { ...item, done: !item.done } : item))),
    removeChecklistItem: (tripId, itemId) =>
      changeChecklist(tripId, (list) => list.filter((item) => item.id !== itemId)),

    // --- Journal (private by default, opt-in per-entry space sharing) -------
    createJournalEntry(input) {
      const row = tidyJournal(input);
      if (!row.body) return refuse('Write something first.');
      return createRow('journal', {
        ...row,
        ...stamp(),
        user_id: get().ownerId,
        space_id: scope.spaceId,
        is_shared: Boolean(scope.spaceId && row.is_shared),
      });
    },
    updateJournalEntry(id, patch) {
      const row = tidyJournal(patch);
      return row.body === '' ? refuse('Write something first.') : updateRow('journal', id, row);
    },
    deleteJournalEntry: (id) => removeRow('journal', id),

    // --- Cycle --------------------------------------------------------------
    createCycleLog(input) {
      const row = tidyCycle(input);
      const problem = cycleProblem(null, row.start_date, row.end_date);
      if (problem) return refuse(problem);
      return createRow('cycleLogs', {
        ...owned(), ...row,
        // Follows the switch, which is off until the player turns it on.
        share_phase_summary: isCycleShared(get().cycleLogs),
      });
    },
    updateCycleLog(id, patch) {
      const row = tidyCycle(patch);
      const log = get().cycleLogs.find((item) => item.id === id);
      if (!log) return Promise.resolve(false);
      const next = { ...log, ...row };
      const problem = cycleProblem(id, next.start_date, next.end_date);
      return problem ? refuse(problem) : updateRow('cycleLogs', id, row);
    },
    deleteCycleLog: (id) => removeRow('cycleLogs', id),
    setCycleSharing(shared) {
      const before = get().cycleLogs;
      if (before.length === 0) return Promise.resolve(false);
      const patch = { share_phase_summary: shared };
      setRows('cycleLogs', (rows) => rows.map((row) => ({ ...row, ...patch })));
      return send(
        (target) => cycleApi.setSharing(target, shared),
        () => setRows('cycleLogs', (rows) =>
          before.reduce((list, row) => revertRow(list, row.id, patch, row), rows)),
      );
    },

    setDraft: (tab, draft) => set((state) => ({ drafts: { ...state.drafts, [tab]: draft } })),
    setNotice: (notice) => set({ notice }),

    reset() {
      session++;
      scope = NO_SCOPE;
      queue = createSyncQueue();
      inFlightRefresh = null;
      usePlanetRewardsStore.getState().reset();
      set(initialState());
    },
  };
});

/** Whether the partner sees the dates of the latest period. That log decides, as on the server. */
export function isCycleShared(logs: readonly CycleLog[]): boolean {
  const latest = logs.reduce<CycleLog | null>(
    (best, log) => (!best || log.start_date > best.start_date ? log : best), null);
  return latest?.share_phase_summary ?? false;
}
