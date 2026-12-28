import type { RestTimerState } from './types';

/**
 * The rest timer stores when it ends, never how much is left. iOS freezes
 * JavaScript while the phone is locked, so a counter would stop there.
 */

/** The longest rest a program can ask for, and the cap for +15 s. */
export const MAX_REST_SECONDS = 900;

const clampSeconds = (seconds: number) =>
  Number.isFinite(seconds) ? Math.min(MAX_REST_SECONDS, Math.max(0, seconds)) : 0;

export function startRestTimer(durationSeconds: number, nowMs = Date.now()): RestTimerState {
  const totalSeconds = Math.round(clampSeconds(durationSeconds));
  return { endTimeMs: nowMs + totalSeconds * 1000, totalSeconds };
}

/** Adds or removes time. A finished timer restarts from now instead of from its old end. */
export function adjustRestTimer(
  timer: RestTimerState,
  deltaSeconds: number,
  nowMs = Date.now(),
): RestTimerState {
  const leftSeconds = Math.max(0, timer.endTimeMs - nowMs) / 1000;
  const nextSeconds = clampSeconds(leftSeconds + deltaSeconds);
  return {
    endTimeMs: nowMs + Math.round(nextSeconds * 1000),
    // Never below what is left, so that the progress bar stays within 0 to 1.
    totalSeconds: Math.max(Math.ceil(nextSeconds), clampSeconds(timer.totalSeconds + deltaSeconds)),
  };
}

export function getRestRemainingSeconds(timer: RestTimerState, nowMs = Date.now()): number {
  return Math.max(0, Math.ceil((timer.endTimeMs - nowMs) / 1000));
}

/** Share of the rest that is still left, from 1 down to 0. */
export function getRestProgress(timer: RestTimerState, nowMs = Date.now()): number {
  if (timer.totalSeconds <= 0) return 0;
  return Math.min(1, Math.max(0, (timer.endTimeMs - nowMs) / 1000 / timer.totalSeconds));
}

/** 'MM:SS', or 'H:MM:SS' from one hour on. */
export function formatDuration(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const clock = `${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return hours > 0 ? `${hours}:${clock}` : clock;
}
