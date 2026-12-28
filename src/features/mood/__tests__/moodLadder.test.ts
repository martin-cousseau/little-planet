import { describe, expect, it } from 'vitest';
import {
  KISS_STREAK_LADDER,
  PET_STREAK_WINDOW_MS,
  SPICY_OVERFLOW_EMOJIS,
  applyKissMoodTransition,
  applyManualMoodTransition,
  applyPetMoodTransition,
  computeNextMoodTransitionDelayMs,
  evaluateEffectiveMood,
  formatStreakCountdown,
  msUntilNextLocalMidnight,
  resolveKissStreakEmoji,
  type EphemeralMoodRecord,
} from '../moodLadder';

const USER_A = 'user-a';
const USER_B = 'user-b';
const SPACE_ID = 'space-1';
const DAY1_NOON = Date.parse('2026-06-15T12:00:00Z');
const DAY2_MORNING = Date.parse('2026-06-16T08:00:00Z');

describe('resolveKissStreakEmoji & full kiss ladder (1..20)', () => {
  it('follows the approved ladder with 💓 at 7-9, 🔞 at 10, and 5-emoji spicy cycle at 11+', () => {
    expect(resolveKissStreakEmoji(0)).toBeNull();
    expect(resolveKissStreakEmoji(-3)).toBeNull();
    expect(resolveKissStreakEmoji(Number.NaN)).toBeNull();

    const expected: Record<number, string> = {
      1: '😚',
      2: '😚',
      3: '🥰',
      4: '🥰',
      5: '😘',
      6: '😘',
      7: '💓',
      8: '💓',
      9: '💓',
      10: '🔞',
      11: '🌶️',
      12: '🍑',
      13: '🍆',
      14: '🔥',
      15: '💦',
      16: '🌶️',
      17: '🍑',
      18: '🍆',
      19: '🔥',
      20: '💦',
    };

    for (const [streak, emoji] of Object.entries(expected)) {
      expect(resolveKissStreakEmoji(Number(streak))).toBe(emoji);
    }

    // Confirm 🥵 is never used and suggestive emojis begin strictly at 10.
    expect(KISS_STREAK_LADDER.some((tier) => tier.emoji === '🥵')).toBe(false);
    expect(SPICY_OVERFLOW_EMOJIS).toEqual(['🌶️', '🍑', '🍆', '🔥', '💦']);
  });
});

describe('daily kiss accumulation (no 3-minute expiry) and local-midnight reset', () => {
  it('accumulates kisses spaced more than 3 minutes apart across the day: 1 -> ... -> 10 (🔞) -> 11+ spicy cycle', () => {
    let rec: EphemeralMoodRecord | null = null;
    let now = Date.parse('2026-06-15T06:00:00Z');
    const FOUR_MINUTES = 4 * 60_000;

    for (let i = 1; i <= 16; i += 1) {
      now += FOUR_MINUTES;
      rec = applyKissMoodTransition(rec, {
        userId: USER_A,
        spaceId: SPACE_ID,
        nowMs: now,
        ownerTimezone: 'UTC',
      });
      expect(rec.kissStreak).toBe(i);
      expect(rec.source).toBe('kiss_streak');
      expect(rec.emoji).toBe(resolveKissStreakEmoji(i));
      expect(rec.moodDate).toBe('2026-06-15');
    }

    const at = (n: number) => resolveKissStreakEmoji(n);
    expect(at(10)).toBe('🔞');
    expect(at(11)).toBe('🌶️');
    expect(at(12)).toBe('🍑');
    expect(at(13)).toBe('🍆');
    expect(at(14)).toBe('🔥');
    expect(at(15)).toBe('💦');
    expect(rec!.emoji).toBe('🌶️');

    // Hours later on the same local day, nothing expires or locks.
    const lateEvening = evaluateEffectiveMood(rec, Date.parse('2026-06-15T23:30:00Z'));
    expect(lateEvening.emoji).toBe('🌶️');
    expect(lateEvening.source).toBe('kiss_streak');
    expect(lateEvening.kissStreak).toBe(16);
    expect(lateEvening.lockedAtMs).toBeNull();

    // A kiss late in the evening keeps accumulating.
    const lateKiss = applyKissMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: Date.parse('2026-06-15T23:45:00Z'),
      ownerTimezone: 'UTC',
    });
    expect(lateKiss.kissStreak).toBe(17);
    expect(lateKiss.emoji).toBe(resolveKissStreakEmoji(17));
  });

  it('resets the daily kiss count to 0 at local 00:00 and starts the next day at 1 (😚)', () => {
    let rec: EphemeralMoodRecord | null = null;
    for (let i = 1; i <= 4; i += 1) {
      rec = applyKissMoodTransition(rec, {
        userId: USER_A,
        spaceId: SPACE_ID,
        nowMs: DAY1_NOON + i * 10 * 60_000,
        ownerTimezone: 'UTC',
      });
    }
    expect(rec!.kissStreak).toBe(4);

    const beforeMidnight = evaluateEffectiveMood(rec, Date.parse('2026-06-15T23:59:59Z'));
    expect(beforeMidnight.kissStreak).toBe(4);
    expect(beforeMidnight.emoji).toBe('🥰');

    const afterMidnight = evaluateEffectiveMood(rec, Date.parse('2026-06-16T00:00:01Z'));
    expect(afterMidnight.emoji).toBeNull();
    expect(afterMidnight.source).toBe('manual');
    expect(afterMidnight.kissStreak).toBe(0);
    expect(afterMidnight.moodDate).toBe('2026-06-16');

    const firstKissNextDay = applyKissMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY2_MORNING,
      ownerTimezone: 'UTC',
    });
    expect(firstKissNextDay.kissStreak).toBe(1);
    expect(firstKissNextDay.emoji).toBe('😚');
    expect(firstKissNextDay.moodDate).toBe('2026-06-16');
  });

  it('rolls over at local midnight in the owner timezone, not UTC midnight', () => {
    // 2026-06-16T03:30Z is 2026-06-15 23:30 in New York (UTC-4).
    const nyEvening = Date.parse('2026-06-16T03:30:00Z');
    let rec = applyKissMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: nyEvening,
      ownerTimezone: 'America/New_York',
    });
    rec = applyKissMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: nyEvening + 20 * 60_000,
      ownerTimezone: 'America/New_York',
    });
    expect(rec.moodDate).toBe('2026-06-15');
    expect(rec.kissStreak).toBe(2);

    // 03:50Z is still June 15 in New York.
    expect(evaluateEffectiveMood(rec, nyEvening + 20 * 60_000).kissStreak).toBe(2);

    // 04:00Z is 00:00 in New York -> reset.
    const nyMidnight = evaluateEffectiveMood(rec, Date.parse('2026-06-16T04:00:01Z'));
    expect(nyMidnight.kissStreak).toBe(0);
    expect(nyMidnight.emoji).toBeNull();
  });
});

