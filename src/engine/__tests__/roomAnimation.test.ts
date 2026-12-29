import { describe, expect, it } from 'vitest';
import { CHANGE_MARGIN } from '../modularHubArt';
import type { PixelContext } from '../paperDoll';
import {
  buildAnimatedRecords, computeAnimatedEnvelope, FLICKER_MAX_RADIUS_SCALE, isAnimatedPlacement,
  resolveUvToWorld, roomAnimationSchema, sampleRoomAnimation, stablePhaseFromId, STEAM_WISPS_PER_POINT,
  type RoomAnimationConfig,
} from '../roomAnimation';
import { RoomAnimationPainter } from '../roomAnimationPaint';
import type { MapObjectPlacement } from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';

function makePlacement(
  id: string,
  animation: RoomAnimationConfig,
  overrides: Partial<MapObjectPlacement> = {},
): MapObjectPlacement {
  const sprite = overrides.sprite ?? { left: 100, top: 80, width: 80, height: 120 };
  const pitch = overrides.pitch ?? 0;
  const shift = sprite.width * pitch;
  const screenBounds = overrides.screenBounds ?? {
    left: sprite.left,
    right: sprite.left + sprite.width,
    top: sprite.top + Math.min(0, shift),
    bottom: sprite.top + sprite.height + Math.max(0, shift),
  };
  return {
    id,
    assetId: 'prop',
    spriteUrl: 'prop.webp',
    levelId: 'ground',
    layer: 'world',
    anchor: 'bottom_center',
    flipX: false,
    solid: false,
    shadow: 'none',
    aabb: { xMin: 0, xMax: 1, yMin: 0, yMax: 1, zMin: 0, zMax: 1 },
    sprite,
    pitch,
    screenBounds,
    animation,
    ...overrides,
  };
}

describe('roomAnimationSchema', () => {
  it('accepts valid configurations for all four animation variants', () => {
    const valid = [
      { kind: 'flicker', points: [[0.52, 0.73]], radius: 0.16, periodMs: 900 },
      { kind: 'flicker', points: [[0.31, 0.31], [0.7, 0.14]], radius: 0.5, periodMs: 15_000 },
      { kind: 'steam', points: [[0.04, 0.56]], rise: 0.28, periodMs: 3100 },
      { kind: 'pendant', pivot: [0.5, 0], amplitude: 0.018, periodMs: 5800, radius: 0.32 },
      { kind: 'foliage', pivot: [0.5, 0.85], amplitude: 0.009, periodMs: 7400 },
      { kind: 'foliage', pivot: [0.5, 0.08], amplitude: 0.016, periodMs: 5400, hanging: true },
    ];
    for (const entry of valid) {
      expect(roomAnimationSchema.safeParse(entry).success, JSON.stringify(entry)).toBe(true);
    }
  });

  it.each<[string, unknown]>([
    ['unknown kind', { kind: 'glow', points: [[0.5, 0.5]], radius: 0.2, periodMs: 1000 }],
    ['extra field', { kind: 'flicker', points: [[0.5, 0.5]], radius: 0.2, periodMs: 1000, extra: true }],
    ['empty points', { kind: 'flicker', points: [], radius: 0.2, periodMs: 1000 }],
    ['three points', { kind: 'steam', points: [[0.1, 0.1], [0.5, 0.5], [0.9, 0.9]], rise: 0.2, periodMs: 1000 }],
    ['UV below 0', { kind: 'flicker', points: [[-0.01, 0.5]], radius: 0.2, periodMs: 1000 }],
    ['UV above 1', { kind: 'steam', points: [[0.5, 1.01]], rise: 0.2, periodMs: 1000 }],
    ['NaN UV', { kind: 'pendant', pivot: [Number.NaN, 0], amplitude: 0.02, periodMs: 4000, radius: 0.2 }],
    ['Infinity radius', { kind: 'flicker', points: [[0.5, 0.5]], radius: Infinity, periodMs: 1000 }],
    ['period below 500', { kind: 'flicker', points: [[0.5, 0.5]], radius: 0.2, periodMs: 499 }],
    ['period above 15000', { kind: 'flicker', points: [[0.5, 0.5]], radius: 0.2, periodMs: 15_001 }],
    ['non-integer period', { kind: 'flicker', points: [[0.5, 0.5]], radius: 0.2, periodMs: 1200.5 }],
    ['zero radius', { kind: 'flicker', points: [[0.5, 0.5]], radius: 0, periodMs: 1000 }],
    ['radius > 0.5', { kind: 'pendant', pivot: [0.5, 0], amplitude: 0.02, periodMs: 4000, radius: 0.51 }],
    ['zero rise', { kind: 'steam', points: [[0.5, 0.5]], rise: 0, periodMs: 2000 }],
    ['rise > 0.6', { kind: 'steam', points: [[0.5, 0.5]], rise: 0.61, periodMs: 2000 }],
    ['zero amplitude', { kind: 'foliage', pivot: [0.5, 0.5], amplitude: 0, periodMs: 5000 }],
    ['amplitude > 0.04', { kind: 'foliage', pivot: [0.5, 0.5], amplitude: 0.041, periodMs: 5000 }],
    ['upright foliage pivot at 0', { kind: 'foliage', pivot: [0.5, 0], amplitude: 0.01, periodMs: 5000 }],
    ['hanging foliage pivot at 1', { kind: 'foliage', pivot: [0.5, 1], amplitude: 0.01, periodMs: 5000, hanging: true }],
  ])('rejects %s', (_label, input) => {
    expect(roomAnimationSchema.safeParse(input).success).toBe(false);
  });
});

