export interface Star {
  x: number;
  y: number;
  radius: number;
  opacity: number;
  color: string;
  layer: 0 | 1 | 2;
  twinklePhase?: number;
  twinkleSpeed?: number;
}

const STAR_COLORS = [
  '#F7F4ED', // warm starlight
  '#E8F1FF', // crisp blue-white
  '#DCEBFF', // cool mineral blue
  '#F5E5CC', // restrained honey tint
  '#CFEAEF', // faint mineral cyan
] as const;

/** Deterministic Mulberry32 PRNG for flicker-free star generation. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a deterministic deep-space starfield for the given CSS pixel dimensions.
 *
 * Distribution (spec Section 6.2):
 * - ~80% fine, faint stars (`layer: 0`)
 * - ~18% medium stars (`layer: 1`)
 * - ~2% bright stars (`layer: 2`)
 */
export function createStarfield(
  width: number,
  height: number,
  seed: number,
): readonly Star[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return [];
  }

  const starCount = Math.min(2200, Math.max(280, Math.round(width * height * 0.0011)));
  const rand = createSeededRng(Math.trunc(seed) || 1);
  const stars: Star[] = [];

  const cx = width / 2;
  const cy = height / 2;
  const quietRadius = Math.min(width, height) * 0.3;

  for (let i = 0; i < starCount; i += 1) {
    const tierRoll = rand();
    let layer: 0 | 1 | 2;
    let radius: number;
    let opacity: number;

    if (tierRoll < 0.8) {
      layer = 0;
      radius = 0.45 + rand() * 0.4;
      opacity = 0.22 + rand() * 0.32;
    } else if (tierRoll < 0.98) {
      layer = 1;
      radius = 0.85 + rand() * 0.5;
      opacity = 0.48 + rand() * 0.3;
    } else {
      layer = 2;
      radius = 1.3 + rand() * 0.7;
      opacity = 0.76 + rand() * 0.22;
    }

    let x = rand() * width;
    let y = rand() * height;

    // Keep the brightest 2% slightly biased away from the quiet central area behind Earth.
    if (layer === 2 && Math.hypot(x - cx, y - cy) < quietRadius) {
      x = rand() * width;
      y = rand() * height;
    }

    const colorIndex = Math.min(STAR_COLORS.length - 1, Math.floor(rand() * STAR_COLORS.length));
    const twinkles = layer >= 1 && rand() < 0.14;

    stars.push({
      x,
      y,
      radius,
      opacity,
      color: STAR_COLORS[colorIndex]!,
      layer,
      twinklePhase: twinkles ? rand() * Math.PI * 2 : undefined,
      twinkleSpeed: twinkles ? 0.6 + rand() * 1.1 : undefined,
    });
  }

  return stars;
}

/**
 * Renders the procedural starfield to a Canvas2D context.
 * Expects `context` to represent a backing store sized by `width * dpr` by `height * dpr`.
 */
export function renderStarfield(
  context: CanvasRenderingContext2D,
  stars: readonly Star[],
  dpr: number,
  timeMs = 0,
  twinkleEnabled = false,
): void {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const cssWidth = context.canvas.width / safeDpr;
  const cssHeight = context.canvas.height / safeDpr;

  context.save();
  context.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
  context.clearRect(0, 0, cssWidth, cssHeight);

  const timeSec = timeMs / 1000;

  for (const star of stars) {
    let alpha = star.opacity;
    if (twinkleEnabled && star.twinkleSpeed !== undefined && star.twinklePhase !== undefined) {
      const wave = 0.82 + 0.18 * Math.sin(timeSec * star.twinkleSpeed + star.twinklePhase);
      alpha = Math.max(0.12, Math.min(1, star.opacity * wave));
    }

    context.globalAlpha = alpha;
    context.fillStyle = star.color;
    context.beginPath();
    context.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
    context.fill();

    // Subtle crisp glow halo on the rare 2% bright stars.
    if (star.layer === 2) {
      context.globalAlpha = alpha * 0.24;
      context.beginPath();
      context.arc(star.x, star.y, star.radius * 2.4, 0, Math.PI * 2);
      context.fill();
    }
  }

  context.restore();
}
