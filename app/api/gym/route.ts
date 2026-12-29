import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  BASE_COINS,
  calculateWorkoutVolume,
  COINS_PER_PR,
  COINS_PER_SET,
  findGift,
  GIFT_MILESTONES,
} from '@/features/gym/rewards';
import type {
  GymBootstrap,
  GymWriteAction,
  Program,
  ProgramSession,
  SessionExercise,
  WorkoutLog,
} from '@/features/gym/types';
import {
  ApiError,
  configured,
  isJsonRequest,
  isSameOrigin,
  requireUser,
  supabase,
  withAuth,
} from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/** Workouts sent with their sets. Older ones still count towards milestones. */
const RECENT_WORKOUTS = 120;
/** PostgREST's default row limit on Supabase. */
const PAGE = 1000;

// --- Requests ---------------------------------------------------------------
// The limits mirror the checks in 004_gym_tracker_rewards.sql.

const id = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const longText = (max: number) => z.string().max(max);
const sortOrder = z.number().int().min(0).max(100_000);
const timestamp = z.iso.datetime({ offset: true });

const program = z.strictObject({
  id,
  name: text(80),
  description: longText(400),
  isActive: z.boolean(),
});
const session = z.strictObject({ id, programId: id, name: text(80), sortOrder });
const exercise = z.strictObject({
  id,
  sessionId: id,
  name: text(100),
  targetSets: z.number().int().min(1).max(30),
  targetReps: text(32),
  restSeconds: z.number().int().min(0).max(900),
  sortOrder,
  notes: longText(400),
});
const workout = z.strictObject({
  id,
  programId: id.nullable(),
  sessionId: id.nullable(),
  sessionName: text(80),
  startedAt: timestamp,
  finishedAt: timestamp,
  durationSeconds: z.number().int().min(0).max(2_000_000_000),
  totalVolumeKg: z.number().min(0),
  coinsAwarded: z.number().int().min(0).max(100_000),
  giftUnlocked: z.enum(GIFT_MILESTONES.map((gift) => gift.key)).nullable(),
  notes: longText(1000),
  sets: z
    .array(
      z.strictObject({
        id,
        exerciseName: text(100),
        setIndex: z.number().int().min(0).max(1000),
        weightKg: z.number().min(0).max(2000),
        reps: z.number().int().min(0).max(999),
        completed: z.boolean(),
      }),
    )
    .max(1000),
});

const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('bootstrap'), spaceId: id.optional() }),
  z.strictObject({
    action: z.literal('saveProgram'),
    program,
    sessions: z.array(session).max(30).optional(),
    exercises: z.array(exercise).max(300).optional(),
  }),
  z.strictObject({ action: z.literal('deleteProgram'), programId: id }),
  z.strictObject({ action: z.literal('saveSession'), session }),
  z.strictObject({ action: z.literal('deleteSession'), sessionId: id }),
  z.strictObject({ action: z.literal('saveExercise'), exercise }),
  z.strictObject({ action: z.literal('deleteExercise'), exerciseId: id }),
  z.strictObject({
    action: z.literal('reorderExercises'),
    sessionId: id,
    exerciseIds: z.array(id).max(100),
  }),
  z.strictObject({
    action: z.literal('completeWorkout'),
    workout,
    personalRecords: z.array(text(100)).max(100),
    spaceId: id.optional(),
  }),
  z.strictObject({
    action: z.literal('updateWorkoutNotes'),
    workoutId: id,
    notes: longText(1000),
  }),
  z.strictObject({ action: z.literal('deleteWorkout'), workoutId: id }),
]);

// --- Rows -------------------------------------------------------------------

const spaceRows = z.array(z.object({ space_id: z.uuid().nullable() }));

const programRows = z.array(
  z
    .object({ id: z.string(), name: z.string(), description: z.string(), is_active: z.boolean() })
    .transform(
      (row): Program => ({
        id: row.id,
        name: row.name,
        description: row.description,
        isActive: row.is_active,
      }),
    ),
);

