import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const footprintSchema = z.object({
  w: z.number().positive(),
  d: z.number().positive(),
  h: z.number().positive(),
});

const manifestSchema = z.object({
  phase: z.literal(0),
  style: z.object({
    tier: z.literal('studio_64'),
    petTier: z.literal('quad_pet_64'),
    outlineHex: z.literal('#2b1d20'),
    scalePxPerMeter: z.literal(32),
  }),
  paperDoll: z.object({
    baseBodies: z.array(z.object({ id: z.string(), cells: z.literal(56) })).length(1),
    starterOutfits: z.array(z.object({ id: z.string(), label: z.string() })).length(2),
  }),
  pets: z.array(z.object({ id: z.string(), species: z.string() })).length(2),
  atriumShell: z.object({
    cleanPlate: z.string(),
    topOverlay: z.string(),
    gridTiles: z.object({ width: z.literal(24), height: z.literal(20) }),
  }),
  furniture: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        zone: z.string(),
        footprint: footprintSchema,
        surfaceHeight: z.number().nonnegative().optional(),
        stationModule: z.string().optional(),
      }),
    )
    .length(15),
});

describe('Phase 0 nb3-pixel-craft pilot art manifest', () => {
  it('matches the exact Phase 0 Pilot Gate deliverable counts and schema', () => {
    const manifestPath = path.resolve(process.cwd(), 'tools/art-pipeline/manifest.json');
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const parsed = manifestSchema.parse(raw);

    expect(parsed.paperDoll.baseBodies).toHaveLength(1);
    expect(parsed.paperDoll.starterOutfits).toHaveLength(2);
    expect(parsed.pets).toHaveLength(2);
    expect(parsed.furniture).toHaveLength(15);
  });
});
