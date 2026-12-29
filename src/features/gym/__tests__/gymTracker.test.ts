import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../../../../app/api/gym/route';
import { RequestError } from '@/lib/supabase/client';
import { deleteWorkout, flushGymQueue, updateWorkoutNotes } from '@/lib/supabase/gym';
import {
  addToQueue,
  createSafeStorage,
  discardRejected,
  enqueueWrite,
  flushQueue,
  GUEST,
  loadDraft,
  loadQueue,
  ownerStorage,
  readOwner,
  saveDraft,
  switchOwner,
  type StorageLike,
} from '../offlineQueue';
import { buildLastSessionLookup, normalizeExerciseName, prefillSessionExercises } from '../prefill';
import {
  calculateWorkoutRewards,
  calculateWorkoutVolume,
  detectPersonalRecords,
  GIFT_MILESTONES,
} from '../rewards';
import { selectGymDisplayedBalance } from '../RewardsView';
import { applyWrite, EMPTY_GYM } from '../state';
import { createGymStore, type GymApi } from '../store';
import { createStarterProgram } from '../templates';
import {
  adjustRestTimer,
  formatDuration,
  getRestProgress,
  getRestRemainingSeconds,
  startRestTimer,
} from '../timer';
import type {
  GymBootstrap,
  GymWriteAction,
  Program,
  SessionExercise,
  SetLog,
  WorkoutLog,
} from '../types';
import { keepScreenAwake } from '../wakeLock';
import { finishWorkout, nextSession, removeSet, startWorkout, toggleSet, updateSet } from '../workout';

vi.mock('server-only', () => ({}));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const userId = uuid(1);
const partnerId = uuid(2);
const spaceId = uuid(3);

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

let nextId = 1000;
const set = (exerciseName: string, weightKg: number, reps: number, more: Partial<SetLog> = {}) => ({
  id: uuid(nextId++),
  exerciseName,
  setIndex: 0,
  weightKg,
  reps,
  completed: true,
  ...more,
});
function log(id: number, day: number, sets: SetLog[] = [], more: Partial<WorkoutLog> = {}): WorkoutLog {
  const at = new Date(Date.UTC(2026, 10, day, 18)).toISOString();
  return {
    id: uuid(id),
    programId: null,
    sessionId: null,
    sessionName: 'Upper 1',
    startedAt: at,
    finishedAt: at,
    durationSeconds: 3000,
    totalVolumeKg: 0,
    coinsAwarded: 60,
    giftUnlocked: null,
    notes: '',
    sets,
    ...more,
  };
}
const exercise = (name: string, more: Partial<SessionExercise> = {}): SessionExercise => ({
  id: uuid(nextId++),
  sessionId: uuid(20),
  name,
  targetSets: 3,
  targetReps: '8-12',
  restSeconds: 90,
  sortOrder: 0,
  notes: '',
  ...more,
});
const program = (id: number, name = 'Upper / Lower'): Program => ({
  id: uuid(id),
  name,
  description: '',
  isActive: true,
});
const complete = (workout: WorkoutLog): GymWriteAction => ({
  action: 'completeWorkout',
  workout,
  personalRecords: [],
});
const actions = (storage: StorageLike) => loadQueue(storage).map((op) => op.write.action);
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('rest timer', () => {
  const start = 1_800_000_000_000;

  it('is exact after the iPhone was locked for 47 of 90 seconds', () => {
    const timer = startRestTimer(90, start);
    expect(timer).toEqual({ endTimeMs: start + 90_000, totalSeconds: 90 });
    // No code runs while locked. The next reading comes 47 seconds later.
    expect(getRestRemainingSeconds(timer, start + 47_000)).toBe(43);
    expect(getRestProgress(timer, start + 45_000)).toBe(0.5);
  });

  it('is over when the phone was locked for longer than the rest', () => {
    const timer = startRestTimer(90, start);
    expect(getRestRemainingSeconds(timer, start + 89_001)).toBe(1);
    expect(getRestRemainingSeconds(timer, start + 90_000)).toBe(0);
    expect(getRestRemainingSeconds(timer, start + 3_600_000)).toBe(0);
    expect(getRestProgress(timer, start + 3_600_000)).toBe(0);
  });

  it('survives being saved and loaded, as after an app restart', () => {
    const timer = JSON.parse(JSON.stringify(startRestTimer(90, start)));
    expect(getRestRemainingSeconds(timer, start + 47_000)).toBe(43);
  });

  it('adds and removes 15 seconds, also after an unlock', () => {
    const timer = startRestTimer(90, start);
    const now = start + 47_000;
    expect(getRestRemainingSeconds(adjustRestTimer(timer, 15, now), now)).toBe(58);
    expect(getRestRemainingSeconds(adjustRestTimer(timer, -15, now), now)).toBe(28);
  });

  it('clamps at zero, restarts from now when over, and keeps the progress in range', () => {
    const timer = startRestTimer(90, start);
    expect(getRestRemainingSeconds(adjustRestTimer(timer, -15, start + 80_000), start + 80_000)).toBe(0);
    const late = start + 200_000;
    const restarted = adjustRestTimer(timer, 15, late);
    expect(getRestRemainingSeconds(restarted, late)).toBe(15);
    const grown = adjustRestTimer(timer, 15, start);
    expect(getRestProgress(grown, start)).toBe(1);
    expect(getRestRemainingSeconds(startRestTimer(-5, start), start)).toBe(0);
    expect(getRestRemainingSeconds(startRestTimer(Number.NaN, start), start)).toBe(0);
  });

  it('formats durations', () => {
    expect([0, 43, 90, 3599, 3600, 3725.9, -4].map(formatDuration)).toEqual([
      '00:00', '00:43', '01:30', '59:59', '1:00:00', '1:02:05', '00:00',
    ]);
  });
});

