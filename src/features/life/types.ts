import type {
  ChecklistItem, CycleLog, DailyCheckin, FlowLevel, GoalStatus, GymExercise, GymSession,
  JournalDayStatus, JournalEntry, JournalOverviewRow, ProjectGoal, Trip, TripStatus,
} from '@/lib/supabase/client';
import type { JournalHistoryOptions, JournalOverview } from '@/lib/supabase/features';

export type {
  ChecklistItem, CycleLog, DailyCheckin, FlowLevel, GoalStatus, GymExercise, GymSession,
  JournalDayStatus, JournalEntry, JournalHistoryOptions, JournalOverview, JournalOverviewRow,
  ProjectGoal, Trip, TripStatus,
};

export type CheckinMood = 'radiant' | 'good' | 'calm' | 'tired' | 'low' | 'stressed';

export const CHECKIN_MOODS: { id: CheckinMood; label: string }[] = [
  { id: 'radiant', label: 'Radiant' },
  { id: 'good', label: 'Good' },
  { id: 'calm', label: 'Calm' },
  { id: 'tired', label: 'Tired' },
  { id: 'low', label: 'Low' },
  { id: 'stressed', label: 'Stressed' },
];

export const GOAL_STATUSES: { id: GoalStatus; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'paused', label: 'Paused' },
  { id: 'done', label: 'Done' },
];

export const TRIP_STATUSES: { id: TripStatus; label: string }[] = [
  { id: 'idea', label: 'Idea' },
  { id: 'planned', label: 'Planned' },
  { id: 'booked', label: 'Booked' },
  { id: 'done', label: 'Done' },
];

export const FLOW_LEVELS: { id: FlowLevel; label: string }[] = [
  { id: 'spotting', label: 'Spotting' },
  { id: 'light', label: 'Light' },
  { id: 'medium', label: 'Medium' },
  { id: 'heavy', label: 'Heavy' },
];

export const SYMPTOMS = [
  'Cramps', 'Headache', 'Fatigue', 'Bloating', 'Tender breasts', 'Backache', 'Mood swings', 'Cravings',
] as const;

type Stored = 'id' | 'user_id' | 'space_id' | 'created_at' | 'updated_at';

export type CheckinInput = Omit<DailyCheckin, Stored>;
export type GymInput = Omit<GymSession, Stored>;
export type GoalInput = Omit<ProjectGoal, Stored>;
export type TripInput = Omit<Trip, Stored | 'created_by'>;
export type JournalInput = Omit<JournalEntry, Stored>;

export type JournalMode = 'self' | 'partner';

export type JournalCalendarStatus = 'not_entered' | 'private' | 'shared';

export interface JournalTarget {
  mode: JournalMode;
  userId: string;
  nickname: string;
}

/** Sharing is one switch for the whole tracker, not a field of one log. */
export type CycleInput = Omit<CycleLog, Stored | 'share_phase_summary'>;

/** The limits of the columns. The forms stop at the same length. */
export const LIMITS = {
  title: 120,
  category: 40,
  notes: 2000,
  tripNotes: 4000,
  journalTitle: 160,
  journalBody: 20000,
} as const;