const sessionRows = z.array(
  z
    .object({ id: z.string(), program_id: z.string(), name: z.string(), sort_order: z.number() })
    .transform(
      (row): ProgramSession => ({
        id: row.id,
        programId: row.program_id,
        name: row.name,
        sortOrder: row.sort_order,
      }),
    ),
);

const exerciseRows = z.array(
  z
    .object({
      id: z.string(),
      session_id: z.string(),
      name: z.string(),
      target_sets: z.number(),
      target_reps: z.string(),
      rest_seconds: z.number(),
      sort_order: z.number(),
      notes: z.string(),
    })
    .transform(
      (row): SessionExercise => ({
        id: row.id,
        sessionId: row.session_id,
        name: row.name,
        targetSets: row.target_sets,
        targetReps: row.target_reps,
        restSeconds: row.rest_seconds,
        sortOrder: row.sort_order,
        notes: row.notes,
      }),
    ),
);

const workoutRows = z.array(
  z
    .object({
      id: z.string(),
      program_id: z.string().nullable(),
      session_id: z.string().nullable(),
      session_name: z.string(),
      started_at: z.string(),
      finished_at: z.string(),
      duration_seconds: z.number(),
      total_volume_kg: z.coerce.number(),
      coins_awarded: z.number(),
      gift_unlocked: z.string().nullable(),
      notes: z.string(),
      gym_set_logs: z.array(
        z.object({
          id: z.string(),
          exercise_name: z.string(),
          set_index: z.number(),
          weight_kg: z.coerce.number(),
          reps: z.number(),
          completed: z.boolean(),
        }),
      ),
    })
    .transform(
      (row): WorkoutLog => ({
        id: row.id,
        programId: row.program_id,
        sessionId: row.session_id,
        sessionName: row.session_name,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
        durationSeconds: row.duration_seconds,
        totalVolumeKg: row.total_volume_kg,
        coinsAwarded: row.coins_awarded,
        giftUnlocked: row.gift_unlocked,
        notes: row.notes,
        sets: row.gym_set_logs.map((set) => ({
          id: set.id,
          exerciseName: set.exercise_name,
          setIndex: set.set_index,
          weightKg: set.weight_kg,
          reps: set.reps,
          completed: set.completed,
        })),
      }),
    ),
);

const tallyRows = z.array(
  z.object({
    coins_awarded: z.number(),
    gift_unlocked: z.string().nullable(),
    finished_at: z.string(),
  }),
);
const giftRows = z.array(
  z.object({
    user_id: z.string(),
    gift_key: z.string(),
    gift_label: z.string(),
    unlocked_at: z.string(),
  }),
);

// --- Supabase ---------------------------------------------------------------

/** Every ID in a path has passed z.uuid(), so it needs no escaping. */
const rest = (path: string) => `/rest/v1/${path}`;

