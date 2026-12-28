import { describe, expect, it } from 'vitest';
import { addDays, buildBuckets, resolveWindow } from '../calendar';
import {
  aggregateBodyweight,
  aggregateGym,
  buildLiftSeries,
  joinWorkoutSets,
} from '../gym';
import { aggregateMuscleGroups, classifyExercise } from '../muscleGroups';
import { makeClock, makeSet, makeWorkout } from './fixtures';

describe('gym analytics aggregation', () => {
  const clock = makeClock('2026-12-28', 'UTC', '2026-12-28T20:00:00Z');

  it('handles >120 workouts and >1,000 sets without truncation', () => {
    const workouts = [];
    const sets = [];
    const sessionId = crypto.randomUUID();

    for (let i = 0; i < 140; i++) {
      const day = addDays('2026-06-01', i);
      const w = makeWorkout({
        sessionId,
        sessionName: 'Upper 1',
        finishedAt: `${day}T18:00:00Z`,
        totalVolumeKg: 3200,
      });
      workouts.push(w);
      for (let s = 0; s < 8; s++) {
        sets.push(
          makeSet({
            workoutId: w.id,
            exerciseName: 'Bench Press',
            setIndex: s,
            weightKg: 60 + (i % 20),
            reps: 5,
            completed: true,
          }),
        );
      }
    }

    expect(workouts.length).toBeGreaterThan(120);
    expect(sets.length).toBeGreaterThan(1000);

    const sessions = joinWorkoutSets(workouts, sets, clock);
    expect(sessions).toHaveLength(140);

    const window = resolveWindow('ALL', clock.today, '2026-06-01');
    const summary = aggregateGym(sessions, window, buildBuckets(window, 'month'));
    expect(summary.totalSessions).toBe(140);
    expect(summary.completedSets).toBe(1120);
    expect(summary.totalVolumeKg).toBe(140 * 3200);
  });

  it('drops orphan sets, uncompleted sets, and future workouts; retains deleted session names', () => {
    const w1 = makeWorkout({
      programId: null,
      sessionId: null,
      sessionName: 'Archived Push',
      finishedAt: '2026-12-24T10:00:00Z',
      totalVolumeKg: 1000,
    });
    const w2 = makeWorkout({
      programId: null,
      sessionId: null,
      sessionName: 'Archived Push',
      finishedAt: '2026-12-24T18:00:00Z', // second workout on same day
      totalVolumeKg: 500,
    });
    const future = makeWorkout({
      finishedAt: '2026-12-29T10:00:00Z',
      totalVolumeKg: 9999,
    });

    const sets = [
      makeSet({ workoutId: w1.id, exerciseName: 'Bench Press', weightKg: 100, reps: 5, completed: true }),
      makeSet({ workoutId: w1.id, exerciseName: 'Bench Press', weightKg: 100, reps: 5, completed: false }),
      makeSet({ workoutId: w2.id, exerciseName: 'Pull-Up', weightKg: 0, reps: 10, completed: true }),
      makeSet({ workoutId: crypto.randomUUID(), exerciseName: 'Deadlift', weightKg: 200, reps: 5, completed: true }), // orphan
      makeSet({ workoutId: future.id, exerciseName: 'Deadlift', weightKg: 250, reps: 5, completed: true }),
    ];

    const sessions = joinWorkoutSets([w1, w2, future], sets, clock);
    expect(sessions).toHaveLength(2);

    const window = resolveWindow('7D', clock.today, null);
    const summary = aggregateGym(sessions, window, buildBuckets(window, 'day'));
    expect(summary.totalSessions).toBe(2);
    expect(summary.completedSets).toBe(2); // Bench Press + bodyweight Pull-Up
    expect(summary.totalVolumeKg).toBe(1500);
    expect(summary.activityByDay.get('2026-12-24')).toBe(2);
    expect(summary.sessionBreakdown).toHaveLength(1);
    expect(summary.sessionBreakdown[0]).toMatchObject({
      label: 'Archived Push',
      completedSets: 2,
      volumeKg: 500, // computed from completed sets: 100*5 + 0*10
    });
  });

  it('applies exact Epley math, top-set tie breaking, PR rules, and pre-horizon PR suppression', () => {
    const wBaseline = makeWorkout({ finishedAt: '2026-11-10T10:00:00Z', totalVolumeKg: 1000 });
    const wWeightOnlyPr = makeWorkout({ finishedAt: '2026-12-10T10:00:00Z', totalVolumeKg: 1000 });
    const wE1rmOnlyPr = makeWorkout({ finishedAt: '2026-12-15T10:00:00Z', totalVolumeKg: 1000 });
    const wEqual = makeWorkout({ finishedAt: '2026-12-20T10:00:00Z', totalVolumeKg: 1000 });
    const wBothDiffSets = makeWorkout({ finishedAt: '2026-12-25T10:00:00Z', totalVolumeKg: 1000 });

    const sets = [
      // Pre-horizon baseline: 100kg x 5 => e1RM = 116.6667, topWeight = 100
      makeSet({ workoutId: wBaseline.id, exerciseName: '  Bench   PRESS ', setIndex: 0, weightKg: 100, reps: 5 }),
      // Zero-load set ignored for strength estimate
      makeSet({ workoutId: wBaseline.id, exerciseName: 'Bench Press', setIndex: 1, weightKg: 0, reps: 20 }),
      // Weight-only PR: 105kg x 1 => e1RM = 105 (NOT e1RM PR), topWeight = 105 (weight PR!)
      makeSet({ workoutId: wWeightOnlyPr.id, exerciseName: 'bench press', setIndex: 0, weightKg: 105, reps: 1 }),
      // e1RM-only PR: 100kg x 8 => e1RM = 126.6667 (e1RM PR!), topWeight = 100 (NOT weight PR)
      makeSet({ workoutId: wE1rmOnlyPr.id, exerciseName: 'Bench Press', setIndex: 0, weightKg: 100, reps: 8 }),
      // Equal performance: 100kg x 8 => NO PR!
      makeSet({ workoutId: wEqual.id, exerciseName: 'Bench Press', setIndex: 0, weightKg: 100, reps: 8 }),
      // Highest e1RM differs from heaviest top set, plus tie breaking by reps
      makeSet({ workoutId: wBothDiffSets.id, exerciseName: 'Bench Press', setIndex: 0, weightKg: 105, reps: 1 }),
      makeSet({ workoutId: wBothDiffSets.id, exerciseName: 'Bench Press', setIndex: 1, weightKg: 105, reps: 2 }),
      makeSet({ workoutId: wBothDiffSets.id, exerciseName: 'Bench Press', setIndex: 2, weightKg: 95, reps: 12 }),
    ];

    const sessions = joinWorkoutSets(
      [wBaseline, wWeightOnlyPr, wE1rmOnlyPr, wEqual, wBothDiffSets],
      sets,
      clock,
    );
    const allSeries = buildLiftSeries(sessions);
    expect(allSeries).toHaveLength(1);
    const bench = allSeries[0]!;
    expect(bench.key).toBe('bench press');

    // Baseline check
    expect(bench.points[0]!.e1rmKg).toBeCloseTo(100 * (1 + 5 / 30), 4);
    expect(bench.points[0]!.weightPr).toBe(false);
    expect(bench.points[0]!.e1rmPr).toBe(false);

    // 105 x 1 => e1RM = 105 exact
    expect(bench.points[1]!.e1rmKg).toBe(105);
    expect(bench.points[1]!.weightPr).toBe(true);
    expect(bench.points[1]!.e1rmPr).toBe(false);

    // 100 x 8 => e1RM-only PR
    expect(bench.points[2]!.weightPr).toBe(false);
    expect(bench.points[2]!.e1rmPr).toBe(true);

    // Equal values produce no PR
    expect(bench.points[3]!.weightPr).toBe(false);
    expect(bench.points[3]!.e1rmPr).toBe(false);

    // Heaviest top set = 105 x 2 (beats 105 x 1 tie), while highest e1RM = 95 * (1 + 12/30) = 133!
    expect(bench.points[4]!.topWeightKg).toBe(105);
    expect(bench.points[4]!.topReps).toBe(2);
    expect(bench.points[4]!.e1rmKg).toBeCloseTo(133, 4);
    expect(bench.points[4]!.weightPr).toBe(false); // 105 equals prior best 105
    expect(bench.points[4]!.e1rmPr).toBe(true); // 133 beats 126.67

    // Pre-horizon best suppresses false PR inside 30D!
    const wSub = makeWorkout({ finishedAt: '2026-12-26T10:00:00Z', totalVolumeKg: 500 });
    const subSessions = joinWorkoutSets(
      [wBaseline, wSub],
      [
        makeSet({ workoutId: wBaseline.id, exerciseName: 'Deadlift', weightKg: 140, reps: 5 }),
        makeSet({ workoutId: wSub.id, exerciseName: 'Deadlift', weightKg: 120, reps: 5 }),
      ],
      clock,
    );
    const w30 = resolveWindow('30D', clock.today, null);
    const subSummary = aggregateGym(subSessions, w30, buildBuckets(w30, 'day'));
    const deadlift = subSummary.lifts.find((l) => l.key === 'deadlift')!;
    expect(deadlift.points).toHaveLength(1);
    expect(deadlift.points[0]!.weightPr).toBe(false);
    expect(deadlift.points[0]!.e1rmPr).toBe(false);
  });

  it('classifies template exercises and leaves custom exercises unclassified', () => {
    expect(classifyExercise('  Bench  Press ')).toBe('chest');
    expect(classifyExercise('Romanian Deadlift')).toBe('posterior-chain');
    expect(classifyExercise('Bulgarian Split Squat')).toBe('quadriceps');
    expect(classifyExercise('Standing Calf Raise')).toBe('calves');
    expect(classifyExercise('Kettlebell Windmill')).toBe('unclassified');

    const wid = crypto.randomUUID();
    const groups = aggregateMuscleGroups([
      makeSet({ workoutId: wid, exerciseName: 'Bench Press', completed: true }),
      makeSet({ workoutId: wid, exerciseName: 'Bench Press', completed: true }),
      makeSet({ workoutId: wid, exerciseName: 'Custom Exercise', completed: true }),
      makeSet({ workoutId: wid, exerciseName: 'Deadlift', completed: false }),
    ]);
    expect(groups.get('chest')).toBe(2);
    expect(groups.get('unclassified')).toBe(1);
    expect(groups.has('posterior-chain')).toBe(false);
  });

  it('detects 7-day training gaps based on parent workout finish date', () => {
    const w1 = makeWorkout({ finishedAt: '2026-12-05T10:00:00Z' });
    const w2 = makeWorkout({ finishedAt: '2026-12-15T10:00:00Z' }); // 9-day gap Dec 6..14
    const w3 = makeWorkout({ finishedAt: '2026-12-27T10:00:00Z' }); // 11-day gap Dec 16..26
    const sessions = joinWorkoutSets([w1, w2, w3], [], clock);
    const w30 = resolveWindow('30D', clock.today, null);
    const summary = aggregateGym(sessions, w30, buildBuckets(w30, 'day'));

    expect(summary.gaps).toEqual([
      { start: '2026-12-06', endExclusive: '2026-12-15', days: 9 },
      { start: '2026-12-16', endExclusive: '2026-12-27', days: 11 },
    ]);
  });

  it('aggregates synthetic bodyweight series using the shared measurement trend contract', () => {
    const window = resolveWindow('7D', clock.today, null);
    const buckets = buildBuckets(window, 'day');
    const trend = aggregateBodyweight(
      [
        { day: '2026-12-22', weightKg: 72.4 },
        { day: '2026-12-24', weightKg: 72.0 },
        { day: '2026-12-26', weightKg: 71.8 },
      ],
      window,
      buckets,
    );
    expect(trend.observedDays).toBe(3);
    expect(trend.baseline).toBeCloseTo((72.4 + 72.0 + 71.8) / 3, 4);
    expect(trend.latest).toBe(71.8);
  });
});
