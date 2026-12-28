import { normalizeExerciseName } from '@/features/gym/prefill';
import type { SetMetric } from './contracts';

export type MuscleGroup =
  | 'chest'
  | 'back'
  | 'shoulders'
  | 'arms'
  | 'quadriceps'
  | 'posterior-chain'
  | 'calves'
  | 'unclassified';

export const MUSCLE_GROUP_ORDER: readonly MuscleGroup[] = [
  'chest',
  'back',
  'shoulders',
  'arms',
  'quadriceps',
  'posterior-chain',
  'calves',
  'unclassified',
];

export const MUSCLE_GROUP_LABELS: Record<MuscleGroup, string> = {
  chest: 'Chest',
  back: 'Back',
  shoulders: 'Shoulders',
  arms: 'Arms',
  quadriceps: 'Quadriceps',
  'posterior-chain': 'Posterior chain',
  calves: 'Calves',
  unclassified: 'Unclassified',
};

const TEMPLATE_CLASSIFICATION: Record<string, MuscleGroup> = {
  // Chest
  'bench press': 'chest',
  'incline dumbbell press': 'chest',
  // Back
  'barbell row': 'back',
  'lat pulldown': 'back',
  'pull-up': 'back',
  'seated cable row': 'back',
  // Shoulders
  'overhead press': 'shoulders',
  'lateral raise': 'shoulders',
  'face pull': 'shoulders',
  // Arms
  'triceps pushdown': 'arms',
  'biceps curl': 'arms',
  'hammer curl': 'arms',
  // Quadriceps
  'back squat': 'quadriceps',
  'leg press': 'quadriceps',
  'bulgarian split squat': 'quadriceps',
  'leg extension': 'quadriceps',
  // Posterior chain
  'romanian deadlift': 'posterior-chain',
  deadlift: 'posterior-chain',
  'leg curl': 'posterior-chain',
  'hip thrust': 'posterior-chain',
  // Calves
  'standing calf raise': 'calves',
  'seated calf raise': 'calves',
};

/**
 * Classifies an exercise by exact normalized match against starter template exercises.
 * Unknown custom exercises remain `unclassified`.
 */
export function classifyExercise(exerciseName: string): MuscleGroup {
  const normalized = normalizeExerciseName(exerciseName);
  return TEMPLATE_CLASSIFICATION[normalized] ?? 'unclassified';
}

/** Counts completed sets per estimated primary muscle group. */
export function aggregateMuscleGroups(sets: readonly SetMetric[]): ReadonlyMap<MuscleGroup, number> {
  const counts = new Map<MuscleGroup, number>();

  for (const set of sets) {
    if (!set.completed) continue;
    const group = classifyExercise(set.exerciseName);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }

  const ordered = new Map<MuscleGroup, number>();
  for (const group of MUSCLE_GROUP_ORDER) {
    const count = counts.get(group) ?? 0;
    if (count > 0) ordered.set(group, count);
  }
  return ordered;
}