describe('phase stability, periodicity, extrema and long-pause stability', () => {
  it('assigns deterministic staggered phases in [0, 1) from stable prop IDs', () => {
    const ids = ['pendant_0', 'pendant_1', 'pendant_2', 'ivy_east_0', 'ivy_east_1', 'ivy_east_2'];
    const phases = ids.map(stablePhaseFromId);
    expect(ids.map(stablePhaseFromId)).toEqual(phases);
    for (const p of phases) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThan(1);
    }
    expect(new Set(phases).size).toBe(ids.length);
  });

  const configs: readonly [string, RoomAnimationConfig][] = [
    ['flicker', { kind: 'flicker', points: [[0.31, 0.31], [0.7, 0.14]], radius: 0.25, periodMs: 1150 }],
    ['steam', { kind: 'steam', points: [[0.04, 0.56]], rise: 0.3, periodMs: 3100 }],
    ['pendant', { kind: 'pendant', pivot: [0.5, 0], amplitude: 0.02, periodMs: 5800, radius: 0.32 }],
    ['foliage-upright', { kind: 'foliage', pivot: [0.5, 0.42], amplitude: 0.015, periodMs: 6400 }],
    ['foliage-hanging', { kind: 'foliage', pivot: [0.5, 0.08], amplitude: 0.016, periodMs: 5400, hanging: true }],
  ];

  it.each(configs)('is strictly periodic with zero drift after long pauses for %s', (id, config) => {
    const placement = makePlacement(id, config);
    const record = buildAnimatedRecords([placement]).get(placement)!;
    const period = config.periodMs;

    for (const t of [0, 137, period * 0.33, period * 0.75]) {
      const base = sampleRoomAnimation(record, t, false);
      const nextPeriod = sampleRoomAnimation(record, t + period, false);
      const farFuture = sampleRoomAnimation(record, t + 100_000 * period, false);
      expect(nextPeriod).toEqual(base);
      expect(farFuture).toEqual(base);
    }
  });

  it('keeps sampled extrema within documented limits and makes steam wraps invisible', () => {
    const flickerCfg: RoomAnimationConfig = { kind: 'flicker', points: [[0.5, 0.7]], radius: 0.16, periodMs: 1000 };
    const steamCfg: RoomAnimationConfig = { kind: 'steam', points: [[0.28, 0.17]], rise: 0.34, periodMs: 2000 };
    const pendantCfg: RoomAnimationConfig = { kind: 'pendant', pivot: [0.5, 0], amplitude: 0.018, periodMs: 4000, radius: 0.32 };
    const foliageCfg: RoomAnimationConfig = { kind: 'foliage', pivot: [0.5, 0.42], amplitude: 0.014, periodMs: 5000 };

    const records = buildAnimatedRecords([
      makePlacement('f', flickerCfg),
      makePlacement('s', steamCfg),
      makePlacement('p', pendantCfg),
      makePlacement('l', foliageCfg),
    ]);
    const [fRec, sRec, pRec, lRec] = [...records.values()] as const;

    let maxPendantEx = 0;
    let maxFoliageEx = 0;
    for (let step = 0; step < 200; step++) {
      const fSample = sampleRoomAnimation(fRec!, step * 5, false);
      if (fSample.kind === 'flicker') {
        for (const g of fSample.glows) {
          expect(g.alpha).toBeGreaterThanOrEqual(0.17);
          expect(g.alpha).toBeLessThanOrEqual(0.43);
          expect(g.radiusFrac).toBeLessThanOrEqual(flickerCfg.radius * FLICKER_MAX_RADIUS_SCALE + 1e-9);
        }
      }

      const sSample = sampleRoomAnimation(sRec!, step * 10, false);
      if (sSample.kind === 'steam') {
        expect(sSample.wisps).toHaveLength(STEAM_WISPS_PER_POINT);
        for (const w of sSample.wisps) {
          expect(w.alpha).toBeGreaterThanOrEqual(0);
          expect(w.alpha).toBeLessThanOrEqual(0.42 + 1e-9);
          expect(w.riseFrac).toBeGreaterThanOrEqual(0);
          expect(w.riseFrac).toBeLessThanOrEqual(steamCfg.rise + 1e-9);
          if (w.life < 0.01 || w.life > 0.99) {
            expect(w.alpha).toBeLessThan(0.001);
          }
        }
      }

      const pSample = sampleRoomAnimation(pRec!, step * 20, false);
      if (pSample.kind === 'pendant') {
        maxPendantEx = Math.max(maxPendantEx, Math.abs(pSample.excursionFrac));
        expect(Math.abs(pSample.excursionFrac)).toBeLessThanOrEqual(pendantCfg.amplitude + 1e-9);
      }

      const lSample = sampleRoomAnimation(lRec!, step * 25, false);
      if (lSample.kind === 'foliage') {
        maxFoliageEx = Math.max(maxFoliageEx, Math.abs(lSample.excursionFrac));
        expect(Math.abs(lSample.excursionFrac)).toBeLessThanOrEqual(foliageCfg.amplitude + 1e-9);
      }
    }

    expect(maxPendantEx).toBeGreaterThan(pendantCfg.amplitude * 0.95);
    expect(maxFoliageEx).toBeGreaterThan(foliageCfg.amplitude * 0.85);
  });

  it('produces identical reduced-motion samples at distant times with zero oscillation or steam', () => {
    const items = [
      makePlacement('f', { kind: 'flicker', points: [[0.5, 0.7]], radius: 0.16, periodMs: 900 }),
      makePlacement('s', { kind: 'steam', points: [[0.2, 0.3]], rise: 0.3, periodMs: 3000 }),
      makePlacement('p', { kind: 'pendant', pivot: [0.5, 0], amplitude: 0.02, periodMs: 5000, radius: 0.3 }),
      makePlacement('l', { kind: 'foliage', pivot: [0.5, 0.85], amplitude: 0.01, periodMs: 7000 }),
    ];
    const records = [...buildAnimatedRecords(items).values()];
    for (const rec of records) {
      expect(isAnimatedPlacement(rec.placement)).toBe(true);
      const t0 = sampleRoomAnimation(rec, 0, true);
      const t1 = sampleRoomAnimation(rec, 4_321, true);
      const t2 = sampleRoomAnimation(rec, 999_999_999, true);
      expect(t1).toEqual(t0);
      expect(t2).toEqual(t0);
      if (t0.kind === 'steam') expect(t0.wisps).toEqual([]);
      if (t0.kind === 'pendant') {
        expect(t0.shear).toBe(0);
        expect(t0.excursionFrac).toBe(0);
        expect(t0.glow.alpha).toBeGreaterThan(0);
      }
      if (t0.kind === 'foliage') {
        expect(t0.shear).toBe(0);
        expect(t0.excursionFrac).toBe(0);
      }
      if (t0.kind === 'flicker') {
        expect(t0.glows[0]!.alpha).toBeGreaterThan(0);
      }
    }
  });
});