describe('prefill from the last session', () => {
  it('matches exercise names regardless of case and spacing', () => {
    expect(normalizeExerciseName('  Bench   PRESS ')).toBe('bench press');
    const [bench] = prefillSessionExercises(
      [exercise('Bench Press', { targetSets: 1 })],
      [log(1, 1, [set('bench  press', 80, 8)])],
    );
    expect(bench).toMatchObject({ lastSummary: '80 kg × 8', sets: [{ weightKg: 80, reps: 8 }] });
  });

  it('takes the most recent log, whatever the order of the logs', () => {
    const old = log(1, 1, [set('Squat', 100, 5)]);
    const recent = log(2, 9, [set('Squat', 110, 3)]);
    for (const logs of [[old, recent], [recent, old]]) {
      expect(buildLastSessionLookup(logs).get('squat')?.[0]?.weightKg).toBe(110);
    }
  });

  it('ignores sets that were not completed', () => {
    const logs = [
      log(1, 1, [set('Squat', 100, 5)]),
      log(2, 9, [set('Squat', 140, 1, { completed: false })]),
    ];
    expect(buildLastSessionLookup(logs).get('squat')?.[0]?.weightKg).toBe(100);
  });

  it('goes set by set, and repeats the last one when there are more sets now', () => {
    const last = log(1, 1, [
      set('Squat', 105, 4, { setIndex: 1 }),
      set('Squat', 100, 5, { setIndex: 0 }),
    ]);
    const [squat] = prefillSessionExercises([exercise('Squat', { targetSets: 4 })], [last]);
    expect(squat!.sets.map(({ weightKg, reps }) => [weightKg, reps])).toEqual([
      [100, 5], [105, 4], [105, 4], [105, 4],
    ]);
    expect(squat!.sets.every((item) => !item.completed)).toBe(true);
    expect(new Set(squat!.sets.map((item) => item.id)).size).toBe(4);
  });

  it('falls back to the target without history', () => {
    const [press, dip] = prefillSessionExercises(
      [exercise('Dip', { sortOrder: 1, targetReps: 'AMRAP' }), exercise('Press')],
      [],
    );
    expect(press).toMatchObject({ name: 'Press', lastSummary: null });
    expect(press!.sets).toHaveLength(3);
    expect(press!.sets[0]).toMatchObject({ weightKg: 0, reps: 8 });
    expect(dip!.sets[0]).toMatchObject({ weightKg: 0, reps: 0 });
  });
});

