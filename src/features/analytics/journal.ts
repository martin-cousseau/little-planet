import { isDayInWindow, isValidDayKey } from './calendar';
import type {
  CalendarWindow,
  DayKey,
  JournalMetric,
  JournalWordCount,
  TimeBucket,
} from './contracts';
import { calculateStreaks, detectGaps, type GapRange, type StreakSummary } from './statistics';

export interface JournalBucket {
  key: DayKey;
  entries: number;
  shared: number;
  private: number;
  words: number | null;
  activeDays: number;
}

export interface TagCount {
  tag: string;
  entries: number;
}

export interface JournalSummary {
  totalEntries: number;
  sharedEntries: number;
  privateEntries: number;
  totalWords: number | null;
  averageWords: number | null;
  streaks: StreakSummary;
  buckets: readonly JournalBucket[];
  tags: readonly TagCount[];
  activityByDay: ReadonlyMap<DayKey, number>;
  gaps: readonly GapRange[];
}

/** Matches existing Life journal normalization: trim, strip leading `#`, lowercase. */
export function normalizeJournalTag(tag: string): string {
  return tag.trim().replace(/^#/, '').toLowerCase().slice(0, 30);
}

/**
 * Aggregates owner-only journal metadata and optional server-computed word counts.
 * Never accesses or accepts journal titles or body text.
 */
export function aggregateJournal(
  rows: readonly JournalMetric[],
  wordCounts: ReadonlyMap<string, JournalWordCount>,
  window: CalendarWindow,
  buckets: readonly TimeBucket[],
  today: DayKey,
): JournalSummary {
  const byId = new Map<string, JournalMetric>();
  for (const row of rows) {
    if (!row.id || !isValidDayKey(row.day)) continue;
    if (row.day > today || row.day >= window.endExclusive) continue;
    byId.set(row.id, row);
  }

  const validRows = [...byId.values()];
  const allOccupiedDays = validRows.map((row) => row.day);

  const windowRows = validRows.filter((row) => isDayInWindow(row.day, window));
  const totalEntries = windowRows.length;
  let sharedEntries = 0;

  const activityByDay = new Map<DayKey, number>();
  const tagCounts = new Map<string, number>();

  let allWordsAvailable = true;
  let wordSum = 0;

  for (const row of windowRows) {
    if (row.isShared) sharedEntries += 1;

    activityByDay.set(row.day, (activityByDay.get(row.day) ?? 0) + 1);

    const uniqueTags = new Set<string>();
    for (const rawTag of row.tags) {
      const normalized = normalizeJournalTag(rawTag);
      if (normalized) uniqueTags.add(normalized);
    }
    for (const tag of uniqueTags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }

    const wc = wordCounts.get(row.id);
    if (
      wc &&
      wc.updatedAt === row.updatedAt &&
      typeof wc.words === 'number' &&
      Number.isFinite(wc.words) &&
      wc.words >= 0
    ) {
      wordSum += wc.words;
    } else {
      allWordsAvailable = false;
    }
  }

  const privateEntries = totalEntries - sharedEntries;
  const totalWords = totalEntries === 0 ? 0 : allWordsAvailable ? wordSum : null;
  const averageWords =
    totalEntries > 0 && totalWords !== null ? totalWords / totalEntries : null;

  const tags: TagCount[] = [...tagCounts.entries()]
    .map(([tag, entries]) => ({ tag, entries }))
    .sort((a, b) => b.entries - a.entries || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const journalBuckets: JournalBucket[] = buckets.map((bucket) => {
    let entries = 0;
    let shared = 0;
    let bucketWords = 0;
    const days = new Set<DayKey>();

    for (const row of windowRows) {
      if (row.day >= bucket.start && row.day < bucket.endExclusive) {
        entries += 1;
        if (row.isShared) shared += 1;
        days.add(row.day);
        if (allWordsAvailable) {
          bucketWords += wordCounts.get(row.id)?.words ?? 0;
        }
      }
    }

    return {
      key: bucket.key,
      entries,
      shared,
      private: entries - shared,
      words: allWordsAvailable ? bucketWords : null,
      activeDays: days.size,
    };
  });

  return {
    totalEntries,
    sharedEntries,
    privateEntries,
    totalWords,
    averageWords,
    streaks: calculateStreaks(allOccupiedDays, window, today),
    buckets: journalBuckets,
    tags,
    activityByDay,
    gaps: detectGaps(allOccupiedDays, window, 3),
  };
}
