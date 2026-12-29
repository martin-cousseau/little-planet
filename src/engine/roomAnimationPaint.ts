import { createCanvas, getPixelContext, type PixelContext, type Sheet, type SpriteImage } from './paperDoll';
import type { RoomAnimationSample, SteamWispSample } from './roomAnimation';

const GLOW_SPRITE_SIZE = 48;
const TAU = Math.PI * 2;

export interface RoundedSpriteTarget {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SpriteDeviceOrigin {
  readonly originX: number;
  readonly originY: number;
}

function buildGlowSprite(canvasFactory: typeof createCanvas): Sheet | null {
  const canvas = canvasFactory(GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
  const ctx = getPixelContext(canvas);
  if (!canvas || !ctx || typeof ctx.createImageData !== 'function' || typeof ctx.putImageData !== 'function') {
    return null;
  }
  const imageData = ctx.createImageData(GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
  if (!imageData?.data) return null;
  const { data } = imageData;
  const half = GLOW_SPRITE_SIZE / 2;
  for (let y = 0; y < GLOW_SPRITE_SIZE; y++) {
    const dy = (y + 0.5) / half - 1;
    for (let x = 0; x < GLOW_SPRITE_SIZE; x++) {
      const dx = (x + 0.5) / half - 1;
      const dist = Math.hypot(dx, dy);
      if (dist >= 1) continue;
      const t = 1 - dist;
      const falloff = Math.min(1, t * t * (1 + 0.35 * t));
      const idx = (y * GLOW_SPRITE_SIZE + x) * 4;
      data[idx] = 255;
      data[idx + 1] = Math.round(224 - 62 * dist);
      data[idx + 2] = Math.round(152 - 84 * dist);
      data[idx + 3] = Math.round(255 * falloff);
    }
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

/**
 * Draws live animated room sprites and their procedural effects (fire/candle glow,
 * rising steam wisps, swaying foliage with integer pivot seam, and swaying pendants
 * with warm lower-rim glow) using only the engine `PixelContext` subset.
 */
export class RoomAnimationPainter {
  /** Undefined until lazily built; null when offscreen imageData scratch is unavailable. */
  private glowSprite: Sheet | null | undefined = undefined;

  constructor(private readonly canvasFactory: typeof createCanvas = createCanvas) {}

  clear() {
    this.glowSprite = undefined;
  }

  /**
   * Paints an animated sprite at its rounded device-pixel rect, composing any live shear
   * with the base device transform and multiplying effects by the inherited `ctx.globalAlpha`.
   * Caller restores the world transform afterward.
   */
  paintAnimatedSprite(
    ctx: PixelContext,
    image: SpriteImage,
    target: RoundedSpriteTarget,
    origin: SpriteDeviceOrigin,
    flipX: boolean,
    pitch: number,
    sample: RoomAnimationSample,
  ) {
    const { left, top, width, height } = target;
    if (width <= 0 || height <= 0) return;

    const a = flipX ? -1 : 1;
    const b = flipX ? -pitch : pitch;
    const e = origin.originX + left + (flipX ? width : 0);
    const f = origin.originY + top + (flipX ? pitch * width : 0);
    const inheritedAlpha = ctx.globalAlpha;

    switch (sample.kind) {
      case 'foliage': {
        if (Math.abs(sample.shear) < 1e-6) {
          ctx.setTransform(a, b, 0, 1, e, f);
          ctx.drawImage(image, 0, 0, width, height);
          return;
        }
        const srcW = image.width;
        const srcH = image.height;
        const srcSeam = Math.max(0, Math.min(srcH, Math.round(sample.pivot[1] * srcH)));
        const dstSeam = Math.max(0, Math.min(height, Math.round(sample.pivot[1] * height)));

        if (!sample.hanging) {
          if (srcSeam < srcH && dstSeam < height) {
            ctx.setTransform(a, b, 0, 1, e, f);
            ctx.drawImage(image, 0, srcSeam, srcW, srcH - srcSeam, 0, dstSeam, width, height - dstSeam);
          }
          if (srcSeam > 0 && dstSeam > 0) {
            // Compute shear against the integer destination span so tip excursion never exceeds amplitude * height.
            const shear = -(sample.excursionFrac * height) / dstSeam;
            ctx.setTransform(a, b, a * shear, 1 + b * shear, e - a * shear * dstSeam, f - b * shear * dstSeam);
            ctx.drawImage(image, 0, 0, srcW, srcSeam, 0, 0, width, dstSeam);
          }
        } else {
          if (srcSeam > 0 && dstSeam > 0) {
            ctx.setTransform(a, b, 0, 1, e, f);
            ctx.drawImage(image, 0, 0, srcW, srcSeam, 0, 0, width, dstSeam);
          }
          const lowerDst = height - dstSeam;
          if (srcSeam < srcH && lowerDst > 0) {
            const shear = (sample.excursionFrac * height) / lowerDst;
            ctx.setTransform(a, b, a * shear, 1 + b * shear, e - a * shear * dstSeam, f - b * shear * dstSeam);
            ctx.drawImage(image, 0, srcSeam, srcW, srcH - srcSeam, 0, dstSeam, width, lowerDst);
          }
        }
        return;
      }

      case 'pendant': {
        const py = sample.pivot[1] * height;
        const shear = sample.shear;
        ctx.setTransform(a, b, a * shear, 1 + b * shear, e - a * shear * py, f - b * shear * py);
        ctx.drawImage(image, 0, 0, width, height);

        const ly = sample.glow.v * height;
        const lx = sample.glow.u * width + shear * (ly - py);
        const gx = a * lx + e;
        const gy = b * lx + ly + f;
        this.drawGlow(ctx, gx, gy, sample.glow.radiusFrac * width, inheritedAlpha * sample.glow.alpha);
        return;
      }

      case 'flicker': {
        ctx.setTransform(a, b, 0, 1, e, f);
        ctx.drawImage(image, 0, 0, width, height);
        for (const glow of sample.glows) {
          const lx = glow.u * width;
          const ly = glow.v * height;
          this.drawGlow(ctx, a * lx + e, b * lx + ly + f, glow.radiusFrac * width, inheritedAlpha * glow.alpha);
        }
        return;
      }

      case 'steam': {
        ctx.setTransform(a, b, 0, 1, e, f);
        ctx.drawImage(image, 0, 0, width, height);
        if (sample.wisps.length > 0 && height >= 4) {
          this.drawSteam(ctx, width, height, a, b, e, f, inheritedAlpha, sample.wisps);
        }
        return;
      }
    }
  }

  private ensureGlowSprite(): Sheet | null {
    if (this.glowSprite === undefined) {
      this.glowSprite = buildGlowSprite(this.canvasFactory);
    }
    return this.glowSprite;
  }

  private drawGlow(ctx: PixelContext, cx: number, cy: number, radius: number, alpha: number) {
    if (radius < 0.75 || alpha <= 0.004) return;
    const clampedAlpha = Math.min(1, Math.max(0, alpha));
    const prevSmooth = ctx.imageSmoothingEnabled;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    const sprite = this.ensureGlowSprite();
    if (sprite) {
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = clampedAlpha;
      ctx.drawImage(sprite, cx - radius, cy - radius, radius * 2, radius * 2);
    } else if (typeof ctx.arc === 'function') {
      ctx.fillStyle = '#ffa84c';
      ctx.globalAlpha = clampedAlpha * 0.45;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#ffe098';
      ctx.globalAlpha = clampedAlpha * 0.65;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 0.48, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    ctx.imageSmoothingEnabled = prevSmooth;
  }

  private drawSteam(
    ctx: PixelContext,
    width: number,
    height: number,
    a: number,
    b: number,
    e: number,
    f: number,
    inheritedAlpha: number,
    wisps: readonly SteamWispSample[],
  ) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#fff9ef';

    for (const wisp of wisps) {
      const alpha = Math.min(1, Math.max(0, inheritedAlpha * wisp.alpha));
      if (alpha <= 0.005) continue;

      const lx = wisp.u * width;
      const ly = wisp.v * height;
      const bx = a * lx + e;
      const by = b * lx + ly + f;
      const topRise = wisp.riseFrac * height;
      const len = Math.max(1.5, wisp.lengthFrac * height);
      const botRise = Math.max(0, topRise - len);
      const span = topRise - botRise;
      if (span < 0.75) continue;

      const driftAmp = wisp.driftAmpFrac * height;
      const maxHw = Math.max(0.75, wisp.halfWidthFrac * height);
      const pt = (s: number) => {
        const riseHere = botRise + span * s;
        const frac = topRise > 0 ? riseHere / topRise : 0;
        const angle = (wisp.life * 0.8 + frac * 0.65) * TAU + wisp.curlPhase;
        return {
          x: bx + Math.sin(angle) * driftAmp * (0.25 + 0.75 * frac),
          y: by - riseHere,
        };
      };

      const p0 = pt(0);
      const p1 = pt(0.35);
      const p2 = pt(0.72);
      const p3 = pt(1);
      const hw1 = maxHw * 0.62;
      const hw2 = maxHw * 0.95;
      const hw3 = maxHw * 0.22;

      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x - hw1, p1.y);
      ctx.lineTo(p2.x - hw2, p2.y);
      ctx.lineTo(p3.x - hw3, p3.y);
      ctx.lineTo(p3.x + hw3, p3.y);
      ctx.lineTo(p2.x + hw2, p2.y);
      ctx.lineTo(p1.x + hw1, p1.y);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }
}