describe('offline queue', () => {
  it('keeps the workout in progress, with its timer', () => {
    const storage = memoryStorage();
    expect(loadDraft(storage)).toBeNull();
    const draft = toggleSet(
      startWorkout(
        { id: uuid(20), programId: uuid(10), name: 'Upper 1', sortOrder: 0 },
        { exercises: [exercise('Squat', { id: uuid(30) })], workouts: [] },
        5000,
      ),
      uuid(30),
      'unknown set',
    );
    saveDraft(draft, storage);
    expect(loadDraft(storage)).toEqual(draft);
    saveDraft(null, storage);
    expect(loadDraft(storage)).toBeNull();
  });

  it('survives corrupt, blocked and full storage', () => {
    const corrupt = memoryStorage();
    corrupt.setItem('queue', '{nope');
    corrupt.setItem('draft', '"text"');
    expect(loadQueue(corrupt)).toEqual([]);
    expect(loadDraft(corrupt)).toBeNull();

    const full = createSafeStorage({
      getItem: () => null,
      removeItem: () => {},
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    enqueueWrite(complete(log(1, 1)), full);
    expect(loadQueue(full)).toHaveLength(1);
  });

  it('merges writes about the same row and keeps their order', () => {
    const storage = memoryStorage();
    enqueueWrite({ action: 'saveProgram', program: program(10, 'A'), sessions: [] }, storage);
    enqueueWrite(
      { action: 'saveSession', session: { id: uuid(20), programId: uuid(10), name: 'S', sortOrder: 0 } },
      storage,
    );
    enqueueWrite({ action: 'saveProgram', program: program(10, 'B') }, storage);
    expect(actions(storage)).toEqual(['saveProgram', 'saveSession']);
    expect(loadQueue(storage)[0]!.write).toMatchObject({ program: { name: 'B' }, sessions: [] });

    enqueueWrite({ action: 'deleteProgram', programId: uuid(10) }, storage);
    expect(actions(storage)).toEqual(['deleteProgram']);
  });

  it('is pure', () => {
    const queue = addToQueue([], complete(log(1, 1)), 7);
    const copy = structuredClone(queue);
    addToQueue(queue, { action: 'updateWorkoutNotes', workoutId: uuid(1), notes: 'x' }, 8);
    expect(queue).toEqual(copy);
  });

  it('flushes everything in order on reconnect', async () => {
    const storage = memoryStorage();
    enqueueWrite(complete(log(1, 1)), storage);
    enqueueWrite(complete(log(2, 2)), storage);
    expect(await flushQueue(offline, storage)).toMatchObject({ sent: 0, remaining: 2 });
    expect(loadQueue(storage).map((op) => op.attempts)).toEqual([1, 0]);

    const send = vi.fn<(write: GymWriteAction) => Promise<void>>(async () => {});
    expect(await flushQueue(send, storage)).toEqual({ sent: 2, remaining: 0, unreachable: null });
    expect(send.mock.calls.map(([write]) => 'workout' in write && write.workout.id)).toEqual([
      uuid(1), uuid(2),
    ]);
  });

  it('keeps only the failed write after a partial failure', async () => {
    const storage = memoryStorage();
    for (const id of [1, 2, 3]) enqueueWrite(complete(log(id, id)), storage);
    const result = await flushQueue(async (write) => {
      if (write.action === 'completeWorkout' && write.workout.id === uuid(2)) {
        throw new RequestError(500);
      }
    }, storage);
    expect(result).toEqual({ sent: 2, remaining: 1, unreachable: null });
    expect(loadQueue(storage)).toMatchObject([
      { attempts: 1, rejected: false, write: { workout: { id: uuid(2) } } },
    ]);
  });

  it('holds back writes that depend on a failed one', async () => {
    const storage = memoryStorage();
    enqueueWrite({ action: 'saveProgram', program: program(10) }, storage);
    enqueueWrite(
      { action: 'saveSession', session: { id: uuid(20), programId: uuid(10), name: 'S', sortOrder: 0 } },
      storage,
    );
    enqueueWrite({ action: 'saveExercise', exercise: exercise('Squat') }, storage);
    enqueueWrite(complete(log(1, 1)), storage);
    enqueueWrite({ action: 'deleteWorkout', workoutId: uuid(1) }, storage);
    const sent: string[] = [];
    await flushQueue(async (write) => {
      sent.push(write.action);
      if (write.action !== 'deleteWorkout') throw new RequestError(500);
    }, storage);
    // Deleting first would let the later retry bring the workout back.
    expect(sent).toEqual(['saveProgram', 'completeWorkout']);
    expect(loadQueue(storage)).toHaveLength(5);
  });

  it('keeps an edit that is made while its older version is being sent', async () => {
    const storage = memoryStorage();
    enqueueWrite({ action: 'saveProgram', program: program(10, 'Old') }, storage);
    const sent: string[] = [];
    await flushQueue(async (write) => {
      if (write.action !== 'saveProgram') return;
      sent.push(write.program.name);
      if (sent.length === 1) {
        enqueueWrite({ action: 'saveProgram', program: program(10, 'New') }, storage);
      }
    }, storage);
    expect(sent).toEqual(['Old', 'New']);
    expect(loadQueue(storage)).toEqual([]);
  });

  it('drops writes to rows that are gone, and refused ones only on request', async () => {
    const storage = memoryStorage();
    enqueueWrite({ action: 'updateWorkoutNotes', workoutId: uuid(1), notes: 'x' }, storage);
    enqueueWrite({ action: 'saveProgram', program: program(10) }, storage);
    await flushQueue(async (write) => {
      if (write.action === 'saveProgram') throw new RequestError(400);
      throw new RequestError(404, undefined, 'GYM_GONE');
    }, storage);
    expect(loadQueue(storage)).toMatchObject([{ rejected: true, write: { action: 'saveProgram' } }]);
    discardRejected(storage);
    expect(loadQueue(storage)).toEqual([]);
  });

  it('gives guest data to whoever signs in first, and never to the next player', () => {
    const device = memoryStorage();
    expect(readOwner(device)).toBe(GUEST);
    enqueueWrite(complete(log(1, 1)), ownerStorage(device));
    const mine = switchOwner(device, userId);
    expect(loadQueue(mine)).toHaveLength(1);
    expect(loadQueue(ownerStorage(device, GUEST))).toEqual([]);

    expect(loadQueue(switchOwner(device, partnerId))).toEqual([]);
    expect(loadQueue(switchOwner(device, userId))).toHaveLength(1);
  });
});

/** A server in memory that shares the reducer with the client. */
function fakeServer(initial: Partial<GymBootstrap> = {}) {
  let rows: GymBootstrap = { ...EMPTY_GYM, userId, spaceId, ...initial };
  const link = { online: true, sent: [] as string[] };
  const api: GymApi = {
    bootstrap: async () => (link.online ? rows : offline()),
    send: async (write) => {
      if (!link.online) return offline();
      link.sent.push(write.action);
      rows = { ...rows, ...applyWrite(rows, write) };
    },
  };
  return Object.assign(link, { api, rows: () => rows });
}

describe('delete a workout and edit its notes', () => {
  it('calls the API when online', async () => {
    const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      Response.json({ ok: true }),
    );
    vi.stubGlobal('fetch', network);
    await updateWorkoutNotes(uuid(1), 'Felt strong');
    await deleteWorkout(uuid(1));
    expect(network.mock.calls.map(([url, init]) => [url, JSON.parse(init.body as string)])).toEqual([
      ['/api/gym', { action: 'updateWorkoutNotes', workoutId: uuid(1), notes: 'Felt strong' }],
      ['/api/gym', { action: 'deleteWorkout', workoutId: uuid(1) }],
    ]);
  });

  it('rejects when the API does, so that the queue keeps the write', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ error: {} }, { status: 503 }));
    await expect(deleteWorkout(uuid(1))).rejects.toMatchObject({ status: 503 });
    const storage = memoryStorage();
    enqueueWrite({ action: 'deleteWorkout', workoutId: uuid(1) }, storage);
    expect(await flushGymQueue(storage)).toMatchObject({ sent: 0, remaining: 1 });
  });

  it('works offline at once and syncs on reconnect', async () => {
    const server = fakeServer({ workouts: [log(2, 2), log(1, 1)], totalWorkouts: 2, coinBalance: 120 });
    const device = memoryStorage();
    const store = createGymStore({ device, api: server.api });
    await store.sync();
    expect(store.state.getState()).toMatchObject({ status: 'synced', pending: 0 });

    server.online = false;
    store.write({ action: 'updateWorkoutNotes', workoutId: uuid(1), notes: 'Typo' });
    store.write({ action: 'updateWorkoutNotes', workoutId: uuid(1), notes: 'Felt strong' });
    store.write({ action: 'deleteWorkout', workoutId: uuid(2) });
    await store.sync();
    const local = store.state.getState();
    expect(local).toMatchObject({ status: 'offline', pending: 2 });
    expect(local.gym.workouts).toMatchObject([{ id: uuid(1), notes: 'Felt strong' }]);
    // The coins of a deleted workout stay.
    expect(local.gym).toMatchObject({ totalWorkouts: 1, coinBalance: 120 });

    // A restart without a connection shows the same.
    const reopened = createGymStore({ device, api: server.api });
    expect(reopened.state.getState().gym).toEqual(local.gym);

    server.online = true;
    await reopened.sync();
    expect(reopened.state.getState()).toMatchObject({ status: 'synced', pending: 0 });
    expect(server.sent).toEqual(['updateWorkoutNotes', 'deleteWorkout']);
    expect(server.rows().workouts).toMatchObject([{ id: uuid(1), notes: 'Felt strong' }]);
  });

  it('edits a workout that is still queued, and pays out one that is deleted', () => {
    const storage = memoryStorage();
    enqueueWrite(complete(log(1, 1)), storage);
    enqueueWrite({ action: 'updateWorkoutNotes', workoutId: uuid(1), notes: 'Late note' }, storage);
    expect(loadQueue(storage)).toMatchObject([{ write: { workout: { notes: 'Late note' } } }]);
    enqueueWrite({ action: 'deleteWorkout', workoutId: uuid(1) }, storage);
    expect(actions(storage)).toEqual(['completeWorkout', 'deleteWorkout']);
  });
});

