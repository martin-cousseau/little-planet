export {
  AMBIENCE_CHIRP_MAX_MS, AMBIENCE_CHIRP_MIN_MS, AMBIENCE_FADE_SECONDS, AmbienceController,
  type AmbienceControllerOptions, type AmbienceStateSnapshot,
} from './ambience';
export {
  AudioEngine, audioEngine, computeBusTargets, GYM_FANFARE_AMBIENCE_DUCK_LEVEL,
  GYM_FANFARE_AMBIENCE_DUCK_TOKEN, GYM_FANFARE_DUCK_HOLD_MS, LIMITER_SETTINGS, MAX_CONCURRENT_VOICES,
  perceptualGain, resolveAudioContextCtor, UNLOCK_EVENTS, type AudioEngineOptions, type BusTargets,
} from './audioEngine';
export {
  FOOTSTEP_MIN_INTERVAL_MS, FOOTSTEP_RECIPES, FOOTSTEP_SOUND_BY_SURFACE, FOOTSTEP_STRIDE_TILES,
  FootstepDriver, resolveFootstepSurface, type FootstepActorInput, type FootstepEvent,
  type FootstepFrameInput, type FootstepPlayer,
} from './footsteps';
export {
  MAX_CONCURRENT_PET_VOICES, PET_AMBIENT_GAIN, PET_AMBIENT_GLOBAL_COOLDOWN_MS,
  PET_AMBIENT_MAX_COOLDOWN_MS, PET_AMBIENT_MAX_DISTANCE_TILES, PET_AMBIENT_MIN_COOLDOWN_MS,
  PET_SOUND_RECIPES, PET_SOUND_SPECIES, PET_SPECIES_RECIPES, PetSoundController,
  petSoundIdForSpecies, type AmbientPetSnapshot, type AmbientPetsFrameInput,
  type PetCareSoundEvent, type PetSoundControllerOptions, type PetSoundPlayer,
} from './petSounds';
export {
  AUDIO_PREFS_STORAGE_KEY, DEFAULT_AUDIO_PREFS, loadPrefs, sanitizePrefs, savePrefs,
} from './prefs';
export {
  diffDeathStages, REAPER_AMBIENCE_DUCK_LEVEL, REAPER_AMBIENCE_DUCK_TOKEN, ReaperAudioController,
  REAPER_STAGE_SOUNDS, type ReaperStage,
} from './reaper';
export {
  computeSpatialGainPan, ELEVATION_TO_TILES, SPATIAL_DEFAULTS, type SpatialConfig, type SpatialOptions,
  type SpatialResult,
} from './spatial';
export { SOUND_IDS } from './synthSfx';
export type {
  AmbiencePreset, AudioBus, AudioEngineMode, AudioPrefs, AudioPrefsPatch, BuildFoleyCategory,
  ExtendedAudioContextState, FootSide, FootstepSoundId, FootstepSurface, PetExcitement,
  PetSoundSpecies, PetSpeciesSoundId, PlayingSound, SoundId, SoundOptions, SourceBus,
  StairDirection, WeatherLayer, WorldPosition,
} from './types';
