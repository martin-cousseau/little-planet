import { newId } from './ids';
import { normalizeExerciseName, prefillSessionExercises } from './prefill';
import {
  calculateWorkoutRewards,
  calculateWorkoutVolume,
  countCompletedSets,
  detectPersonalRecords,
} from './rewards';
import { bySortOrder } from './state';
import { startRestTimer } from './timer';
import type {
  ActiveExerciseState,
  ActiveSet,
  ActiveWorkoutState,
  GymState,
  GymWriteAction,
  ProgramSession,
  RewardSummary,
  SetLog,
} from './types';

/** Limits of the number fields. The API refuses anything above them. */
export const MAX_WEIGHT_KG = 2000;
export const MAX_REPS = 999;
export const MAX_SETS = 30;

export function startWorkout(
  session: ProgramSession,
  gym: Pick<GymState, 'exercises' | 'workouts'>,
  nowMs = Date.now(),
): ActiveWorkoutState {
  return {
    id: newId(),
    programId: session.programId,
    sessionId: session.id,
    sessionName: session.name,
    startedAtMs: nowMs,
    exercises: prefillSessionExercises(
      gym.exercises.filter((exercise) => exercise.sessionId === session.id),
      gym.workouts,
    ),
    restTimer: null,
    notes: '',
  };
}

function withExercise(
  workout: ActiveWorkoutState,
  exerciseId: string,
  change: (exercise: ActiveExerciseState) => ActiveExerciseState,
): ActiveWorkoutState {
  return {
    ...workout,
    exercises: workout.exercises.map((exercise) =>
      exercise.id === exerciseId ? change(exercise) : exercise,
    ),
  };
}

export function updateSet(
  workout: ActiveWorkoutState,
  exerciseId: string,
  setId: string,
  patch: Partial<Omit<ActiveSet, 'id'>>,
): ActiveWorkoutState {
  return withExercise(workout, exerciseId, (exercise) => ({
    ...exercise,
    sets: exercise.sets.map((set) => (set.id === setId ? { ...set, ...patch } : set)),
  }));
}

/** Completing a set starts its rest, unless it was the last one of the workout. */
export function toggleSet(
  workout: ActiveWorkoutState,
  exerciseId: string,
  setId: string,
  nowMs = Date.now(),
): ActiveWorkoutState {
  const exercise = workout.exercises.find((item) => item.id === exerciseId);
  const set = exercise?.sets.find((item) => item.id === setId);
  if (!exercise || !set) return workout;
  const next = updateSet(workout, exerciseId, setId, { completed: !set.completed });
  const more = next.exercises.some((item) => item.sets.some((other) => !other.completed));
  const rests = !set.completed && more && exercise.restSeconds > 0;
  return { ...next, restTimer: rests ? startRestTimer(exercise.restSeconds, nowMs) : null };
}

/** The new set copies the one before it. */
export function addSet(workout: ActiveWorkoutState, exerciseId: string): ActiveWorkoutState {
  return withExercise(workout, exerciseId, (exercise) => {
    if (exercise.sets.length >= MAX_SETS) return exercise;
    const last = exercise.sets.at(-1);
    const added = { weightKg: 0, reps: 0, ...last, id: newId(), completed: false };
    return { ...exercise, sets: [...exercise.sets, added] };
  });
}

export function removeSet(
  workout: ActiveWorkoutState,
  exerciseId: string,
  setId: string,
): ActiveWorkoutState {
  return withExercise(workout, exerciseId, (exercise) => ({
    ...exercise,
    sets: exercise.sets.filter((set) => set.id !== setId),
  }));
}

/** An exercise can appear twice in a session, so sets are numbered per name. */
function toSetLogs(exercises: readonly ActiveExerciseState[]): SetLog[] {
  const counts = new Map<string, number>();
  return exercises.flatMap((exercise) =>
    exercise.sets.map((set) => {
      const name = normalizeExerciseName(exercise.name);
      const setIndex = counts.get(name) ?? 0;
      counts.set(name, setIndex + 1);
      return { ...set, exerciseName: exercise.name, setIndex };
    }),
  );
}

/** Turns the workout in progress into a log, its rewards and the celebration. */
export function finishWorkout(
  active: ActiveWorkoutState,
  gym: GymState,
  nowMs = Date.now(),
  explicitSpaceId?: string | null,
): { write: Extract<GymWriteAction, { action: 'completeWorkout' }>; summary: RewardSummary } {
  const personalRecords = detectPersonalRecords(active.exercises, gym.workouts);
  const completedSets = countCompletedSets(active.exercises);
  const totalVolumeKg = calculateWorkoutVolume(active.exercises);
  const durationSeconds = Math.max(0, Math.round((nowMs - active.startedAtMs) / 1000));
  const rewards = calculateWorkoutRewards({
    completedSets,
    prsHit: personalRecords.length,
    priorCompletedSessions: gym.totalWorkouts,
    unlockedGiftKeys: gym.gifts.filter((gift) => gift.mine).map((gift) => gift.key),
  });
  const targetSpaceId = explicitSpaceId ?? gym.spaceId ?? undefined;
  return {
    write: {
      action: 'completeWorkout',
      personalRecords,
      ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
      workout: {
        id: active.id,
        programId: active.programId,
        sessionId: active.sessionId,
        sessionName: active.sessionName,
        startedAt: new Date(active.startedAtMs).toISOString(),
        finishedAt: new Date(nowMs).toISOString(),
        durationSeconds,
        totalVolumeKg,
        coinsAwarded: rewards.coinsAwarded,
        giftUnlocked: rewards.newGift?.key ?? null,
        notes: active.notes.trim(),
        sets: toSetLogs(active.exercises),
      },
    },
    summary: {
      ...rewards,
      sessionName: active.sessionName,
      durationSeconds,
      completedSets,
      totalVolumeKg,
      personalRecords,
    },
  };
}

/** The session after the one that was trained last, going round the program. */
export function nextSession(
  programId: string,
  gym: Pick<GymState, 'sessions' | 'workouts'>,
): ProgramSession | undefined {
  const sessions = gym.sessions
    .filter((session) => session.programId === programId)
    .sort(bySortOrder);
  const ids = sessions.map((session) => session.id);
  // Workouts are sorted newest first.
  const last = gym.workouts.find((log) => log.sessionId && ids.includes(log.sessionId));
  return sessions[last?.sessionId ? (ids.indexOf(last.sessionId) + 1) % ids.length : 0];
}
