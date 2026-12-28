import { describe, expect, it } from 'vitest';
import { buildBuckets, resolveWindow } from '../calendar';
import { aggregateJournal, normalizeJournalTag } from '../journal';
import { makeJournal, makeWordCount } from './fixtures';

describe('journal analytics aggregation', () => {
  const today = '2026-12-28';

  it('handles multiple same-day entries, mixed shared/private days, unbound private entries, and future exclusion', () => {
    const window = resolveWindow('7D', today, null);
    const buckets = buildBuckets(window, 'day');

    const e1 = makeJournal({ day: '2026-12-26', isShared: false, tags: [' #Morning ', 'morning', ''] });
    const e2 = makeJournal({ day: '2026-12-26', isShared: true, tags: ['#Calm', 'Morning'] });
    const e3 = makeJournal({ day: '2026-12-27', isShared: false, tags: ['calm', 'walk'] });
    const future = makeJournal({ day: '2026-12-29', isShared: true, tags: ['future'] });

    const words = new Map([
      [e1.id, makeWordCount(e1, 120)],
      [e2.id, makeWordCount(e2, 80)],
      [e3.id, makeWordCount(e3, 100)],
    ]);

    const summary = aggregateJournal([e1, e2, e3, future], words, window, buckets, today);
    expect(summary.totalEntries).toBe(3);
    expect(summary.sharedEntries).toBe(1);
    expect(summary.privateEntries).toBe(2);
    expect(summary.sharedEntries + summary.privateEntries).toBe(summary.totalEntries);
    expect(summary.activityByDay.get('2026-12-26')).toBe(2);
    expect(summary.activityByDay.get('2026-12-27')).toBe(1);
    expect(summary.activityByDay.has('2026-12-29')).toBe(false);

    // Tags normalized, deduplicated per entry, sorted descending then lexical
    expect(summary.tags).toEqual([
      { tag: 'calm', entries: 2 },
      { tag: 'morning', entries: 2 },
      { tag: 'walk', entries: 1 },
    ]);

    expect(summary.totalWords).toBe(300);
    expect(summary.averageWords).toBeCloseTo(100, 5);
  });

  it('withholds word totals when any window entry is missing or edited (updatedAt mismatch)', () => {
    const window = resolveWindow('7D', today, null);
    const buckets = buildBuckets(window, 'day');

    const e1 = makeJournal({ day: '2026-12-27', updatedAt: '2026-12-27T10:00:00Z' });
    const e2 = makeJournal({ day: '2026-12-28', updatedAt: '2026-12-28T12:00:00Z' });

    // Missing e2 word count
    const partial = aggregateJournal(
      [e1, e2],
      new Map([[e1.id, makeWordCount(e1, 50)]]),
      window,
      buckets,
      today,
    );
    expect(partial.totalWords).toBeNull();
    expect(partial.averageWords).toBeNull();
    expect(partial.buckets.every((b) => b.words === null)).toBe(true);

    // Stale updatedAt for e2 invalidates cached word count
    const stale = aggregateJournal(
      [e1, e2],
      new Map([
        [e1.id, makeWordCount(e1, 50)],
        [e2.id, { id: e2.id, updatedAt: '2026-12-28T09:00:00Z', words: 75 }],
      ]),
      window,
      buckets,
      today,
    );
    expect(stale.totalWords).toBeNull();
    expect(stale.averageWords).toBeNull();
  });

  it('distinguishes continuous current streak from selected-window longest streak', () => {
    const window = resolveWindow('7D', today, null); // Dec 22 .. Dec 28
    const buckets = buildBuckets(window, 'day');
    const days = [
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
    ];
    const entries = days.map((day) => makeJournal({ day }));
    const summary = aggregateJournal(entries, new Map(), window, buckets, today);

    expect(summary.streaks.current).toBe(9);
    expect(summary.streaks.longest).toBe(6); // Dec 22..Dec 27 inside 7D window
    expect(summary.streaks.activeDays).toBe(6);
  });

  it('normalizes tags consistently with Life journal rules', () => {
    expect(normalizeJournalTag('  #Sunlit  ')).toBe('sunlit');
    expect(normalizeJournalTag('###')).toBe('##');
    expect(normalizeJournalTag('   ')).toBe('');
  });
});
