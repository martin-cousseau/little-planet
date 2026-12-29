import { describe, expect, it, vi } from 'vitest';
import {
  localMinutesOfDay, sampleTimeOfDayRgba, sampleTimeOfDayTint, sampleTimeOfDayTintAtMinutes,
  TIME_OF_DAY_STOPS, TimeOfDayTintTracker,
} from '../timeOfDay';

function localDate(hour: number, minute = 0, second = 0): Date {
  return new Date(2026, 5, 15, hour, minute, second, 0);
}

describe('timeOfDay palette sampler', () => {
  it('matches every defined palette stop and skips fill during the transparent midday window', () => {
    expect(sampleTimeOfDayRgba(0)).toEqual({ r: 0x24, g: 0x35, b: 0x6b, a: 0.20 });
    expect(sampleTimeOfDayRgba(5 * 60)).toEqual({ r: 0x24, g: 0x35, b: 0x6b, a: 0.20 });
    expect(sampleTimeOfDayRgba(7 * 60 + 30)).toEqual({ r: 0xff, g: 0xac, b: 0x78, a: 0.09 });
    expect(sampleTimeOfDayRgba(10 * 60)).toBeNull();
    expect(sampleTimeOfDayRgba(13 * 60)).toBeNull();
    expect(sampleTimeOfDayRgba(16 * 60)).toBeNull();
    expect(sampleTimeOfDayRgba(18 * 60 + 30)).toEqual({ r: 0xff, g: 0x93, b: 0x4f, a: 0.12 });
    expect(sampleTimeOfDayRgba(21 * 60 + 30)).toEqual({ r: 0x35, g: 0x3e, b: 0x79, a: 0.18 });

    expect(sampleTimeOfDayTint(localDate(12, 0))).toBeUndefined();
    expect(sampleTimeOfDayTint(localDate(10, 0))).toBeUndefined();
    expect(sampleTimeOfDayTint(localDate(16, 0))).toBeUndefined();
    expect(sampleTimeOfDayTint(localDate(0, 0))).toBe('rgba(36, 53, 107, 0.2)');
    expect(sampleTimeOfDayTint(localDate(18, 30))).toBe('rgba(255, 147, 79, 0.12)');
  });

  it('wraps cleanly across midnight without discontinuity', () => {
    const justBefore = sampleTimeOfDayRgba(24 * 60 - 0.1)!;
    const atMidnight = sampleTimeOfDayRgba(0)!;
    const nextDay = sampleTimeOfDayRgba(24 * 60)!;
    const negativeWrap = sampleTimeOfDayRgba(-0.1)!;

    expect(nextDay).toEqual(atMidnight);
    expect(negativeWrap).toEqual(justBefore);
    expect(Math.abs(justBefore.r - atMidnight.r)).toBeLessThanOrEqual(1);
    expect(Math.abs(justBefore.g - atMidnight.g)).toBeLessThanOrEqual(1);
    expect(Math.abs(justBefore.b - atMidnight.b)).toBeLessThanOrEqual(1);
    expect(Math.abs(justBefore.a - atMidnight.a)).toBeLessThan(0.001);
  });

  it('uses premultiplied RGBA so fading to/from transparent midday preserves warm hue', () => {
    // 08:45 is halfway between 07:30 (#FFAC78, .09) and 10:00 (transparent)
    const morningFade = sampleTimeOfDayRgba(8 * 60 + 45)!;
    expect(morningFade.r).toBe(0xff);
    expect(morningFade.g).toBe(0xac);
    expect(morningFade.b).toBe(0x78);
    expect(morningFade.a).toBeCloseTo(0.045, 5);

    // 17:15 is halfway between 16:00 (transparent) and 18:30 (#FF934F, .12)
    const eveningRise = sampleTimeOfDayRgba(17 * 60 + 15)!;
    expect(eveningRise.r).toBe(0xff);
    expect(eveningRise.g).toBe(0x93);
    expect(eveningRise.b).toBe(0x4f);
    expect(eveningRise.a).toBeCloseTo(0.06, 5);
  });

  it('interpolates smoothly and monotonically between adjacent stops', () => {
    expect(TIME_OF_DAY_STOPS.at(-1)!.minutes).toBe(1440);
    // 16:00 -> 18:30 alpha rises monotonically
    let prevAlpha = 0;
    for (let m = 16 * 60; m <= 18 * 60 + 30; m += 15) {
      const a = sampleTimeOfDayRgba(m)?.a ?? 0;
      expect(a).toBeGreaterThanOrEqual(prevAlpha - 1e-9);
      prevAlpha = a;
    }
    expect(localMinutesOfDay(localDate(6, 30, 30))).toBeCloseTo(390.5, 6);
    expect(sampleTimeOfDayTintAtMinutes(Number.NaN)).toBe('rgba(36, 53, 107, 0.2)');
  });
});