describe('manual override precedence', () => {
  it('holds manual mood through kisses 1-2 and yields at kiss 3 (🥰)', () => {
    let rec = applyManualMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      emoji: '☕',
      nowMs: DAY1_NOON,
      ownerTimezone: 'UTC',
    });
    expect(rec.emoji).toBe('☕');
    expect(rec.source).toBe('manual');

    // Kiss #1 -> manual mood holds while hidden streak = 1.
    rec = applyKissMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON + 10_000,
      ownerTimezone: 'UTC',
    });
    expect(rec.emoji).toBe('☕');
    expect(rec.source).toBe('manual');
    expect(rec.kissStreak).toBe(1);

    // Kiss #2 -> manual mood still holds while hidden streak = 2.
    rec = applyKissMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON + 20_000,
      ownerTimezone: 'UTC',
    });
    expect(rec.emoji).toBe('☕');
    expect(rec.source).toBe('manual');
    expect(rec.kissStreak).toBe(2);

    // Kiss #3 within 3 min -> breaks through to 🥰 (kiss_streak).
    rec = applyKissMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON + 30_000,
      ownerTimezone: 'UTC',
    });
    expect(rec.emoji).toBe('🥰');
    expect(rec.source).toBe('kiss_streak');
    expect(rec.kissStreak).toBe(3);

    // Manually changing later in the day keeps the cumulative daily kiss count.
    const manualAgain = applyManualMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      emoji: '🧠',
      nowMs: DAY1_NOON + 40_000,
      ownerTimezone: 'UTC',
    });
    expect(manualAgain.emoji).toBe('🧠');
    expect(manualAgain.source).toBe('manual');
    expect(manualAgain.kissStreak).toBe(3);

    // The next kiss (even hours later) shows the ladder emoji for the cumulative count.
    const nextKiss = applyKissMoodTransition(manualAgain, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON + 3 * 3_600_000,
      ownerTimezone: 'UTC',
    });
    expect(nextKiss.kissStreak).toBe(4);
    expect(nextKiss.emoji).toBe('🥰');
    expect(nextKiss.source).toBe('kiss_streak');
  });

  it('keeps hidden daily kisses 1-2 under a manual mood hours later without locking', () => {
    let rec = applyManualMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      emoji: '☕',
      nowMs: DAY1_NOON,
      ownerTimezone: 'UTC',
    });
    rec = applyKissMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON + 10_000,
      ownerTimezone: 'UTC',
    });
    const later = evaluateEffectiveMood(rec, DAY1_NOON + 6 * 3_600_000);
    expect(later.emoji).toBe('☕');
    expect(later.source).toBe('manual');
    expect(later.kissStreak).toBe(1);
    expect(later.lockedAtMs).toBeNull();
  });

  it('lets kiss #1 immediately set 😚 after manual clear (null)', () => {
    const cleared = applyManualMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      emoji: null,
      nowMs: DAY1_NOON,
      ownerTimezone: 'UTC',
    });
    const kissed = applyKissMoodTransition(cleared, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON + 5_000,
      ownerTimezone: 'UTC',
    });
    expect(kissed.emoji).toBe('😚');
    expect(kissed.source).toBe('kiss_streak');
    expect(kissed.kissStreak).toBe(1);
  });
});

