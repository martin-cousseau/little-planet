/**
 * What the character inspector may show about a player, and nothing more.
 *
 * The three privacy tiers of the schema are enforced here a second time, so
 * that a too-generous query can never leak into the card:
 *   Tier 1, shared space data: gym sessions of either player.
 *   Tier 2, opt-in sharing: check-ins and goals the partner marked as shared,
 *     explicitly shared journal entries (scoped to the space, read only inside
 *     the Journal dashboard), and the two period dates of
 *     `get_partner_cycle_phase_summary`.
 *   Tier 3, owner only: private journal entries and raw cycle logs. Cycle logs
 *     are read for the player's own card only. Journal entries (shared or
 *     private) are never read by the character inspector at all.
 */

import { resolveNb3Presentation } from '@/engine/paperDoll';
import { deviceTimeZone, localDateInTimeZone } from '@/lib/localDate';
import type { OutfitConfig } from '@/lib/realtime/interpolation';
import type { EphemeralMoodSource } from '@/lib/supabase/client';
import { checkinsApi, cycleApi, goalsApi, gymApi, type FeatureScope } from '@/lib/supabase/features';
import { addDays, summarizeCycle, type CyclePhase } from '../life/cycleMath';
import {
  CHECKIN_MOODS, type CycleLog, type DailyCheckin, type GymSession, type ProjectGoal,
} from '../life/types';

export type InspectorTarget = 'self' | 'partner';

/** All the partner may ever learn of a cycle: the dates of the latest period. */
export type PartnerCycleDates = Pick<CycleLog, 'start_date' | 'end_date'>;

/** Just what decides the NB3 sprite, so a store outfit or a profile row both fit. */
export type InspectorOutfit = Parameters<typeof resolveNb3Presentation>[0] & {
  hairStyle?: string;
};

export type InspectorStatus = 'loading' | 'ready' | 'error';

/** Gym sessions within this many days, today included, count as recent. */
export const RECENT_GYM_DAYS = 7;
/** Active goals listed by name. The rest are only counted. */
export const TOP_GOALS = 3;

export interface InspectorIdentity {
  target: InspectorTarget;
  displayName: string;
  roleLabel: 'You' | 'Partner';
  /** Null when presence is unknown, as in the local preview. */
  online: boolean | null;
  /** Persisted or observed last-connected Unix ms timestamp (partner card only). */
  lastSeenAt?: number | null;
  /** Resolved NB3 sprite presentation derived from the subject's outfit (no private data). */
  presentation: 'male' | 'female';
  /** Live store outfit when available, used to tint the NB3 avatar preview. */
  outfit?: OutfitConfig;
}

export interface InspectorCheckin {
  date: string;
  mood: string;
  moodLabel: string;
  /** 1 to 5. */
  energy: number;
  sleepHours: number | null;
  note: string | null;
}

export interface InspectorGoal {
  id: string;
  title: string;
  category: string;
  progressPct: number;
  targetDate: string | null;
}

export interface InspectorGoalsSummary {
  /** Every goal the viewer may see, whatever its status. */
  total: number;
  active: number;
  completed: number;
  /** Rounded mean progress of the active goals, null without any. */
  averageActiveProgress: number | null;
  /** The furthest along first, at most `TOP_GOALS`. */
  topActive: InspectorGoal[];
}

export interface InspectorGymSession {
  date: string;
  title: string;
  durationMin: number | null;
  exerciseCount: number;
  notes: string | null;
}

export interface InspectorGymSummary {
  recentCount: number;
  recentWindowDays: number;
  totalCount: number;
  lastSession: InspectorGymSession | null;
}

export interface InspectorCycle {
  /** Own logs, or the partner's opt-in summary. */
  source: 'own-logs' | 'partner-summary';
  cycleDay: number;
  phase: CyclePhase;
  averageCycleDays: number;
}

export interface InspectorMoodBoost {
  moodBoost: number;
  kissesReceivedToday: number;
  badge: 'Happy +1' | 'Loved' | null;
}

