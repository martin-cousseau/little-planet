/** Everything here is plain JSON, because drafts, cache and queue live in localStorage. */

export type Program = {
  id: string;
  name: string;
  description: string;
  /** Active programs show up in the Train tab. */
  isActive: boolean;
};

export type ProgramSession = {
  id: string;
  programId: string;
  name: string;
  sortOrder: number;
};

export type SessionExercise = {
  id: string;
  sessionId: string;
  name: string;
  targetSets: number;
  /** Free text, such as "8-12" or "AMRAP". */
  targetReps: string;
  restSeconds: number;
  sortOrder: number;
  notes: string;
};

export type SetLog = {
  id: string;
  exerciseName: string;
  /** Counts from 0 within one exercise of one workout. */
  setIndex: number;
  weightKg: number;
  reps: number;
  completed: boolean;
};

export type WorkoutLog = {
  id: string;
  programId: string | null;
  sessionId: string | null;
  sessionName: string;
  /** ISO 8601. */
  startedAt: string;
  /** ISO 8601. */
  finishedAt: string;
  durationSeconds: number;
  totalVolumeKg: number;
  coinsAwarded: number;
  /** Key of the room gift this workout unlocked. */
  giftUnlocked: string | null;
  notes: string;
  sets: SetLog[];
};

export type ActiveSet = {
  id: string;
  weightKg: number;
  reps: number;
  completed: boolean;
};

export type ActiveExerciseState = {
  id: string;
  name: string;
  targetReps: string;
  restSeconds: number;
  notes: string;
  /** Best set of the last session with this exercise, such as "80 kg × 8". */
  lastSummary: string | null;
  sets: ActiveSet[];
};

export type RestTimerState = {
  /** Wall-clock end, so that a locked phone cannot make the timer drift. */
  endTimeMs: number;
  totalSeconds: number;
};

export type ActiveWorkoutState = {
  /** Becomes the ID of the workout log. */
  id: string;
  programId: string | null;
  sessionId: string | null;
  sessionName: string;
  startedAtMs: number;
  exercises: ActiveExerciseState[];
  restTimer: RestTimerState | null;
  notes: string;
};

export type GiftKey =
  | 'golden_dumbbell_trophy'
  | 'lush_monstera_plant'
  | 'artisan_espresso_mug'
  | 'deluxe_pet_treat_box'
  | 'warm_brass_kettlebell_lamp'
  | 'sunlit_conservatory_hammock';

export type GiftMilestone = {
  key: GiftKey;
  label: string;
  description: string;
  /** Completed workouts needed to unlock it. */
  sessions: number;
};

export type UnlockedGift = {
  key: string;
  label: string;
  unlockedAt: string;
  /** False for a gift that the partner unlocked. */
  mine: boolean;
};

export type WorkoutRewards = {
  coinsAwarded: number;
  baseCoins: number;
  setBonusCoins: number;
  prBonusCoins: number;
  newGift: GiftMilestone | null;
};

/** What the celebration shows. */
export type RewardSummary = WorkoutRewards & {
  sessionName: string;
  durationSeconds: number;
  completedSets: number;
  totalVolumeKg: number;
  /** Names of the exercises with a new personal record. */
  personalRecords: string[];
};

export type GymState = {
  /** Null until a signed-in bootstrap has answered on this device. */
  spaceId: string | null;
  programs: Program[];
  sessions: ProgramSession[];
  exercises: SessionExercise[];
  /** Newest first. The server sends recent workouts only. */
  workouts: WorkoutLog[];
  /** Counts every logged workout, also those older than `workouts`. */
  totalWorkouts: number;
  coinBalance: number;
  gifts: UnlockedGift[];
};

export type GymBootstrap = GymState & { userId: string };

/** The writes of the /api/gym protocol. */
export type GymWriteAction =
  | {
      action: 'saveProgram';
      program: Program;
      /** A template arrives whole, in one request. */
      sessions?: ProgramSession[];
      exercises?: SessionExercise[];
    }
  | { action: 'deleteProgram'; programId: string }
  | { action: 'saveSession'; session: ProgramSession }
  | { action: 'deleteSession'; sessionId: string }
  | { action: 'saveExercise'; exercise: SessionExercise }
  | { action: 'deleteExercise'; exerciseId: string }
  | { action: 'reorderExercises'; sessionId: string; exerciseIds: string[] }
  | { action: 'completeWorkout'; workout: WorkoutLog; personalRecords: string[]; spaceId?: string }
  | { action: 'updateWorkoutNotes'; workoutId: string; notes: string }
  | { action: 'deleteWorkout'; workoutId: string };

export type GymOfflineOp = {
  id: string;
  queuedAtMs: number;
  /** Failed sends so far. */
  attempts: number;
  /** The server refused it, as opposed to being out of reach. */
  rejected: boolean;
  write: GymWriteAction;
};

export type SyncStatus =
  /** Talking to the server. */
  | 'syncing'
  | 'synced'
  /** Out of reach. Writes wait in the queue. */
  | 'offline'
  | 'signed-out'
  /** This deployment has no Supabase, so everything stays on the device. */
  | 'local';
