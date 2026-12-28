import { isValidDayKey } from '@/features/analytics/calendar';
import {
  MAX_JOURNAL_WORD_BATCH,
  type AnalyticsFeed,
  type AnalyticsFeedRows,
  type AnalyticsPage,
  type AnalyticsScope,
  type CheckinMetric,
  type GoalMetric,
  type GoalMetricStatus,
  type JournalMetric,
  type JournalWordCount,
  type JournalWordsResponse,
  type SetMetric,
  type SharedCreditMetric,
  type SharedGiftMetric,
  type SharedGoalMetric,
  type SharedSessionMetric,
  type SharedTaskMetric,
  type TaskMetric,
  type WorkoutMetric,
} from '@/features/analytics/contracts';
import { postJson } from './client';

export type { AnalyticsFeedRows };

const MAX_PAGES = 2000;

function parseRequiredNumber(value: unknown, field: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new Error(`Invalid numeric value for ${field}.`);
}

function parseNullableNumber(value: unknown, field: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  return parseRequiredNumber(value, field);
}

function parseRequiredString(value: unknown, field: string): string {
  if (typeof value === 'string' && value.length > 0) return value;
  throw new Error(`Invalid string value for ${field}.`);
}

function parseNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseNullableDayKey(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  const day = parseRequiredString(value, field);
  if (!isValidDayKey(day)) throw new Error(`Invalid calendar day for ${field}.`);
  return day;
}

function parseGoalStatus(value: unknown): GoalMetricStatus {
  if (value === 'active' || value === 'paused' || value === 'done') return value;
  throw new Error('Invalid goal status.');
}