export interface InspectorEphemeralMood {
  emoji: string | null;
  source: EphemeralMoodSource;
  kissStreak: number;
  streakExpiresAtMs: number | null;
  petCount: number;
}

export interface CharacterInspectorViewModel {
  status: InspectorStatus;
  identity: InspectorIdentity;
  /** Daily Sims-style floating ephemeral mood, when available. */
  ephemeralMood?: InspectorEphemeralMood | null;
  /** Null when there is none, or none the viewer may see. */
  checkin: InspectorCheckin | null;
  /** Live daily mood boost from kisses, when present. */
  moodBoost?: InspectorMoodBoost | null;
  goals: InspectorGoalsSummary;
  gym: InspectorGymSummary;
  /** Absent for a male presentation, and for a partner who does not share. */
  cycle: InspectorCycle | null;
  errorMessage: string | null;
}

/** Rows as they come from the space. Anything that is not the subject's is dropped. */
export interface InspectorRawData {
  checkins: readonly DailyCheckin[];
  goals: readonly ProjectGoal[];
  gymSessions: readonly GymSession[];
  /** Read for `self` only. Ignored for the partner, whatever is passed. */
  ownCycleLogs?: readonly CycleLog[];
  /** Read for `partner` only: the answer of the opt-in RPC. */
  partnerCycle?: PartnerCycleDates | null;
}

export interface InspectorSubject {
  target: InspectorTarget;
  displayName: string;
  online?: boolean | null;
  lastSeenAt?: number | null;
  /** The subject's avatar. It decides whether `self` has a cycle section. */
  outfit: InspectorOutfit;
  /** The signed-in player. Null in the local preview. */
  viewerUserId: string | null;
  /** The partner's user id, when known. Narrows the partner's rows further. */
  partnerUserId?: string | null;
}

export interface BuildInspectorInput extends InspectorSubject {
  data: InspectorRawData;
  /** `YYYY-MM-DD`, the viewer's calendar day. */
  today: string;
}

// --- Privacy filters --------------------------------------------------------

type Owned = { user_id: string };

/** Whether a row was written by the player the card is about. */
export function isSubjectRow(
  row: Owned,
  { target, viewerUserId, partnerUserId = null }: Pick<InspectorSubject, 'target' | 'viewerUserId' | 'partnerUserId'>,
): boolean {
  if (target === 'self') {
    if (viewerUserId !== null) return row.user_id === viewerUserId;
    return partnerUserId === null || row.user_id !== partnerUserId;
  }
  if (viewerUserId !== null && row.user_id === viewerUserId) return false;
  return partnerUserId === null || row.user_id === partnerUserId;
}

/** The partner sees only what was marked as shared. The owner sees all of it. */
export function isVisibleToViewer<Row extends Owned & { shared_with_partner: boolean }>(
  row: Row,
  subject: Pick<InspectorSubject, 'target' | 'viewerUserId' | 'partnerUserId'>,
): boolean {
  if (!isSubjectRow(row, subject)) return false;
  return subject.target === 'self' || row.shared_with_partner === true;
}

/** Whether the player's own card may show a cycle at all. */
export function isCycleEligible(outfit: InspectorOutfit): boolean {
  return resolveNb3Presentation(outfit) !== 'male';
}

// --- Sections ---------------------------------------------------------------

function newestFirst<Row extends { created_at: string }>(date: (row: Row) => string) {
  return (a: Row, b: Row) => date(b).localeCompare(date(a)) || b.created_at.localeCompare(a.created_at);
}

function moodLabel(mood: string): string {
  return CHECKIN_MOODS.find((item) => item.id === mood)?.label
    ?? (mood ? mood[0]!.toUpperCase() + mood.slice(1) : 'Unknown');
}

export function summarizeLatestCheckin(checkins: readonly DailyCheckin[]): InspectorCheckin | null {
  const latest = [...checkins].sort(newestFirst((row) => row.checkin_date))[0];
  if (!latest) return null;
  return {
    date: latest.checkin_date,
    mood: latest.mood,
    moodLabel: moodLabel(latest.mood),
    energy: latest.energy,
    sleepHours: latest.sleep_hours,
    note: latest.note?.trim() || null,
  };
}

