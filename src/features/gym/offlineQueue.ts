import { RequestError } from '@/lib/supabase/client';
import { newId } from './ids';
import type { ActiveWorkoutState, GymOfflineOp, GymState, GymWriteAction } from './types';

/**
 * Everything the gym keeps on the device: the workout in progress, the last
 * known state, and the writes that the server has not confirmed yet.
 */

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PREFIX = 'lp-gym:v1';
const OWNER_KEY = `${PREFIX}:owner`;
const DRAFT_KEY = 'draft';
const STATE_KEY = 'state';
const QUEUE_KEY = 'queue';

/** Owner of the data until someone has signed in on this device. */
export const GUEST = 'guest';

// --- Storage ----------------------------------------------------------------

/**
 * Keeps values in memory when the browser storage is full or blocked, so that a
 * workout survives at least until the page closes.
 */
export function createSafeStorage(base: StorageLike | null): StorageLike {
  const memory = new Map<string, string>();
  return {
    getItem(key) {
      const held = memory.get(key);
      if (held !== undefined) return held;
      try {
        return base?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        if (!base) throw new Error('No storage');
        base.setItem(key, value);
        memory.delete(key);
      } catch {
        memory.set(key, value);
      }
    },
    removeItem(key) {
      memory.delete(key);
      try {
        base?.removeItem(key);
      } catch {
        // Blocked storage never held the value.
      }
    },
  };
}

let shared: StorageLike | null = null;

/** localStorage in a browser, plain memory during SSR and in tests. */
export function deviceStorage(): StorageLike {
  if (shared) return shared;
  let base: Storage | null = null;
  try {
    base = typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // Reading the property alone throws when cookies are blocked.
  }
  const storage = createSafeStorage(base);
  // A server process serves many players and must not remember any of them.
  if (typeof window !== 'undefined') shared = storage;
  return storage;
}

export function readOwner(device: StorageLike): string {
  return device.getItem(OWNER_KEY) ?? GUEST;
}

/** One player's part of the device storage. Defaults to the current owner. */
export function ownerStorage(
  device: StorageLike = deviceStorage(),
  owner = readOwner(device),
): StorageLike {
  const key = (name: string) => `${PREFIX}:${owner}:${name}`;
  return {
    getItem: (name) => device.getItem(key(name)),
    setItem: (name, value) => device.setItem(key(name), value),
    removeItem: (name) => device.removeItem(key(name)),
  };
}

/**
 * Makes `userId` the owner of the device. What a guest logged before signing in
 * moves to them. Data of another player stays theirs and out of sight.
 */
export function switchOwner(device: StorageLike, userId: string): StorageLike {
  const previous = readOwner(device);
  const next = ownerStorage(device, userId);
  if (previous === GUEST) {
    const guest = ownerStorage(device, GUEST);
    const queue = loadQueue(guest);
    if (queue.length) saveQueue([...loadQueue(next), ...queue], next);
    const draft = loadDraft(guest);
    if (draft && !loadDraft(next)) saveDraft(draft, next);
    for (const key of [DRAFT_KEY, STATE_KEY, QUEUE_KEY]) guest.removeItem(key);
  }
  device.setItem(OWNER_KEY, userId);
  return next;
}