describe('mirroring, pitch, and conservative paint envelopes across scales', () => {
  it('resolves UVs identically to mirrored and pitched sprite transforms', () => {
    const base = makePlacement('p', { kind: 'flicker', points: [[0.2, 0.4]], radius: 0.2, periodMs: 1000 }, {
      sprite: { left: 50, top: 40, width: 100, height: 200 },
      flipX: false,
      pitch: -0.25,
    });
    const flipped = makePlacement('p', base.animation!, {
      sprite: base.sprite,
      flipX: true,
      pitch: 0.25,
    });

    expect(resolveUvToWorld(base, 0.2, 0.4)).toEqual({
      x: 50 + 20,
      y: 40 + 80 + 20 * -0.25,
    });
    expect(resolveUvToWorld(flipped, 0.2, 0.4)).toEqual({
      x: 50 + 80,
      y: 40 + 80 + 80 * 0.25,
    });

    const envBase = computeAnimatedEnvelope(base, base.animation!);
    const envFlipped = computeAnimatedEnvelope(flipped, flipped.animation!);
    expect(envBase.left).toBeLessThanOrEqual(base.screenBounds.left);
    expect(envFlipped.right).toBeGreaterThanOrEqual(flipped.screenBounds.right);
  });

  it('keeps every painted pixel inside the snapped conservative envelope across variants, mirrors, pitch, and scales', () => {
    const img = pixelImage('prop.webp', 64, 96, () => [120, 180, 90, 255]);
    const cases: readonly { name: string; placement: MapObjectPlacement }[] = [
      {
        name: 'flicker',
        placement: makePlacement('fireplace', { kind: 'flicker', points: [[0.52, 0.73]], radius: 0.16, periodMs: 900 }),
      },
      {
        name: 'flicker-candles-flipped',
        placement: makePlacement(
          'candles',
          { kind: 'flicker', points: [[0.31, 0.31], [0.7, 0.14]], radius: 0.26, periodMs: 1150 },
          { flipX: true },
        ),
      },
      {
        name: 'steam-flipped',
        placement: makePlacement(
          'espresso',
          { kind: 'steam', points: [[0.04, 0.56]], rise: 0.34, periodMs: 3100 },
          { flipX: true },
        ),
      },
      {
        name: 'pendant-pitched',
        placement: makePlacement(
          'pendant_0',
          { kind: 'pendant', pivot: [0.5, 0], amplitude: 0.035, periodMs: 5800, radius: 0.35 },
          { pitch: -0.15 },
        ),
      },
      {
        name: 'foliage-upright',
        placement: makePlacement(
          'tree',
          { kind: 'foliage', pivot: [0.5, 0.42], amplitude: 0.035, periodMs: 6000 },
        ),
      },
      {
        name: 'foliage-hanging-flipped',
        placement: makePlacement(
          'ivy',
          { kind: 'foliage', pivot: [0.5, 0.08], amplitude: 0.035, periodMs: 5400, hanging: true },
          { flipX: true },
        ),
      },
    ];

    const painter = new RoomAnimationPainter(createPixelCanvas);
    for (const scale of [0.5, 1, 2]) {
      const origin = { originX: 40, originY: 40 };
      const canvasW = Math.ceil(360 * scale);
      const canvasH = Math.ceil(360 * scale);

      for (const { name, placement } of cases) {
        const record = buildAnimatedRecords([placement]).get(placement)!;
        const env = record.envelope;
        const devLeft = Math.floor(env.left * scale - CHANGE_MARGIN) + origin.originX;
        const devRight = Math.ceil(env.right * scale + CHANGE_MARGIN) + origin.originX;
        const devTop = Math.floor(env.top * scale - CHANGE_MARGIN) + origin.originY;
        const devBottom = Math.ceil(env.bottom * scale + CHANGE_MARGIN) + origin.originY;

        const target = {
          left: Math.round(placement.sprite.left * scale),
          top: Math.round(placement.sprite.top * scale),
          width: Math.round((placement.sprite.left + placement.sprite.width) * scale) - Math.round(placement.sprite.left * scale),
          height: Math.round((placement.sprite.top + placement.sprite.height) * scale) - Math.round(placement.sprite.top * scale),
        };

        for (let k = 0; k < 8; k++) {
          const canvas = new PixelCanvas(canvasW, canvasH);
          const ctx = canvas.getContext() as unknown as PixelContext;
          const sample = sampleRoomAnimation(record, (k / 8) * record.config.periodMs, false);
          painter.paintAnimatedSprite(ctx, img, target, origin, placement.flipX, placement.pitch, sample);

          let outside = 0;
          let inside = 0;
          for (let y = 0; y < canvasH; y++) {
            for (let x = 0; x < canvasW; x++) {
              const alpha = canvas.pixels[(y * canvasW + x) * 4 + 3]!;
              if (alpha === 0) continue;
              if (x < devLeft || x >= devRight || y < devTop || y >= devBottom) outside++;
              else inside++;
            }
          }
          expect(inside, `${name} scale=${scale} k=${k} drew pixels`).toBeGreaterThan(0);
          expect(outside, `${name} scale=${scale} k=${k} stayed inside envelope`).toBe(0);
        }
      }
    }
  });

  it('draws bounded warm glow via circle fallback when offscreen glow scratch is unavailable', () => {
    const img = pixelImage('prop.webp', 32, 32, () => [30, 30, 30, 255]);
    const placement = makePlacement('fireplace', { kind: 'flicker', points: [[0.5, 0.5]], radius: 0.4, periodMs: 900 }, {
      sprite: { left: 20, top: 20, width: 64, height: 64 },
    });
    const record = buildAnimatedRecords([placement]).get(placement)!;
    const sample = sampleRoomAnimation(record, 250, false);

    const canvas = new PixelCanvas(120, 120);
    const ctx = canvas.getContext() as unknown as PixelContext;
    const painter = new RoomAnimationPainter(() => null);
    painter.paintAnimatedSprite(ctx, img, { left: 20, top: 20, width: 64, height: 64 }, { originX: 0, originY: 0 }, false, 0, sample);

    // Center pixel should be warmed above the dark gray base sprite by the amber fallback circle.
    const center = canvas.at(52, 52);
    expect(center[0]!).toBeGreaterThan(50);
    expect(center[0]!).toBeGreaterThan(center[2]!);
  });
});
