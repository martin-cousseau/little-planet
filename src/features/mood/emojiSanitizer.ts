/**
 * Single-emoji grapheme sanitizer & curated cozy presets for LIT-101 Daily Ephemeral Mood.
 *
 * Accepts any valid single emoji grapheme cluster (pictographic emojis, ZWJ sequences,
 * Fitzpatrick skin tones, regional flags, subdivision flags, keycaps) while strictly
 * rejecting plain text, numbers, ASCII punctuation, HTML/XSS payloads, invisible control
 * characters, and multi-emoji strings.
 */

export const MAX_EMOJI_CODE_UNITS = 32;
export const MAX_EMOJI_UTF8_BYTES = 64;

export interface MoodPreset {
  emoji: string;
  label: string;
}

export const CURATED_MOOD_PRESETS: readonly MoodPreset[] = [
  { emoji: '☀️', label: 'Sunny' },
  { emoji: '☕', label: 'Caffeinated' },
  { emoji: '🥰', label: 'Cozy' },
  { emoji: '😌', label: 'Chill' },
  { emoji: '✨', label: 'Inspired' },
  { emoji: '😴', label: 'Sleepy' },
  { emoji: '🧠', label: 'Focused' },
  { emoji: '🥺', label: 'Need hugs' },
  { emoji: '😤', label: 'Fired up' },
  { emoji: '🌧️', label: 'Low' },
  { emoji: '🎉', label: 'Hyped' },
  { emoji: '🐾', label: 'Pet vibes' },
] as const;

const STRIP_INVISIBLE_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\p{Cc}]/gu;
const REGIONAL_FLAG_RE = /^\p{Regional_Indicator}{2}$/u;
const KEYCAP_RE = /^[0-9#*]\uFE0F?\u20E3$/u;
const SUBDIVISION_FLAG_RE = /^\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}$/u;
const PICTOGRAPHIC_RE =
  /^\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D(?:\p{Extended_Pictographic}|[\u2640\u2642\u2695\u2696\u2708])(?:\uFE0F|\p{Emoji_Modifier})?)*$/u;

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8ByteLength(value: string): number {
  if (utf8Encoder) return utf8Encoder.encode(value).length;
  // Fallback UTF-8 byte length calculation.
  let bytes = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp <= 0x7f) bytes += 1;
    else if (cp <= 0x7ff) bytes += 2;
    else if (cp <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

const graphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('en', { granularity: 'grapheme' })
    : null;

export function segmentGraphemes(value: string): string[] {
  if (!value) return [];
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(value), (part) => part.segment);
  }
  return Array.from(value);
}

function stripInvisible(raw: string): string {
  return raw.replace(STRIP_INVISIBLE_RE, '').trim();
}

/**
 * Returns `true` iff `cluster` is a single valid emoji grapheme within code-unit
 * and UTF-8 byte limits.
 */
export function isValidEmojiCluster(cluster: string): boolean {
  if (!cluster) return false;
  if (cluster.length > MAX_EMOJI_CODE_UNITS) return false;
  if (utf8ByteLength(cluster) > MAX_EMOJI_UTF8_BYTES) return false;
  if (/[\s\x00-\x1F\x7F]/.test(cluster)) return false;
  if (/^[\x00-\x7F]+$/.test(cluster)) return false;
  return (
    REGIONAL_FLAG_RE.test(cluster) ||
    KEYCAP_RE.test(cluster) ||
    SUBDIVISION_FLAG_RE.test(cluster) ||
    PICTOGRAPHIC_RE.test(cluster)
  );
}

/**
 * Sanitizes a string expected to contain exactly one emoji grapheme.
 * Returns the cleaned emoji cluster or `null` if empty, multi-grapheme, or invalid.
 */
export function sanitizeSingleEmoji(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = stripInvisible(raw);
  if (!cleaned) return null;
  const segments = segmentGraphemes(cleaned);
  if (segments.length !== 1) return null;
  const cluster = segments[0]!;
  return isValidEmojiCluster(cluster) ? cluster : null;
}

/**
 * Scans right-to-left across grapheme clusters and returns the latest valid emoji
 * cluster, or `null` if none exists.
 */
export function extractLatestValidEmoji(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = stripInvisible(raw);
  if (!cleaned) return null;
  const segments = segmentGraphemes(cleaned);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const cluster = segments[i]!;
    if (isValidEmojiCluster(cluster)) return cluster;
  }
  return null;
}

/**
 * Returns `true` when every non-whitespace grapheme in `raw` is a valid emoji
 * (used by the picker input so tapping a new emoji replaces the prior emoji
 * without masking invalid plain-text typing).
 */
export function containsOnlyValidEmojis(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const cleaned = stripInvisible(raw);
  if (!cleaned) return false;
  const segments = segmentGraphemes(cleaned).filter((seg) => !/^\s+$/.test(seg));
  return segments.length > 0 && segments.every(isValidEmojiCluster);
}
