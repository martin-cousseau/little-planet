import { normalizeExerciseName } from './prefill';
import type { GiftMilestone, WorkoutLog, WorkoutRewards } from './types';

export const BASE_COINS = 50;
export const COINS_PER_SET = 5;
export const COINS_PER_PR = 15;

export const GIFT_MILESTONES: readonly GiftMilestone[] = [
  {
    key: 'golden_dumbbell_trophy',
    label: 'Golden Dumbbell Trophy',
    description: 'For the shelf by the door, from your very first workout.',
    sessions: 1,
  },
  {
    key: 'lush_monstera_plant',
    label: 'Lush Monstera Plant',
    description: 'It grows a new leaf about as often as you train.',
    sessions: 3,
  },
  {
    key: 'artisan_espresso_mug',
    label: 'Artisan Espresso Mug',
    description: 'Hand-thrown stoneware for the coffee before the gym.',
    sessions: 5,
  },
  {
    key: 'deluxe_pet_treat_box',
    label: 'Deluxe Pet Treat Box',
    description: 'Your pet waited at home ten times. Fair is fair.',
    sessions: 10,
  },
  {
    key: 'warm_brass_kettlebell_lamp',
    label: 'Warm Brass Kettlebell Lamp',
    description: 'A soft evening glow, and far too heavy to knock over.',
    sessions: 15,
  },
  {
    key: 'sunlit_conservatory_hammock',
    label: 'Sunlit Conservatory Hammock',
    description: 'Twenty-five workouts in. Lie down for a while.',
    sessions: 25,
  },
];

export function findGift(key: string | null): GiftMilestone | undefined {
  return GIFT_MILESTONES.find((gift) => gift.key === key);
}

type LiftedSet = { weightKg: number; reps: number; completed: boolean };
type LiftedExercise = { name: string; sets: readonly LiftedSet[] };

/** Total kilograms moved in completed sets. */
export function calculateWorkoutVolume(
  exercises: readonly { sets: readonly LiftedSet[] }[],
): number {
  let total = 0;
  for (const { sets } of exercises) {
    for (const set of sets) if (set.completed) total += set.weightKg * set.reps;
  }
  return Math.round(total * 100) / 100;
}

export function countCompletedSets(exercises: readonly { sets: readonly LiftedSet[] }[]): number {
  return exercises.reduce((sum, { sets }) => sum + sets.filter((set) => set.completed).length, 0);
}

/** Epley's estimate of the one-rep maximum. A single is its own maximum. */
export function estimateOneRepMax(weightKg: number, reps: number): number {
  if (weightKg <= 0 || reps <= 0) return 0;
  return reps === 1 ? weightKg : weightKg * (1 + reps / 30);
}

type Best = { weightKg: number; oneRepMax: number };

function withSet(best: Best | undefined, set: LiftedSet): Best | undefined {
  if (!set.completed || set.weightKg <= 0 || set.reps <= 0) return best;
  return {
    weightKg: Math.max(best?.weightKg ?? 0, set.weightKg),
    oneRepMax: Math.max(best?.oneRepMax ?? 0, estimateOneRepMax(set.weightKg, set.reps)),
  };
}

/**
 * Names of the exercises that beat the previous best weight or estimated
 * one-rep maximum. The first time an exercise is logged sets the baseline and is
 * not a record.
 */
export function detectPersonalRecords(
  exercises: readonly LiftedExercise[],
  previousLogs: readonly WorkoutLog[],
): string[] {
  const previous = new Map<string, Best>();
  for (const log of previousLogs) {
    for (const set of log.sets) {
      const name = normalizeExerciseName(set.exerciseName);
      const best = withSet(previous.get(name), set);
      if (best) previous.set(name, best);
    }
  }

  const records = new Map<string, string>();
  for (const exercise of exercises) {
    const name = normalizeExerciseName(exercise.name);
    const before = previous.get(name);
    const today = exercise.sets.reduce<Best | undefined>(withSet, undefined);
    if (!before || !today || records.has(name)) continue;
    const margin = 1e-6;
    if (
      today.weightKg > before.weightKg + margin ||
      today.oneRepMax > before.oneRepMax + margin
    ) {
      records.set(name, exercise.name);
    }
  }
  return [...records.values()];
}

/**
 * The coins and at most one gift for a finished workout. A milestone that was
 * passed without its gift is made up for, one gift per workout.
 */
export function calculateWorkoutRewards({
  completedSets,
  prsHit,
  priorCompletedSessions,
  unlockedGiftKeys,
}: {
  completedSets: number;
  prsHit: number;
  priorCompletedSessions: number;
  unlockedGiftKeys: readonly string[];
}): WorkoutRewards {
  const setBonusCoins = Math.max(0, completedSets) * COINS_PER_SET;
  const prBonusCoins = Math.max(0, prsHit) * COINS_PER_PR;
  const sessions = priorCompletedSessions + 1;
  const newGift =
    GIFT_MILESTONES.find(
      (gift) => gift.sessions <= sessions && !unlockedGiftKeys.includes(gift.key),
    ) ?? null;
  return {
    coinsAwarded: BASE_COINS + setBonusCoins + prBonusCoins,
    baseCoins: BASE_COINS,
    setBonusCoins,
    prBonusCoins,
    newGift,
  };
}