describe('strict 3-minute petting rule & stale-day rollover fix', () => {
  it('uses a strict 3-minute window from pet #1 (never extends on pet #2) and alternates 🐾 <-> 🥹', () => {
    const t0 = DAY1_NOON;
    const p1 = applyPetMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: t0,
      ownerTimezone: 'UTC',
    });
    expect(p1.lifted).toBe(false);
    expect(p1.record.petCount).toBe(1);
    expect(p1.record.petWindowExpiresAtMs).toBe(t0 + PET_STREAK_WINDOW_MS);
    expect(p1.record.emoji).toBeNull();

    // Pet #2 at +2m must KEEP original expiry (t0 + 3m), NOT extend to t0 + 5m.
    const p2 = applyPetMoodTransition(p1.record, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: t0 + 120_000,
      ownerTimezone: 'UTC',
    });
    expect(p2.lifted).toBe(false);
    expect(p2.record.petCount).toBe(2);
    expect(p2.record.petWindowExpiresAtMs).toBe(t0 + PET_STREAK_WINDOW_MS);

    // Pet #3 at +3m01s (after original window from pet #1, even though only 61s after pet #2):
    // window expired -> restarts at count 1, does NOT lift!
    const p3Late = applyPetMoodTransition(p2.record, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: t0 + PET_STREAK_WINDOW_MS + 1_000,
      ownerTimezone: 'UTC',
    });
    expect(p3Late.lifted).toBe(false);
    expect(p3Late.record.petCount).toBe(1);
    expect(p3Late.record.emoji).toBeNull();
    expect(p3Late.record.petWindowExpiresAtMs).toBe(
      t0 + PET_STREAK_WINDOW_MS + 1_000 + PET_STREAK_WINDOW_MS,
    );

    // Pet #3 inside original window -> lifts to 🐾 and resets pet count & window.
    const p3OnTime = applyPetMoodTransition(p2.record, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: t0 + PET_STREAK_WINDOW_MS - 1_000,
      ownerTimezone: 'UTC',
    });
    expect(p3OnTime.lifted).toBe(true);
    expect(p3OnTime.record.emoji).toBe('🐾');
    expect(p3OnTime.record.source).toBe('pet_lift');
    expect(p3OnTime.record.petCount).toBe(0);
    expect(p3OnTime.record.petWindowExpiresAtMs).toBeNull();

    // Another 3 pets within 3 minutes toggles 🐾 -> 🥹.
    let rec = p3OnTime.record;
    const tNext = t0 + 300_000;
    rec = applyPetMoodTransition(rec, { userId: USER_A, spaceId: SPACE_ID, nowMs: tNext, ownerTimezone: 'UTC' }).record;
    rec = applyPetMoodTransition(rec, { userId: USER_A, spaceId: SPACE_ID, nowMs: tNext + 2_000, ownerTimezone: 'UTC' }).record;
    const toggled = applyPetMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: tNext + 4_000,
      ownerTimezone: 'UTC',
    });
    expect(toggled.lifted).toBe(true);
    expect(toggled.record.emoji).toBe('🥹');
    expect(toggled.record.source).toBe('pet_lift');
  });

  it('never overrides manual, active kiss_streak, or kiss_locked moods on the same day', () => {
    const manual = applyManualMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      emoji: '🧠',
      nowMs: DAY1_NOON,
      ownerTimezone: 'UTC',
    });
    let rec = manual;
    for (let i = 1; i <= 3; i += 1) {
      const res = applyPetMoodTransition(rec, {
        userId: USER_A,
        spaceId: SPACE_ID,
        nowMs: DAY1_NOON + i * 2_000,
        ownerTimezone: 'UTC',
      });
      expect(res.lifted).toBe(false);
      rec = res.record;
    }
    expect(rec.emoji).toBe('🧠');
    expect(rec.source).toBe('manual');

    // Active kiss streak -> blocked.
    let kissRec = applyKissMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON,
      ownerTimezone: 'UTC',
    });
    for (let i = 1; i <= 3; i += 1) {
      const res = applyPetMoodTransition(kissRec, {
        userId: USER_A,
        spaceId: SPACE_ID,
        nowMs: DAY1_NOON + i * 2_000,
        ownerTimezone: 'UTC',
      });
      expect(res.lifted).toBe(false);
      kissRec = res.record;
    }
    expect(kissRec.emoji).toBe('😚');
    expect(kissRec.source).toBe('kiss_streak');

    // Kiss mood hours later on the same day -> still blocked, count preserved.
    let lockedRec = kissRec;
    const afterExpiry = DAY1_NOON + 5 * 3_600_000;
    for (let i = 1; i <= 3; i += 1) {
      const res = applyPetMoodTransition(lockedRec, {
        userId: USER_A,
        spaceId: SPACE_ID,
        nowMs: afterExpiry + i * 2_000,
        ownerTimezone: 'UTC',
      });
      expect(res.lifted).toBe(false);
      lockedRec = res.record;
    }
    expect(lockedRec.emoji).toBe('😚');
    expect(lockedRec.source).toBe('kiss_streak');
    expect(lockedRec.kissStreak).toBe(1);
  });

  it('resets yesterday stale-day emoji/source/kiss fields BEFORE counting a non-lifting pet (Section 9 fix #1)', () => {
    // Yesterday ended with a locked 🔞 mood.
    const yesterdayRow: EphemeralMoodRecord = {
      userId: USER_A,
      spaceId: SPACE_ID,
      moodDate: '2026-06-15',
      ownerTimezone: 'UTC',
      emoji: '🔞',
      source: 'kiss_locked',
      kissStreak: 0,
      lastKissAtMs: DAY1_NOON,
      streakExpiresAtMs: null,
      lockedAtMs: DAY1_NOON + 60_000,
      petCount: 2,
      lastPetAtMs: DAY1_NOON + 500_000,
      petWindowExpiresAtMs: DAY1_NOON + 500_000 + PET_STREAK_WINDOW_MS,
      updatedAtMs: DAY1_NOON + 500_000,
    };

    // First pet on Day 2 does NOT lift, and MUST NOT carry 🔞 or kiss_locked into Day 2!
    const day2Pet1 = applyPetMoodTransition(yesterdayRow, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY2_MORNING,
      ownerTimezone: 'UTC',
    });
    expect(day2Pet1.lifted).toBe(false);
    expect(day2Pet1.record.moodDate).toBe('2026-06-16');
    expect(day2Pet1.record.emoji).toBeNull();
    expect(day2Pet1.record.source).toBe('manual');
    expect(day2Pet1.record.kissStreak).toBe(0);
    expect(day2Pet1.record.lastKissAtMs).toBeNull();
    expect(day2Pet1.record.lockedAtMs).toBeNull();
    expect(day2Pet1.record.petCount).toBe(1);

    // Pets #2 and #3 on Day 2 lift cleanly to 🐾.
    const day2Pet2 = applyPetMoodTransition(day2Pet1.record, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY2_MORNING + 2_000,
      ownerTimezone: 'UTC',
    });
    const day2Pet3 = applyPetMoodTransition(day2Pet2.record, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY2_MORNING + 4_000,
      ownerTimezone: 'UTC',
    });
    expect(day2Pet3.lifted).toBe(true);
    expect(day2Pet3.record.emoji).toBe('🐾');
    expect(day2Pet3.record.source).toBe('pet_lift');
  });
});

