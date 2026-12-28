import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const travelAssetEntrySchema = z.strictObject({
  id: z.string().min(1),
  generator: z.literal('gemini-nb3'),
  file: z.string().regex(/^\/assets\/travel\/[a-z0-9/._-]+$/),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  alpha: z.boolean(),
  purpose: z.string().min(1),
});

const travelManifestSchema = z.array(travelAssetEntrySchema).length(5);

interface DecodedImageHeader {
  format: 'png' | 'webp';
  width: number;
  height: number;
  alpha: boolean;
}

/**
 * Parses actual dimensions and alpha channel presence directly from PNG or WebP
 * binary file headers without requiring any native image library.
 */
function parseImageHeader(buffer: Buffer): DecodedImageHeader {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 26 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    const chunkType = buffer.toString('ascii', 12, 16);
    if (chunkType !== 'IHDR') {
      throw new Error(`Expected PNG IHDR chunk, found ${chunkType}`);
    }
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    const colorType = buffer[25]!;
    // Color type 4 (grayscale+alpha) or 6 (RGBA); tRNS chunk also implies transparency.
    const hasAlpha = colorType === 4 || colorType === 6 || buffer.includes(Buffer.from('tRNS'));
    return { format: 'png', width, height, alpha: hasAlpha };
  }

  // WebP RIFF container: "RIFF" <size> "WEBP"
  if (
    buffer.length >= 30 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buffer.toString('ascii', 12, 16);

    if (chunk === 'VP8X') {
      const flags = buffer[20]!;
      const alpha = Boolean(flags & 0x10);
      const width = 1 + (buffer[24]! | (buffer[25]! << 8) | (buffer[26]! << 16));
      const height = 1 + (buffer[27]! | (buffer[28]! << 8) | (buffer[29]! << 16));
      return { format: 'webp', width, height, alpha };
    }

    if (chunk === 'VP8 ') {
      // Lossy VP8 bitstream: frame header starts at byte 20, sync code 9D 01 2A at 23..25.
      if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) {
        throw new Error('Invalid VP8 frame sync code');
      }
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      return { format: 'webp', width, height, alpha: false };
    }

    if (chunk === 'VP8L') {
      // Lossless VP8L bitstream: signature byte 0x2F at offset 20.
      if (buffer[20] !== 0x2f) {
        throw new Error('Invalid VP8L signature byte');
      }
      const bits = buffer.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      const alpha = Boolean((bits >> 28) & 1);
      return { format: 'webp', width, height, alpha };
    }

    throw new Error(`Unsupported WebP chunk type: ${chunk}`);
  }

  throw new Error('Unsupported or truncated image binary header');
}

const REQUIRED_ASSET_IDS = [
  'deep-nebula',
  'deep-nebula-compact',
  'spiral-galaxy',
  'edge-galaxy',
  'travel-planet-emblem',
] as const;

const FORBIDDEN_PRIVATE_PATTERNS = [
  /\/workspace\//i,
  /\/home\/[a-z0-9._-]+\//i,
  /\/Users\/[a-z0-9._-]+\//i,
  /[A-Z]:\\/,
  /gemini_api_key/i,
  /service_role/i,
];

describe('Travel Planet NB3 artwork manifest and vendored geo assets', () => {
  const root = process.cwd();
  const pipelineManifestPath = path.resolve(root, 'tools/art-pipeline/travel-manifest.json');
  const publicManifestPath = path.resolve(root, 'public/assets/travel/manifest.json');

  it('keeps tools/art-pipeline/travel-manifest.json and public/assets/travel/manifest.json valid, complete, and identical', () => {
    expect(existsSync(pipelineManifestPath)).toBe(true);
    expect(existsSync(publicManifestPath)).toBe(true);

    const pipelineRaw = readFileSync(pipelineManifestPath, 'utf8');
    const publicRaw = readFileSync(publicManifestPath, 'utf8');

    const pipelineParsed = travelManifestSchema.parse(JSON.parse(pipelineRaw));
    const publicParsed = travelManifestSchema.parse(JSON.parse(publicRaw));

    expect(publicParsed).toEqual(pipelineParsed);

    const ids = pipelineParsed.map((entry) => entry.id);
    for (const requiredId of REQUIRED_ASSET_IDS) {
      expect(ids).toContain(requiredId);
    }

    for (const entry of pipelineParsed) {
      expect(entry.generator).toBe('gemini-nb3');
    }

    for (const pattern of FORBIDDEN_PRIVATE_PATTERNS) {
      expect(pipelineRaw).not.toMatch(pattern);
      expect(publicRaw).not.toMatch(pattern);
    }
  });

  it('verifies every manifest file exists on disk and matches decoded PNG/WebP dimensions and alpha channel', () => {
    const entries = travelManifestSchema.parse(
      JSON.parse(readFileSync(publicManifestPath, 'utf8')),
    );

    for (const entry of entries) {
      const relativeUnderPublic = entry.file.replace(/^\/+/, '');
      const diskPath = path.resolve(root, 'public', relativeUnderPublic);
      expect(existsSync(diskPath), `Missing asset on disk: ${diskPath}`).toBe(true);

      const bytes = readFileSync(diskPath);
      const header = parseImageHeader(bytes);

      expect(header.width, `${entry.id} width mismatch`).toBe(entry.width);
      expect(header.height, `${entry.id} height mismatch`).toBe(entry.height);
      expect(header.alpha, `${entry.id} alpha mismatch`).toBe(entry.alpha);
    }
  });

  it('preserves vendored world-atlas@2.0.2 datasets and third-party license notices', () => {
    const geoFiles = [
      'public/assets/travel/geo/countries-110m.json',
      'public/assets/travel/geo/countries-50m.json',
      'public/assets/travel/geo/LICENSE.world-atlas.txt',
      'docs/THIRD_PARTY_NOTICES.md',
    ];

    for (const rel of geoFiles) {
      expect(existsSync(path.resolve(root, rel)), `Missing ${rel}`).toBe(true);
    }

    const notices = readFileSync(path.resolve(root, 'docs/THIRD_PARTY_NOTICES.md'), 'utf8');
    expect(notices).toContain('world-atlas');
    expect(notices).toContain('2.0.2');
    expect(notices).toContain('ISC');
    expect(notices).toContain('Natural Earth');
    expect(notices).toContain('Public Domain');
    expect(notices).toContain('d3-geo');
    expect(notices).toContain('topojson-client');

    for (const pattern of FORBIDDEN_PRIVATE_PATTERNS) {
      expect(notices).not.toMatch(pattern);
    }
  });
});