async function selectAll(token: string, path: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (;;) {
    const page = await supabase(rest(`${path}&limit=${PAGE}&offset=${rows.length}`), { token });
    if (!Array.isArray(page)) throw new ApiError(502);
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/** Inserts rows, or updates the ones that an earlier attempt already stored. */
async function upsert(token: string, table: string, rows: object[]): Promise<void> {
  if (rows.length === 0) return;
  await supabase(rest(`${table}?on_conflict=id`), {
    token,
    body: rows,
    prefer: 'resolution=merge-duplicates,return=minimal',
  });
}

/** Inserts a row unless it exists. Rewards must never pay out twice. */
async function insertOnce(
  token: string,
  table: string,
  conflict: string,
  row: object,
): Promise<void> {
  await supabase(rest(`${table}?on_conflict=${conflict}`), {
    token,
    body: row,
    prefer: 'resolution=ignore-duplicates,return=minimal',
  });
}

/**
 * The space that earns the rewards. A player who joined their partner may still
 * be a member of an older space, so the active one from wardrobe_state wins.
 */
async function findSpace(
  token: string,
  userId: string,
  requested?: string,
): Promise<string | null> {
  const [memberships, active] = await Promise.all([
    supabase(
      rest(`space_members?user_id=eq.${userId}&select=space_id&order=joined_at.asc,space_id.asc`),
      { token },
    ),
    supabase(rest(`wardrobe_state?user_id=eq.${userId}&select=space_id`), { token }),
  ]);
  const mine = spaceRows.parse(memberships).map((row) => row.space_id);
  const preferred = [requested, spaceRows.parse(active)[0]?.space_id];
  return preferred.find((space) => space && mine.includes(space)) ?? mine[0] ?? null;
}

async function isMemberOfSpace(
  token: string,
  userId: string,
  spaceId: string,
): Promise<boolean> {
  const memberships = await supabase(
    rest(`space_members?user_id=eq.${userId}&space_id=eq.${spaceId}&select=space_id&limit=1`),
    { token },
  );
  return spaceRows.parse(memberships).some((row) => row.space_id === spaceId);
}

async function readSpaceCoinBalance(token: string, spaceId: string): Promise<number> {
  const raw = await supabase('/rest/v1/rpc/get_space_coin_balance', {
    token,
    body: { p_space_id: spaceId },
  });
  let value: unknown = raw;
  if (Array.isArray(raw)) {
    if (raw.length !== 1) throw new ApiError(502);
    const row = raw[0];
    value =
      typeof row === 'object' && row !== null && 'balance' in row
        ? (row as Record<string, unknown>).balance
        : row;
  } else if (typeof raw === 'object' && raw !== null && 'balance' in raw) {
    value = (raw as Record<string, unknown>).balance;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value)) {
    throw new ApiError(502);
  }
  return value;
}

async function bootstrap(
  token: string,
  userId: string,
  requested?: string,
): Promise<GymBootstrap> {
  const spaceId = await findSpace(token, userId, requested);
  const mine = `user_id=eq.${userId}`;
  const shared = (path: string) => (spaceId ? selectAll(token, path) : []);
  const [programs, sessions, exercises, workouts, tally, spaceBalance, gifts] = await Promise.all([
    selectAll(token, `gym_programs?${mine}&order=created_at.asc,id.asc`),
    selectAll(token, `gym_program_sessions?${mine}&order=sort_order.asc,id.asc`),
    selectAll(token, `gym_session_exercises?${mine}&order=sort_order.asc,id.asc`),
    supabase(
      rest(
        `gym_workout_logs?${mine}&select=*,gym_set_logs(*)` +
          `&gym_set_logs.order=set_index.asc&order=finished_at.desc,id.asc&limit=${RECENT_WORKOUTS}`,
      ),
      { token },
    ),
    selectAll(
      token,
      `gym_workout_logs?${mine}&select=coins_awarded,gift_unlocked,finished_at&order=id.asc`,
    ),
    spaceId ? readSpaceCoinBalance(token, spaceId) : Promise.resolve<number | null>(null),
    shared(`space_gifts?space_id=eq.${spaceId}&order=unlocked_at.asc,id.asc`),
  ]);

  const logged = tallyRows.parse(tally);
  // A player without a space has no ledger, so their own logs stand in for it.
  const coinBalance =
    spaceBalance !== null
      ? spaceBalance
      : logged.reduce((sum, row) => sum + row.coins_awarded, 0);
  return {
    userId,
    spaceId,
    programs: programRows.parse(programs),
    sessions: sessionRows.parse(sessions),
    exercises: exerciseRows.parse(exercises),
    workouts: workoutRows.parse(workouts),
    totalWorkouts: logged.length,
    coinBalance,
    gifts: spaceId
      ? giftRows.parse(gifts).map((row) => ({
          key: row.gift_key,
          label: row.gift_label,
          unlockedAt: row.unlocked_at,
          mine: row.user_id === userId,
        }))
      : logged.flatMap((row) => {
          const gift = findGift(row.gift_unlocked);
          return gift
            ? [{ key: gift.key, label: gift.label, unlockedAt: row.finished_at, mine: true }]
            : [];
        }),
  };
}

type CompleteWorkout = Extract<GymWriteAction, { action: 'completeWorkout' }>;

/**
 * Stores a finished workout and its rewards. Every step can be repeated, so a
 * retry after a dropped connection completes the missing ones.
 */
async function completeWorkout(
  token: string,
  userId: string,
  { workout: log, personalRecords, spaceId: requestedSpaceId }: CompleteWorkout,
): Promise<void> {
  let spaceId: string | null;
  if (requestedSpaceId) {
    const isMember = await isMemberOfSpace(token, userId, requestedSpaceId);
    if (!isMember) throw new ApiError(403, 'Forbidden', 'FORBIDDEN');
    spaceId = requestedSpaceId;
  } else {
    spaceId = await findSpace(token, userId);
  }
  const completed = log.sets.filter((set) => set.completed);
  const records = Math.min(
    personalRecords.length,
    new Set(completed.map((set) => set.exerciseName)).size,
  );
  // The client already showed its amount. The server only caps it.
  const coins = Math.min(
    log.coinsAwarded,
    BASE_COINS + completed.length * COINS_PER_SET + records * COINS_PER_PR,
  );
  const gift = findGift(log.giftUnlocked);

  const row = {
    id: log.id,
    space_id: spaceId,
    user_id: userId,
    program_id: log.programId,
    session_id: log.sessionId,
    session_name: log.sessionName,
    started_at: log.startedAt,
    finished_at: log.finishedAt,
    duration_seconds: log.durationSeconds,
    // The most that numeric(10,2) holds.
    total_volume_kg: Math.min(calculateWorkoutVolume([log]), 99_999_999),
    coins_awarded: coins,
    gift_unlocked: gift?.key ?? null,
    notes: log.notes,
  };
  try {
    await upsert(token, 'gym_workout_logs', [row]);
  } catch (error) {
    // The program was deleted before this workout arrived. Keep the workout.
    if (!isMissingParent(error)) throw error;
    await upsert(token, 'gym_workout_logs', [{ ...row, program_id: null, session_id: null }]);
  }
  await upsert(
    token,
    'gym_set_logs',
    log.sets.map((set) => ({
      id: set.id,
      workout_log_id: log.id,
      user_id: userId,
      exercise_name: set.exerciseName,
      set_index: set.setIndex,
      weight_kg: set.weightKg,
      reps: set.reps,
      completed: set.completed,
    })),
  );
  if (!spaceId) return;
  if (coins > 0) {
    await supabase('/rest/v1/rpc/award_gym_workout', {
      token,
      body: {
        p_space_id: spaceId,
        p_workout_id: log.id,
        p_record_count: records,
      },
    });
  }
  if (gift) {
    await insertOnce(token, 'space_gifts', 'space_id,user_id,gift_key', {
      space_id: spaceId,
      user_id: userId,
      gift_key: gift.key,
      gift_label: gift.label,
      unlocked_at: log.finishedAt,
    });
  }
}

const sessionRow = (userId: string) => (item: ProgramSession) => ({
  id: item.id,
  program_id: item.programId,
  user_id: userId,
  name: item.name,
  sort_order: item.sortOrder,
});

const exerciseRow = (userId: string) => (item: SessionExercise) => ({
  id: item.id,
  session_id: item.sessionId,
  user_id: userId,
  name: item.name,
  target_sets: item.targetSets,
  target_reps: item.targetReps,
  rest_seconds: item.restSeconds,
  sort_order: item.sortOrder,
  notes: item.notes,
});

async function write(token: string, userId: string, input: GymWriteAction): Promise<void> {
  const mine = `user_id=eq.${userId}`;
  const remove = (table: string, rowId: string) =>
    supabase(rest(`${table}?id=eq.${rowId}&${mine}`), { token, method: 'DELETE' });

  switch (input.action) {
    case 'saveProgram':
      await upsert(token, 'gym_programs', [
        {
          id: input.program.id,
          space_id: await findSpace(token, userId),
          user_id: userId,
          name: input.program.name,
          description: input.program.description,
          is_active: input.program.isActive,
        },
      ]);
      await upsert(token, 'gym_program_sessions', (input.sessions ?? []).map(sessionRow(userId)));
      await upsert(token, 'gym_session_exercises', (input.exercises ?? []).map(exerciseRow(userId)));
      return;
    case 'saveSession':
      return upsert(token, 'gym_program_sessions', [sessionRow(userId)(input.session)]);
    case 'saveExercise':
      return upsert(token, 'gym_session_exercises', [exerciseRow(userId)(input.exercise)]);
    case 'reorderExercises':
      await Promise.all(
        input.exerciseIds.map((exerciseId, index) =>
          supabase(
            rest(
              `gym_session_exercises?id=eq.${exerciseId}&session_id=eq.${input.sessionId}&${mine}`,
            ),
            { token, method: 'PATCH', body: { sort_order: index } },
          ),
        ),
      );
      return;
    case 'completeWorkout':
      return completeWorkout(token, userId, input);
    case 'updateWorkoutNotes': {
      const rows = await supabase(rest(`gym_workout_logs?id=eq.${input.workoutId}&${mine}`), {
        token,
        method: 'PATCH',
        body: { notes: input.notes },
        prefer: 'return=representation',
      });
      if (!Array.isArray(rows) || rows.length === 0) throw new ApiError(404, 'Gone', 'GYM_GONE');
      return;
    }
    // Deleting a row that is already gone is a success. Children cascade.
    case 'deleteProgram':
      await remove('gym_programs', input.programId);
      return;
    case 'deleteSession':
      await remove('gym_program_sessions', input.sessionId);
      return;
    case 'deleteExercise':
      await remove('gym_session_exercises', input.exerciseId);
      return;
    case 'deleteWorkout':
      await remove('gym_workout_logs', input.workoutId);
      return;
  }
}

// --- Responses --------------------------------------------------------------

function reply(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

function fail(status: number, message: string, code?: string): NextResponse {
  return reply({ error: { message, code } }, status);
}

/** foreign_key_violation */
function isMissingParent(error: unknown): boolean {
  return error instanceof ApiError && error.code === '23503';
}

/** Database messages can contain row data, so only the code leaves the server. */
function onError(error: unknown): NextResponse {
  if (!(error instanceof ApiError)) return fail(503, 'Supabase could not be reached.');
  if (error.status === 401) return fail(401, 'Sign in required.');
  if (error.code === 'GYM_GONE' || isMissingParent(error)) {
    return fail(404, 'This item no longer exists.', 'GYM_GONE');
  }
  if (error.code === 'P0001' && /^[A-Z_]{1,64}$/.test(error.message)) {
    const status = error.message === 'FORBIDDEN' ? 403 : error.status;
    return fail(status, error.message, error.message);
  }
  // The tables or RPCs do not exist yet. The client keeps its writes until they do.
  if (
    error.code === 'PGRST205' ||
    error.code === 'PGRST202' ||
    error.code === '42P01' ||
    error.code === '42883'
  ) {
    return fail(503, 'Required gym migration has not been applied.', 'GYM_NOT_MIGRATED');
  }
  const code = error.code && /^[A-Za-z0-9_]{1,48}$/.test(error.code) ? error.code : undefined;
  return fail(error.status, `Request failed (${error.status})`, code);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isJsonRequest(request)) return fail(415, 'Expected application/json.');
  if (!isSameOrigin(request)) return fail(403, 'Cross-origin requests are not allowed.');
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'Invalid request.');
  const input = parsed.data;
  if (!configured()) return fail(503, 'Supabase is not configured.', 'SUPABASE_NOT_CONFIGURED');

  return withAuth(
    request,
    async (token) => {
      const user = await requireUser(token);
      if (!token) throw new ApiError(401);
      if (input.action === 'bootstrap') {
        return reply(await bootstrap(token, user.id, input.spaceId));
      }
      await write(token, user.id, input);
      return reply({ ok: true });
    },
    onError,
  );
}
