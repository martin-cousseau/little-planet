import type {
  AnalyticsClock,
  AnalyticsScope,
  CheckinMetric,
  DayKey,
  GoalMetric,
  JournalMetric,
  JournalWordCount,
  SetMetric,
  SharedCreditMetric,
  SharedGiftMetric,
  SharedGoalMetric,
  SharedSessionMetric,
  SharedTaskMetric,
  TaskMetric,
  WorkoutMetric,
} from '../contracts';

/** Creates a neutral generated scope using random UUIDs — never hardcoded personal IDs. */
export function makeScope(): AnalyticsScope {
  return {
    userId: crypto.randomUUID(),
    spaceId: crypto.randomUUID(),
  };
}

export function makeClock(
  today: DayKey = '2026-12-28',
  timeZone = 'UTC',
  nowIso = `${today}T18:00:00Z`,
): AnalyticsClock {
  return {
    today,
    timeZone,
    nowMs: Date.parse(nowIso),
  };
}

export function makeCheckin(overrides: Partial<CheckinMetric> & { day: DayKey }): CheckinMetric {
  return {
    id: crypto.randomUUID(),
    mood: 'good',
    energy: 4,
    sleepHours: 7.5,
    ...overrides,
  };
}

export function makeJournal(overrides: Partial<JournalMetric> & { day: DayKey }): JournalMetric {
  return {
    id: crypto.randomUUID(),
    isShared: false,
    tags: [],
    updatedAt: `${overrides.day}T20:00:00Z`,
    ...overrides,
  };
}

export function makeWordCount(entry: JournalMetric, words: number): JournalWordCount {
  return {
    id: entry.id,
    updatedAt: entry.updatedAt,
    words,
  };
}

export function makeWorkout(
  overrides: Partial<WorkoutMetric> & { finishedAt: string },
): WorkoutMetric {
  return {
    id: crypto.randomUUID(),
    programId: null,
    sessionId: null,
    sessionName: 'Upper 1',
    durationSeconds: 3000,
    totalVolumeKg: 4200,
    ...overrides,
  };
}

export function makeSet(
  overrides: Partial<SetMetric> & { workoutId: string; exerciseName: string },
): SetMetric {
  return {
    id: crypto.randomUUID(),
    setIndex: 0,
    weightKg: 80,
    reps: 8,
    completed: true,
    ...overrides,
  };
}

export function makeSharedSession(day: DayKey, id = crypto.randomUUID()): SharedSessionMetric {
  return { id, day };
}

export function makeSharedCredit(
  overrides: Partial<SharedCreditMetric> & { createdAt: string },
): SharedCreditMetric {
  return {
    id: crypto.randomUUID(),
    delta: 50,
    kind: 'other',
    ...overrides,
  };
}

export function makeSharedGift(
  overrides: Partial<SharedGiftMetric> & { unlockedAt: string },
): SharedGiftMetric {
  return {
    id: crypto.randomUUID(),
    giftKey: 'golden_dumbbell_trophy',
    ...overrides,
  };
}

export function makeTaskMetric(overrides: Partial<TaskMetric> = {}): TaskMetric {
  return {
    id: crypto.randomUUID(),
    userId: overrides.userId ?? crypto.randomUUID(),
    spaceId: overrides.spaceId ?? crypto.randomUUID(),
    goalId: null,
    scheduledDate: '2026-12-28',
    isCompleted: true,
    completedAt: '2026-12-28T12:00:00Z',
    completedBy: overrides.userId ?? null,
    sharedWithPartner: false,
    createdAt: '2026-12-28T08:00:00Z',
    ...overrides,
  };
}

export function makeGoalMetric(overrides: Partial<GoalMetric> = {}): GoalMetric {
  return {
    id: crypto.randomUUID(),
    userId: overrides.userId ?? crypto.randomUUID(),
    spaceId: overrides.spaceId ?? crypto.randomUUID(),
    status: 'active',
    progressPct: 50,
    sharedWithPartner: true,
    completedAt: null,
    createdAt: '2026-12-01T08:00:00Z',
    ...overrides,
  };
}

export function makeSharedTaskMetric(
  overrides: Partial<SharedTaskMetric> = {},
): SharedTaskMetric {
  return {
    id: crypto.randomUUID(),
    goalId: null,
    scheduledDate: '2026-12-28',
    isCompleted: true,
    completedAt: '2026-12-28T12:00:00Z',
    sharedWithPartner: true,
    createdAt: '2026-12-28T08:00:00Z',
    ...overrides,
  };
}

export function makeSharedGoalMetric(
  overrides: Partial<SharedGoalMetric> = {},
): SharedGoalMetric {
  return {
    id: crypto.randomUUID(),
    status: 'done',
    progressPct: 100,
    sharedWithPartner: true,
    completedAt: '2026-12-27T15:00:00Z',
    createdAt: '2026-12-01T08:00:00Z',
    ...overrides,
  };
}
