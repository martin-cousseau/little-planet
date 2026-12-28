import { z } from 'zod';

export const HORIZONS = ['7D', '30D', '90D', '1Y', 'ALL'] as const;

export type Horizon = (typeof HORIZONS)[number];

export const ANALYTICS_SECTIONS = [
  'overview',
  'journal',
  'gym',
  'focus',
  'digest',
] as const;

export type AnalyticsSection = (typeof ANALYTICS_SECTIONS)[number];

export type DayKey = string;
export type BucketUnit = 'day' | 'week' | 'month';

export interface AnalyticsScope {
  userId: string;
  spaceId: string;
}

export interface AnalyticsClock {
  today: DayKey;
  timeZone: string;
  nowMs: number;
}

export interface CalendarWindow {
  start: DayKey;
  endExclusive: DayKey;
}

export interface TimeBucket extends CalendarWindow {
  key: DayKey;
  unit: BucketUnit;
  days: number;
  partial: boolean;
}

export type DataSource<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'not-tracked' }
  | { status: 'error'; retryable: boolean; code?: string; message?: string }
  | { status: 'revoked' };

// --- Personal DTOs ----------------------------------------------------------

export interface CheckinMetric {
  id: string;
  day: DayKey;
  mood: string;
  energy: number;
  sleepHours: number | null;
}

export interface JournalMetric {
  id: string;
  day: DayKey;
  isShared: boolean;
  tags: readonly string[];
  updatedAt: string;
}

export interface JournalWordCount {
  id: string;
  updatedAt: string;
  words: number;
}

export interface WorkoutMetric {
  id: string;
  programId: string | null;
  sessionId: string | null;
  sessionName: string;
  finishedAt: string;
  durationSeconds: number;
  totalVolumeKg: number;
}

export interface SetMetric {
  id: string;
  workoutId: string;
  exerciseName: string;
  setIndex: number;
  weightKg: number;
  reps: number;
  completed: boolean;
}

export type GoalMetricStatus = 'active' | 'paused' | 'done';

export interface TaskMetric {
  id: string;
  userId: string;
  spaceId: string;
  goalId: string | null;
  scheduledDate: DayKey | null;
  isCompleted: boolean;
  completedAt: string | null;
  completedBy: string | null;
  sharedWithPartner: boolean;
  createdAt: string;
}

export interface GoalMetric {
  id: string;
  userId: string;
  spaceId: string;
  status: GoalMetricStatus;
  progressPct: number;
  sharedWithPartner: boolean;
  completedAt: string | null;
  createdAt: string;
}

// --- Shared digest DTOs -----------------------------------------------------

export interface SharedSessionMetric {
  id: string;
  day: DayKey;
}

export interface SharedCreditMetric {
  id: string;
  createdAt: string;
  delta: number;
  kind: 'gym_workout' | 'other';
}

export interface SharedGiftMetric {
  id: string;
  giftKey: string;
  unlockedAt: string;
}

export interface SharedTaskMetric {
  id: string;
  goalId: string | null;
  scheduledDate: DayKey | null;
  isCompleted: boolean;
  completedAt: string | null;
  sharedWithPartner: boolean;
  createdAt: string;
}

export interface SharedGoalMetric {
  id: string;
  status: GoalMetricStatus;
  progressPct: number;
  sharedWithPartner: boolean;
  completedAt: string | null;
  createdAt: string;
}

export interface RoomDigestInput {
  sessions: readonly SharedSessionMetric[];
  credits: readonly SharedCreditMetric[];
  gifts: readonly SharedGiftMetric[];
  tasks?: readonly SharedTaskMetric[];
  goals?: readonly SharedGoalMetric[];
}

// --- Future-source contracts ------------------------------------------------

export interface BodyweightMetric {
  day: DayKey;
  weightKg: number;
}

export interface FocusSlice {
  day: DayKey;
  goalId: string | null;
  goalLabel: string;
  seconds: number;
}

export interface Top3Metric {
  day: DayKey;
  planned: number;
  completed: number;
}

// --- Authenticated Analytics API contracts ----------------------------------

export const ANALYTICS_FEEDS = [
  'checkins',
  'journal',
  'workouts',
  'sets',
  'tasks',
  'goals',
  'roomSessions',
  'roomCredits',
  'roomGifts',
  'roomTasks',
  'roomGoals',
] as const;

export type AnalyticsFeed = (typeof ANALYTICS_FEEDS)[number];

export const MAX_JOURNAL_WORD_BATCH = 50;

const uuidSchema = z.uuid();

export const analyticsRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('page'),
    feed: z.enum(ANALYTICS_FEEDS),
    spaceId: uuidSchema,
    afterId: uuidSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('journalWords'),
    spaceId: uuidSchema,
    entryIds: z
      .array(uuidSchema)
      .min(1)
      .max(MAX_JOURNAL_WORD_BATCH)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: 'Duplicate entry IDs are not allowed.',
      }),
  }),
]);

export type AnalyticsRequest = z.infer<typeof analyticsRequestSchema>;

export interface AnalyticsPage<T> {
  viewerId: string;
  spaceId: string;
  rows: T[];
  nextAfterId: string | null;
}

export interface JournalWordsResponse {
  viewerId: string;
  spaceId: string;
  counts: JournalWordCount[];
}

export interface AnalyticsFeedRows {
  checkins: CheckinMetric;
  journal: JournalMetric;
  workouts: WorkoutMetric;
  sets: SetMetric;
  tasks: TaskMetric;
  goals: GoalMetric;
  roomSessions: SharedSessionMetric;
  roomCredits: SharedCreditMetric;
  roomGifts: SharedGiftMetric;
  roomTasks: SharedTaskMetric;
  roomGoals: SharedGoalMetric;
}
