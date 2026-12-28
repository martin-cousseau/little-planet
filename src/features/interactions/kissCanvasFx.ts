import { OUTLINE, type PixelContext } from '@/engine/paperDoll';
import type { Direction8 } from '@/engine/types';

/** Peak lean displacement in world pixels per character (~18 px combined approach). */
export const KISS_LEAN_MAX_PX = 9;

/** Peak joyful release bounce lift in world pixels. */
export const KISS_BOUNCE_MAX_PX = 6;

export interface KissParticleSample {
  kind: 'heart' | 'sparkle';
  /** Horizontal offset in world pixels from the kiss midpoint. */
  offsetX: number;
  /** Vertical offset in world pixels (negative rises upward). */
  offsetY: number;
  scale: number;
  alpha: number;
  rotation: number;
  color: string;
}

export interface KissAnimationSample {
  progress: number;
  leanAmountPx: number;
  bounceY: number;
  haloAlpha: number;
  blushAlpha: number;
  particles: KissParticleSample[];
}

interface ParticleSpec {
  kind: 'heart' | 'sparkle';
  delay: number;
  duration: number;
  baseX: number;
  driftX: number;
  swayAmp: number;
  swayFreq: number;
  riseY: number;
  baseScale: number;
  color: string;
}

const PARTICLE_SPECS: readonly ParticleSpec[] = [
  // Six crisp rising hearts in warm rose, coral, and peach
  { kind: 'heart', delay: 0.16, duration: 0.44, baseX: 0, driftX: -4, swayAmp: 5, swayFreq: 1.8, riseY: 64, baseScale: 1.05, color: '#F06A7E' },
  { kind: 'heart', delay: 0.24, duration: 0.42, baseX: -12, driftX: -10, swayAmp: 4, swayFreq: 2.1, riseY: 54, baseScale: 0.85, color: '#FF8FA3' },
  { kind: 'heart', delay: 0.30, duration: 0.44, baseX: 11, driftX: 9, swayAmp: 4.5, swayFreq: 1.9, riseY: 60, baseScale: 0.92, color: '#F06A7E' },
  { kind: 'heart', delay: 0.38, duration: 0.42, baseX: -5, driftX: 4, swayAmp: 3.5, swayFreq: 2.2, riseY: 68, baseScale: 0.78, color: '#F8B195' },
  { kind: 'heart', delay: 0.46, duration: 0.42, baseX: 7, driftX: -6, swayAmp: 4, swayFreq: 1.7, riseY: 58, baseScale: 0.88, color: '#FF8FA3' },
  { kind: 'heart', delay: 0.54, duration: 0.42, baseX: -2, driftX: 8, swayAmp: 3.5, swayFreq: 2.0, riseY: 66, baseScale: 0.96, color: '#F06A7E' },
  // Five soft golden 4-point sparkles
  { kind: 'sparkle', delay: 0.19, duration: 0.36, baseX: -18, driftX: -7, swayAmp: 2, swayFreq: 1.4, riseY: 42, baseScale: 0.9, color: '#FFE599' },
  { kind: 'sparkle', delay: 0.28, duration: 0.38, baseX: 17, driftX: 8, swayAmp: 2.5, swayFreq: 1.6, riseY: 48, baseScale: 1.0, color: '#FFF6E8' },
  { kind: 'sparkle', delay: 0.40, duration: 0.38, baseX: 2, driftX: -11, swayAmp: 2, swayFreq: 1.5, riseY: 52, baseScale: 0.82, color: '#FFE599' },
  { kind: 'sparkle', delay: 0.50, duration: 0.36, baseX: 14, driftX: 4, swayAmp: 2, swayFreq: 1.8, riseY: 44, baseScale: 0.86, color: '#FFF6E8' },
  { kind: 'sparkle', delay: 0.60, duration: 0.36, baseX: -10, driftX: -5, swayAmp: 2, swayFreq: 1.5, riseY: 46, baseScale: 0.8, color: '#FFE599' },
];

const REDUCED_HEARTS: readonly { x: number; y: number; scale: number; color: string }[] = [
  { x: 0, y: -32, scale: 1.0, color: '#F06A7E' },
  { x: -16, y: -20, scale: 0.8, color: '#FF8FA3' },
  { x: 16, y: -22, scale: 0.82, color: '#F8B195' },
];

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function easeOutCubic(u: number): number {
  const inv = 1 - clamp(u, 0, 1);
  return 1 - inv * inv * inv;
}

