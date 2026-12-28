import 'server-only';

import { z } from 'zod';
import { isValidDayKey } from '@/features/analytics/calendar';
import type {
  AnalyticsFeed,
  AnalyticsFeedRows,
  AnalyticsPage,
  CheckinMetric,
  GoalMetric,
  JournalMetric,
  JournalWordCount,
  JournalWordsResponse,
  SetMetric,
  SharedCreditMetric,
  SharedGiftMetric,
  SharedGoalMetric,
  SharedSessionMetric,
  SharedTaskMetric,
  TaskMetric,
  WorkoutMetric,
} from '@/features/analytics/contracts';
import { ApiError, supabase } from './server';

export const PAGE_SIZE = 500;

const rest = (path: string) => `/rest/v1/${path}`;

const dayKeySchema = z.string().refine(isValidDayKey, { message: 'Invalid calendar day.' });
const goalStatusSchema = z.enum(['active', 'paused', 'done']);

const finiteNumberSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value),
  z.number().finite(),
);

const nullableFiniteNumberSchema = z.preprocess(
  (value) => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'string') return Number(value);
    return value;
  },
  z.number().finite().nullable(),
);

/**
 * Counts whitespace-delimited words in a journal entry body.
 * Body text stays strictly server-side and is discarded immediately after counting.
 */
export function countJournalWords(body: string): number {
  return body.match(/\S+/gu)?.length ?? 0;
}

/** Verifies current membership of `userId` in `spaceId` under the player's own RLS token. */
export async function verifySpaceMembership(
  token: string,
  userId: string,
  spaceId: string,
): Promise<void> {
  const raw = await supabase(
    rest(`space_members?select=user_id,space_id&space_id=eq.${spaceId}&user_id=eq.${userId}&limit=1`),
    { token },
  );
  const schema = z.array(
    z.object({
      user_id: z.literal(userId),
      space_id: z.literal(spaceId),
    }),
  );
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(502, 'Unexpected membership response', 'ANALYTICS_BAD_RESPONSE');
  }
  if (parsed.data.length === 0) {
    throw new ApiError(403, 'Space membership required', 'SPACE_FORBIDDEN');
  }
}

function cursorClause(afterId?: string): string {
  return afterId ? `&id=gt.${afterId}` : '';
}

function parseOrBadGateway<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(502, 'Unexpected analytics row payload', 'ANALYTICS_BAD_RESPONSE');
  }
  return parsed.data;
}

function resolveNextCursor(rows: readonly { id: string }[], afterId?: string): string | null {
  if (rows.length === 0) return null;
  const lastId = rows[rows.length - 1]!.id;
  if (afterId && lastId.toLowerCase() <= afterId.toLowerCase()) {
    throw new ApiError(502, 'Analytics pagination cursor did not advance', 'ANALYTICS_BAD_CURSOR');
  }
  return lastId;
}

function buildPage<K extends AnalyticsFeed>(
  userId: string,
  spaceId: string,
  rows: AnalyticsFeedRows[K][],
  afterId?: string,
): AnalyticsPage<AnalyticsFeedRows[K]> {
  return {
    viewerId: userId,
    spaceId,
    rows,
    nextAfterId: resolveNextCursor(rows, afterId),
  };
}

/**
 * Executes a single fixed-projection, read-only, keyset-paginated analytics query
 * using the authenticated player's token and RLS policies.
 */
