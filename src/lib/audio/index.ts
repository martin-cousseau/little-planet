export {
  AudioEngine, audioEngine, computeBusTargets, LIMITER_SETTINGS, MAX_CONCURRENT_VOICES, perceptualGain,
  resolveAudioContextCtor, UNLOCK_EVENTS, type AudioEngineOptions, type BusTargets,
} from './audioEngine';
export {
  AUDIO_PREFS_STORAGE_KEY, DEFAULT_AUDIO_PREFS, loadPrefs, sanitizePrefs, savePrefs,
} from './prefs';
export { diffDeathStages, ReaperAudioController, REAPER_STAGE_SOUNDS, type ReaperStage } from './reaper';
export {
  computeSpatialGainPan, ELEVATION_TO_TILES, SPATIAL_DEFAULTS, type SpatialConfig, type SpatialOptions,
  type SpatialResult,
} from './spatial';
export { SOUND_IDS } from './synthSfx';
export type {
  AudioBus, AudioEngineMode, AudioPrefs, AudioPrefsPatch, ExtendedAudioContextState, PlayingSound, SoundId,
  SoundOptions, SourceBus, WorldPosition,
} from './types';
