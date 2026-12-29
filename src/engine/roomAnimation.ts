import { z } from 'zod';
import type { MapObjectPlacement, ScreenBounds } from './types';

/**
 * Pure data model, validation, deterministic phase, periodic sampling, and
 * conservative repaint envelopes for ambient room animations.
 *
 * Every animation is sampled purely from `(record, nowMs, reducedMotion)` using
 * modular arithmetic so long pauses or background tabs never drift or jump.
 */

const TAU = Math.PI * 2;

const finite = z.number();
const uvAxis = finite.min(0).max(1);
const uvPoint = z.tuple([uvAxis, uvAxis]);
const periodMs = z.int().min(500).max(15_000);
const radius = finite.gt(0).max(0.5);
const rise = finite.gt(0).max(0.6);
const amplitude = finite.gt(0).max(0.04);

const flickerAnimationSchema = z.strictObject({
  kind: z.literal('flicker'),
  points: z.array(uvPoint).min(1).max(2),
  radius,
  periodMs,
});

const steamAnimationSchema = z.strictObject({
  kind: z.literal('steam'),
  points: z.array(uvPoint).min(1).max(2),
  rise,
  periodMs,
});

const pendantAnimationSchema = z.strictObject({
  kind: z.literal('pendant'),
  pivot: uvPoint,
  amplitude,
  periodMs,
  radius,
});

const foliageAnimationSchema = z.strictObject({
  kind: z.literal('foliage'),
  pivot: uvPoint,
  amplitude,
  periodMs,
  /** True for vines/ivy hanging downward from a top rail mount instead of growing upward from a pot/base. */
  hanging: z.boolean().optional(),
});

export const roomAnimationSchema = z
  .discriminatedUnion('kind', [
    flickerAnimationSchema,
    steamAnimationSchema,
    pendantAnimationSchema,
    foliageAnimationSchema,
  ])
  .superRefine((anim, ctx) => {
    if (anim.kind !== 'foliage') return;
    if (anim.hanging ? anim.pivot[1] >= 1 : anim.pivot[1] <= 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['pivot', 1],
        message: 'Foliage pivot must leave a non-zero swaying region',
      });
    }
  });

type DeepReadonly<T> = T extends object
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;

export type RoomAnimationConfig = DeepReadonly<z.infer<typeof roomAnimationSchema>>;

/** Lower-rim local UV for warm pendant lamp pools (in unmirrored sprite space). */
export const PENDANT_GLOW_UV: readonly [number, number] = [0.5, 0.94];
/** Maximum radius multiplier applied during flicker breathing. */
export const FLICKER_MAX_RADIUS_SCALE = 1.02;
/** Maximum radius multiplier applied to pendant warm pools. */
export const PENDANT_MAX_RADIUS_SCALE = 1.0;
/** Number of staggered wisps emitted per steam point. */
export const STEAM_WISPS_PER_POINT = 2;
/** Maximum horizontal drift of a steam wisp as a fraction of its total rise height. */
export const STEAM_DRIFT_RATIO = 0.16;
/** Maximum half-width of a steam wisp as a fraction of its total rise height. */
export const STEAM_MAX_HALF_WIDTH_RATIO = 0.14;
/** Minimum world-pixel steam padding so small props stay inside conservative envelopes. */
export const STEAM_MIN_PAD_PX = 3;

export interface RoomAnimationFrame {
  readonly nowMs: number;
  readonly reducedMotion: boolean;
}

export interface AnimatedPropRecord {
  readonly placement: MapObjectPlacement;
  readonly config: RoomAnimationConfig;
  readonly phase: number;
  /** Precomputed conservative world-pixel repaint envelope covering original art + max effect reach. */
  readonly envelope: ScreenBounds;
}

export interface FlickerGlowSample {
  readonly u: number;
  readonly v: number;
  /** Radius as a fraction of rendered sprite width. */
  readonly radiusFrac: number;
  readonly alpha: number;
}

export interface SteamWispSample {
  readonly u: number;
  readonly v: number;
  /** Lifetime progress in [0, 1). */
  readonly life: number;
  /** Peak vertical displacement above emission point, as a fraction of sprite height. */
  readonly riseFrac: number;
  /** Length of the visible wisp ribbon along Y, as a fraction of sprite height. */
  readonly lengthFrac: number;
  /** Lateral sinusoidal drift amplitude, as a fraction of sprite height. */
  readonly driftAmpFrac: number;
  /** Phase angle in radians for the lateral curl of this wisp. */
  readonly curlPhase: number;
  /** Peak half-width of the wisp ribbon, as a fraction of sprite height. */
  readonly halfWidthFrac: number;
  readonly alpha: number;
}

