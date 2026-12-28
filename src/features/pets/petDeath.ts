export type PetDeathStage = 'alive' | 'lightning' | 'reaper' | 'portal_descent' | 'gone';

/**
 * Multi-stage tragic death sequence timings (5.5s total):
 * - Stage 1 (0.0s–1.2s): Sky Lightning Strike
 * - Stage 2 (1.2s–3.8s): The Grim Reaper Arrives & Sweeps Scythe & Opens Hell Portal
 * - Stage 3 (3.8s–5.5s): Pet Soul & Reaper Taken to Hell, Portal Snaps Shut
 */
export const PET_DEATH_TIMINGS = {
  lightningEndMs: 1200,
  reaperEndMs: 3800,
  totalDurationMs: 5500,
} as const;

export interface StartPetDeathOptions {
  /** Seek into the sequence (e.g. late joiner joining mid-death). */
  initialElapsedMs?: number;
  /** Authoritative server timestamp (Unix ms) when death began; enables wall-clock catch-up across hidden tabs. */
  startedAtServerMs?: number;
}

export interface ActivePetDeath {
  petId: string;
  elapsedMs: number;
  stage: PetDeathStage;
  completed: boolean;
  startedAtServerMs?: number;
}

/** Maps elapsed milliseconds since death began to the active stage. */
export function getDeathStage(elapsedMs: number): PetDeathStage {
  if (elapsedMs < 0) return 'alive';
  if (elapsedMs < PET_DEATH_TIMINGS.lightningEndMs) return 'lightning';
  if (elapsedMs < PET_DEATH_TIMINGS.reaperEndMs) return 'reaper';
  if (elapsedMs < PET_DEATH_TIMINGS.totalDurationMs) return 'portal_descent';
  return 'gone';
}

export interface PetDeathMachine {
  start: (petId: string, options?: StartPetDeathOptions) => ActivePetDeath;
  isDying: (petId: string) => boolean;
  getStage: (petId: string) => PetDeathStage;
  getElapsedMs: (petId: string) => number;
  getSnapshot: () => Record<string, PetDeathStage>;
  step: (dtMs: number, serverNowMs?: number) => { changed: boolean; completedIds: string[] };
  cancel: (petId: string) => void;
  clear: () => void;
}

/**
 * Deterministic state machine for pet death sequences.
 * Transitions strictly: alive -> lightning -> reaper -> portal_descent -> gone
 * (or enters mid-sequence when started with `initialElapsedMs`) and invokes
 * `onComplete(petId)` exactly once upon reaching `gone`.
 */
export function createPetDeathMachine(onComplete: (petId: string) => void): PetDeathMachine {
  const active = new Map<string, ActivePetDeath>();

  return {
    start(petId, options) {
      const existing = active.get(petId);
      if (existing) {
        if (options?.startedAtServerMs !== undefined && existing.startedAtServerMs === undefined) {
          existing.startedAtServerMs = options.startedAtServerMs;
        }
        return existing;
      }

      const initialElapsedMs = Math.max(0, options?.initialElapsedMs ?? 0);
      const stage = getDeathStage(initialElapsedMs);

      if (stage === 'gone') {
        const finished: ActivePetDeath = {
          petId,
          elapsedMs: initialElapsedMs,
          stage: 'gone',
          completed: true,
          startedAtServerMs: options?.startedAtServerMs,
        };
        onComplete(petId);
        return finished;
      }

      const entry: ActivePetDeath = {
        petId,
        elapsedMs: initialElapsedMs,
        stage,
        completed: false,
        startedAtServerMs: options?.startedAtServerMs,
      };
      active.set(petId, entry);
      return entry;
    },

    isDying(petId) {
      return active.has(petId);
    },

    getStage(petId) {
      return active.get(petId)?.stage ?? 'alive';
    },

    getElapsedMs(petId) {
      return active.get(petId)?.elapsedMs ?? 0;
    },

    getSnapshot() {
      const snapshot: Record<string, PetDeathStage> = {};
      for (const [petId, entry] of active.entries()) {
        snapshot[petId] = entry.stage;
      }
      return snapshot;
    },

    step(dtMs, serverNowMs) {
      const safeDt = dtMs > 0 ? dtMs : 0;
      if (active.size === 0 || (safeDt === 0 && serverNowMs === undefined)) {
        return { changed: false, completedIds: [] };
      }

      let changed = false;
      const completedIds: string[] = [];

      for (const [petId, entry] of active.entries()) {
        let nextElapsed = entry.elapsedMs + safeDt;
        if (
          entry.startedAtServerMs !== undefined &&
          serverNowMs !== undefined &&
          Number.isFinite(serverNowMs)
        ) {
          nextElapsed = Math.max(nextElapsed, serverNowMs - entry.startedAtServerMs);
        }
        entry.elapsedMs = nextElapsed;
        const nextStage = getDeathStage(entry.elapsedMs);
        if (nextStage !== entry.stage) {
          entry.stage = nextStage;
          changed = true;
        }
        if (nextStage === 'gone' && !entry.completed) {
          entry.completed = true;
          active.delete(petId);
          completedIds.push(petId);
          changed = true;
        }
      }

      for (const petId of completedIds) {
        onComplete(petId);
      }

      return { changed, completedIds };
    },

    cancel(petId) {
      active.delete(petId);
    },

    clear() {
      active.clear();
    },
  };
}
