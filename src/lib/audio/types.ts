/** Shared audio types. Nothing here touches the browser. */

/** WebKit adds a non-standard `'interrupted'` state (calls, Siri, app switching). */
export type ExtendedAudioContextState = AudioContextState | 'interrupted';

/** The mixer buses. `master` is the global gain stage everything flows through. */
export type AudioBus = 'master' | 'ambience' | 'sfx' | 'ui';

/** Buses a sound can be routed to (everything ends up on master). */
export type SourceBus = Exclude<AudioBus, 'master'>;

export type AudioEngineMode = 'idle' | 'ready' | 'unsupported';

export type FootSide = 'left' | 'right';
export type BuildFoleyCategory = 'seating' | 'tables' | 'plants' | 'lighting' | 'decor';
export type PetSoundSpecies = 'cat' | 'dog' | 'bunny' | 'fox' | 'shiba' | 'owl';
export type PetExcitement = 'ambient' | 'attention' | 'loved';
export type AmbiencePreset = 'sunlit_conservatory' | 'cozy_loft' | 'evening_garden';
export type WeatherLayer = 'none' | 'rain' | 'breeze' | 'evening';

export type FootstepSoundId = 'step.wood';
export type PetSpeciesSoundId = `pet.${PetSoundSpecies}`;

export type SoundId =
  | 'ui.inspectorTap'
  | 'ui.drawerOpen'
  | 'ui.drawerClose'
  | 'ui.chatSend'
  | 'ui.chatReceive'
  | 'reward.coinCling'
  | 'reward.coinCascade'
  | 'reward.giftSparkle'
  | 'gym.restTick'
  | 'gym.restFinishBell'
  | 'gym.workoutFanfare'
  | 'reaper.stage1_lightning'
  | 'reaper.stage2_bell_drone'
  | 'reaper.stage3_portal_whoosh'
  | FootstepSoundId
  | 'build.place'
  | 'build.rotate'
  | 'build.remove'
  | 'build.refuse'
  | 'pin.unwrap'
  | PetSpeciesSoundId
  | 'pet.adopt'
  | 'tasks.quickAddPop'
  | 'tasks.checkChime'
  | 'tasks.uncheckTick'
  | 'tasks.goalProgressTick'
  | 'tasks.goalCompleteFanfare'
  | 'tasks.allClearSparkle'
  | 'checkin.promptChime';

export interface SoundOptions {
  /** Coin count for `reward.coinCascade` (more coins, more clinks). */
  coins?: number;
  /** Seconds left for `gym.restTick`; `1` is slightly accented. */
  secondsLeft?: number;
  /** Seconds to wait before the sound starts (audio clock, clamped to 0..4). */
  delay?: number;
  /** Extra gain multiplier for this voice (clamped to 0..1). */
  gain?: number;
  /** Routes the sound to a different bus than its default (e.g. settings previews). */
  bus?: SourceBus;
  /** Alternating left/right footstep pitch cue (±5%). */
  foot?: FootSide;
  /** Optional pitch multiplier override (clamped to 0.5..2.0). */
  pitch?: number;
  /** Optional 0..100 goal completion percentage for `tasks.goalProgressTick`. */
  progressPct?: number;
  /** Furniture category accent for `build.place`. */
  category?: BuildFoleyCategory;
  /** Species micro-sound chained onto `pet.adopt`. */
  species?: PetSoundSpecies;
  /** Subtle tonal variation for pet micro-sounds. */
  excitement?: PetExcitement;
}

export interface AudioPrefs {
  version: 1;
  muted: boolean;
  /** 0..1 */
  master: number;
  /** 0..1 */
  ambience: number;
  /** 0..1 */
  sfx: number;
  /** 0..1 */
  ui: number;
  /** Opt-in ambience beds (later phase). */
  ambienceEnabled: boolean;
  spatialEnabled: boolean;
  /** Epoch ms of the last local change, for last-write-wins merges. */
  updatedAt: number;
}

export type AudioPrefsPatch = Partial<Omit<AudioPrefs, 'version' | 'updatedAt'>>;

export interface WorldPosition {
  x: number;
  y: number;
  z?: number;
}

/** A sound that is (or was) playing. Safe to stop more than once. */
export interface PlayingSound {
  readonly id: SoundId;
  readonly ended: boolean;
  stop(fadeSeconds?: number): void;
}