describe('TimeOfDayTintTracker', () => {
  it('reads local Date once per changed wall-clock second and refreshes on clock jumps or invalidate()', () => {
    let clockDate = localDate(18, 30, 0);
    const makeDate = vi.fn(() => clockDate);
    const tracker = new TimeOfDayTintTracker(makeDate);

    // Same wall-clock second (multiple frames): only 1 Date read.
    const t0 = tracker.sample(10_000, false);
    const t1 = tracker.sample(10_250, false);
    const t2 = tracker.sample(10_999, false);
    expect(t0).toBe('rgba(255, 147, 79, 0.12)');
    expect(t1).toBe(t0);
    expect(t2).toBe(t0);
    expect(makeDate).toHaveBeenCalledTimes(1);

    // Next second: re-reads Date.
    clockDate = localDate(12, 0, 0);
    expect(tracker.sample(11_000, false)).toBeUndefined();
    expect(makeDate).toHaveBeenCalledTimes(2);

    // Backward system clock jump: immediately refreshes.
    clockDate = localDate(2, 0, 0);
    expect(tracker.sample(5_000, false)).toBe('rgba(36, 53, 107, 0.2)');
    expect(makeDate).toHaveBeenCalledTimes(3);

    // Visibility resume / timezone change within the same second via invalidate(): refreshes.
    clockDate = localDate(7, 30, 0);
    tracker.invalidate();
    expect(tracker.sample(5_200, false)).toBe('rgba(255, 172, 120, 0.09)');
    expect(makeDate).toHaveBeenCalledTimes(4);
  });

  it('freezes the sampled tint under reduced motion until exit or fresh tracker', () => {
    let clockDate = localDate(18, 30, 0);
    const makeDate = vi.fn(() => clockDate);
    const tracker = new TimeOfDayTintTracker(makeDate);

    const sunset = tracker.sample(1_000, false);
    expect(sunset).toBe('rgba(255, 147, 79, 0.12)');

    // Enter reduced motion: tint freezes even as hours pass and invalidate() fires.
    clockDate = localDate(2, 0, 0);
    expect(tracker.sample(2_000, true)).toBe(sunset);
    tracker.invalidate();
    expect(tracker.sample(3_600_000, true)).toBe(sunset);
    expect(makeDate).toHaveBeenCalledTimes(1);

    // Exit reduced motion: immediately catches up to current local clock.
    expect(tracker.sample(3_601_000, false)).toBe('rgba(36, 53, 107, 0.2)');
    expect(makeDate).toHaveBeenCalledTimes(2);

    // Mounting directly in reduced motion samples once and freezes.
    const fresh = new TimeOfDayTintTracker(makeDate);
    expect(fresh.sample(10_000, true)).toBe('rgba(36, 53, 107, 0.2)');
    clockDate = localDate(12, 0, 0);
    expect(fresh.sample(90_000, true)).toBe('rgba(36, 53, 107, 0.2)');
    expect(makeDate).toHaveBeenCalledTimes(3);
  });
});