export async function fetchAnalyticsFeedPage<K extends AnalyticsFeed>(
  token: string,
  userId: string,
  spaceId: string,
  feed: K,
  afterId?: string,
): Promise<AnalyticsPage<AnalyticsFeedRows[K]>> {
  const cursor = cursorClause(afterId);

  switch (feed) {
    case 'checkins': {
      const raw = await supabase(
        rest(
          `daily_checkins?select=id,user_id,space_id,checkin_date,mood,energy,sleep_hours` +
            `&user_id=eq.${userId}&space_id=eq.${spaceId}&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          user_id: z.literal(userId),
          space_id: z.literal(spaceId),
          checkin_date: dayKeySchema,
          mood: z.string(),
          energy: finiteNumberSchema.pipe(z.number().int().min(1).max(5)),
          sleep_hours: nullableFiniteNumberSchema.pipe(z.number().min(0).max(24).nullable()),
        }),
      );
      const rows: CheckinMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        day: row.checkin_date,
        mood: row.mood,
        energy: row.energy,
        sleepHours: row.sleep_hours,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'journal': {
      const raw = await supabase(
        rest(
          `journal_entries?select=id,user_id,entry_date,is_shared,tags,updated_at` +
            `&user_id=eq.${userId}&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          user_id: z.literal(userId),
          entry_date: dayKeySchema,
          is_shared: z.boolean(),
          tags: z.preprocess(
            (value) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []),
            z.array(z.string()),
          ),
          updated_at: z.string().min(1),
        }),
      );
      const rows: JournalMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        day: row.entry_date,
        isShared: row.is_shared,
        tags: row.tags,
        updatedAt: row.updated_at,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'workouts': {
      const raw = await supabase(
        rest(
          `gym_workout_logs?select=id,user_id,program_id,session_id,session_name,finished_at,duration_seconds,total_volume_kg` +
            `&user_id=eq.${userId}&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          user_id: z.literal(userId),
          program_id: z.uuid().nullable(),
          session_id: z.uuid().nullable(),
          session_name: z.string(),
          finished_at: z.string().min(1),
          duration_seconds: finiteNumberSchema.pipe(z.number().min(0)),
          total_volume_kg: finiteNumberSchema.pipe(z.number().min(0)),
        }),
      );
      const rows: WorkoutMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        programId: row.program_id,
        sessionId: row.session_id,
        sessionName: row.session_name,
        finishedAt: row.finished_at,
        durationSeconds: row.duration_seconds,
        totalVolumeKg: row.total_volume_kg,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'sets': {
      const raw = await supabase(
        rest(
          `gym_set_logs?select=id,user_id,workout_log_id,exercise_name,set_index,weight_kg,reps,completed` +
            `&user_id=eq.${userId}&completed=eq.true&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          user_id: z.literal(userId),
          workout_log_id: z.uuid(),
          exercise_name: z.string(),
          set_index: finiteNumberSchema.pipe(z.number().int().min(0)),
          weight_kg: finiteNumberSchema.pipe(z.number().min(0)),
          reps: finiteNumberSchema.pipe(z.number().int().min(0)),
          completed: z.literal(true),
        }),
      );
      const rows: SetMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        workoutId: row.workout_log_id,
        exerciseName: row.exercise_name,
        setIndex: row.set_index,
        weightKg: row.weight_kg,
        reps: row.reps,
        completed: row.completed,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'tasks': {
      const raw = await supabase(
        rest(
          `daily_tasks?select=id,user_id,space_id,goal_id,scheduled_date,is_completed,completed_at,completed_by,shared_with_partner,created_at` +
            `&space_id=eq.${spaceId}&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z
          .object({
            id: z.uuid(),
            user_id: z.uuid(),
            space_id: z.literal(spaceId),
            goal_id: z.uuid().nullable(),
            scheduled_date: dayKeySchema.nullable(),
            is_completed: z.boolean(),
            completed_at: z.string().min(1).nullable(),
            completed_by: z.uuid().nullable(),
            shared_with_partner: z.boolean(),
            created_at: z.string().min(1),
          })
          .refine((row) => row.user_id === userId || row.shared_with_partner === true, {
            message: 'Unexpected private partner task row.',
          }),
      );
      const rows: TaskMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        userId: row.user_id,
        spaceId: row.space_id,
        goalId: row.goal_id,
        scheduledDate: row.scheduled_date,
        isCompleted: row.is_completed,
        completedAt: row.completed_at,
        completedBy: row.completed_by,
        sharedWithPartner: row.shared_with_partner,
        createdAt: row.created_at,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'goals': {
      const raw = await supabase(
        rest(
          `project_goals?select=id,user_id,space_id,status,progress_pct,shared_with_partner,completed_at,created_at` +
            `&space_id=eq.${spaceId}&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z
          .object({
            id: z.uuid(),
            user_id: z.uuid(),
            space_id: z.literal(spaceId),
            status: goalStatusSchema,
            progress_pct: finiteNumberSchema.pipe(z.number().min(0).max(100)),
            shared_with_partner: z.boolean(),
            completed_at: z.string().min(1).nullable(),
            created_at: z.string().min(1),
          })
          .refine((row) => row.user_id === userId || row.shared_with_partner === true, {
            message: 'Unexpected private partner goal row.',
          }),
      );
      const rows: GoalMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        userId: row.user_id,
        spaceId: row.space_id,
        status: row.status,
        progressPct: row.progress_pct,
        sharedWithPartner: row.shared_with_partner,
        completedAt: row.completed_at,
        createdAt: row.created_at,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'roomSessions': {
      const raw = await supabase(
        rest(
          `gym_sessions?select=id,space_id,session_date` +
            `&space_id=eq.${spaceId}&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          space_id: z.literal(spaceId),
          session_date: dayKeySchema,
        }),
      );
      const rows: SharedSessionMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        day: row.session_date,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'roomCredits': {
      const raw = await supabase(
        rest(
          `space_currency_ledger?select=id,space_id,created_at,delta,reason` +
            `&space_id=eq.${spaceId}&delta=gt.0&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          space_id: z.literal(spaceId),
          created_at: z.string().min(1),
          delta: finiteNumberSchema.pipe(z.number().positive()),
          reason: z.string(),
        }),
      );
      const rows: SharedCreditMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        delta: row.delta,
        kind: row.reason === 'gym_workout' ? 'gym_workout' : 'other',
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'roomGifts': {
      const raw = await supabase(
        rest(
          `space_gifts?select=id,space_id,gift_key,unlocked_at` +
            `&space_id=eq.${spaceId}&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          space_id: z.literal(spaceId),
          gift_key: z.string().min(1),
          unlocked_at: z.string().min(1),
        }),
      );
      const rows: SharedGiftMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        giftKey: row.gift_key,
        unlockedAt: row.unlocked_at,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'roomTasks': {
      const raw = await supabase(
        rest(
          `daily_tasks?select=id,space_id,goal_id,scheduled_date,is_completed,completed_at,shared_with_partner,created_at` +
            `&space_id=eq.${spaceId}&shared_with_partner=eq.true&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          space_id: z.literal(spaceId),
          goal_id: z.uuid().nullable(),
          scheduled_date: dayKeySchema.nullable(),
          is_completed: z.boolean(),
          completed_at: z.string().min(1).nullable(),
          shared_with_partner: z.literal(true),
          created_at: z.string().min(1),
        }),
      );
      const rows: SharedTaskMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        goalId: row.goal_id,
        scheduledDate: row.scheduled_date,
        isCompleted: row.is_completed,
        completedAt: row.completed_at,
        sharedWithPartner: row.shared_with_partner,
        createdAt: row.created_at,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }

    case 'roomGoals': {
      const raw = await supabase(
        rest(
          `project_goals?select=id,space_id,status,progress_pct,shared_with_partner,completed_at,created_at` +
            `&space_id=eq.${spaceId}&shared_with_partner=eq.true&order=id.asc&limit=${PAGE_SIZE}${cursor}`,
        ),
        { token },
      );
      const schema = z.array(
        z.object({
          id: z.uuid(),
          space_id: z.literal(spaceId),
          status: goalStatusSchema,
          progress_pct: finiteNumberSchema.pipe(z.number().min(0).max(100)),
          shared_with_partner: z.literal(true),
          completed_at: z.string().min(1).nullable(),
          created_at: z.string().min(1),
        }),
      );
      const rows: SharedGoalMetric[] = parseOrBadGateway(schema, raw).map((row) => ({
        id: row.id,
        status: row.status,
        progressPct: row.progress_pct,
        sharedWithPartner: row.shared_with_partner,
        completedAt: row.completed_at,
        createdAt: row.created_at,
      }));
      return buildPage(userId, spaceId, rows as AnalyticsFeedRows[K][], afterId);
    }
  }
}

/**
 * Fetches owner-only journal bodies server-side for a validated batch of IDs,
 * computes numeric word counts, and discards body text immediately.
 */
export async function fetchJournalWordCounts(
  token: string,
  userId: string,
  spaceId: string,
  entryIds: readonly string[],
): Promise<JournalWordsResponse> {
  const allowed = new Set(entryIds);
  const raw = await supabase(
    rest(
      `journal_entries?select=id,user_id,body,updated_at` +
        `&user_id=eq.${userId}&id=in.(${entryIds.join(',')})&order=id.asc&limit=${entryIds.length}`,
    ),
    { token },
  );

  const schema = z.array(
    z.object({
      id: z.uuid().refine((id) => allowed.has(id), { message: 'Unexpected journal ID.' }),
      user_id: z.literal(userId),
      body: z.string(),
      updated_at: z.string().min(1),
    }),
  );

  const counts: JournalWordCount[] = parseOrBadGateway(schema, raw).map((row) => ({
    id: row.id,
    updatedAt: row.updated_at,
    words: countJournalWords(row.body),
  }));

  return {
    viewerId: userId,
    spaceId,
    counts,
  };
}