export type RoomAnimationSample =
  | {
      readonly kind: 'flicker';
      readonly glows: readonly FlickerGlowSample[];
    }
  | {
      readonly kind: 'steam';
      readonly wisps: readonly SteamWispSample[];
    }
  | {
      readonly kind: 'pendant';
      readonly pivot: readonly [number, number];
      /** Horizontal shear `dx / dy` in local sprite space around `pivot[1]`. */
      readonly shear: number;
      /** Signed excursion at the furthest edge as a fraction of sprite height. */
      readonly excursionFrac: number;
      readonly glow: FlickerGlowSample;
    }
  | {
      readonly kind: 'foliage';
      readonly pivot: readonly [number, number];
      readonly hanging: boolean;
      /** Horizontal shear `dx / dy` in local sprite space around `pivot[1]`. */
      readonly shear: number;
      /** Signed excursion at the furthest swaying edge as a fraction of sprite height. */
      readonly excursionFrac: number;
    };

/** Shared cache-eligibility predicate: animated map objects stay out of all static caches. */
export function isAnimatedPlacement(placement: MapObjectPlacement | undefined): boolean {
  return placement?.animation !== undefined;
}

/** Deterministic FNV-1a phase in `[0, 1)` from a stable prop ID so sibling props naturally stagger. */
export function stablePhaseFromId(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x1_0000_0000;
}

function cyclePhase(nowMs: number, periodMsValue: number, phaseOffset: number): number {
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const wrapped = ((safeNow % periodMsValue) + periodMsValue) % periodMsValue;
  const raw = wrapped / periodMsValue + phaseOffset;
  return raw - Math.floor(raw);
}

/** Resolves an unmirrored normalized sprite UV `(u, v)` to world pixels, matching `drawObject`. */
export function resolveUvToWorld(
  placement: Pick<MapObjectPlacement, 'sprite' | 'flipX' | 'pitch'>,
  u: number,
  v: number,
): { x: number; y: number } {
  const { sprite, flipX, pitch = 0 } = placement;
  const effU = flipX ? 1 - u : u;
  const dx = effU * sprite.width;
  return {
    x: sprite.left + dx,
    y: sprite.top + v * sprite.height + dx * pitch,
  };
}