function easeInOutCubic(u: number): number {
  const t = clamp(u, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Pure deterministic sampler for the 2.2 s kiss animation timeline (`progress` in [0, 1]).
 * - [0.000, 0.205): lean-in + warm halo/blush fade-in
 * - [0.205, 0.705): affectionate hold with micro-breath sway + rising hearts & sparkles
 * - [0.705, 1.000]: smooth release back to neutral + gentle joyful bounce
 */
export function sampleKissAnimation(rawProgress: number, reducedMotion = false): KissAnimationSample {
  const t = clamp(Number.isFinite(rawProgress) ? rawProgress : 0, 0, 1);

  if (reducedMotion) {
    const env = t < 0.15 ? t / 0.15 : t > 0.8 ? (1 - t) / 0.2 : 1;
    const clampedEnv = clamp(env, 0, 1);
    const particles: KissParticleSample[] =
      clampedEnv > 0.02
        ? REDUCED_HEARTS.map((h) => ({
            kind: 'heart',
            offsetX: h.x,
            offsetY: h.y,
            scale: h.scale,
            alpha: clampedEnv * 0.92,
            rotation: 0,
            color: h.color,
          }))
        : [];
    return {
      progress: t,
      leanAmountPx: 0,
      bounceY: 0,
      haloAlpha: 0.45 * clampedEnv,
      blushAlpha: 0.72 * clampedEnv,
      particles,
    };
  }

  let leanAmountPx = 0;
  let bounceY = 0;
  let haloAlpha = 0;
  let blushAlpha = 0;

  if (t < 0.205) {
    const u = t / 0.205;
    leanAmountPx = KISS_LEAN_MAX_PX * easeOutCubic(u);
    haloAlpha = 0.55 * easeOutCubic(u);
    blushAlpha = 0.85 * easeOutCubic(u);
  } else if (t < 0.705) {
    const u = (t - 0.205) / 0.5;
    leanAmountPx = KISS_LEAN_MAX_PX + Math.sin(u * Math.PI * 2) * 0.75;
    bounceY = Math.sin(u * Math.PI) * 1.4;
    haloAlpha = 0.55 + Math.sin(u * Math.PI * 3) * 0.12;
    blushAlpha = 0.85;
  } else {
    const releaseU = clamp((t - 0.705) / 0.175, 0, 1);
    leanAmountPx = KISS_LEAN_MAX_PX * (1 - easeInOutCubic(releaseU));
    const fadeU = clamp((t - 0.705) / 0.295, 0, 1);
    haloAlpha = 0.55 * (1 - fadeU);
    blushAlpha = 0.85 * (1 - fadeU);
    if (t >= 0.78) {
      const bounceU = clamp((t - 0.78) / 0.22, 0, 1);
      bounceY = KISS_BOUNCE_MAX_PX * Math.sin(Math.PI * bounceU) * (1 - 0.35 * bounceU);
    }
  }

  const particles: KissParticleSample[] = [];
  for (const spec of PARTICLE_SPECS) {
    const localT = (t - spec.delay) / spec.duration;
    if (localT < 0 || localT > 1) continue;
    const popScale =
      localT < 0.18
        ? 0.45 + (localT / 0.18) * 0.65
        : 1.1 - (localT - 0.18) * 0.22;
    const alpha =
      localT < 0.15
        ? localT / 0.15
        : localT > 0.65
          ? (1 - localT) / 0.35
          : 1;
    if (alpha <= 0.02) continue;

    const riseProgress = easeOutCubic(localT);
    const sway = Math.sin(localT * Math.PI * spec.swayFreq) * spec.swayAmp;
    particles.push({
      kind: spec.kind,
      offsetX: spec.baseX + spec.driftX * localT + sway,
      offsetY: -12 - spec.riseY * riseProgress,
      scale: spec.baseScale * popScale,
      alpha: clamp(alpha, 0, 1),
      rotation: spec.kind === 'sparkle' ? localT * Math.PI * 0.65 : Math.sin(localT * Math.PI * 2) * 0.14,
      color: spec.color,
    });
  }

  return {
    progress: t,
    leanAmountPx,
    bounceY: Math.max(0, bounceY),
    haloAlpha: clamp(haloAlpha, 0, 1),
    blushAlpha: clamp(blushAlpha, 0, 1),
    particles,
  };
}

/**
 * Draws a soft warm golden-rose halo behind the kissing pair (zero `ctx.filter`).
 * `midX, midY` are the ground midpoint in world pixels; the halo centers around chest/head height.
 */
export function drawKissGlowBehind(
  ctx: PixelContext,
  midX: number,
  midY: number,
  sample: Pick<KissAnimationSample, 'haloAlpha'>,
  occlusionScale = 1,
): void {
  const alpha = clamp(sample.haloAlpha * occlusionScale, 0, 1);
  if (alpha <= 0.01) return;
  if (typeof ctx.createRadialGradient !== 'function' || typeof ctx.arc !== 'function') return;

  const cx = midX;
  const cy = midY - 86;
  const radius = 74;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = 'source-over';
  const grad = ctx.createRadialGradient(cx, cy, 6, cx, cy, radius);
  grad.addColorStop(0, 'rgba(255, 226, 172, 0.52)');
  grad.addColorStop(0.52, 'rgba(244, 152, 146, 0.24)');
  grad.addColorStop(1, 'rgba(244, 152, 146, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Draws soft rosy cheek blush on front-facing characters (`SE`/`E`/`S` or `SW`/`W`).
 * Skips back-facing views (`NW`/`N`/`NE`) where cheeks are hidden behind hair.
 * `cheekY` is in world pixels directly below the eyes.
 */
export function drawKissBlush(
  ctx: PixelContext,
  centerX: number,
  cheekY: number,
  facing: Direction8,
  blushAlpha: number,
): void {
  const alpha = clamp(blushAlpha, 0, 1);
  if (alpha <= 0.01) return;
  if (facing === 'NW' || facing === 'N' || facing === 'NE') return;
  if (typeof ctx.ellipse !== 'function') return;

  // Match verified NB3 eye anchors (SE shifts face right, SW shifts face left).
  const isLeft = facing === 'SW' || facing === 'W';
  const leftCheekX = isLeft ? centerX - 10.5 : centerX - 3.5;
  const rightCheekX = isLeft ? centerX + 3.5 : centerX + 10.5;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = alpha * 0.48;
  ctx.fillStyle = '#F27D8B';
  for (const cx of [leftCheekX, rightCheekX]) {
    ctx.beginPath();
    ctx.ellipse(cx, cheekY, 5.2, 3.0, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Subtle warm highlight core inside each cheek
  ctx.globalAlpha = alpha * 0.28;
  ctx.fillStyle = '#FFB3BE';
  for (const cx of [leftCheekX, rightCheekX]) {
    ctx.beginPath();
    ctx.ellipse(cx, cheekY - 0.5, 2.8, 1.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawCrispHeart(ctx: PixelContext, size: number, color: string): void {
  if (typeof ctx.bezierCurveTo !== 'function' || typeof ctx.moveTo !== 'function') {
    if (typeof ctx.arc === 'function') {
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(0, 0, size * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  const s = size;
  ctx.beginPath();
  ctx.moveTo(0, s * 0.42);
  ctx.bezierCurveTo(-s * 0.14, s * 0.22, -s * 0.62, s * 0.05, -s * 0.62, -s * 0.28);
  ctx.bezierCurveTo(-s * 0.62, -s * 0.58, -s * 0.24, -s * 0.66, 0, -s * 0.34);
  ctx.bezierCurveTo(s * 0.24, -s * 0.66, s * 0.62, -s * 0.58, s * 0.62, -s * 0.28);
  ctx.bezierCurveTo(s * 0.62, s * 0.05, s * 0.14, s * 0.22, 0, s * 0.42);
  if (typeof ctx.closePath === 'function') ctx.closePath();

  ctx.fillStyle = color;
  ctx.fill();

  if (typeof ctx.stroke === 'function') {
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = OUTLINE;
    ctx.stroke();
  }

  // Crisp top-left specular gleam
  if (typeof ctx.arc === 'function') {
    ctx.beginPath();
    ctx.fillStyle = '#FFF6E8';
    ctx.arc(-s * 0.26, -s * 0.28, Math.max(1.2, s * 0.13), 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawCrispSparkle(ctx: PixelContext, radius: number, color: string): void {
  if (typeof ctx.moveTo !== 'function' || typeof ctx.lineTo !== 'function') return;
  const r = radius;
  const inner = r * 0.28;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(inner, -inner);
  ctx.lineTo(r, 0);
  ctx.lineTo(inner, inner);
  ctx.lineTo(0, r);
  ctx.lineTo(-inner, inner);
  ctx.lineTo(-r, 0);
  ctx.lineTo(-inner, -inner);
  if (typeof ctx.closePath === 'function') ctx.closePath();

  ctx.fillStyle = color;
  ctx.fill();
  if (typeof ctx.stroke === 'function') {
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = '#F8C96B';
    ctx.stroke();
  }
}

/**
 * Draws the rising cluster of crisp vector hearts and 4-point sparkles between the kissing pair.
 * `midX, midY` are the ground midpoint in world pixels; particles spawn near head level (`midY - 116`).
 */
export function drawKissParticles(
  ctx: PixelContext,
  midX: number,
  midY: number,
  sample: Pick<KissAnimationSample, 'particles'>,
  occlusionScale = 1,
): void {
  if (sample.particles.length === 0 || occlusionScale <= 0.01) return;

  const anchorY = midY - 116;
  for (const p of sample.particles) {
    const alpha = clamp(p.alpha * occlusionScale, 0, 1);
    if (alpha <= 0.02) continue;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = 'source-over';
    ctx.translate(midX + p.offsetX, anchorY + p.offsetY);
    if (p.rotation !== 0 && typeof ctx.rotate === 'function') {
      ctx.rotate(p.rotation);
    }
    if (p.kind === 'heart') {
      drawCrispHeart(ctx, 13 * p.scale, p.color);
    } else {
      drawCrispSparkle(ctx, 6.2 * p.scale, p.color);
    }
    ctx.restore();
  }
}
