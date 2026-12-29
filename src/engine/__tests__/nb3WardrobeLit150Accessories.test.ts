import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  getCatalogItem,
  getCatalogItemsBySlot,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { drawDoll } from '@/hud/PaperDoll';
import { ACCESSORIES } from '@/hud/paperDollArt';
import { fromEngineOutfit, parseEquipped, toEngineOutfit, toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';

const ITEMS = [
  {
    id: 'glowing-pocket-console',
    slot: 'accessory',
    group: 'it',
    label: 'Glowing Pocket Console',
    presentations: ['male', 'female'],
    minFramePixels: 250,
    maxInteriorHolesPerFrame: 0,
  },
  {
    id: 'stickered-laptop-clutch',
    slot: 'accessory',
    group: 'it',
    label: 'Stickered Laptop Clutch',
    presentations: ['male', 'female'],
    minFramePixels: 500,
    maxInteriorHolesPerFrame: 0,
  },
  {
    id: 'silk-evening-bowtie',
    slot: 'accessory',
    group: 'formal',
    label: 'Silk Evening Bowtie',
    presentations: ['male'],
    minFramePixels: 50,
    maxInteriorHolesPerFrame: 4,
  },
] as const;

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

function countComponentsAndHoles(
  patch: Uint8ClampedArray,
  row: number,
  col: number,
): { components: number; interiorHoles: number } {
  const w = 96;
  const h = 144;
  const opaque = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = ((row * h + y) * 288 + col * w + x) * 4;
      if (patch[i + 3]! > 0) opaque[y * w + x] = 1;
    }
  }

  // 8-connected components of opaque pixels
  const visited = new Uint8Array(w * h);
  let components = 0;
  const queue = new Int32Array(w * h);
  for (let idx = 0; idx < w * h; idx++) {
    if (!opaque[idx] || visited[idx]) continue;
    components++;
    let head = 0;
    let tail = 0;
    visited[idx] = 1;
    queue[tail++] = idx;
    while (head < tail) {
      const cur = queue[head++]!;
      const cy = Math.floor(cur / w);
      const cx = cur % w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const ny = cy + dy;
          const nx = cx + dx;
          if (ny < 0 || ny >= h || nx < 0 || nx >= w) continue;
          const nIdx = ny * w + nx;
          if (opaque[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }
  }

  // 4-connected flood-fill of transparent pixels from cell border to detect interior holes
  const outside = new Uint8Array(w * h);
  let head = 0;
  let tail = 0;
  const pushBorder = (y: number, x: number) => {
    const idx = y * w + x;
    if (!opaque[idx] && !outside[idx]) {
      outside[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < w; x++) {
    pushBorder(0, x);
    pushBorder(h - 1, x);
  }
  for (let y = 0; y < h; y++) {
    pushBorder(y, 0);
    pushBorder(y, w - 1);
  }
  while (head < tail) {
    const cur = queue[head++]!;
    const cy = Math.floor(cur / w);
    const cx = cur % w;
    for (const [dy, dx] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ] as const) {
      const ny = cy + dy;
      const nx = cx + dx;
      if (ny < 0 || ny >= h || nx < 0 || nx >= w) continue;
      const nIdx = ny * w + nx;
      if (!opaque[nIdx] && !outside[nIdx]) {
        outside[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    }
  }
  let interiorHoles = 0;
  for (let idx = 0; idx < w * h; idx++) {
    if (!opaque[idx] && !outside[idx]) interiorHoles++;
  }
  return { components, interiorHoles };
}

describe('LIT-150 NB3 accessories (console, laptop clutch, silk bowtie)', () => {
  for (const item of ITEMS) {
    it('declares no skinMaskSheets for ' + item.id, () => {
      const catalogEntry = getCatalogItem('accessory', item.id);
      expect(catalogEntry).not.toBeNull();
      expect(catalogEntry?.skinMaskSheets).toBeUndefined();
    });

    for (const presentation of ['male', 'female'] as const) {
      if (!(item.presentations as readonly string[]).includes(presentation)) {
        it('does not offer ' + item.id + ' to ' + presentation, () => {
          expect(getLayerSheetUrl(item.slot, item.id, presentation)).toBeNull();
          const list = getCatalogItemsBySlot(item.slot, item.group, undefined, presentation);
          expect(list.find((candidate) => candidate.id === item.id)).toBeUndefined();
        });
        continue;
      }

      it('offers, saves and restores ' + item.id + ' for ' + presentation, () => {
        const entry = getCatalogItemsBySlot(item.slot, item.group, undefined, presentation).find(
          (candidate) => candidate.id === item.id,
        );
        expect(entry?.presentations).toEqual(item.presentations);
        expect(entry?.label).toBe(item.label);

        const outfit = { ...DEFAULT_OUTFIT, presentation, [item.slot]: item.id };
        expect(validateEquippedOutfit(outfit)[item.slot]).toBe(item.id);
        const engine = toEngineOutfit(outfit);
        const url =
          '/assets/characters/wardrobe/' +
          presentation +
          '_' +
          item.slot +
          '_' +
          item.id +
          '_nb3_4x3.png';
        expect(getLayerSheetUrl(item.slot, item.id, presentation)).toBe(url);
        expect(resolveNb3OutfitLayerUrls(engine, presentation)[item.slot]).toBe(url);
        expect(parseEquipped(toEquipped(outfit))[item.slot]).toBe(item.id);
        expect(fromEngineOutfit(engine)[item.slot]).toBe(item.id);
      });

      it('draws clean single-component ' + item.id + ' in every frame for ' + presentation, async () => {
        const outfit = { ...DEFAULT_OUTFIT, presentation, [item.slot]: item.id };
        const engine = toEngineOutfit(outfit);
        const urls = resolveNb3OutfitLayerUrls(engine, presentation);
        const path = urls[item.slot]!;
        const metadata = await sharp(readFileSync('public' + path)).metadata();
        expect([metadata.width, metadata.height]).toEqual([288, 576]);
        const patch = await load(path);
        const result = compositeNb3LayerBuffers(
          { hairBase: await load(urls.hairBase!), [item.slot]: patch },
          288,
          576,
          resolveNb3RecolorPalette(engine, presentation),
        );
        expect(result.appliedLayers).toContain(item.slot);

        let opaque = 0;
        let visible = 0;
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 3; col++) {
            let framePixels = 0;
            for (let y = 0; y < 144; y++) {
              for (let x = 0; x < 96; x++) {
                const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
                if (patch[i + 3] === 0) continue;
                framePixels++;
                if (patch[i + 3] !== 255) continue;
                opaque++;
                if (
                  result.data[i] === patch[i] &&
                  result.data[i + 1] === patch[i + 1] &&
                  result.data[i + 2] === patch[i + 2]
                ) {
                  visible++;
                }
              }
            }
            const frame = 'frame ' + row + ',' + col;
            expect(framePixels, frame).toBeGreaterThanOrEqual(item.minFramePixels);
            const { components, interiorHoles } = countComponentsAndHoles(patch, row, col);
            expect(components, frame).toBe(1);
            expect(interiorHoles, frame).toBeLessThanOrEqual(item.maxInteriorHolesPerFrame);
          }
        }
        expect(visible / opaque).toBeGreaterThan(0.95);
      });
    }

    it('has distinct paper-doll artwork for ' + item.id, () => {
      const art = ACCESSORIES[item.id];
      expect(art).toBeDefined();
      expect(art!.rows.trim().length).toBeGreaterThan(0);
      for (const [id, other] of Object.entries(ACCESSORIES)) {
        if (id !== item.id) expect(other.rows).not.toBe(art!.rows);
      }
      const before = drawDoll({ ...DEFAULT_OUTFIT, accessory: 'none' });
      const after = drawDoll({ ...DEFAULT_OUTFIT, accessory: item.id });
      expect(Array.from(after)).not.toEqual(Array.from(before));
    });
  }
});