function expandBounds(a: ScreenBounds, b: ScreenBounds): ScreenBounds {
  return {
    left: Math.min(a.left, b.left),
    right: Math.max(a.right, b.right),
    top: Math.min(a.top, b.top),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

/**
 * Computes a conservative world-pixel paint envelope for an animated placement:
 * union of the original sprite bounds, maximum sway excursion, maximum glow halo,
 * and maximum steam reach (invariant across motion vs reduced-motion modes).
 */
export function computeAnimatedEnvelope(
  placement: MapObjectPlacement,
  config: RoomAnimationConfig,
): ScreenBounds {
  const sb = placement.screenBounds;
  const { width: w, height: h } = placement.sprite;
  const pitch = placement.pitch ?? 0;
  const absPitch = Math.abs(pitch);
  let env: ScreenBounds = { left: sb.left, right: sb.right, top: sb.top, bottom: sb.bottom };

  switch (config.kind) {
    case 'flicker': {
      const r = config.radius * FLICKER_MAX_RADIUS_SCALE * w;
      for (const [u, v] of config.points) {
        const pt = resolveUvToWorld(placement, u, v);
        env = expandBounds(env, {
          left: pt.x - r,
          right: pt.x + r,
          top: pt.y - r,
          bottom: pt.y + r,
        });
      }
      return env;
    }
    case 'steam': {
      const risePx = config.rise * h;
      const hReach = risePx * (STEAM_DRIFT_RATIO + STEAM_MAX_HALF_WIDTH_RATIO) + STEAM_MIN_PAD_PX;
      const vPad = risePx * STEAM_MAX_HALF_WIDTH_RATIO + STEAM_MIN_PAD_PX;
      for (const [u, v] of config.points) {
        const pt = resolveUvToWorld(placement, u, v);
        env = expandBounds(env, {
          left: pt.x - hReach,
          right: pt.x + hReach,
          top: pt.y - risePx - vPad,
          bottom: pt.y + vPad,
        });
      }
      return env;
    }
    case 'pendant': {
      const ex = config.amplitude * h;
      const exY = absPitch * ex;
      env = expandBounds(env, {
        left: sb.left - ex,
        right: sb.right + ex,
        top: sb.top - exY,
        bottom: sb.bottom + exY,
      });
      const glowPt = resolveUvToWorld(placement, PENDANT_GLOW_UV[0], PENDANT_GLOW_UV[1]);
      const r = config.radius * PENDANT_MAX_RADIUS_SCALE * w;
      env = expandBounds(env, {
        left: glowPt.x - ex - r,
        right: glowPt.x + ex + r,
        top: glowPt.y - exY - r,
        bottom: glowPt.y + exY + r,
      });
      return env;
    }
    case 'foliage': {
      const ex = config.amplitude * h;
      const exY = absPitch * ex;
      return expandBounds(env, {
        left: sb.left - ex,
        right: sb.right + ex,
        top: sb.top - exY,
        bottom: sb.bottom + exY,
      });
    }
  }
}

/** Builds immutable animation records keyed by placement identity for a layout's animated objects. */
export function buildAnimatedRecords(
  objects: readonly MapObjectPlacement[],
): ReadonlyMap<MapObjectPlacement, AnimatedPropRecord> {
  const records = new Map<MapObjectPlacement, AnimatedPropRecord>();
  for (const placement of objects) {
    const config = placement.animation;
    if (!config) continue;
    records.set(placement, {
      placement,
      config,
      phase: stablePhaseFromId(placement.id),
      envelope: computeAnimatedEnvelope(placement, config),
    });
  }
  return records;
}

/** Purely samples an animated prop at monotonic `nowMs`, respecting `reducedMotion`. */
export function sampleRoomAnimation(
  record: AnimatedPropRecord,
  nowMs: number,
  reducedMotion: boolean,
): RoomAnimationSample {
  const { config, phase } = record;

  switch (config.kind) {
    case 'flicker': {
      if (reducedMotion) {
        return {
          kind: 'flicker',
          glows: config.points.map(([u, v]) => ({
            u,
            v,
            radiusFrac: config.radius * 0.92,
            alpha: 0.22,
          })),
        };
      }
      const glows: FlickerGlowSample[] = config.points.map(([u, v], i) => {
        const p = cyclePhase(nowMs, config.periodMs, phase + i * 0.37);
        const w1 = Math.sin(p * TAU);
        const w2 = Math.sin((p * 2 + 0.31 + i * 0.19) * TAU);
        const wave = 0.65 * w1 + 0.35 * w2;
        return {
          u,
          v,
          radiusFrac: config.radius * (0.94 + 0.08 * wave),
          alpha: 0.30 + 0.12 * wave,
        };
      });
      return { kind: 'flicker', glows };
    }

    case 'steam': {
      if (reducedMotion) {
        return { kind: 'steam', wisps: [] };
      }
      const wisps: SteamWispSample[] = [];
      for (let pi = 0; pi < config.points.length; pi++) {
        const [u, v] = config.points[pi]!;
        for (let wi = 0; wi < STEAM_WISPS_PER_POINT; wi++) {
          const life = cyclePhase(nowMs, config.periodMs, phase + pi * 0.29 + wi * 0.5);
          const env = Math.sin(Math.PI * life);
          const alpha = 0.42 * env * env;
          const riseFrac = life * config.rise;
          const lengthFrac = config.rise * (0.28 + 0.34 * Math.sin(Math.PI * life));
          const driftAmpFrac = config.rise * STEAM_DRIFT_RATIO;
          const curlPhase = (wi === 0 ? 0 : Math.PI) + pi * 1.1;
          const halfWidthFrac = config.rise * STEAM_MAX_HALF_WIDTH_RATIO * (0.55 + 0.45 * life);
          wisps.push({
            u,
            v,
            life,
            riseFrac,
            lengthFrac,
            driftAmpFrac,
            curlPhase,
            halfWidthFrac,
            alpha,
          });
        }
      }
      return { kind: 'steam', wisps };
    }

    case 'pendant': {
      if (reducedMotion) {
        return {
          kind: 'pendant',
          pivot: config.pivot,
          shear: 0,
          excursionFrac: 0,
          glow: {
            u: PENDANT_GLOW_UV[0],
            v: PENDANT_GLOW_UV[1],
            radiusFrac: config.radius * 0.92,
            alpha: 0.18,
          },
        };
      }
      const p = cyclePhase(nowMs, config.periodMs, phase);
      const sway = Math.sin(p * TAU);
      const spanFrac = Math.max(config.pivot[1], 1 - config.pivot[1]);
      const excursionFrac = sway * config.amplitude;
      const shear = excursionFrac / spanFrac;
      const glowWave = Math.sin((p * 2 + 0.15) * TAU);
      return {
        kind: 'pendant',
        pivot: config.pivot,
        shear,
        excursionFrac,
        glow: {
          u: PENDANT_GLOW_UV[0],
          v: PENDANT_GLOW_UV[1],
          radiusFrac: config.radius * (0.96 + 0.04 * glowWave),
          alpha: 0.24 + 0.05 * glowWave,
        },
      };
    }

    case 'foliage': {
      const hanging = Boolean(config.hanging);
      if (reducedMotion) {
        return {
          kind: 'foliage',
          pivot: config.pivot,
          hanging,
          shear: 0,
          excursionFrac: 0,
        };
      }
      const p = cyclePhase(nowMs, config.periodMs, phase);
      const wave = 0.82 * Math.sin(p * TAU) + 0.18 * Math.sin((p * 2 + 0.23) * TAU);
      const spanFrac = hanging ? 1 - config.pivot[1] : config.pivot[1];
      const excursionFrac = wave * config.amplitude;
      const shear = (hanging ? 1 : -1) * (excursionFrac / spanFrac);
      return {
        kind: 'foliage',
        pivot: config.pivot,
        hanging,
        shear,
        excursionFrac,
      };
    }
  }
}