function clampProgress(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 0;
}

export function summarizeGoals(goals: readonly ProjectGoal[]): InspectorGoalsSummary {
  const active = goals.filter((goal) => goal.status === 'active');
  const progress = active.map((goal) => clampProgress(goal.progress_pct));
  return {
    total: goals.length,
    active: active.length,
    completed: goals.filter((goal) => goal.status === 'done').length,
    averageActiveProgress: progress.length
      ? Math.round(progress.reduce((sum, value) => sum + value, 0) / progress.length)
      : null,
    topActive: [...active]
      .sort((a, b) =>
        clampProgress(b.progress_pct) - clampProgress(a.progress_pct)
        || (a.target_date ?? '9999-12-31').localeCompare(b.target_date ?? '9999-12-31')
        || a.title.localeCompare(b.title))
      .slice(0, TOP_GOALS)
      .map(({ id, title, category, progress_pct, target_date }) => ({
        id, title, category, progressPct: clampProgress(progress_pct), targetDate: target_date,
      })),
  };
}

export function summarizeGym(sessions: readonly GymSession[], today: string): InspectorGymSummary {
  const since = addDays(today, 1 - RECENT_GYM_DAYS);
  const past = sessions.filter((session) => session.session_date <= today);
  const last = [...past].sort(newestFirst((row) => row.session_date))[0];
  return {
    recentCount: past.filter((session) => session.session_date >= since).length,
    recentWindowDays: RECENT_GYM_DAYS,
    totalCount: past.length,
    lastSession: last
      ? {
        date: last.session_date,
        title: last.title,
        durationMin: last.duration_min,
        exerciseCount: last.exercises.length,
        notes: last.notes?.trim() || null,
      }
      : null,
  };
}

function cycleFrom(
  logs: readonly PartnerCycleDates[], today: string, source: InspectorCycle['source'],
): InspectorCycle | null {
  const summary = summarizeCycle(logs, today);
  if (!summary) return null;
  return { source, cycleDay: summary.cycleDay, phase: summary.phase, averageCycleDays: summary.averageCycleDays };
}

function isFullStoreOutfit(outfit: InspectorOutfit): outfit is OutfitConfig {
  const candidate = outfit as Record<string, unknown>;
  return (
    typeof candidate.skinTone === 'string' &&
    typeof candidate.hairStyle === 'string' &&
    typeof candidate.hairColor === 'string' &&
    typeof candidate.top === 'string' &&
    typeof candidate.bottom === 'string' &&
    typeof candidate.accessory === 'string'
  );
}

function identityOf({
  target,
  displayName,
  online = null,
  lastSeenAt,
  outfit,
}: InspectorSubject): InspectorIdentity {
  return {
    target,
    displayName,
    roleLabel: target === 'self' ? 'You' : 'Partner',
    online,
    ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
    presentation: resolveNb3Presentation(outfit),
    ...(isFullStoreOutfit(outfit) ? { outfit: { ...outfit } } : {}),
  };
}

const EMPTY_GOALS: InspectorGoalsSummary = {
  total: 0, active: 0, completed: 0, averageActiveProgress: null, topActive: [],
};

const EMPTY_GYM: InspectorGymSummary = {
  recentCount: 0, recentWindowDays: RECENT_GYM_DAYS, totalCount: 0, lastSession: null,
};

function emptyViewModel(
  subject: InspectorSubject, status: InspectorStatus, errorMessage: string | null = null,
): CharacterInspectorViewModel {
  return {
    status,
    identity: identityOf(subject),
    checkin: null,
    goals: { ...EMPTY_GOALS, topActive: [] },
    gym: { ...EMPTY_GYM },
    cycle: null,
    errorMessage,
  };
}

/** What the card shows while the rows are on their way. */
export function createLoadingInspectorViewModel(subject: InspectorSubject): CharacterInspectorViewModel {
  return emptyViewModel(subject, 'loading');
}