describe('store', () => {
  it('uploads what a guest did once they sign in', async () => {
    const server = fakeServer();
    const device = memoryStorage();
    const signedOut: GymApi = {
      ...server.api,
      bootstrap: () => Promise.reject(new RequestError(401)),
    };
    const guest = createGymStore({ device, api: signedOut });
    guest.write(createStarterProgram());
    guest.write(complete(log(1, 1)));
    await guest.sync();
    expect(guest.state.getState()).toMatchObject({ status: 'signed-out', pending: 2 });
    expect(guest.state.getState().gym.sessions).toHaveLength(4);

    const store = createGymStore({ device, api: server.api });
    await store.sync();
    expect(store.state.getState()).toMatchObject({ status: 'synced', pending: 0 });
    expect(store.state.getState().gym).toMatchObject({ spaceId, coinBalance: 60, totalWorkouts: 1 });
    expect(server.sent).toEqual(['saveProgram', 'completeWorkout']);
  });

  it('stays local without a backend', async () => {
    const bootstrap = vi.fn(() =>
      Promise.reject(new RequestError(503, 'x', 'SUPABASE_NOT_CONFIGURED')),
    );
    const store = createGymStore({ device: memoryStorage(), api: { bootstrap, send: offline } });
    await store.sync();
    store.write(createStarterProgram());
    await Promise.resolve();
    expect(store.state.getState()).toMatchObject({ status: 'local', gym: { programs: [{}] } });
    expect(bootstrap).toHaveBeenCalledTimes(1);
  });

  it('shows the data of the player who is signed in, even if the upload then fails', async () => {
    const device = memoryStorage();
    switchOwner(device, partnerId);
    const partner = createGymStore({ device, api: { bootstrap: offline, send: offline } });
    partner.write(complete(log(9, 9)));
    await partner.sync();

    const server = fakeServer({ workouts: [log(1, 1)], totalWorkouts: 1 });
    const store = createGymStore({ device, api: { ...server.api, send: offline } });
    await store.sync();
    expect(store.state.getState().gym.workouts.map((item) => item.id)).toEqual([uuid(1)]);
    expect(server.sent).toEqual([]);
  });
});