describe('local midnight & timer scheduling helpers', () => {
  it('computes exact ms until next local midnight and earliest transition across self + partner', () => {
    const justBeforeUtcMidnight = Date.parse('2026-06-15T23:59:30Z');
    const delay = msUntilNextLocalMidnight(justBeforeUtcMidnight, 'UTC');
    expect(delay).toBeGreaterThanOrEqual(29_000);
    expect(delay).toBeLessThanOrEqual(31_000);

    const selfRec = applyManualMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      emoji: '☀️',
      nowMs: DAY1_NOON,
      ownerTimezone: 'UTC',
    });
    const partnerRec = applyKissMoodTransition(null, {
      userId: USER_B,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON,
      ownerTimezone: 'America/New_York',
    });
    // No mid-day kiss expiry: the next transition is the partner's local midnight (New York).
    const nextDelay = computeNextMoodTransitionDelayMs([selfRec, partnerRec], DAY1_NOON);
    const expected = Math.min(
      msUntilNextLocalMidnight(DAY1_NOON, 'UTC'),
      msUntilNextLocalMidnight(DAY1_NOON, 'America/New_York'),
    ) + 50;
    expect(nextDelay).toBe(expected);
    expect(partnerRec.kissStreak).toBe(1);

    expect(formatStreakCountdown(134_000)).toBe('2:14');
    expect(formatStreakCountdown(5_200)).toBe('0:06');
    expect(formatStreakCountdown(0)).toBe('0:00');
  });
});
