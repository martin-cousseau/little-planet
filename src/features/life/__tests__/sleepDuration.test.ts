import { describe, expect, it } from 'vitest';
import {
  decodeSleepDuration,
  encodeSleepDuration,
  formatSleepDuration,
  MAX_SLEEP_HOURS,
  MAX_SLEEP_MINUTES,
  MAX_WHEEL_SLEEP_MINUTES,
  MIN_SLEEP_HOURS,
  MIN_SLEEP_MINUTES,
} from '../sleepDuration';

describe('sleepDuration conversion helpers', () => {
  it('exposes the 0–12 h and 0–59 min wheel boundaries', () => {
    expect(MIN_SLEEP_HOURS).toBe(0);
    expect(MAX_SLEEP_HOURS).toBe(12);
    expect(MIN_SLEEP_MINUTES).toBe(0);
    expect(MAX_SLEEP_MINUTES).toBe(59);
    expect(MAX_WHEEL_SLEEP_MINUTES).toBe(779);
  });

  it('round-trips all 780 selectable hour/minute combinations losslessly through numeric(4,2)', () => {
    let checked = 0;
    for (let hours = MIN_SLEEP_HOURS; hours <= MAX_SLEEP_HOURS; hours += 1) {
      for (let minutes = MIN_SLEEP_MINUTES; minutes <= MAX_SLEEP_MINUTES; minutes += 1) {
        const encoded = encodeSleepDuration(hours, minutes);
        expect(encoded).toBeGreaterThanOrEqual(0);
        expect(encoded).toBeLessThanOrEqual(12.98);
        expect(Math.round(encoded * 100) / 100).toBe(encoded);

        const decoded = decodeSleepDuration(encoded);
        expect(decoded).toEqual({
          hours,
          minutes,
          totalMinutes: hours * 60 + minutes,
          isOverMax: false,
        });
        checked += 1;
      }
    }
    expect(checked).toBe(780);
  });

  it('matches representative decimal conversions and legacy decimal inputs', () => {
    expect(encodeSleepDuration(0, 0)).toBe(0);
    expect(Object.is(encodeSleepDuration(0, 0), -0)).toBe(false);
    expect(encodeSleepDuration(6, 0)).toBe(6);
    expect(encodeSleepDuration(7, 30)).toBe(7.5);
    expect(encodeSleepDuration(7, 20)).toBe(7.33);
    expect(encodeSleepDuration(12, 59)).toBe(12.98);

    expect(decodeSleepDuration(6)).toEqual({ hours: 6, minutes: 0, totalMinutes: 360, isOverMax: false });
    expect(decodeSleepDuration(7.5)).toEqual({ hours: 7, minutes: 30, totalMinutes: 450, isOverMax: false });
    expect(decodeSleepDuration(7.33)).toEqual({ hours: 7, minutes: 20, totalMinutes: 440, isOverMax: false });
    expect(decodeSleepDuration(7.34)).toEqual({ hours: 7, minutes: 20, totalMinutes: 440, isOverMax: false });
    expect(decodeSleepDuration(12.98)).toEqual({ hours: 12, minutes: 59, totalMinutes: 779, isOverMax: false });
  });

  it('handles null, non-finite, negative, and > 12h59m values safely', () => {
    expect(decodeSleepDuration(null)).toBeNull();
    expect(decodeSleepDuration(Number.NaN)).toBeNull();
    expect(decodeSleepDuration(Number.POSITIVE_INFINITY)).toBeNull();

    expect(decodeSleepDuration(-2)).toEqual({ hours: 0, minutes: 0, totalMinutes: 0, isOverMax: false });
    expect(encodeSleepDuration(-5, -10)).toBe(0);
    expect(encodeSleepDuration(20, 90)).toBe(12.98);

    expect(decodeSleepDuration(13)).toEqual({
      hours: 12,
      minutes: 59,
      totalMinutes: 780,
      isOverMax: true,
    });
    expect(decodeSleepDuration(14)).toEqual({
      hours: 12,
      minutes: 59,
      totalMinutes: 840,
      isOverMax: true,
    });
    expect(decodeSleepDuration(14.5)).toEqual({
      hours: 12,
      minutes: 59,
      totalMinutes: 870,
      isOverMax: true,
    });
    expect(decodeSleepDuration(24)).toEqual({
      hours: 12,
      minutes: 59,
      totalMinutes: 1440,
      isOverMax: true,
    });
  });

  it('formats durations cleanly in standard and compact styles', () => {
    expect(formatSleepDuration(0)).toBe('0 h');
    expect(formatSleepDuration(0.5)).toBe('30 min');
    expect(formatSleepDuration(7.5)).toBe('7 h 30 min');
    expect(formatSleepDuration(7.33)).toBe('7 h 20 min');
    expect(formatSleepDuration(8)).toBe('8 h');
    expect(formatSleepDuration(12.98)).toBe('12 h 59 min');
    expect(formatSleepDuration(14)).toBe('14 h');
    expect(formatSleepDuration(14.5)).toBe('14 h 30 min');

    expect(formatSleepDuration(0, { compact: true })).toBe('0 h');
    expect(formatSleepDuration(0.5, { compact: true })).toBe('30m');
    expect(formatSleepDuration(7.5, { compact: true })).toBe('7h 30m');
    expect(formatSleepDuration(8, { compact: true })).toBe('8 h');
    expect(formatSleepDuration(12.98, { compact: true })).toBe('12h 59m');
  });
});