describe('rewards', () => {
  const rewards = (more: Partial<Parameters<typeof calculateWorkoutRewards>[0]> = {}) =>
    calculateWorkoutRewards({
      completedSets: 0,
      prsHit: 0,
      priorCompletedSessions: 0,
      unlockedGiftKeys: [],
      ...more,
    });

  it('pays 50, plus 5 per set and 15 per record', () => {
    expect(rewards({ completedSets: 16, prsHit: 2 })).toMatchObject({
      coinsAwarded: 160,
      baseCoins: 50,
      setBonusCoins: 80,
      prBonusCoins: 30,
    });
  });

  it('unlocks the six gifts at 1, 3, 5, 10, 15 and 25 sessions, each once', () => {
    const owned: string[] = [];
    const unlockedAt: number[] = [];
    for (let session = 1; session <= 40; session += 1) {
      const { newGift } = rewards({ priorCompletedSessions: session - 1, unlockedGiftKeys: owned });
      if (!newGift) continue;
      owned.push(newGift.key);
      unlockedAt.push(session);
    }
    expect(unlockedAt).toEqual([1, 3, 5, 10, 15, 25]);
    expect(owned).toEqual(GIFT_MILESTONES.map((gift) => gift.key));
  });

  it('does not unlock a gift again after a workout was deleted', () => {
    const unlockedGiftKeys = GIFT_MILESTONES.slice(0, 2).map((gift) => gift.key);
    expect(rewards({ priorCompletedSessions: 2, unlockedGiftKeys }).newGift).toBeNull();
  });

  it('counts the volume of completed sets only', () => {
    const sets = [set('Squat', 102.5, 5), set('Squat', 100, 5, { completed: false })];
    expect(calculateWorkoutVolume([{ sets }])).toBe(512.5);
  });

  it('detects records by weight and by estimated one-rep maximum', () => {
    const before = [log(1, 1, [set('Bench Press', 80, 8), set('Squat', 100, 5), set('Row', 60, 10)])];
    const today = [
      { name: 'bench press', sets: [set('', 80, 9)] }, // same weight, more reps
      { name: 'Squat', sets: [set('', 105, 1)] }, // heavier, lower estimate
      { name: 'Row', sets: [set('', 60, 10), set('', 70, 10, { completed: false })] },
      { name: 'Curl', sets: [set('', 20, 10)] }, // no baseline yet
    ];
    expect(detectPersonalRecords(today, before)).toEqual(['bench press', 'Squat']);
    expect(detectPersonalRecords(today, [])).toEqual([]);
  });

  it('turns a workout into a log with rewards', () => {
    const session = { id: uuid(20), programId: uuid(10), name: 'Upper 1', sortOrder: 0 };
    const bench = exercise('Bench Press', { id: uuid(30), targetSets: 2 });
    const gym = {
      ...EMPTY_GYM,
      exercises: [bench],
      workouts: [log(1, 1, [set('Bench Press', 80, 8)])],
      totalWorkouts: 2,
      gifts: [
        { key: GIFT_MILESTONES[0]!.key, label: '', unlockedAt: '', mine: true },
        // The partner's gift must not use up the player's own milestone.
        { key: GIFT_MILESTONES[1]!.key, label: '', unlockedAt: '', mine: false },
      ],
    };
    let active = startWorkout(session, gym, 0);
    const [first, second] = active.exercises[0]!.sets;
    active = updateSet(active, uuid(30), first!.id, { weightKg: 82.5 });
    active = toggleSet(active, uuid(30), first!.id, 1000);
    expect(active.restTimer).toEqual({ endTimeMs: 91_000, totalSeconds: 90 });
    // Nothing to rest for after the last set.
    expect(toggleSet(active, uuid(30), second!.id, 2000).restTimer).toBeNull();
    active = removeSet(active, uuid(30), second!.id);

    const { write, summary } = finishWorkout(active, gym, 600_000);
    expect(summary).toMatchObject({
      personalRecords: ['Bench Press'],
      coinsAwarded: 70,
      durationSeconds: 600,
      newGift: { key: 'lush_monstera_plant' },
    });
    expect(write.workout).toMatchObject({
      id: active.id,
      totalVolumeKg: 660,
      giftUnlocked: 'lush_monstera_plant',
      sets: [{ exerciseName: 'Bench Press', setIndex: 0, weightKg: 82.5, completed: true }],
    });

    const once = applyWrite(gym, write);
    expect(once).toMatchObject({ coinBalance: 70, totalWorkouts: 3 });
    expect(once.gifts).toHaveLength(3);
    // Replaying a queued write must not pay twice.
    expect(applyWrite(once, write)).toMatchObject({ coinBalance: 70, totalWorkouts: 3 });
  });

  it('suggests the session after the last one', () => {
    const { sessions } = createStarterProgram();
    const programId = sessions![0]!.programId;
    const after = (index: number | null) =>
      nextSession(programId, {
        sessions: sessions!,
        workouts: index === null ? [] : [log(1, 1, [], { sessionId: sessions![index]!.id })],
      })?.name;
    expect([after(null), after(0), after(3)]).toEqual(['Upper 1', 'Lower 1', 'Upper 1']);
  });
});

