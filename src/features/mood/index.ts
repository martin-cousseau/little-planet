export {
  CURATED_MOOD_PRESETS,
  MAX_EMOJI_CODE_UNITS,
  MAX_EMOJI_UTF8_BYTES,
  containsOnlyValidEmojis,
  extractLatestValidEmoji,
  isValidEmojiCluster,
  sanitizeSingleEmoji,
  segmentGraphemes,
  type MoodPreset,
} from './emojiSanitizer';

export {
  KISS_MIN_GAP_MS,
  KISS_STREAK_LADDER,
  PET_LIFT_EMOJIS,
  PET_LIFT_THRESHOLD,
  PET_MIN_GAP_MS,
  PET_STREAK_WINDOW_MS,
  SPICY_OVERFLOW_EMOJIS,
  applyKissMoodTransition,
  applyManualMoodTransition,
  applyPetMoodTransition,
  computeNextMoodTransitionDelayMs,
  evaluateEffectiveMood,
  formatStreakCountdown,
  isSpicyMoodState,
  msUntilNextLocalMidnight,
  recordFromRow,
  resolveKissStreakEmoji,
  type EffectiveEphemeralMood,
  type EphemeralMoodRecord,
  type KissLadderTier,
} from './moodLadder';

export {
  EphemeralMoodRealtimeChannel,
  buildMoodsChannelName,
  parseMoodBroadcastPayload,
  type EphemeralMoodRealtimeOptions,
  type EphemeralMoodRealtimeSender,
  type MoodRealtimeClient,
} from './moodRealtime';

export {
  LOCAL_PREVIEW_USER_ID,
  createMoodStore,
  useMoodStore,
  type EphemeralMoodApi,
  type EphemeralMoodStore,
  type EphemeralMoodStoreActions,
  type EphemeralMoodStoreState,
  type MoodScope,
} from './moodStore';

export {
  MOOD_BADGE_DIAMETER,
  MOOD_BADGE_EMOJI_SIZE,
  MOOD_BADGE_MIN_TOUCH_PX,
  MOOD_BADGE_RADIUS,
  MOOD_BADGE_TUCK_SCALE,
  getMoodBadgeScreenMetrics,
  type MoodBadgeScreenMetrics,
} from './moodBadgeMetrics';

export { EphemeralMoodPicker, type EphemeralMoodPickerProps } from './EphemeralMoodPicker';
