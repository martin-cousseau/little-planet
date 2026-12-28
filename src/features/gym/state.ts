import { findGift } from './rewards';
import type { GymState, GymWriteAction, WorkoutLog } from './types';

export const EMPTY_GYM: GymState = {
  spaceId: null,
  programs: [],
  sessions: [],
  exercises: [],
  workouts: [],
  totalWorkouts: 0,
  coinBalance: 0,
  gifts: [],
};

export const bySortOrder = (a: { sortOrder: number }, b: { sortOrder: number }) =>
  a.sortOrder - b.sortOrder;

function upsert<T extends { id: string }>(items: T[], ...next: T[]): T[] {
  const incoming = new Map(next.map((item) => [item.id, item]));
  const kept = items.map((item) => {
    const update = incoming.get(item.id);
    incoming.delete(item.id);
    return update ?? item;
  });
  return [...kept, ...incoming.values()];
}

const newestFirst = (workouts: WorkoutLog[]) =>
  workouts.sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));

/**
 * What a write does to the state on this device. The server does the same to its
 * rows, so queued writes can be replayed on top of a fresh server state.
 */
export function applyWrite(state: GymState, write: GymWriteAction): GymState {
  switch (write.action) {
    case 'saveProgram':
      return {
        ...state,
        programs: upsert(state.programs, write.program),
        sessions: upsert(state.sessions, ...(write.sessions ?? [])),
        exercises: upsert(state.exercises, ...(write.exercises ?? [])),
      };
    case 'deleteProgram': {
      const gone = new Set(
        state.sessions
          .filter((session) => session.programId === write.programId)
          .map((session) => session.id),
      );
      return {
        ...state,
        programs: state.programs.filter((program) => program.id !== write.programId),
        sessions: state.sessions.filter((session) => !gone.has(session.id)),
        exercises: state.exercises.filter((exercise) => !gone.has(exercise.sessionId)),
        workouts: state.workouts.map((workout) => ({
          ...workout,
          programId: workout.programId === write.programId ? null : workout.programId,
          sessionId: workout.sessionId && gone.has(workout.sessionId) ? null : workout.sessionId,
        })),
      };
    }
    case 'saveSession':
      return { ...state, sessions: upsert(state.sessions, write.session) };
    case 'deleteSession':
      return {
        ...state,
        sessions: state.sessions.filter((session) => session.id !== write.sessionId),
        exercises: state.exercises.filter((exercise) => exercise.sessionId !== write.sessionId),
        workouts: state.workouts.map((workout) =>
          workout.sessionId === write.sessionId ? { ...workout, sessionId: null } : workout,
        ),
      };
    case 'saveExercise':
      return { ...state, exercises: upsert(state.exercises, write.exercise) };
    case 'deleteExercise':
      return {
        ...state,
        exercises: state.exercises.filter((exercise) => exercise.id !== write.exerciseId),
      };
    case 'reorderExercises':
      return {
        ...state,
        exercises: state.exercises.map((exercise) => {
          const index = write.exerciseIds.indexOf(exercise.id);
          return exercise.sessionId === write.sessionId && index >= 0
            ? { ...exercise, sortOrder: index }
            : exercise;
        }),
      };
    case 'completeWorkout': {
      const { workout } = write;
      const workouts = newestFirst(upsert(state.workouts, workout));
      // The server already counted a workout that it sent back.
      if (state.workouts.some((item) => item.id === workout.id)) return { ...state, workouts };
      const gift = findGift(workout.giftUnlocked);
      const owned = state.gifts.some((item) => item.mine && item.key === gift?.key);
      return {
        ...state,
        workouts,
        totalWorkouts: state.totalWorkouts + 1,
        coinBalance: state.coinBalance + workout.coinsAwarded,
        gifts:
          gift && !owned
            ? [
                ...state.gifts,
                { key: gift.key, label: gift.label, unlockedAt: workout.finishedAt, mine: true },
              ]
            : state.gifts,
      };
    }
    case 'updateWorkoutNotes':
      return {
        ...state,
        workouts: state.workouts.map((workout) =>
          workout.id === write.workoutId ? { ...workout, notes: write.notes } : workout,
        ),
      };
    case 'deleteWorkout': {
      // Coins and gifts that it earned stay.
      const workouts = state.workouts.filter((workout) => workout.id !== write.workoutId);
      const removed = state.workouts.length - workouts.length;
      return { ...state, workouts, totalWorkouts: Math.max(0, state.totalWorkouts - removed) };
    }
  }
}
