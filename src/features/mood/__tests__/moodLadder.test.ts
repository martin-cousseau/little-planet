import { describe, expect, it } from 'vitest';
import {
  KISS_STREAK_LADDER,
  KISS_STREAK_WINDOW_MS,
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

describe('3-minute kiss window, expiry lock, and fresh streak restart', () => {
  it('advances through 1..16 within 3-minute window, locks on expiry, and restarts at 1 (😚) on fresh kiss', () => {
    let rec: EphemeralMoodRecord | null = null;
    let now = DAY1_NOON;

    for (let i = 1; i <= 12; i += 1) {
      now += 10_000;
      rec = applyKissMoodTransition(rec, {
        userId: USER_A,
        spaceId: SPACE_ID,
        nowMs: now,
        ownerTimezone: 'UTC',
      });
      expect(rec.kissStreak).toBe(i);
      expect(rec.source).toBe('kiss_streak');
      expect(rec.emoji).toBe(resolveKissStreakEmoji(i));
      expect(rec.streakExpiresAtMs).toBe(now + KISS_STREAK_WINDOW_MS);
    }

    // At 12 kisses -> 🍑, spicy flag true.
    const active = evaluateEffectiveMood(rec, now + KISS_STREAK_WINDOW_MS - 1);
    expect(active.emoji).toBe('🍑');
    expect(active.source).toBe('kiss_streak');
    expect(active.kissStreak).toBe(12);
    expect(active.isSpicy).toBe(true);
    expect(active.lockedAtMs).toBeNull();

    // At exactly +3 minutes -> streak resets to 0 and locks on 🍑.
    const expiryTime = now + KISS_STREAK_WINDOW_MS;
    const locked = evaluateEffectiveMood(rec, expiryTime);
    expect(locked.emoji).toBe('🍑');
    expect(locked.source).toBe('kiss_locked');
    expect(locked.kissStreak).toBe(0);
    expect(locked.streakExpiresAtMs).toBeNull();
    expect(locked.lockedAtMs).toBe(expiryTime);
    expect(locked.isSpicy).toBe(true);

    // Fresh kiss after lock starts a brand new streak at 1 -> 😚.
    const restarted = applyKissMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: expiryTime + 5_000,
      ownerTimezone: 'UTC',
    });
    expect(restarted.kissStreak).toBe(1);
    expect(restarted.emoji).toBe('😚');
    expect(restarted.source).toBe('kiss_streak');
    expect(restarted.lockedAtMs).toBeNull();
  });

  it('clears locked kiss mood cleanly after local midnight rollover', () => {
    const rec = applyKissMoodTransition(null, {
      userId: USER_A,
      spaceId: SPACE_ID,
      nowMs: DAY1_NOON,
      ownerTimezone: 'UTC',
    });
    const nextMorning = evaluateEffectiveMood(rec, DAY2_MORNING);
    expect(nextMorning.emoji).toBeNull();
    expect(nextMorning.source).toBe('manual');
    expect(nextMorning.kissStreak).toBe(0);
    expect(nextMorning.lockedAtMs).toBeNull();
    expect(nextMorning.moodDate).toBe('2026-06-16');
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

    // Manually changing or clearing immediately resets kissStreak to 0.
    const manualAgain = applyManualMoodTransition(rec, {
      userId: USER_A,
      spaceId: SPACE_ID,
      emoji: '🧠',
      nowMs: DAY1_NOON + 40_000,
      ownerTimezone: 'UTC',
    });
    expect(manualAgain.emoji).toBe('🧠');
    expect(manualAgain.source).toBe('manual');
    expect(manualAgain.kissStreak).toBe(0);
    expect(manualAgain.streakExpiresAtMs).toBeNull();
  });

  it('expires hidden streak 1-2 under manual mood without turning manual into kiss_locked', () => {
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
    const afterExpiry = evaluateEffectiveMood(rec, DAY1_NOON + 10_000 + KISS_STREAK_WINDOW_MS);
    expect(afterExpiry.emoji).toBe('☕');
    expect(afterExpiry.source).toBe('manual');
    expect(afterExpiry.kissStreak).toBe(0);
    expect(afterExpiry.lockedAtMs).toBeNull();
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

    // Expired kiss_streak (lazily kiss_locked) -> blocked AND locked cleanly.
    let lockedRec = kissRec;
    const afterExpiry = DAY1_NOON + KISS_STREAK_WINDOW_MS + 10_000;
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
    expect(lockedRec.source).toBe('kiss_locked');
    expect(lockedRec.kissStreak).toBe(0);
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
      lockedAtMs: DAY1_NOON + KISS_STREAK_WINDOW_MS,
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
    // Partner's 3-minute kiss expiry is much sooner than midnight.
    const nextDelay = computeNextMoodTransitionDelayMs([selfRec, partnerRec], DAY1_NOON);
    expect(nextDelay).toBe(KISS_STREAK_WINDOW_MS + 50);

    expect(formatStreakCountdown(134_000)).toBe('2:14');
    expect(formatStreakCountdown(5_200)).toBe('0:06');
    expect(formatStreakCountdown(0)).toBe('0:00');
  });
});
