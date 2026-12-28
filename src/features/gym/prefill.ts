import { formatSet } from './format';
import { newId } from './ids';
import type { ActiveExerciseState, SessionExercise, SetLog, WorkoutLog } from './types';

/** "  Bench  PRESS" and "bench press" are the same exercise. */
export function normalizeExerciseName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Maps each normalized exercise name to its completed sets from the most recent
 * workout that has any. Skipped sets never count as a last performance.
 */
export function buildLastSessionLookup(workoutLogs: readonly WorkoutLog[]): Map<string, SetLog[]> {
  const lookup = new Map<string, SetLog[]>();
  const newestFirst = [...workoutLogs].sort(
    (a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt),
  );
  for (const log of newestFirst) {
    const inThisLog = new Map<string, SetLog[]>();
    for (const set of log.sets) {
      if (!set.completed) continue;
      const name = normalizeExerciseName(set.exerciseName);
      inThisLog.set(name, [...(inThisLog.get(name) ?? []), set]);
    }
    for (const [name, sets] of inThisLog) {
      if (lookup.has(name)) continue;
      lookup.set(name, sets.sort((a, b) => a.setIndex - b.setIndex));
    }
  }
  return lookup;
}

/** The first number of a target: 8 for "8-12", and 0 for "AMRAP". */
function repsFromTarget(targetReps: string): number {
  return Math.min(999, Number(/\d+/.exec(targetReps)?.[0] ?? 0));
}

function bestSet(sets: readonly SetLog[]): SetLog | undefined {
  return [...sets].sort((a, b) => b.weightKg - a.weightKg || b.reps - a.reps)[0];
}

/**
 * Starts every set at what the player did in the same set last time. Extra sets
 * repeat the last one. Without history, reps come from the target.
 */
export function prefillSessionExercises(
  exercises: readonly SessionExercise[],
  workoutLogs: readonly WorkoutLog[],
): ActiveExerciseState[] {
  const lookup = buildLastSessionLookup(workoutLogs);
  return [...exercises]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((exercise) => {
      const last = lookup.get(normalizeExerciseName(exercise.name)) ?? [];
      const best = bestSet(last);
      return {
        id: exercise.id,
        name: exercise.name,
        targetReps: exercise.targetReps,
        restSeconds: exercise.restSeconds,
        notes: exercise.notes,
        lastSummary: best ? formatSet(best) : null,
        sets: Array.from({ length: exercise.targetSets }, (_, index) => {
          const prior = last[index] ?? last.at(-1);
          return {
            id: newId(),
            weightKg: prior?.weightKg ?? 0,
            reps: prior?.reps ?? repsFromTarget(exercise.targetReps),
            completed: false,
          };
        }),
      };
    });
}
