import { describe, expect, it } from 'vitest';
import {
  CURATED_MOOD_PRESETS,
  MAX_EMOJI_CODE_UNITS,
  containsOnlyValidEmojis,
  extractLatestValidEmoji,
  isValidEmojiCluster,
  sanitizeSingleEmoji,
} from '../emojiSanitizer';

describe('emojiSanitizer', () => {
  it('accepts all 12 curated cozy presets and standard pictographic emojis', () => {
    expect(CURATED_MOOD_PRESETS).toHaveLength(12);
    for (const preset of CURATED_MOOD_PRESETS) {
      expect(sanitizeSingleEmoji(preset.emoji)).toBe(preset.emoji);
      expect(isValidEmojiCluster(preset.emoji)).toBe(true);
    }

    for (const emoji of ['☕', '☀️', '😚', '🥰', '😘', '💓', '🔞', '🌶️', '🍑', '🍆', '🔥', '💦', '🥹']) {
      expect(sanitizeSingleEmoji(emoji)).toBe(emoji);
    }
  });

  it('accepts ZWJ sequences, Fitzpatrick skin tones, regional flags, subdivision flags, and keycaps', () => {
    const complex = [
      '👩‍❤️‍💋‍👩', // ZWJ couple kiss
      '🧑‍🚀', // ZWJ astronaut
      '👨‍👩‍👧‍👦', // ZWJ family
      '🏳️‍🌈', // ZWJ rainbow flag
      '🐻‍❄️', // ZWJ polar bear
      '❤️‍🔥', // ZWJ heart on fire
      '🙋🏽‍♀️', // skin tone + ZWJ + gender
      '👋🏽', // Fitzpatrick skin tone
      '👍🏿', // dark skin tone
      '🫶🏼', // heart hands skin tone
      '🇫🇷', // regional flag
      '🇯🇵', // regional flag
      '🏴󠁧󠁢󠁳󠁣󠁴󠁿', // subdivision flag (Scotland)
      '🏴󠁧󠁢󠁥󠁮󠁧󠁿', // subdivision flag (England)
      '1️⃣', // keycap
      '#️⃣', // keycap hash
      '*️⃣', // keycap asterisk
    ];

    for (const emoji of complex) {
      expect(sanitizeSingleEmoji(emoji)).toBe(emoji);
      expect(isValidEmojiCluster(emoji)).toBe(true);
    }
  });

  it('trims whitespace and strips bidi/control characters around a single valid emoji', () => {
    expect(sanitizeSingleEmoji('  ☕  ')).toBe('☕');
    expect(sanitizeSingleEmoji('\u200E🥰\u200F')).toBe('🥰');
    expect(sanitizeSingleEmoji('\u0007🔥\n')).toBe('🔥');
  });

  it('rejects plain text, numbers, ASCII symbols, CJK, XSS payloads, and invalid sequences', () => {
    const invalid = [
      '',
      '   ',
      'a',
      'hi',
      'hello world',
      '1',
      '123',
      '#',
      '*',
      '!',
      '?',
      '你好',
      '🇫', // incomplete regional indicator
      '🇫🇷🇺🇸', // two flags
      '😀🔥', // multiple emojis
      '☕ coffee', // mixed emoji + text
      'hi ☕',
      '<script>alert(1)</script>',
      '\u200E\u200F', // invisible marks only
      'a\u0301', // Latin + combining accent
      '👩' + '\u200D👩'.repeat(20), // exceeds MAX_EMOJI_CODE_UNITS
    ];

    for (const value of invalid) {
      expect(sanitizeSingleEmoji(value)).toBeNull();
    }
    expect(sanitizeSingleEmoji(null)).toBeNull();
    expect(sanitizeSingleEmoji(undefined)).toBeNull();
  });

  it('enforces MAX_EMOJI_CODE_UNITS and UTF-8 byte bounds', () => {
    const oversized = '👨' + '\u200D👩'.repeat(16);
    expect(oversized.length).toBeGreaterThan(MAX_EMOJI_CODE_UNITS);
    expect(isValidEmojiCluster(oversized)).toBe(false);
    expect(sanitizeSingleEmoji(oversized)).toBeNull();
  });

  it('extracts the latest valid emoji for smart replace-on-pick and distinguishes pure-emoji inputs', () => {
    expect(extractLatestValidEmoji('☀️🔥')).toBe('🔥');
    expect(extractLatestValidEmoji('☕👩‍❤️‍💋‍👩')).toBe('👩‍❤️‍💋‍👩');
    expect(extractLatestValidEmoji('hi 🍑')).toBe('🍑');
    expect(extractLatestValidEmoji('plain text')).toBeNull();
    expect(extractLatestValidEmoji('')).toBeNull();

    expect(containsOnlyValidEmojis('☀️🔥')).toBe(true);
    expect(containsOnlyValidEmojis('☀️ 🔥 🐾')).toBe(true);
    expect(containsOnlyValidEmojis('☀️abc')).toBe(false);
    expect(containsOnlyValidEmojis('hello')).toBe(false);
    expect(containsOnlyValidEmojis('')).toBe(false);
  });
});