function readJson(storage: StorageLike, key: string): unknown {
  try {
    return JSON.parse(storage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

// --- Workout in progress and cached state -----------------------------------

export function loadDraft(storage: StorageLike = ownerStorage()): ActiveWorkoutState | null {
  const draft = readJson(storage, DRAFT_KEY);
  const valid =
    isObject(draft) && typeof draft.startedAtMs === 'number' && Array.isArray(draft.exercises);
  return valid ? (draft as ActiveWorkoutState) : null;
}

export function saveDraft(
  draft: ActiveWorkoutState | null,
  storage: StorageLike = ownerStorage(),
): void {
  if (draft) storage.setItem(DRAFT_KEY, JSON.stringify(draft));
  else storage.removeItem(DRAFT_KEY);
}

export function loadCachedState(storage: StorageLike = ownerStorage()): GymState | null {
  const state = readJson(storage, STATE_KEY);
  const valid =
    isObject(state) &&
    ['programs', 'sessions', 'exercises', 'workouts', 'gifts'].every((key) =>
      Array.isArray(state[key]),
    );
  return valid ? (state as GymState) : null;
}

export function saveCachedState(state: GymState, storage: StorageLike = ownerStorage()): void {
  storage.setItem(STATE_KEY, JSON.stringify(state));
}

// --- Queue ------------------------------------------------------------------

export function loadQueue(storage: StorageLike = ownerStorage()): GymOfflineOp[] {
  const queue = readJson(storage, QUEUE_KEY);
  return Array.isArray(queue) ? (queue as GymOfflineOp[]) : [];
}

function saveQueue(queue: GymOfflineOp[], storage: StorageLike): void {
  if (queue.length) storage.setItem(QUEUE_KEY, JSON.stringify(queue));
  else storage.removeItem(QUEUE_KEY);
}

/** Whether `next` makes the queued write pointless. */
function supersedes(next: GymWriteAction, queued: GymWriteAction): boolean {
  switch (next.action) {
    case 'reorderExercises':
      return queued.action === 'reorderExercises' && queued.sessionId === next.sessionId;
    case 'updateWorkoutNotes':
      return queued.action === 'updateWorkoutNotes' && queued.workoutId === next.workoutId;
    case 'deleteWorkout':
      // A queued completeWorkout stays: it still has to pay out its coins.
      return (
        (queued.action === 'updateWorkoutNotes' || queued.action === 'deleteWorkout') &&
        queued.workoutId === next.workoutId
      );
    case 'deleteExercise':
      return queued.action === 'saveExercise' && queued.exercise.id === next.exerciseId;
    case 'deleteSession':
      return (
        (queued.action === 'saveSession' && queued.session.id === next.sessionId) ||
        (queued.action === 'saveExercise' && queued.exercise.sessionId === next.sessionId) ||
        (queued.action === 'reorderExercises' && queued.sessionId === next.sessionId)
      );
    case 'deleteProgram':
      return (
        (queued.action === 'saveProgram' && queued.program.id === next.programId) ||
        (queued.action === 'saveSession' && queued.session.programId === next.programId)
      );
    default:
      return false;
  }
}

/** Folds `next` into a queued write about the same row, or returns null. */
function mergeInto(queued: GymWriteAction, next: GymWriteAction): GymWriteAction | null {
  if (queued.action === 'completeWorkout') {
    if (next.action === 'completeWorkout' && next.workout.id === queued.workout.id) return next;
    if (next.action === 'updateWorkoutNotes' && next.workoutId === queued.workout.id) {
      return { ...queued, workout: { ...queued.workout, notes: next.notes } };
    }
  }
  if (
    queued.action === 'saveProgram' &&
    next.action === 'saveProgram' &&
    queued.program.id === next.program.id
  ) {
    return {
      ...next,
      sessions: next.sessions ?? queued.sessions,
      exercises: next.exercises ?? queued.exercises,
    };
  }
  if (
    (queued.action === 'saveSession' &&
      next.action === 'saveSession' &&
      queued.session.id === next.session.id) ||
    (queued.action === 'saveExercise' &&
      next.action === 'saveExercise' &&
      queued.exercise.id === next.exercise.id)
  ) {
    return next;
  }
  return null;
}

/**
 * Adds a write to the queue. Pure. A merged write keeps its place, so that a
 * program still arrives before its sessions, but gets a new ID: if the old
 * version is being sent right now, the new one must stay queued.
 */
export function addToQueue(
  queue: readonly GymOfflineOp[],
  write: GymWriteAction,
  nowMs = Date.now(),
): GymOfflineOp[] {
  const fresh = (merged: GymWriteAction): GymOfflineOp => ({
    id: newId(),
    queuedAtMs: nowMs,
    attempts: 0,
    rejected: false,
    write: merged,
  });
  for (const [index, op] of queue.entries()) {
    const merged = mergeInto(op.write, write);
    if (merged) return queue.map((item, at) => (at === index ? fresh(merged) : item));
  }
  return [...queue.filter((op) => !supersedes(write, op.write)), fresh(write)];
}

export function enqueueWrite(
  write: GymWriteAction,
  storage: StorageLike = ownerStorage(),
): GymOfflineOp[] {
  const queue = addToQueue(loadQueue(storage), write);
  saveQueue(queue, storage);
  return queue;
}

/** Gives up on the writes that the server refuses. */
export function discardRejected(storage: StorageLike = ownerStorage()): void {
  saveQueue(
    loadQueue(storage).filter((op) => !op.rejected),
    storage,
  );
}

// --- Flush ------------------------------------------------------------------

/** The API answers with this code when the row to change no longer exists. */
export const GYM_GONE = 'GYM_GONE';

/** No connection, no session or no server. Trying the next write is pointless. */
export function isUnreachable(error: unknown): boolean {
  if (!(error instanceof RequestError)) return true;
  return [401, 408, 429, 502, 503, 504].includes(error.status);
}

/** `needs` must be on the server first. `creates` is missing if the write fails. */
function dependencies(write: GymWriteAction): { needs: string[]; creates: string[] } {
  const on = (id: string, ...parents: string[]) => ({ needs: [id, ...parents], creates: [id] });
  switch (write.action) {
    case 'saveProgram':
      return {
        needs: [write.program.id],
        creates: [
          write.program.id,
          ...(write.sessions ?? []).map((session) => session.id),
          ...(write.exercises ?? []).map((exercise) => exercise.id),
        ],
      };
    case 'deleteProgram':
      return on(write.programId);
    case 'saveSession':
      return on(write.session.id, write.session.programId);
    case 'deleteSession':
      return on(write.sessionId);
    case 'saveExercise':
      return on(write.exercise.id, write.exercise.sessionId);
    case 'deleteExercise':
      return on(write.exerciseId);
    case 'reorderExercises':
      return { needs: [write.sessionId, ...write.exerciseIds], creates: [] };
    case 'completeWorkout':
      return on(write.workout.id);
    case 'updateWorkoutNotes':
    case 'deleteWorkout':
      return on(write.workoutId);
  }
}

export type FlushResult = {
  sent: number;
  remaining: number;
  /** Set when the flush stopped early because the server is out of reach. */
  unreachable: unknown;
};

/**
 * Sends the queued writes in order. A write that fails stays queued, together
 * with later writes about the same rows, and the others still go through.
 */
export async function flushQueue(
  send: (write: GymWriteAction) => Promise<unknown>,
  storage: StorageLike = ownerStorage(),
): Promise<FlushResult> {
  const tried = new Set<string>();
  const missing = new Set<string>();
  let sent = 0;
  let unreachable: unknown = null;

  while (!unreachable) {
    // Read again each time, because the player may queue more during a request.
    const op = loadQueue(storage).find((item) => !tried.has(item.id));
    if (!op) break;
    tried.add(op.id);

    const { needs, creates } = dependencies(op.write);
    if (needs.some((id) => missing.has(id))) {
      for (const id of creates) missing.add(id);
      continue;
    }
    try {
      await send(op.write);
      sent += 1;
    } catch (error) {
      if (!(error instanceof RequestError && error.code === GYM_GONE)) {
        for (const id of creates) missing.add(id);
        const rejected = error instanceof RequestError && error.status < 500 && !isUnreachable(error);
        saveQueue(
          loadQueue(storage).map((item) =>
            item.id === op.id ? { ...item, attempts: item.attempts + 1, rejected } : item,
          ),
          storage,
        );
        if (isUnreachable(error)) unreachable = error ?? new Error('Unreachable');
        continue;
      }
    }
    saveQueue(
      loadQueue(storage).filter((item) => item.id !== op.id),
      storage,
    );
  }
  return { sent, remaining: loadQueue(storage).length, unreachable };
}
