import { flushQueue, type FlushResult, type StorageLike } from '@/features/gym/offlineQueue';
import type {
  GymBootstrap,
  GymWriteAction,
  Program,
  ProgramSession,
  SessionExercise,
  WorkoutLog,
} from '@/features/gym/types';
import { postJson } from './client';

/**
 * Browser client for /api/gym. These functions reject when the server is out of
 * reach. The UI writes through the offline queue instead, see
 * src/features/gym/store.ts, and `flushGymQueue` delivers what it holds.
 */

export {
  addToQueue,
  discardRejected,
  enqueueWrite,
  loadCachedState,
  loadDraft,
  loadQueue,
  saveCachedState,
  saveDraft,
} from '@/features/gym/offlineQueue';

type Params<Name extends GymWriteAction['action']> = Omit<
  Extract<GymWriteAction, { action: Name }>,
  'action'
>;

const PATH = '/api/gym';

/** Loads everything the gym shows. `spaceId` defaults to the active space. */
export function bootstrapGym(spaceId?: string): Promise<GymBootstrap> {
  return postJson(PATH, { action: 'bootstrap', spaceId });
}

/** Sends one write. Repeating it is safe, because the client names every row. */
export async function sendGymWrite(write: GymWriteAction): Promise<void> {
  await postJson(PATH, write);
}

export function saveProgram(
  program: Program,
  contents: Pick<Params<'saveProgram'>, 'sessions' | 'exercises'> = {},
): Promise<void> {
  return sendGymWrite({ action: 'saveProgram', program, ...contents });
}

export function deleteProgram(programId: string): Promise<void> {
  return sendGymWrite({ action: 'deleteProgram', programId });
}

export function saveSession(session: ProgramSession): Promise<void> {
  return sendGymWrite({ action: 'saveSession', session });
}

export function deleteSession(sessionId: string): Promise<void> {
  return sendGymWrite({ action: 'deleteSession', sessionId });
}

export function saveExercise(exercise: SessionExercise): Promise<void> {
  return sendGymWrite({ action: 'saveExercise', exercise });
}

export function deleteExercise(exerciseId: string): Promise<void> {
  return sendGymWrite({ action: 'deleteExercise', exerciseId });
}

export function reorderExercises(sessionId: string, exerciseIds: string[]): Promise<void> {
  return sendGymWrite({ action: 'reorderExercises', sessionId, exerciseIds });
}

export function completeWorkout(
  workout: WorkoutLog,
  personalRecords: string[] = [],
  spaceId?: string,
): Promise<void> {
  return sendGymWrite({
    action: 'completeWorkout',
    workout,
    personalRecords,
    ...(spaceId ? { spaceId } : {}),
  });
}

export function updateWorkoutNotes(workoutId: string, notes: string): Promise<void> {
  return sendGymWrite({ action: 'updateWorkoutNotes', workoutId, notes });
}

export function deleteWorkout(workoutId: string): Promise<void> {
  return sendGymWrite({ action: 'deleteWorkout', workoutId });
}

/** Sends the queued writes to the server. Whatever fails stays queued. */
export function flushGymQueue(storage?: StorageLike): Promise<FlushResult> {
  return flushQueue(sendGymWrite, storage);
}

/** Calls back when the device is online again. Returns the unsubscribe function. */
export function onReconnect(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('online', listener);
  return () => window.removeEventListener('online', listener);
}
