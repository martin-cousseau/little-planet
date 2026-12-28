import type { PlayingSound, SoundId, SoundOptions } from './types';

/** Mirrors `PetDeathStage` from `@/features/pets/petDeath` without importing UI code. */
export type ReaperStage = 'alive' | 'lightning' | 'reaper' | 'portal_descent' | 'gone';

export const REAPER_STAGE_SOUNDS: Partial<Record<ReaperStage, SoundId>> = {
  lightning: 'reaper.stage1_lightning',
  reaper: 'reaper.stage2_bell_drone',
  portal_descent: 'reaper.stage3_portal_whoosh',
};

export const REAPER_AMBIENCE_DUCK_TOKEN = 'reaper';
export const REAPER_AMBIENCE_DUCK_LEVEL = 0.25;

export interface ReaperSoundPlayer {
  play(id: SoundId, options?: SoundOptions): PlayingSound | null;
  duckAmbience?(token: string, level: number): void;
  releaseAmbienceDuck?(token: string): void;
}

/** Crossfade when a stage hands over to the next one. */
const STAGE_HANDOVER_FADE = 0.25;
/** Fade when a sequence is cancelled or its pet disappears. */
const STOP_FADE = 0.12;

export type ReaperAudioAction =
  | { petId: string; type: 'enter'; stage: ReaperStage }
  | { petId: string; type: 'stop' };

/**
 * Diffs two death-stage snapshots. Pets missing from `next` are gone or cancelled.
 * Any change into an audible stage enters it (a skipped stage after a long frame still
 * plays the stage the pet is actually in).
 */
export function diffDeathStages(
  previous: Readonly<Record<string, ReaperStage>>,
  next: Readonly<Record<string, ReaperStage>>,
): ReaperAudioAction[] {
  const actions: ReaperAudioAction[] = [];
  for (const [petId, stage] of Object.entries(next)) {
    const before = previous[petId] ?? 'alive';
    if (stage === before) continue;
    if (REAPER_STAGE_SOUNDS[stage]) actions.push({ petId, type: 'enter', stage });
    else if (before !== 'alive' && before !== 'gone') actions.push({ petId, type: 'stop' });
  }
  for (const [petId, stage] of Object.entries(previous)) {
    if (!(petId in next) && stage !== 'alive' && stage !== 'gone') actions.push({ petId, type: 'stop' });
  }
  return actions;
}

/** Per-pet 3-stage death audio (lightning → reaper → portal) with cancellation. */
export class ReaperAudioController {
  private readonly active = new Map<string, { stage: ReaperStage; sound: PlayingSound | null }>();
  private stages: Record<string, ReaperStage> = {};

  constructor(private readonly player: ReaperSoundPlayer) {}

  enterStage(petId: string, stage: ReaperStage): void {
    const current = this.active.get(petId);
    if (current?.stage === stage) return;
    const soundId = REAPER_STAGE_SOUNDS[stage];
    if (!soundId) {
      this.stop(petId);
      return;
    }
    const wasEmpty = this.active.size === 0;
    current?.sound?.stop(STAGE_HANDOVER_FADE);
    this.stages[petId] = stage;
    this.active.set(petId, { stage, sound: this.player.play(soundId) });
    if (wasEmpty) {
      this.player.duckAmbience?.(REAPER_AMBIENCE_DUCK_TOKEN, REAPER_AMBIENCE_DUCK_LEVEL);
    }
  }

  stop(petId: string, fadeSeconds = STOP_FADE): void {
    delete this.stages[petId];
    const current = this.active.get(petId);
    if (!current) return;
    this.active.delete(petId);
    current.sound?.stop(fadeSeconds);
    if (this.active.size === 0) {
      this.player.releaseAmbienceDuck?.(REAPER_AMBIENCE_DUCK_TOKEN);
    }
  }

  stopAll(fadeSeconds = STOP_FADE): void {
    for (const petId of [...this.active.keys()]) this.stop(petId, fadeSeconds);
    this.stages = {};
  }

  /** Feed every `onDeathStagesChange` snapshot here. */
  sync(next: Readonly<Record<string, ReaperStage>>): void {
    for (const action of diffDeathStages(this.stages, next)) {
      if (action.type === 'enter') this.enterStage(action.petId, action.stage);
      else this.stop(action.petId);
    }
    this.stages = { ...next };
  }

  getStage(petId: string): ReaperStage {
    return this.active.get(petId)?.stage ?? 'alive';
  }

  get activeCount(): number {
    return this.active.size;
  }
}