describe('screen wake lock', () => {
  it('comes back after an unlock and ends with the workout', async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' }) as unknown as Document;
    const locks: (EventTarget & { release: () => Promise<void> })[] = [];
    const request = vi.fn(async () => {
      const lock = Object.assign(new EventTarget(), {
        release: vi.fn(async () => void lock.dispatchEvent(new Event('release'))),
      });
      locks.push(lock);
      return lock as unknown as WakeLockSentinel;
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve));
    const changes: boolean[] = [];
    const handle = keepScreenAwake((active) => changes.push(active), { wakeLock: { request } }, doc);
    await settle();
    locks[0]!.dispatchEvent(new Event('release')); // The phone locks.
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
    handle.release();
    expect(locks[1]!.release).toHaveBeenCalled();
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
    expect(changes).toEqual([true, false, true, false]);
  });

  it('does nothing without browser support', async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' }) as unknown as Document;
    const onChange = vi.fn();
    keepScreenAwake(onChange, {}, doc).release();
    await Promise.resolve();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('/api/gym', () => {
  const upstream = 'https://project.example.test';
  type Sent = { method: string; path: string; prefer?: string; body?: unknown };
  let sent: Sent[];
  let respond: (request: Sent) => { status?: number; body: unknown } | undefined;

  const post = (body: unknown, signedIn = true, headers: HeadersInit = {}) => {
    const request = new NextRequest('https://planet.example.com/api/gym', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'planet.example.com', ...headers },
      body: JSON.stringify(body),
    });
    if (signedIn) request.cookies.set('lp-access', 'token');
    return POST(request);
  };
  const to = (table: string) => sent.filter(({ path: url }) => url.startsWith(`/rest/v1/${table}?`));
  const rpc = (name: string) => sent.filter(({ path: url }) => url === `/rest/v1/rpc/${name}`);

  beforeEach(() => {
    sent = [];
    respond = () => undefined;
    for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']) {
      vi.stubEnv(name, '');
    }
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', upstream);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const request: Sent = {
        method: init.method!,
        path: url.slice(upstream.length),
        prefer: (init.headers as Record<string, string>).Prefer,
        body: init.body ? JSON.parse(init.body as string) : undefined,
      };
      sent.push(request);
      const custom = respond(request);
      if (custom) return Response.json(custom.body, { status: custom.status ?? 200 });
      if (request.path === '/auth/v1/user') return Response.json({ id: userId });
      // The partner's space was joined later, but it is the active one.
      if (request.path.startsWith('/rest/v1/space_members')) {
        return Response.json([{ space_id: uuid(99) }, { space_id: spaceId }]);
      }
      if (request.path.startsWith('/rest/v1/wardrobe_state')) {
        return Response.json([{ space_id: spaceId }]);
      }
      if (request.path === '/rest/v1/rpc/get_space_coin_balance') {
        return Response.json(0);
      }
      if (request.path === '/rest/v1/rpc/award_gym_workout') {
        return Response.json(true);
      }
      return Response.json([]);
    });
  });

  it('answers 503 without Supabase, 401 signed out, and refuses bad requests', async () => {
    expect((await post({ action: 'bootstrap' }, false)).status).toBe(401);
    expect((await post({ action: 'dropTables' })).status).toBe(400);
    expect((await post({ action: 'deleteWorkout', workoutId: 'x&or=(1)' })).status).toBe(400);
    expect((await post({ action: 'bootstrap' }, true, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ action: 'bootstrap' }, true, { 'content-type': 'text/plain' })).status).toBe(415);
    expect(sent).toEqual([]);

    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    const response = await post({ action: 'bootstrap' });
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('SUPABASE_NOT_CONFIGURED');
  });

  it('falls back to local mode while the migration is missing', async () => {
    respond = ({ path: url }) =>
      url.includes('gym_programs') ? { status: 404, body: { code: 'PGRST205' } } : undefined;
    expect((await post({ action: 'bootstrap' })).status).toBe(503);
  });

  it('bootstraps the active space with its shared balance via get_space_coin_balance RPC', async () => {
    respond = ({ path: url }) => {
      if (url.includes('/rpc/get_space_coin_balance')) return { body: 145 };
      if (url.includes('space_gifts')) {
        return {
          body: [{ user_id: partnerId, gift_key: 'k', gift_label: 'L', unlocked_at: '2026-11-01' }],
        };
      }
      if (url.includes('select=coins_awarded')) {
        return { body: [{ coins_awarded: 60, gift_unlocked: null, finished_at: '2026-11-01' }] };
      }
      return undefined;
    };
    const response = await post({ action: 'bootstrap' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      userId,
      spaceId,
      coinBalance: 145,
      totalWorkouts: 1,
      gifts: [{ key: 'k', mine: false }],
    });
    expect(rpc('get_space_coin_balance')[0]).toMatchObject({
      path: '/rest/v1/rpc/get_space_coin_balance',
      body: { p_space_id: spaceId },
    });
    expect(to('space_currency_ledger')).toEqual([]);
  });

  it('stores a workout via award_gym_workout RPC so that sending it twice pays once, and rejects foreign explicit spaceId', async () => {
    const workout = log(1, 1, [set('Squat', 100, 5), set('Squat', 100, 5, { completed: false })], {
      coinsAwarded: 9999,
      totalVolumeKg: 12345,
      giftUnlocked: 'golden_dumbbell_trophy',
    });
    const response = await post({
      ...complete(workout),
      spaceId,
      personalRecords: ['Squat', 'Made up'],
    });
    expect(response.status).toBe(200);
    // The server works out the volume and caps the coins itself.
    expect(to('gym_workout_logs')[0]).toMatchObject({
      prefer: expect.stringContaining('merge-duplicates'),
      body: [{ id: uuid(1), user_id: userId, space_id: spaceId, total_volume_kg: 500, coins_awarded: 70 }],
    });
    expect(to('gym_set_logs')[0]!.body).toHaveLength(2);
    expect(rpc('award_gym_workout')[0]).toMatchObject({
      path: '/rest/v1/rpc/award_gym_workout',
      body: { p_space_id: spaceId, p_workout_id: uuid(1), p_record_count: 1 },
    });
    expect(to('space_currency_ledger')).toEqual([]);
    expect(to('space_gifts')[0]).toMatchObject({
      path: '/rest/v1/space_gifts?on_conflict=space_id,user_id,gift_key',
      prefer: expect.stringContaining('ignore-duplicates'),
      body: { gift_label: 'Golden Dumbbell Trophy' },
    });

    // Rejects an explicit spaceId that the caller does not belong to instead of crediting another space.
    const foreignSpace = uuid(99);
    respond = ({ path: url }) => {
      if (url.includes(`space_id=eq.${foreignSpace}`)) return { body: [] };
      return undefined;
    };
    const forbidden = await post({
      ...complete(log(2, 1, [set('Squat', 100, 5)])),
      spaceId: foreignSpace,
      personalRecords: [],
    });
    expect(forbidden.status).toBe(403);
    expect(rpc('award_gym_workout')).toHaveLength(1);

    // Maps missing award_gym_workout RPC (PGRST202) to retryable 503 during rollout.
    respond = ({ path: url }) =>
      url.includes('/rpc/award_gym_workout') ? { status: 404, body: { code: 'PGRST202' } } : undefined;
    const unmigrated = await post({
      ...complete(log(3, 1, [set('Squat', 100, 5)])),
      personalRecords: [],
    });
    expect(unmigrated.status).toBe(503);
    expect((await unmigrated.json()).error.code).toBe('GYM_NOT_MIGRATED');
  });

  it('reflects live shared balance decreases in Gym surfaces without Math.max masking and separates pending credits', () => {
    // Live planet balance dropped from 100 to 5 after a pet spend -> Gym MUST show 5, not 100!
    expect(
      selectGymDisplayedBalance({
        gym: { spaceId, coinBalance: 100 },
        status: 'synced',
        verifiedScope: { userId, spaceId },
        serverCoinBalance: 100,
        propSpaceId: spaceId,
        planet: { balance: 5, mode: 'remote', spaceId, userId, hasBalance: true },
      }),
    ).toBe(5);

    // While syncing with unresolved remote balance -> returns null (placeholder '—').
    expect(
      selectGymDisplayedBalance({
        gym: { spaceId, coinBalance: 999 },
        status: 'syncing',
        verifiedScope: null,
        serverCoinBalance: null,
        propSpaceId: spaceId,
        planet: { balance: 0, mode: 'remote', spaceId, userId, hasBalance: false },
      }),
    ).toBeNull();

    // Queued offline workout adds to gym.coinBalance cache, but verified serverCoinBalance stays at confirmed 25.
    expect(
      selectGymDisplayedBalance({
        gym: { spaceId, coinBalance: 95 },
        status: 'offline',
        verifiedScope: { userId, spaceId },
        serverCoinBalance: 25,
        propSpaceId: spaceId,
        planet: { balance: 0, mode: 'remote', spaceId, userId, hasBalance: false },
      }),
    ).toBe(25);
  });

  it('keeps a workout whose program was deleted on another device', async () => {
    respond = ({ path: url, body }) =>
      url.includes('gym_workout_logs') && (body as { program_id: unknown }[])[0]!.program_id
        ? { status: 409, body: { code: '23503' } }
        : undefined;
    const response = await post(complete(log(1, 1, [], { programId: uuid(10) })));
    expect(response.status).toBe(200);
    expect(to('gym_workout_logs')[1]!.body).toMatchObject([{ program_id: null, session_id: null }]);
  });

  it('deletes and edits only rows of the player', async () => {
    expect((await post({ action: 'deleteWorkout', workoutId: uuid(1) })).status).toBe(200);
    expect(to('gym_workout_logs')[0]).toMatchObject({
      method: 'DELETE',
      path: `/rest/v1/gym_workout_logs?id=eq.${uuid(1)}&user_id=eq.${userId}`,
    });
    const gone = await post({ action: 'updateWorkoutNotes', workoutId: uuid(1), notes: '' });
    expect(gone.status).toBe(404);
    expect((await gone.json()).error.code).toBe('GYM_GONE');
  });

  it('accepts everything the app sends', async () => {
    const starter = createStarterProgram();
    const saved = [
      starter,
      { action: 'saveSession', session: starter.sessions![0]! },
      { action: 'saveExercise', exercise: starter.exercises![0]! },
      { action: 'reorderExercises', sessionId: uuid(20), exerciseIds: [uuid(30), uuid(31)] },
      { action: 'deleteExercise', exerciseId: uuid(30) },
      { action: 'deleteSession', sessionId: uuid(20) },
      { action: 'deleteProgram', programId: uuid(10) },
    ] satisfies GymWriteAction[];
    for (const write of saved) expect((await post(write)).status, write.action).toBe(200);
  });
});

