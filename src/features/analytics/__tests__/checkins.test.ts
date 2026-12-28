import { describe, expect, it } from 'vitest';
import { buildBuckets, resolveBucketUnit, resolveWindow } from '../calendar';
import { aggregateCheckins, moodScore } from '../checkins';
import { makeCheckin } from './fixtures';

describe('check-in analytics aggregation', () => {
  const today = '2026-12-28';

  it('maps all six MOOD_LADDER moods and treats unknown moods as null', () => {
    expect(moodScore('stressed')).toBe(1);
    expect(moodScore('low')).toBe(2);
    expect(moodScore('tired')).toBe(3);
    expect(moodScore('calm')).toBe(4);
    expect(moodScore('good')).toBe(5);
    expect(moodScore('radiant')).toBe(6);
    expect(moodScore('legacy_unknown')).toBeNull();
    expect(moodScore('')).toBeNull();
  });

  it('preserves valid energy and sleep (including 0 and decimals) when mood is unknown or sleep is null', () => {
    const window = resolveWindow('7D', today, null);
    const buckets = buildBuckets(window, 'day');

    const rows = [
      makeCheckin({ day: '2026-12-24', mood: 'legacy_mood', energy: 5, sleepHours: 0 }),
      makeCheckin({ day: '2026-12-25', mood: 'calm', energy: 3, sleepHours: null }),
      makeCheckin({ day: '2026-12-26', mood: 'radiant', energy: 4, sleepHours: 7.75 }),
      makeCheckin({ day: '2026-12-29', mood: 'radiant', energy: 5, sleepHours: 8 }), // future ignored
    ];

    const summary = aggregateCheckins(rows, window, buckets);
    expect(summary.checkinDays).toBe(3);

    // Mood: 2 valid observations (calm=4, radiant=6 -> baseline 5.0)
    expect(summary.mood.observedDays).toBe(2);
    expect(summary.mood.baseline).toBeCloseTo(5, 5);
    expect(summary.mood.daily.find((d) => d.day === '2026-12-24')?.value).toBeNull();

    // Energy: all 3 valid (5, 3, 4 -> baseline 4.0)
    expect(summary.energy.observedDays).toBe(3);
    expect(summary.energy.baseline).toBeCloseTo(4, 5);

    // Sleep: 0 retained, null excluded, 7.75 preserved -> mean(0, 7.75) = 3.875
    expect(summary.sleep.observedDays).toBe(2);
    expect(summary.sleep.baseline).toBeCloseTo(3.875, 5);
    expect(summary.sleep.daily.find((d) => d.day === '2026-12-24')?.value).toBe(0);
    expect(summary.sleep.daily.find((d) => d.day === '2026-12-25')?.value).toBeNull();
  });

  it('computes observation-weighted baseline rather than unweighted mean of weekly buckets', () => {
    const window = resolveWindow('90D', today, null);
    const buckets = buildBuckets(window, resolveBucketUnit('90D', window));

    // Week 1 has 4 days of mood=6 (radiant); Week 2 has 1 day of mood=1 (stressed).
    // Observation-weighted baseline = (6*4 + 1) / 5 = 5.0 (NOT (6 + 1) / 2 = 3.5!).
    const rows = [
      makeCheckin({ day: '2026-12-07', mood: 'radiant', energy: 5, sleepHours: 8 }),
      makeCheckin({ day: '2026-12-08', mood: 'radiant', energy: 5, sleepHours: 8 }),
      makeCheckin({ day: '2026-12-09', mood: 'radiant', energy: 5, sleepHours: 8 }),
      makeCheckin({ day: '2026-12-10', mood: 'radiant', energy: 5, sleepHours: 8 }),
      makeCheckin({ day: '2026-12-15', mood: 'stressed', energy: 1, sleepHours: 4 }),
    ];

    const summary = aggregateCheckins(rows, window, buckets);
    expect(summary.mood.baseline).toBeCloseTo(5.0, 5);
    expect(summary.mood.display.find((b) => b.day === '2026-12-07')?.value).toBeCloseTo(6, 5);
    expect(summary.mood.display.find((b) => b.day === '2026-12-14')?.value).toBeCloseTo(1, 5);
  });

  it('suppresses baseline for single observation and reflects saved mood updates across horizons', () => {
    const rows = [
      makeCheckin({ day: '2026-11-15', mood: 'low', energy: 2, sleepHours: 6 }),
      makeCheckin({ day: '2026-12-27', mood: 'good', energy: 4, sleepHours: 7.5 }),
    ];

    const w7 = resolveWindow('7D', today, null);
    const s7 = aggregateCheckins(rows, w7, buildBuckets(w7, 'day'));
    expect(s7.checkinDays).toBe(1);
    expect(s7.mood.baseline).toBeNull();
    expect(s7.mood.latest).toBe(5);

    const w90 = resolveWindow('90D', today, null);
    const s90 = aggregateCheckins(rows, w90, buildBuckets(w90, 'week'));
    expect(s90.checkinDays).toBe(2);
    expect(s90.mood.baseline).toBeCloseTo(3.5, 5);

    // Saved mood adjustment on same day (e.g. nudged from good -> radiant)
    const updated = aggregateCheckins(
      [...rows, makeCheckin({ day: '2026-12-27', mood: 'radiant', energy: 4, sleepHours: 7.5 })],
      w7,
      buildBuckets(w7, 'day'),
    );
    expect(updated.mood.latest).toBe(6);
  });
});
