import { newId } from './ids';
import type { GymWriteAction, SessionExercise } from './types';

type Exercise = [name: string, sets: number, reps: string, restSeconds: number];

const UPPER_LOWER: { name: string; exercises: Exercise[] }[] = [
  {
    name: 'Upper 1',
    exercises: [
      ['Bench Press', 4, '5-8', 150],
      ['Barbell Row', 4, '6-8', 120],
      ['Overhead Press', 3, '8-10', 120],
      ['Lat Pulldown', 3, '8-12', 90],
      ['Triceps Pushdown', 3, '10-15', 60],
      ['Biceps Curl', 3, '10-15', 60],
    ],
  },
  {
    name: 'Lower 1',
    exercises: [
      ['Back Squat', 4, '5-8', 180],
      ['Romanian Deadlift', 3, '8-10', 150],
      ['Leg Press', 3, '10-12', 120],
      ['Leg Curl', 3, '10-15', 75],
      ['Standing Calf Raise', 4, '10-15', 60],
    ],
  },
  {
    name: 'Upper 2',
    exercises: [
      ['Incline Dumbbell Press', 4, '8-10', 120],
      ['Pull-Up', 4, '6-10', 120],
      ['Seated Cable Row', 3, '8-12', 90],
      ['Lateral Raise', 4, '12-15', 60],
      ['Face Pull', 3, '12-15', 60],
      ['Hammer Curl', 3, '10-12', 60],
    ],
  },
  {
    name: 'Lower 2',
    exercises: [
      ['Deadlift', 3, '4-6', 180],
      ['Bulgarian Split Squat', 3, '8-10', 120],
      ['Hip Thrust', 3, '8-12', 120],
      ['Leg Extension', 3, '12-15', 75],
      ['Seated Calf Raise', 4, '12-15', 60],
    ],
  },
];

/** The "Upper / Lower 4-Day" starter, as one write. */
export function createStarterProgram(): Extract<GymWriteAction, { action: 'saveProgram' }> {
  const programId = newId();
  const exercises: SessionExercise[] = [];
  const sessions = UPPER_LOWER.map((template, sortOrder) => {
    const sessionId = newId();
    for (const [index, [name, targetSets, targetReps, restSeconds]] of template.exercises.entries()) {
      exercises.push({
        id: newId(),
        sessionId,
        name,
        targetSets,
        targetReps,
        restSeconds,
        sortOrder: index,
        notes: '',
      });
    }
    return { id: sessionId, programId, name: template.name, sortOrder };
  });
  return {
    action: 'saveProgram',
    program: {
      id: programId,
      name: 'Upper / Lower 4-Day',
      description: 'Two upper and two lower body days. Rest a day after every second one.',
      isActive: true,
    },
    sessions,
    exercises,
  };
}