describe('004_gym_tracker_rewards.sql', () => {
  const sql = readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/004_gym_tracker_rewards.sql'),
    'utf8',
  )
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const all = (pattern: RegExp) => [...sql.matchAll(pattern)];
  const OWNED = [
    'gym_programs',
    'gym_program_sessions',
    'gym_session_exercises',
    'gym_workout_logs',
    'gym_set_logs',
  ];
  const SHARED = ['space_currency_ledger', 'space_gifts'];
  const TABLES = [...OWNED, ...SHARED];
  const COMMANDS = ['select', 'insert', 'update', 'delete'];
  const own = 'user_id = (select auth.uid())';
  const member = 'public.is_space_member(space_id)';
  const policies = all(/create policy (\w+) on public\.(\w+) for (\w+) to (\w+) ([^;]+);/g).map(
    ([, name, table, command, role, body]) => ({ name, table, command, role, body: body! }),
  );

  it('creates the 7 tables and every index idempotently', () => {
    expect(all(/create table if not exists public\.(\w+)/g).map((match) => match[1])).toEqual(TABLES);
    expect(all(/create table/g)).toHaveLength(7);
    expect(all(/create (unique )?index/g).length).toBe(
      all(/create (unique )?index if not exists/g).length,
    );
    expect(sql).toMatch(
      /create unique index if not exists \w+ on public\.space_gifts \(space_id, user_id, gift_key\)/,
    );
  });

  it('enables RLS, revokes the defaults and grants explicitly', () => {
    const list = TABLES.map((table) => `public.${table}`).join(', ');
    for (const table of TABLES) {
      expect(sql).toContain(`alter table public.${table} enable row level security;`);
    }
    expect(sql).toContain(`revoke all on ${list} from public, anon, authenticated;`);
    expect(sql).toContain(`grant select, insert, update, delete on ${list} to authenticated;`);
    expect(all(/grant [^;]+ to ([^;]+);/g).map((match) => match[1])).toEqual([
      'authenticated',
      'service_role',
    ]);
  });

  it('has one policy per table and operation, each dropped first', () => {
    expect(policies).toHaveLength(all(/create policy/g).length);
    expect(policies.map(({ table, command }) => `${table} ${command}`)).toEqual(
      TABLES.flatMap((table) => COMMANDS.map((command) => `${table} ${command}`)),
    );
    for (const { name, table, role } of policies) {
      expect(role).toBe('authenticated');
      expect(sql).toContain(
        `drop policy if exists ${name} on public.${table}; create policy ${name} on public.${table} `,
      );
    }
  });

  it('wraps every auth.uid() and checks the new row of every write', () => {
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
    for (const { command, body } of policies) {
      expect(body).toContain('(select auth.uid())');
      expect(body.includes('with check')).toBe(command === 'insert' || command === 'update');
    }
  });

  it.each(OWNED)('limits %s to its owner', (table) => {
    expect(policies.filter((item) => item.table === table).map((item) => item.body)).toEqual([
      `using (${own})`,
      `with check (${own})`,
      `using (${own}) with check (${own})`,
      `using (${own})`,
    ]);
  });

  it.each(SHARED)('lets the space read %s, and members write their own rows', (table) => {
    expect(policies.filter((item) => item.table === table).map((item) => item.body)).toEqual([
      `using (${own} or ${member})`,
      `with check (${own} and ${member})`,
      `using (${own} and ${member}) with check (${own} and ${member})`,
      `using (${own} and ${member})`,
    ]);
  });
});
