/**
 * Lightweight 32-entry LRU offscreen canvas cache for crisp Retina emoji glyphs.
 *
 * Pre-renders each distinct emoji string once onto a 64x64 offscreen canvas so
 * IsoRenderer can composite floating mood pills via `ctx.drawImage` without
 * per-frame text shaping overhead, `ctx.filter`, or `ctx.shadowBlur`.
 * Falls back cleanly to `null` in headless test environments that lack `fillText`.
 */

import { createCanvas, getPixelContext, type SpriteImage } from './paperDoll';

const GLYPH_CANVAS_SIZE = 64;
const GLYPH_FONT_PX = 44;
const DEFAULT_MAX_ENTRIES = 32;

export const EMOJI_FONT_STACK =
  '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

export class EmojiGlyphCache {
  private readonly entries = new Map<string, SpriteImage | null>();
  private readonly canvasFactory: typeof createCanvas;
  private readonly maxEntries: number;

  constructor(options?: { canvasFactory?: typeof createCanvas; maxEntries?: number }) {
    this.canvasFactory = options?.canvasFactory ?? createCanvas;
    this.maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }

  getGlyph(emoji: string): SpriteImage | null {
    if (!emoji) return null;
    if (this.entries.has(emoji)) {
      const existing = this.entries.get(emoji) ?? null;
      // Refresh LRU recency.
      this.entries.delete(emoji);
      this.entries.set(emoji, existing);
      return existing;
    }

    const rendered = this.renderGlyph(emoji);
    this.entries.set(emoji, rendered);
    if (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) this.entries.delete(oldestKey);
    }
    return rendered;
  }

  private renderGlyph(emoji: string): SpriteImage | null {
    const canvas = this.canvasFactory(GLYPH_CANVAS_SIZE, GLYPH_CANVAS_SIZE);
    const ctx = getPixelContext(canvas);
    if (!canvas || !ctx || typeof ctx.fillText !== 'function') return null;

    ctx.clearRect(0, 0, GLYPH_CANVAS_SIZE, GLYPH_CANVAS_SIZE);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${GLYPH_FONT_PX}px ${EMOJI_FONT_STACK}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(emoji, GLYPH_CANVAS_SIZE / 2, GLYPH_CANVAS_SIZE / 2 + 2);
    return canvas;
  }

  clear(): void {
    this.entries.clear();
  }
}
