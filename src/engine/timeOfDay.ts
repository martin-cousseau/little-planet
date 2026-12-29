/**
 * Local-clock ambient time-of-day palette for the world canvas tint.
 *
 * Uses cyclic smoothstep interpolation in premultiplied RGBA so fading into
 * or out of midday transparency never darkens through muddy black, and midnight
 * wraps continuously without a seam.
 */

export interface TimeOfDayStop {
  /** Local minutes since midnight in `[0, 1440]`. */
  readonly minutes: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const MINUTES_PER_DAY = 24 * 60;
const ALPHA_EPSILON = 1e-4;

/** Local-clock tint stops matching the cozy Sunlit Hub lighting curve. */
export const TIME_OF_DAY_STOPS: readonly TimeOfDayStop[] = [
  { minutes: 0, r: 0x24, g: 0x35, b: 0x6b, a: 0.20 }, // 00:00 — deep blue night
  { minutes: 5 * 60, r: 0x24, g: 0x35, b: 0x6b, a: 0.20 }, // 05:00 — pre-dawn night
  { minutes: 7 * 60 + 30, r: 0xff, g: 0xac, b: 0x78, a: 0.09 }, // 07:30 — warm apricot sunrise
  { minutes: 10 * 60, r: 0, g: 0, b: 0, a: 0 }, // 10:00 — clear morning sun (transparent)
  { minutes: 16 * 60, r: 0, g: 0, b: 0, a: 0 }, // 16:00 — clear afternoon sun (transparent)
  { minutes: 18 * 60 + 30, r: 0xff, g: 0x93, b: 0x4f, a: 0.12 }, // 18:30 — golden-hour amber sunset
  { minutes: 21 * 60 + 30, r: 0x35, g: 0x3e, b: 0x79, a: 0.18 }, // 21:30 — twilight indigo
  { minutes: MINUTES_PER_DAY, r: 0x24, g: 0x35, b: 0x6b, a: 0.20 }, // 24:00 — wraps to midnight
];

export interface RgbaTint {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** Converts a local `Date` to continuous minutes since local midnight in `[0, 1440)`. */
export function localMinutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60 + date.getMilliseconds() / 60_000;
}

/**
 * Samples the smooth premultiplied RGBA tint for `minutesSinceMidnight` (wrapped modulo 1440).
 * Returns `null` when fully transparent (midday window 10:00–16:00).
 */
export function sampleTimeOfDayRgba(minutesSinceMidnight: number): RgbaTint | null {
  const wrapped = Number.isFinite(minutesSinceMidnight)
    ? ((minutesSinceMidnight % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
    : 0;

  let lo = TIME_OF_DAY_STOPS[0]!;
  let hi = TIME_OF_DAY_STOPS[1]!;
  for (let i = 0; i < TIME_OF_DAY_STOPS.length - 1; i++) {
    const a = TIME_OF_DAY_STOPS[i]!;
    const b = TIME_OF_DAY_STOPS[i + 1]!;
    if (wrapped >= a.minutes && wrapped <= b.minutes) {
      lo = a;
      hi = b;
      break;
    }
  }

  const span = hi.minutes - lo.minutes;
  const s = span > 0 ? smoothstep((wrapped - lo.minutes) / span) : 0;

  const outA = lo.a + (hi.a - lo.a) * s;
  if (outA <= ALPHA_EPSILON) return null;

  const pR = lo.r * lo.a + (hi.r * hi.a - lo.r * lo.a) * s;
  const pG = lo.g * lo.a + (hi.g * hi.a - lo.g * lo.a) * s;
  const pB = lo.b * lo.a + (hi.b * hi.a - lo.b * lo.a) * s;

  return {
    r: clampByte(pR / outA),
    g: clampByte(pG / outA),
    b: clampByte(pB / outA),
    a: outA,
  };
}

/** Formats the ambient tint for a local `Date` as a CSS `rgba(...)` string, or `undefined` when transparent. */
export function sampleTimeOfDayTint(date: Date): string | undefined {
  return formatTimeOfDayTint(sampleTimeOfDayRgba(localMinutesOfDay(date)));
}

/** Formats the ambient tint for local minutes since midnight, or `undefined` when transparent. */
export function sampleTimeOfDayTintAtMinutes(minutesSinceMidnight: number): string | undefined {
  return formatTimeOfDayTint(sampleTimeOfDayRgba(minutesSinceMidnight));
}

function formatTimeOfDayTint(rgba: RgbaTint | null): string | undefined {
  if (!rgba) return undefined;
  const alpha = Number(rgba.a.toFixed(4));
  if (alpha <= 0) return undefined;
  return `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${alpha})`;
}

/**
 * Per-stage local-clock tint cache:
 * - Reads local `Date` at most once per changed wall-clock second.
 * - Immediately reflects system clock jumps, timezone changes after `invalidate()`, and tab resume.
 * - Freezes its sampled value while `reducedMotion` is active, resuming cleanly on exit or remount.
 */
export class TimeOfDayTintTracker {
  private lastSecond: number | null = null;
  private cachedTint: string | undefined = undefined;
  private frozen = false;

  constructor(private readonly makeDate: (ms: number) => Date = (ms) => new Date(ms)) {}

  sample(wallNowMs: number, reducedMotion: boolean): string | undefined {
    const second = Math.floor(wallNowMs / 1000);
    if (reducedMotion) {
      if (!this.frozen) {
        if (this.lastSecond === null) {
          this.lastSecond = second;
          this.cachedTint = sampleTimeOfDayTint(this.makeDate(wallNowMs));
        }
        this.frozen = true;
      }
      return this.cachedTint;
    }

    if (this.frozen || this.lastSecond !== second) {
      this.frozen = false;
      this.lastSecond = second;
      this.cachedTint = sampleTimeOfDayTint(this.makeDate(wallNowMs));
    }
    return this.cachedTint;
  }

  /** Forces the next non-reduced sample to re-read the local clock (e.g., on visibility resume). */
  invalidate() {
    if (!this.frozen) this.lastSecond = null;
  }
}