function normalizeRow<K extends AnalyticsFeed>(
  feed: K,
  raw: unknown,
): AnalyticsFeedRows[K] {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Malformed analytics ${feed} row.`);
  }
  const row = raw as Record<string, unknown>;

  switch (feed) {
    case 'checkins': {
      const day = parseRequiredString(row.day, 'day');
      if (!isValidDayKey(day)) throw new Error('Invalid check-in day.');
      const metric: CheckinMetric = {
        id: parseRequiredString(row.id, 'id'),
        day,
        mood: typeof row.mood === 'string' ? row.mood : '',
        energy: parseRequiredNumber(row.energy, 'energy'),
        sleepHours: parseNullableNumber(row.sleepHours, 'sleepHours'),
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'journal': {
      const day = parseRequiredString(row.day, 'day');
      if (!isValidDayKey(day)) throw new Error('Invalid journal day.');
      const tags = Array.isArray(row.tags)
        ? row.tags.filter((item): item is string => typeof item === 'string')
        : [];
      const metric: JournalMetric = {
        id: parseRequiredString(row.id, 'id'),
        day,
        isShared: Boolean(row.isShared),
        tags,
        updatedAt: parseRequiredString(row.updatedAt, 'updatedAt'),
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'workouts': {
      const metric: WorkoutMetric = {
        id: parseRequiredString(row.id, 'id'),
        programId: parseNullableString(row.programId),
        sessionId: parseNullableString(row.sessionId),
        sessionName: typeof row.sessionName === 'string' ? row.sessionName : '',
        finishedAt: parseRequiredString(row.finishedAt, 'finishedAt'),
        durationSeconds: parseRequiredNumber(row.durationSeconds, 'durationSeconds'),
        totalVolumeKg: parseRequiredNumber(row.totalVolumeKg, 'totalVolumeKg'),
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'sets': {
      const metric: SetMetric = {
        id: parseRequiredString(row.id, 'id'),
        workoutId: parseRequiredString(row.workoutId, 'workoutId'),
        exerciseName: typeof row.exerciseName === 'string' ? row.exerciseName : '',
        setIndex: parseRequiredNumber(row.setIndex, 'setIndex'),
        weightKg: parseRequiredNumber(row.weightKg, 'weightKg'),
        reps: parseRequiredNumber(row.reps, 'reps'),
        completed: Boolean(row.completed),
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'tasks': {
      const metric: TaskMetric = {
        id: parseRequiredString(row.id, 'id'),
        userId: parseRequiredString(row.userId, 'userId'),
        spaceId: parseRequiredString(row.spaceId, 'spaceId'),
        goalId: parseNullableString(row.goalId),
        scheduledDate: parseNullableDayKey(row.scheduledDate, 'scheduledDate'),
        isCompleted: Boolean(row.isCompleted),
        completedAt: parseNullableString(row.completedAt),
        completedBy: parseNullableString(row.completedBy),
        sharedWithPartner: Boolean(row.sharedWithPartner),
        createdAt: parseRequiredString(row.createdAt, 'createdAt'),
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'goals': {
      const progressPct = parseRequiredNumber(row.progressPct, 'progressPct');
      if (progressPct < 0 || progressPct > 100) {
        throw new Error('Invalid goal progress percentage.');
      }
      const metric: GoalMetric = {
        id: parseRequiredString(row.id, 'id'),
        userId: parseRequiredString(row.userId, 'userId'),
        spaceId: parseRequiredString(row.spaceId, 'spaceId'),
        status: parseGoalStatus(row.status),
        progressPct,
        sharedWithPartner: Boolean(row.sharedWithPartner),
        completedAt: parseNullableString(row.completedAt),
        createdAt: parseRequiredString(row.createdAt, 'createdAt'),
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'roomSessions': {
      const day = parseRequiredString(row.day, 'day');
      if (!isValidDayKey(day)) throw new Error('Invalid shared session day.');
      const metric: SharedSessionMetric = {
        id: parseRequiredString(row.id, 'id'),
        day,
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'roomCredits': {
      const kind = row.kind === 'gym_workout' ? 'gym_workout' : 'other';
      const metric: SharedCreditMetric = {
        id: parseRequiredString(row.id, 'id'),
        createdAt: parseRequiredString(row.createdAt, 'createdAt'),
        delta: parseRequiredNumber(row.delta, 'delta'),
        kind,
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'roomGifts': {
      const metric: SharedGiftMetric = {
        id: parseRequiredString(row.id, 'id'),
        giftKey: parseRequiredString(row.giftKey, 'giftKey'),
        unlockedAt: parseRequiredString(row.unlockedAt, 'unlockedAt'),
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'roomTasks': {
      const metric: SharedTaskMetric = {
        id: parseRequiredString(row.id, 'id'),
        goalId: parseNullableString(row.goalId),
        scheduledDate: parseNullableDayKey(row.scheduledDate, 'scheduledDate'),
        isCompleted: Boolean(row.isCompleted),
        completedAt: parseNullableString(row.completedAt),
        sharedWithPartner: Boolean(row.sharedWithPartner),
        createdAt: parseRequiredString(row.createdAt, 'createdAt'),
      };
      return metric as AnalyticsFeedRows[K];
    }

    case 'roomGoals': {
      const progressPct = parseRequiredNumber(row.progressPct, 'progressPct');
      if (progressPct < 0 || progressPct > 100) {
        throw new Error('Invalid shared goal progress percentage.');
      }
      const metric: SharedGoalMetric = {
        id: parseRequiredString(row.id, 'id'),
        status: parseGoalStatus(row.status),
        progressPct,
        sharedWithPartner: Boolean(row.sharedWithPartner),
        completedAt: parseNullableString(row.completedAt),
        createdAt: parseRequiredString(row.createdAt, 'createdAt'),
      };
      return metric as AnalyticsFeedRows[K];
    }
  }
}

function assertScopeMatch(
  scope: AnalyticsScope,
  response: { viewerId?: unknown; spaceId?: unknown },
): void {
  if (response.viewerId !== scope.userId || response.spaceId !== scope.spaceId) {
    throw new Error('Analytics response scope mismatch.');
  }
}

/** Fetches one authenticated, scope-verified page of an analytics feed. */
export async function fetchAnalyticsPage<K extends AnalyticsFeed>(
  scope: AnalyticsScope,
  feed: K,
  afterId: string | undefined,
  signal: AbortSignal,
): Promise<AnalyticsPage<AnalyticsFeedRows[K]>> {
  const payload = {
    action: 'page' as const,
    feed,
    spaceId: scope.spaceId,
    ...(afterId ? { afterId } : {}),
  };

  const response = await postJson<AnalyticsPage<unknown>>('/api/analytics', payload, { signal });
  if (!response || typeof response !== 'object' || !Array.isArray(response.rows)) {
    throw new Error('Malformed analytics page response.');
  }
  assertScopeMatch(scope, response);

  const nextAfterId =
    response.nextAfterId === null
      ? null
      : typeof response.nextAfterId === 'string' && response.nextAfterId.length > 0
        ? response.nextAfterId
        : (() => {
            throw new Error('Invalid analytics pagination cursor.');
          })();

  return {
    viewerId: response.viewerId,
    spaceId: response.spaceId,
    rows: response.rows.map((row) => normalizeRow(feed, row)),
    nextAfterId,
  };
}

/**
 * Loads an entire analytics feed via keyset pagination until exhaustion.
 * Rejects non-advancing or repeated cursors and deduplicates rows by ID.
 */
export async function loadAnalyticsFeed<K extends AnalyticsFeed>(
  scope: AnalyticsScope,
  feed: K,
  signal: AbortSignal,
): Promise<AnalyticsFeedRows[K][]> {
  const byId = new Map<string, AnalyticsFeedRows[K]>();
  const seenCursors = new Set<string>();
  let afterId: string | undefined;

  for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
    if (signal.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    const page = await fetchAnalyticsPage(scope, feed, afterId, signal);
    if (page.rows.length === 0) {
      break;
    }

    for (const row of page.rows) {
      byId.set(row.id, row);
    }

    if (page.nextAfterId === null) {
      break;
    }

    const normalizedCursor = page.nextAfterId.toLowerCase();
    if (
      seenCursors.has(normalizedCursor) ||
      (afterId !== undefined && normalizedCursor <= afterId.toLowerCase())
    ) {
      throw new Error('Analytics pagination cursor did not advance.');
    }

    seenCursors.add(normalizedCursor);
    afterId = page.nextAfterId;
  }

  return [...byId.values()];
}

/**
 * Loads server-computed word counts for owner journal entries in validated batches.
 * Never receives or stores journal titles or bodies.
 */
export async function loadJournalWordCounts(
  scope: AnalyticsScope,
  entries: readonly JournalMetric[],
  signal: AbortSignal,
): Promise<JournalWordCount[]> {
  const uniqueIds = [...new Set(entries.map((entry) => entry.id))];
  if (uniqueIds.length === 0) return [];

  const results = new Map<string, JournalWordCount>();

  for (let start = 0; start < uniqueIds.length; start += MAX_JOURNAL_WORD_BATCH) {
    if (signal.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    const batch = uniqueIds.slice(start, start + MAX_JOURNAL_WORD_BATCH);
    const allowed = new Set(batch);
    const response = await postJson<JournalWordsResponse>(
      '/api/analytics',
      {
        action: 'journalWords',
        spaceId: scope.spaceId,
        entryIds: batch,
      },
      { signal },
    );

    if (!response || typeof response !== 'object' || !Array.isArray(response.counts)) {
      throw new Error('Malformed journal word count response.');
    }
    assertScopeMatch(scope, response);

    for (const item of response.counts) {
      if (!item || typeof item !== 'object') {
        throw new Error('Malformed journal word count item.');
      }
      const id = parseRequiredString(item.id, 'id');
      if (!allowed.has(id)) {
        throw new Error('Unexpected journal entry ID in word count response.');
      }
      const updatedAt = parseRequiredString(item.updatedAt, 'updatedAt');
      const words = parseRequiredNumber(item.words, 'words');
      if (!Number.isInteger(words) || words < 0) {
        throw new Error('Invalid journal word count.');
      }
      results.set(id, { id, updatedAt, words });
    }
  }

  return [...results.values()];
}
