/**
 * Pure sound-decision logic and guarded playback bridge for Goals & Daily Tasks SFX.
 *
 * Keeping cue selection pure makes streak pitch, coin chaining, goal progress,
 * goal fanfare, and All Clear sparkle decisions deterministic and unit-testable
 * without DOM or WebAudio globals.
 */
import { audioEngine } from '@/lib/audio/audioEngine';
import type { SoundId, SoundOptions } from '@/lib/audio/types';

export interface ScheduledTaskSound {
  readonly id: SoundId;
  readonly options?: SoundOptions;
}

export interface TaskSoundPlayer {
  play: (id: SoundId, options?: SoundOptions) => unknown;
}

export interface TaskToggleImmediateInput {
  readonly wasCompleted: boolean;
  readonly nextCompleted: boolean;
  readonly streakPitch: number;
}

export interface TaskCheckFollowupInput {
  /** Coins awarded for completing this task (+3 when newly rewarded). */
  readonly taskCoins: number;
  /** Coins awarded for completing the linked goal (+20 when newly rewarded). */
  readonly goalCoins: number;
  /** Coins awarded for clearing Today (+10 when newly rewarded). */
  readonly allClearCoins: number;
  /** Linked goal progress percentage before this check-off, or null if standalone. */
  readonly prevGoalProgressPct: number | null;
  /** Linked goal progress percentage after this check-off, or null if standalone. */
  readonly nextGoalProgressPct: number | null;
  /** True when the linked goal transitioned to 100% / 'done' on this check-off. */
  readonly goalJustCompleted: boolean;
  /** True when Today transitioned from >0 left to 0 left with >=3 tasks completed today. */
  readonly becameAllClear: boolean;
}

export const TASK_COIN_CLING_DELAY_S = 0.09;
export const TASK_COIN_CLING_GAIN = 0.65;
export const GOAL_PROGRESS_TICK_DELAY_S = 0.14;
export const GOAL_COMPLETE_CASCADE_DELAY_S = 0.28;
export const GOAL_COMPLETE_CASCADE_COINS = 6;
export const ALL_CLEAR_CASCADE_DELAY_S = 0.2;
export const ALL_CLEAR_CASCADE_COINS = 4;
export const COMBINED_CASCADE_COINS = 8;

/** Decides immediate feedback for adding a task. */
export function decideAddTaskSounds(created: boolean): ScheduledTaskSound[] {
  if (!created) return [];
  return [{ id: 'tasks.quickAddPop' }];
}

/**
 * Decides the synchronous gesture-bound sound on task toggle:
 * - check-off: `tasks.checkChime` with the streak pitch multiplier
 * - uncheck: `tasks.uncheckTick`
 * - no-op (state unchanged): none
 */
export function decideToggleImmediateSounds(
  input: TaskToggleImmediateInput,
): ScheduledTaskSound[] {
  if (input.wasCompleted === input.nextCompleted) return [];
  if (input.nextCompleted) {
    return [{ id: 'tasks.checkChime', options: { pitch: input.streakPitch } }];
  }
  return [{ id: 'tasks.uncheckTick' }];
}

/**
 * Decides companion follow-up cues after a task check-off resolves (coins, goal progress,
 * goal completion fanfare, and Today All Clear sparkle).
 */
export function decideToggleFollowupSounds(
  input: TaskCheckFollowupInput,
): ScheduledTaskSound[] {
  const sounds: ScheduledTaskSound[] = [];

  if (input.taskCoins > 0) {
    sounds.push({
      id: 'reward.coinCling',
      options: { delay: TASK_COIN_CLING_DELAY_S, gain: TASK_COIN_CLING_GAIN },
    });
  }

  if (input.goalJustCompleted) {
    sounds.push({ id: 'tasks.goalCompleteFanfare' });
  } else if (
    input.prevGoalProgressPct !== null &&
    input.nextGoalProgressPct !== null &&
    input.nextGoalProgressPct > input.prevGoalProgressPct &&
    input.nextGoalProgressPct < 100
  ) {
    sounds.push({
      id: 'tasks.goalProgressTick',
      options: {
        delay: GOAL_PROGRESS_TICK_DELAY_S,
        progressPct: input.nextGoalProgressPct,
      },
    });
  }

  const allClearTriggered = input.becameAllClear || input.allClearCoins > 0;
  if (allClearTriggered) {
    sounds.push(
      input.goalJustCompleted
        ? { id: 'tasks.allClearSparkle', options: { delay: 0.16 } }
        : { id: 'tasks.allClearSparkle' },
    );
  }

  if (input.goalCoins > 0 && input.allClearCoins > 0) {
    sounds.push({
      id: 'reward.coinCascade',
      options: { coins: COMBINED_CASCADE_COINS, delay: GOAL_COMPLETE_CASCADE_DELAY_S },
    });
  } else if (input.goalCoins > 0) {
    sounds.push({
      id: 'reward.coinCascade',
      options: { coins: GOAL_COMPLETE_CASCADE_COINS, delay: GOAL_COMPLETE_CASCADE_DELAY_S },
    });
  } else if (input.allClearCoins > 0) {
    sounds.push({
      id: 'reward.coinCascade',
      options: { coins: ALL_CLEAR_CASCADE_COINS, delay: ALL_CLEAR_CASCADE_DELAY_S },
    });
  }

  return sounds;
}

/**
 * Plays scheduled cues through `audioEngine` (or an injected test player).
 * Safely no-ops during SSR or whenever WebAudio is unavailable.
 */
export function playTaskSounds(
  sounds: readonly ScheduledTaskSound[],
  player: TaskSoundPlayer = audioEngine,
): void {
  if (sounds.length === 0) return;
  if (player === audioEngine && typeof window === 'undefined') return;
  for (const sound of sounds) {
    try {
      player.play(sound.id, sound.options);
    } catch {
      // Audio playback must never break task interactions or tests.
    }
  }
}