// --- Builder ----------------------------------------------------------------

/** Pure. Every row passes the privacy filters of `target` before it is summarized. */
export function buildCharacterInspectorViewModel(input: BuildInspectorInput): CharacterInspectorViewModel {
  const { target, data, today, outfit } = input;
  const checkins = data.checkins.filter((row) => isVisibleToViewer(row, input));
  const goals = data.goals.filter((row) => isVisibleToViewer(row, input));
  // Gym sessions are shared with the space by design. They only need to be the subject's.
  const gymSessions = data.gymSessions.filter((row) => isSubjectRow(row, input));

  let cycle: InspectorCycle | null = null;
  if (target === 'self') {
    if (isCycleEligible(outfit)) {
      const logs = (data.ownCycleLogs ?? []).filter((row) => isSubjectRow(row, input));
      cycle = cycleFrom(logs, today, 'own-logs');
    }
  } else if (data.partnerCycle) {
    // Two dates and nothing else, even if the caller passed a whole log.
    const { start_date, end_date } = data.partnerCycle;
    cycle = cycleFrom([{ start_date, end_date }], today, 'partner-summary');
  }

  return {
    status: 'ready',
    identity: identityOf(input),
    checkin: summarizeLatestCheckin(checkins),
    goals: summarizeGoals(goals),
    gym: summarizeGym(gymSessions, today),
    cycle,
    errorMessage: null,
  };
}

// --- Loader -----------------------------------------------------------------

/**
 * Where the rows come from. There is deliberately no way to ask for journal
 * entries, and raw cycle logs are only ever the viewer's own.
 */
export interface InspectorDataSource {
  checkins(scope: FeatureScope): Promise<readonly DailyCheckin[]>;
  goals(scope: FeatureScope): Promise<readonly ProjectGoal[]>;
  gymSessions(scope: FeatureScope): Promise<readonly GymSession[]>;
  ownCycleLogs(scope: FeatureScope): Promise<readonly CycleLog[]>;
  partnerCycleSummary(scope: FeatureScope): Promise<PartnerCycleDates | null>;
}

/** The typed Supabase helpers. RLS has the first word, the builder the last. */
export const supabaseInspectorSource: InspectorDataSource = {
  checkins: (scope) => checkinsApi.list(scope),
  goals: (scope) => goalsApi.list(scope),
  gymSessions: (scope) => gymApi.list(scope),
  ownCycleLogs: (scope) => cycleApi.list(scope),
  partnerCycleSummary: (scope) => cycleApi.partnerSummary(scope),
};

export interface LoadInspectorOptions extends Omit<InspectorSubject, 'viewerUserId'> {
  scope: FeatureScope;
  source?: InspectorDataSource;
  today?: string;
}

/** Never rejects: a failed request becomes an error state that the card can show. */
export async function loadCharacterInspectorData({
  scope, source = supabaseInspectorSource, today = localDateInTimeZone(deviceTimeZone()), ...subjectFields
}: LoadInspectorOptions): Promise<CharacterInspectorViewModel> {
  const subject: InspectorSubject = { ...subjectFields, viewerUserId: scope.userId };
  const self = subject.target === 'self';
  try {
    const [checkins, goals, gymSessions, ownCycleLogs, partnerCycle] = await Promise.all([
      source.checkins(scope),
      source.goals(scope),
      source.gymSessions(scope),
      // Only fetched when the section can be shown. A male avatar's card asks for none.
      self && isCycleEligible(subject.outfit) ? source.ownCycleLogs(scope) : Promise.resolve([]),
      self ? Promise.resolve(null) : source.partnerCycleSummary(scope),
    ]);
    return buildCharacterInspectorViewModel({
      ...subject,
      today,
      data: { checkins, goals, gymSessions, ownCycleLogs, partnerCycle },
    });
  } catch {
    return emptyViewModel(subject, 'error', 'This profile couldn’t be loaded. Try again in a moment.');
  }
}
