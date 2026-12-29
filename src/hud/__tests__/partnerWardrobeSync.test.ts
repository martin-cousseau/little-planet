import { getHairFrontSheetUrl, getSkinMaskSheetUrl } from '@/data/wardrobeCatalog';
// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyNb3Pixel,
  clearNb3PreviewCache,
  compositeNb3LayerBuffers,
  nb3OutfitCacheKey,
  recolorNb3Pixels,
  resolveNb3RecolorPalette,
  rgbToHsl,
} from '@/engine/nb3OutfitRecolor';
import { NB3_CELL_HEIGHT, NB3_CELL_WIDTH, resolveNb3Presentation } from '@/engine/paperDoll';
import {
  buildCharacterInspectorViewModel,
  CharacterInspectorCard,
} from '@/features/inspector';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { loadCoupleSession, sortSpaceMembers } from '@/lib/coupleSession';
import { createCoupleSync } from '@/lib/coupleSync';
import { parseEquipped } from '@/lib/outfitAdapter';
import type { OutfitConfig } from '@/lib/realtime/interpolation';
import { CoupleRealtimeManager } from '@/lib/realtime/presence';
import { updateMemberOutfit } from '@/lib/supabase/client';
import {
  DEFAULT_OUTFIT,
  useWorldStore,
  WARDROBE_CATALOG,
  type CoupleSession,
  type SpaceMemberSummary,
} from '@/store/worldStore';
import { Nb3CharacterPreview } from '../Nb3CharacterPreview';
import { WardrobeSheet } from '../WardrobeSheet';

// Minimal pure-Node PNG decoder (RGBA 8-bit, standard zlib deflate) so we test
// `recolorNb3Pixels` against the real NB3 character sheets on disk.
function decodePngRgba(filePath: string): { width: number; height: number; data: Uint8ClampedArray } {
  const buf = readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error('Invalid PNG');

  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks: Buffer[] = [];
  let offset = 8;
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const payload = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      colorType = payload[9]!;
    } else if (type === 'IDAT') {
      idatChunks.push(payload);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcStart + x]!;
      const a = x >= bpp ? recon[dstStart + x - bpp]! : 0;
      const b = y > 0 ? recon[dstStart - stride + x]! : 0;
      const c = x >= bpp && y > 0 ? recon[dstStart - stride + x - bpp]! : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 255;
      else if (filter === 2) out = (val + b) & 255;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 255;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 255;
      recon[dstStart + x] = out;
    }
  }

  const data = new Uint8ClampedArray(width * height * 4);
  if (bpp === 4) {
    data.set(recon);
  } else {
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = recon[i * 3]!;
      data[i * 4 + 1] = recon[i * 3 + 1]!;
      data[i * 4 + 2] = recon[i * 3 + 2]!;
      data[i * 4 + 3] = 255;
    }
  }
  return { width, height, data };
}

// In-memory Supabase Realtime mock supporting Presence, Broadcast AND postgres_changes.
const realtimeHarness = vi.hoisted(() => {
  type Handler = (message: Record<string, unknown>) => void;
  const channels = new Set<MockChannel>();

  class MockChannel {
    handlers: Array<{ type: string; filter: Record<string, unknown>; handler: Handler }> = [];
    tracked: unknown = undefined;
    deaf = false;

    constructor(
      readonly name: string,
      readonly presenceKey: string,
    ) {}

    on(type: string, filter: Record<string, unknown>, handler: Handler) {
      this.handlers.push({ type, filter, handler });
      return this;
    }

    fire(type: string, event: string, message: Record<string, unknown>) {
      for (const item of this.handlers) {
        if (item.type === type && (item.filter.event === event || item.filter.event === '*')) {
          item.handler(message);
        }
      }
    }

    presenceState() {
      const peers = [...channels].filter((c) => c.name === this.name && c.tracked);
      return Object.fromEntries(peers.map((c) => [c.presenceKey, [c.tracked]]));
    }

    subscribe(callback?: (status: string) => void) {
      channels.add(this);
      callback?.('SUBSCRIBED');
      return this;
    }

    track(payload: unknown) {
      this.tracked = structuredClone(payload);
      for (const peer of channels) {
        if (peer.name !== this.name) continue;
        peer.fire('presence', 'sync', {});
        peer.fire('presence', 'join', { key: this.presenceKey });
      }
    }

    send({ event, payload }: { event: string; payload: unknown }) {
      for (const peer of channels) {
        if (peer.name !== this.name || peer === this || peer.deaf) continue;
        peer.fire('broadcast', event, { payload: structuredClone(payload) });
      }
    }
  }

  return {
    channels,
    MockChannel,
    emitPostgresChange(
      spaceId: string,
      event: 'INSERT' | 'UPDATE',
      row: Record<string, unknown>,
    ) {
      for (const ch of channels) {
        if (ch.name === `space:${spaceId}:wardrobe`) {
          ch.fire('postgres_changes', event, { new: structuredClone(row) });
        }
      }
    },
  };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    realtime: { setAuth: vi.fn() },
    channel: (name: string, opts?: { config?: { presence?: { key?: string } } }) =>
      new realtimeHarness.MockChannel(name, opts?.config?.presence?.key ?? ''),
    removeChannel: (channel: InstanceType<typeof realtimeHarness.MockChannel>) => {
      realtimeHarness.channels.delete(channel);
    },
  }),
}));

const store = useWorldStore.getState;
const SPACE_ID = '11111111-1111-4111-8111-111111111111';
const WORLD_ID = '22222222-2222-4222-8222-222222222222';
const ME_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PARTNER_A_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PARTNER_B_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeSession(overrides: Partial<CoupleSession> = {}): CoupleSession {
  const memberA: SpaceMemberSummary = {
    userId: PARTNER_A_ID,
    role: 'member',
    joinedAt: '2026-01-01T00:00:00Z',
    displayName: 'Partner Alpha',
    outfit: { ...DEFAULT_OUTFIT, top: 'denim-overshirt', presentation: 'female' },
    outfitRev: 5000,
    online: false,
  };
  return {
    spaceId: SPACE_ID,
    worldId: WORLD_ID,
    userId: ME_ID,
    partnerUserId: PARTNER_A_ID,
    partnerNickname: 'Partner Alpha',
    spawnIndex: 0,
    worlds: [],
    localOutfit: { ...DEFAULT_OUTFIT, top: 'sage-knit', presentation: 'male' },
    partnerOutfit: memberA.outfit,
    wardrobes: {
      [ME_ID]: { top: 'sage-knit', presentation: 'male' },
      [PARTNER_A_ID]: { top: 'denim-overshirt', presentation: 'female' },
    },
    spaceMembers: [memberA],
    outfitRevs: { [ME_ID]: 4000, [PARTNER_A_ID]: 5000 },
    ...overrides,
  };
}

let mounted: Awaited<ReturnType<typeof mount>> | null = null;

beforeEach(() => {
  store().resetStore();
  clearNb3PreviewCache();
  realtimeHarness.channels.clear();
  vi.clearAllMocks();
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// 1. NB3 Recolor Pixel Verification (Real PNG assets)
// ---------------------------------------------------------------------------
describe('nb3OutfitRecolor pixel calibration', () => {
  const malePng = decodePngRgba(
    path.resolve(process.cwd(), 'public/assets/characters/male_nb3_4x3.png'),
  );
  const femalePng = decodePngRgba(
    path.resolve(process.cwd(), 'public/assets/characters/female_nb3_4x3.png'),
  );

  it.each([
    ['male', malePng] as const,
    ['female', femalePng] as const,
  ])(
    'classifies all 4 regions on %s NB3 sheet, changes pixels per outfit slot, and preserves opacity & outlines',
    (presentation, png) => {
      const counts = { skin: 0, hair: 0, top: 0, bottom: 0, none: 0 };
      for (let py = 0; py < png.height; py++) {
        const row = Math.floor(py / NB3_CELL_HEIGHT);
        const ly = py % NB3_CELL_HEIGHT;
        for (let px = 0; px < png.width; px++) {
          const idx = (py * png.width + px) * 4;
          if (png.data[idx + 3]! === 0) continue;
          const [h, s, l] = rgbToHsl(png.data[idx]!, png.data[idx + 1]!, png.data[idx + 2]!);
          counts[classifyNb3Pixel(presentation, px % NB3_CELL_WIDTH, ly, row, h, s, l)] += 1;
        }
      }
      expect(counts.skin).toBeGreaterThan(2500);
      expect(counts.hair).toBeGreaterThan(6000);
      expect(counts.top).toBeGreaterThan(8000);
      expect(counts.bottom).toBeGreaterThan(6000);

      const outfitA: OutfitConfig = {
        presentation,
        skinTone: 'porcelain',
        hairStyle: 'soft-bob',
        hairColor: 'espresso',
        top: 'sage-knit',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      };
      const outfitB: OutfitConfig = {
        presentation,
        skinTone: 'deep-espresso',
        hairStyle: 'soft-bob',
        hairColor: 'honey-blonde',
        top: 'terracotta-hoodie',
        bottom: 'indigo-jeans',
        accessory: 'none',
      };

      const bufA = new Uint8ClampedArray(png.data);
      const bufB = new Uint8ClampedArray(png.data);
      recolorNb3Pixels(bufA, png.width, png.height, resolveNb3RecolorPalette(outfitA));
      recolorNb3Pixels(bufB, png.width, png.height, resolveNb3RecolorPalette(outfitB));

      let changedRgbPixels = 0;
      let alphaDiffs = 0;
      let darkOutlineDiffs = 0;
      for (let i = 0; i < png.data.length; i += 4) {
        if (bufA[i + 3] !== png.data[i + 3] || bufB[i + 3] !== png.data[i + 3]) {
          alphaDiffs += 1;
        }
        const diff =
          Math.abs(bufA[i]! - bufB[i]!) +
          Math.abs(bufA[i + 1]! - bufB[i + 1]!) +
          Math.abs(bufA[i + 2]! - bufB[i + 2]!);
        if (diff > 20) changedRgbPixels += 1;

        if (png.data[i + 3]! === 255) {
          const [, , l] = rgbToHsl(png.data[i]!, png.data[i + 1]!, png.data[i + 2]!);
          if (l < 0.16 && diff > 0) darkOutlineDiffs += 1;
        }
      }

      expect(changedRgbPixels).toBeGreaterThan(20_000);
      expect(alphaDiffs).toBe(0);
      expect(darkOutlineDiffs).toBe(0);
    },
  );

  it('produces distinct recolored pixel bytes for every individual slot change', () => {
    const base: OutfitConfig = { ...DEFAULT_OUTFIT, presentation: 'female' };
    const variants: OutfitConfig[] = [
      { ...base, skinTone: 'deep-espresso' },
      { ...base, hairColor: 'honey-blonde' },
      { ...base, top: 'terracotta-hoodie' },
      { ...base, bottom: 'indigo-jeans' },
    ];
    const renderCell = (outfit: OutfitConfig) => {
      const cell = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
      for (let y = 0; y < NB3_CELL_HEIGHT; y++) {
        const srcRow = y * femalePng.width * 4;
        cell.set(femalePng.data.subarray(srcRow, srcRow + NB3_CELL_WIDTH * 4), y * NB3_CELL_WIDTH * 4);
      }
      return recolorNb3Pixels(cell, NB3_CELL_WIDTH, NB3_CELL_HEIGHT, resolveNb3RecolorPalette(outfit));
    };

    const baseBytes = renderCell(base);
    for (const variant of variants) {
      const nextBytes = renderCell(variant);
      let diffs = 0;
      for (let i = 0; i < baseBytes.length; i += 4) {
        if (
          baseBytes[i] !== nextBytes[i] ||
          baseBytes[i + 1] !== nextBytes[i + 1] ||
          baseBytes[i + 2] !== nextBytes[i + 2]
        ) {
          diffs += 1;
        }
      }
      expect(diffs).toBeGreaterThan(150);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. WardrobeSheet UI Reactivity, Avatar Style Toggle & Preset Preservation
// ---------------------------------------------------------------------------
describe('WardrobeSheet partner reactivity & Avatar style toggle', () => {
  it('switches preview immediately between Me and Partner and updates preview inputs + store on partner edits', async () => {
    store().hydrateSession(makeSession());
    const onOutfitChange = vi.fn();

    mounted = await mount(
      createElement(WardrobeSheet, { onClose: () => {}, onOutfitChange }),
    );

    const preview = () => document.querySelector<HTMLElement>('[aria-label="Live avatar outfit preview"]');
    expect(preview()?.getAttribute('data-nb3-character')).toBe('male');
    expect(preview()?.getAttribute('data-outfit-key')).toBe(
      nb3OutfitCacheKey(store().localPlayer.outfit),
    );
    expect(document.querySelector('canvas')).toBeNull();

    // Switch to Partner tab -> preview switches immediately to Partner's real outfit & female style
    await click(byLabel('Dress Partner Alpha'));
    expect(preview()?.getAttribute('data-nb3-character')).toBe('female');
    expect(preview()?.getAttribute('data-outfit-key')).toBe(
      nb3OutfitCacheKey(store().partner.outfit),
    );

    // Toggle Avatar style -> Male for Partner
    const styleGroup = byLabel('Avatar style');
    const maleStyleBtn = Array.from(styleGroup?.querySelectorAll('button') ?? []).find(
      (btn) => btn.textContent?.trim() === 'Male',
    );
    expect(maleStyleBtn).toBeTruthy();
    await click(maleStyleBtn!);

    expect(store().partner.outfit.presentation).toBe('male');
    expect(store().localPlayer.outfit.presentation).toBe('male');
    expect(preview()?.getAttribute('data-nb3-character')).toBe('male');
    expect(onOutfitChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ presentation: 'male', top: 'denim-overshirt' }),
      'partner',
    );

    // Switch to Tops tab and pick Terracotta Hoodie -> preview & store update immediately
    const topsTab = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (tab) => tab.textContent?.trim() === 'Tops',
    );
    await click(topsTab!);
    const hoodieBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Terracotta Hoodie',
    );
    await click(hoodieBtn!);

    expect(store().partner.outfit.top).toBe('terracotta-hoodie');
    expect(preview()?.getAttribute('data-outfit-key')).toBe(
      nb3OutfitCacheKey(store().partner.outfit),
    );
    expect(onOutfitChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 'terracotta-hoodie', presentation: 'male' }),
      'partner',
    );
  });

  it('preserves presentation in applyOutfitPreset without breaking unset defaults', () => {
    store().setPartnerOutfit({ ...DEFAULT_OUTFIT, presentation: 'female' });
    const preset = WARDROBE_CATALOG.sets[0]!; // Atrium Study (no presentation field)
    store().applyOutfitPreset(preset.id, 'partner');
    expect(store().partner.outfit).toEqual({ ...preset.outfit, presentation: 'female' });
    expect(resolveNb3Presentation(store().partner.outfit)).toBe('female');

    // When presentation is unset, applyOutfitPreset equals preset.outfit exactly.
    store().resetStore();
    store().applyOutfitPreset(preset.id, 'partner');
    expect(store().partner.outfit).toEqual(preset.outfit);
  });

  it('keeps Nb3CharacterPreview SSR contract crisp with no canvas, img, or pixelated class', () => {
    const html = renderToStaticMarkup(
      createElement(Nb3CharacterPreview, {
        presentation: 'female',
        outfit: { ...DEFAULT_OUTFIT, top: 'terracotta-hoodie', presentation: 'female' },
        variant: 'full',
        ariaLabel: 'Live avatar outfit preview',
      }),
    );
    expect(html).toContain('role="img"');
    expect(html).toContain('data-nb3-character="female"');
    expect(html).toContain('data-nb3-variant="full"');
    expect(html).toContain('data-outfit-key=');
    expect(html).not.toContain('<canvas');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('pixelated');
  });

  it('re-renders Nb3CharacterPreview automatically when a hairstyle sheet decodes and when hair style changes', async () => {
    const pendingLoads = new Map<string, { img: Record<string, unknown>; resolve: () => void }>();
    class FakeImage {
      width = 288;
      height = 576;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = async () => {};
      private _src = '';
      get src() {
        return this._src;
      }
      set src(url: string) {
        this._src = url;
        pendingLoads.set(url, {
          img: this as unknown as Record<string, unknown>,
          resolve: () => this.onload?.(),
        });
      }
    }
    vi.stubGlobal('Image', FakeImage);

    const origCreateElement = document.createElement.bind(document);
    const createElementSpy = vi
      .spyOn(document, 'createElement')
      .mockImplementation((tagName: string, options?: ElementCreationOptions) => {
        if (tagName.toLowerCase() === 'canvas') {
          let drawnSrc = '';
          const pixels = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
          const ctx = {
            imageSmoothingEnabled: false,
            clearRect: vi.fn(),
            drawImage: vi.fn((img: { src?: string }) => {
              drawnSrc = img.src ?? '';
              pixels.fill(255);
            }),
            getImageData: () => ({ data: pixels, width: NB3_CELL_WIDTH, height: NB3_CELL_HEIGHT }),
            putImageData: vi.fn(),
          };
          return {
            width: NB3_CELL_WIDTH,
            height: NB3_CELL_HEIGHT,
            getContext: () => ctx,
            toDataURL: () => `data:image/png;base64,${Buffer.from(drawnSrc).toString('base64')}`,
          } as unknown as HTMLCanvasElement;
        }
        return origCreateElement(tagName, options);
      });

    try {
      store().setLocalOutfit({
        ...DEFAULT_OUTFIT,
        presentation: 'male',
        hairStyle: 'wavy-long',
      });
      mounted = await mount(createElement(WardrobeSheet, { onClose: () => {} }));

      const preview = () =>
        document.querySelector<HTMLElement>('[aria-label="Live avatar outfit preview"]');
      const wavyUrl = '/assets/characters/hair/male_wavy_long_nb3_4x3.png';
      const expectedWavyData = `data:image/png;base64,${Buffer.from(wavyUrl).toString('base64')}`;

      // While wavy-long sheet is still pending, the raw fallback already points at the wavy-long sheet.
      expect(preview()?.style.backgroundImage).toContain(wavyUrl);
      expect(pendingLoads.has(wavyUrl)).toBe(true);

      // Once wavy-long finishes decoding, preview re-renders automatically with wavy-long.
      await act(async () => pendingLoads.get(wavyUrl)!.resolve());
      expect(preview()?.style.backgroundImage).toContain(expectedWavyData);

      // Selecting High Bun triggers loading male_high_bun and updates preview once decoded.
      const highBunBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
        (btn) => btn.textContent?.trim() === 'High Bun',
      );
      expect(highBunBtn).toBeTruthy();
      await click(highBunBtn!);

      const highBunUrl = '/assets/characters/hair/male_high_bun_nb3_4x3.png';
      const expectedHighBunData = `data:image/png;base64,${Buffer.from(highBunUrl).toString('base64')}`;
      expect(preview()?.style.backgroundImage).toContain(highBunUrl);
      expect(pendingLoads.has(highBunUrl)).toBe(true);

      await act(async () => pendingLoads.get(highBunUrl)!.resolve());
      expect(preview()?.style.backgroundImage).toContain(expectedHighBunData);
      expect(preview()?.getAttribute('data-nb3-character')).toBe('male');
    } finally {
      createElementSpy.mockRestore();
    }
  });
});

describe('wardrobe preview layers', () => {
  type DrawFault = 'none' | 'until-decoded' | 'first-draw' | 'always';

  /**
   * A browser whose canvases hold the pixels of the real sheets, except where `fault` makes
   * `drawImage` paint nothing. Returns what the preview shows, or null for the raw sheet.
   */
  function stubBrowser(fault: DrawFault) {
    const renders: Uint8ClampedArray[] = [];
    const drawnOnce = new Set<string>();

    class SheetImage {
      width = 288;
      height = 576;
      decoded = false;
      onload: (() => void) | null = null;
      private url = '';
      get src() {
        return this.url;
      }
      set src(url: string) {
        this.url = url;
        queueMicrotask(() => this.onload?.());
      }
      async decode() {
        this.decoded = true;
      }
    }
    vi.stubGlobal('Image', SheetImage);

    const paints = (image: SheetImage) => {
      if (fault === 'always') return false;
      if (fault === 'until-decoded') return image.decoded;
      if (fault === 'none' || drawnOnce.has(image.src)) return true;
      drawnOnce.add(image.src);
      return false;
    };

    const createCanvas = () => {
      const pixels = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
      const noop = () => {};
      const context = {
        clearRect: () => pixels.fill(0),
        drawImage: (image: SheetImage) => {
          if (paints(image)) pixels.set(idleCell(image.src));
        },
        getImageData: () => ({ data: new Uint8ClampedArray(pixels) }),
        putImageData: (image: { data: Uint8ClampedArray }) => pixels.set(image.data),
        // Vector accessories always paint. One pixel in the empty corner stands for them.
        fill: () => pixels.set([1, 2, 3, 255]),
        save: noop, restore: noop, translate: noop, rotate: noop, beginPath: noop,
        moveTo: noop, lineTo: noop, ellipse: noop, stroke: noop,
      };
      return {
        getContext: () => context,
        toDataURL: () => `data:image/png;base64,${renders.push(new Uint8ClampedArray(pixels)) - 1}`,
      };
    };
    const createElementInDom = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(
      (tag: string, options?: ElementCreationOptions) =>
        tag === 'canvas'
          ? (createCanvas() as unknown as HTMLCanvasElement)
          : createElementInDom(tag, options),
    );

    return () => {
      const background = byLabel('Live avatar outfit preview')!.style.backgroundImage;
      const render = /base64,(\d+)/.exec(background);
      return { background, pixels: render ? renders[Number(render[1])]! : null };
    };
  }

  /** The front idle cell of a sheet in `public/`. */
  function idleCell(url: string): Uint8ClampedArray {
    const sheet = decodePngRgba(path.join(process.cwd(), 'public', url));
    const cell = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
    for (let y = 0; y < NB3_CELL_HEIGHT; y++) {
      const start = y * sheet.width * 4;
      cell.set(sheet.data.subarray(start, start + NB3_CELL_WIDTH * 4), y * NB3_CELL_WIDTH * 4);
    }
    return cell;
  }

  /** Asserts that each layer of the avatar is painted, using the redesigned garment sheets. */
  function expectDressed(pixels: Uint8ClampedArray | null, outfit: OutfitConfig, sheetUrl: string) {
    expect(pixels).not.toBeNull();
    const presentation = resolveNb3Presentation(outfit);
    const source = idleCell(sheetUrl);
    const prefix = '/assets/characters/wardrobe/' + presentation;
    const top = idleCell(prefix + '_top_' + outfit.top + '_nb3_4x3.png');
    const bottom = idleCell(prefix + '_bottom_' + outfit.bottom + '_nb3_4x3.png');
    const topSkin = idleCell(getSkinMaskSheetUrl('top', outfit.top, presentation)!);
    const bottomSkin = idleCell(getSkinMaskSheetUrl('bottom', outfit.bottom, presentation)!);
    const hairFrontUrl = getHairFrontSheetUrl(outfit.hairStyle, presentation);
    const hairFront = hairFrontUrl ? idleCell(hairFrontUrl) : null;
    const accessory = idleCell(prefix + '_accessory_' + outfit.accessory + '_nb3_4x3.png');
    const dressed = compositeNb3LayerBuffers(
      { hairBase: source, top, topSkin, bottom, bottomSkin, hairFront, accessory },
      NB3_CELL_WIDTH,
      NB3_CELL_HEIGHT,
      resolveNb3RecolorPalette(outfit),
    ).data;
    const body = recolorNb3Pixels(
      new Uint8ClampedArray(source),
      NB3_CELL_WIDTH,
      NB3_CELL_HEIGHT,
      resolveNb3RecolorPalette(outfit),
    );
    const same = (a: Uint8ClampedArray, b: Uint8ClampedArray, i: number) =>
      [0, 1, 2, 3].every((channel) => a[i + channel] === b[i + channel]);
    const layers = { skin: 0, hair: 0, top: 0, bottom: 0, shoes: 0, accessory: 0 };
    let wrong = 0;
    for (let i = 4; i < source.length; i += 4) {
      if (!same(pixels!, dressed, i)) {
        wrong += 1;
        continue;
      }
      const x = (i / 4) % NB3_CELL_WIDTH;
      const y = Math.floor(i / 4 / NB3_CELL_WIDTH);
      const hsl = rgbToHsl(source[i]!, source[i + 1]!, source[i + 2]!);
      const region = classifyNb3Pixel(presentation, x, y, 0, ...hsl);
      if ((region === 'skin' || region === 'hair') && source[i + 3] !== 0 && same(pixels!, body, i)) {
        layers[region] += 1;
      }
      if (accessory[i + 3] === 255 && same(pixels!, accessory, i)) layers.accessory += 1;
      else if (top[i + 3] === 255 && same(pixels!, top, i)) layers.top += 1;
      else if (bottom[i + 3] === 255 && same(pixels!, bottom, i)) {
        if (y >= 124) layers.shoes += 1;
        else layers.bottom += 1;
      }
    }
    expect(wrong).toBe(0);
    for (const [layer, count] of Object.entries(layers)) {
      expect(count, layer + ' pixels').toBeGreaterThan(80);
    }
    // The NB3 beret replaces the vector beret, whose marker pixel must not be drawn.
    expect([...pixels!.subarray(0, 4)], 'vector accessory').toEqual([...dressed.subarray(0, 4)]);
  }

  const me: OutfitConfig = {
    presentation: 'male',
    skinTone: 'warm-honey',
    hairStyle: 'side-part',
    hairColor: 'chestnut',
    top: 'oat-turtleneck',
    bottom: 'camel-chinos',
    accessory: 'beret',
  };
  const partner: OutfitConfig = { ...me, presentation: 'female', hairStyle: 'wavy-long' };
  const mySheet = '/assets/characters/hair/male_side_part_nb3_4x3.png';
  const partnerSheet = '/assets/characters/hair/female_wavy_long_nb3_4x3.png';

  async function openWardrobe() {
    store().hydrateSession(makeSession({ localOutfit: me, partnerOutfit: partner }));
    mounted = await mount(createElement(WardrobeSheet, { onClose: () => {} }));
    await settle();
  }
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  afterEach(() => vi.restoreAllMocks());

  it.each(['none', 'until-decoded', 'first-draw'] as const)(
    'paints body, hair, clothes and accessory on both tabs (draw fault: %s)',
    async (fault) => {
      const shown = stubBrowser(fault);
      await openWardrobe();
      expectDressed(shown().pixels, me, mySheet);

      await click(byLabel('Dress Partner Alpha'));
      await settle();
      expectDressed(shown().pixels, partner, partnerSheet);

      await click(byLabel('Dress Me'));
      expectDressed(shown().pixels, me, mySheet);
    },
  );

  it('shows the plain sheet, never a lone accessory, when no sheet can be drawn', async () => {
    const shown = stubBrowser('always');
    await openWardrobe();
    expect(shown().pixels).toBeNull();
    expect(shown().background).toContain(mySheet);
  });
});

// ---------------------------------------------------------------------------
// 3. Persistence: updateMemberOutfit RPC Helper, CoupleSync RPC + Broadcast
// ---------------------------------------------------------------------------
describe('partner wardrobe persistence & broadcast', () => {
  it('calls update_member_outfit RPC via updateMemberOutfit helper and unwraps single-row arrays', async () => {
    const requests: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return Response.json([
        {
          user_id: PARTNER_A_ID,
          space_id: SPACE_ID,
          equipped: { top: 'sage-knit', presentation: 'female' },
          presets: [],
          updated_at: '2026-04-01T12:00:00Z',
        },
      ]);
    });

    const saved = await updateMemberOutfit({
      spaceId: SPACE_ID,
      targetUserId: PARTNER_A_ID,
      outfit: { top: 'sage-knit', presentation: 'female' },
    });
    expect(requests).toEqual([
      {
        action: 'rpc',
        name: 'update_member_outfit',
        args: {
          p_space_id: SPACE_ID,
          p_target_user_id: PARTNER_A_ID,
          p_outfit: { top: 'sage-knit', presentation: 'female' },
        },
      },
    ]);
    expect(saved).toMatchObject({
      user_id: PARTNER_A_ID,
      space_id: SPACE_ID,
      equipped: { top: 'sage-knit', presentation: 'female' },
      unlocked_items: [],
    });
  });

  it('persists partner wardrobe change via RPC and broadcasts sendOutfit immediately', async () => {
    store().hydrateSession(makeSession());
    const requests: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      requests.push(body);
      const args = body.args as { p_outfit: Record<string, unknown> };
      return Response.json([
        {
          user_id: PARTNER_A_ID,
          space_id: SPACE_ID,
          equipped: { ...args.p_outfit },
          presets: [],
          updated_at: '2026-04-02T00:00:00Z',
        },
      ]);
    });

    const channel = {
      sendChat: vi.fn(),
      sendEmote: vi.fn(),
      sendOutfit: vi.fn(),
      seedOutfit: vi.fn(),
    };
    const onError = vi.fn();
    const sync = createCoupleSync({ channel: () => channel, onError });

    const nextOutfit: OutfitConfig = {
      ...store().partner.outfit,
      top: 'oat-turtleneck',
      presentation: 'female',
    };
    store().setPartnerOutfit(nextOutfit);
    sync.outfitChanged(nextOutfit, 'partner');
    await new Promise((r) => setTimeout(r, 10));

    expect(channel.sendOutfit).toHaveBeenCalledExactlyOnceWith(PARTNER_A_ID, nextOutfit);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      action: 'rpc',
      name: 'update_member_outfit',
      args: {
        p_space_id: SPACE_ID,
        p_target_user_id: PARTNER_A_ID,
        p_outfit: nextOutfit,
      },
    });
    expect(store().wardrobes[PARTNER_A_ID]).toMatchObject({
      top: 'oat-turtleneck',
      presentation: 'female',
    });
    expect(onError).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 4. Live Sync: Broadcast + Durable postgres_changes + Stale Presence Guard
// ---------------------------------------------------------------------------
describe('live wardrobe sync and presence reconciliation', () => {
  it('updates own avatar immediately on remote partner broadcast and durable postgres_changes', () => {
    store().hydrateSession(makeSession());

    const applyIncoming = (
      targetUserId: string,
      raw: unknown,
      rev: number,
      equipped?: Record<string, string>,
    ) => {
      const fallback =
        targetUserId === ME_ID ? store().localPlayer.outfit : store().partner.outfit;
      store().applyMemberOutfit(targetUserId, parseEquipped(raw, fallback), equipped, rev);
    };

    const managerMe = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: ME_ID,
      displayName: 'Me',
      activity: 'idle',
      outfit: store().localPlayer.outfit,
      outfitRev: 4000,
      initialOutfits: {
        [ME_ID]: { outfit: store().localPlayer.outfit, rev: 4000 },
        [PARTNER_A_ID]: { outfit: store().partner.outfit, rev: 5000 },
      },
      preferredPartnerUserId: PARTNER_A_ID,
      onOutfit: ({ targetUserId, outfit, rev }) => applyIncoming(targetUserId, outfit, rev),
      onWardrobeChange: ({ userId, equipped, rev }) =>
        applyIncoming(userId, equipped, rev, equipped as Record<string, string>),
      now: () => 6000,
    });
    const managerPartner = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: PARTNER_A_ID,
      displayName: 'Partner',
      activity: 'idle',
      outfit: store().partner.outfit,
      outfitRev: 5000,
      now: () => 6500,
    });

    managerMe.connect({
      supabaseUrl: 'https://x.example.test',
      supabaseAnonKey: 'anon',
      accessToken: 'jwt',
    });
    managerPartner.connect({
      supabaseUrl: 'https://x.example.test',
      supabaseAnonKey: 'anon',
      accessToken: 'jwt',
    });

    // Partner edits MY outfit -> my localPlayer.outfit and wardrobes[ME_ID] update immediately
    const dressedMe: OutfitConfig = {
      ...store().localPlayer.outfit,
      top: 'terracotta-hoodie',
      accessory: 'scarf',
      presentation: 'female',
    };
    managerPartner.sendOutfit(ME_ID, dressedMe);
    expect(store().localPlayer.outfit).toEqual(dressedMe);
    expect(store().wardrobes[ME_ID]).toMatchObject({
      top: 'terracotta-hoodie',
      accessory: 'scarf',
      presentation: 'female',
    });

    // Durable postgres_changes UPDATE arrives with newer timestamp -> applies cleanly
    realtimeHarness.emitPostgresChange(SPACE_ID, 'UPDATE', {
      user_id: PARTNER_A_ID,
      space_id: SPACE_ID,
      equipped: { top: 'oat-turtleneck', bottom: 'pleated-skirt', presentation: 'female' },
      updated_at: new Date(9000).toISOString(),
    });
    expect(store().partner.outfit.top).toBe('oat-turtleneck');
    expect(store().partner.outfit.bottom).toBe('pleated-skirt');
    expect(store().spaceMembers[0]?.outfit.top).toBe('oat-turtleneck');

    // Older postgres_changes revision (rev 7000 <= 9000) is deduped and ignored
    realtimeHarness.emitPostgresChange(SPACE_ID, 'UPDATE', {
      user_id: PARTNER_A_ID,
      space_id: SPACE_ID,
      equipped: { top: 'espresso-tee' },
      updated_at: new Date(7000).toISOString(),
    });
    expect(store().partner.outfit.top).toBe('oat-turtleneck');

    managerMe.disconnect();
    managerPartner.disconnect();
  });

  it('prevents stale partner Presence from overwriting a newer persisted outfit seeded at startup', () => {
    const savedPartnerOutfit: OutfitConfig = {
      ...DEFAULT_OUTFIT,
      top: 'terracotta-hoodie',
      presentation: 'female',
    };
    const stalePartnerOutfit: OutfitConfig = {
      ...DEFAULT_OUTFIT,
      top: 'espresso-tee',
      presentation: 'male',
    };
    const onPartnerPresence = vi.fn();
    const onPartnerReceiveOutfit = vi.fn();

    const managerMe = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: ME_ID,
      displayName: 'Me',
      activity: 'idle',
      outfit: DEFAULT_OUTFIT,
      outfitRev: 4000,
      initialOutfits: {
        [PARTNER_A_ID]: { outfit: savedPartnerOutfit, rev: 10_000 },
      },
      preferredPartnerUserId: PARTNER_A_ID,
      onPartnerPresence,
    });
    managerMe.connect({
      supabaseUrl: 'https://x.example.test',
      supabaseAnonKey: 'anon',
      accessToken: 'jwt',
    });

    // Stale partner tab reconnects with an older outfitRev = 5000
    const stalePartner = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: PARTNER_A_ID,
      displayName: 'Partner',
      activity: 'idle',
      outfit: stalePartnerOutfit,
      outfitRev: 5000,
      onOutfit: onPartnerReceiveOutfit,
    });
    stalePartner.connect({
      supabaseUrl: 'https://x.example.test',
      supabaseAnonKey: 'anon',
      accessToken: 'jwt',
    });

    // Local client keeps the newer saved outfit AND pushes it back to the stale partner tab
    expect(onPartnerPresence).toHaveBeenLastCalledWith(
      expect.objectContaining({
        userId: PARTNER_A_ID,
        outfit: savedPartnerOutfit,
        outfitRev: 10_000,
      }),
    );
    expect(onPartnerReceiveOutfit).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUserId: PARTNER_A_ID,
        outfit: savedPartnerOutfit,
        rev: 10_000,
      }),
    );

    managerMe.disconnect();
    stalePartner.disconnect();
  });
});

// ---------------------------------------------------------------------------
// 5. Multi-Member Deterministic Selection, Reload Hydration & Member Switcher
// ---------------------------------------------------------------------------
describe('multi-member spaces (>2 members), deterministic selection & reload hydration', () => {
  it('picks partner deterministically by (joined_at asc, user_id asc) without special-casing dev flags', async () => {
    const SAME_TIME = '2026-01-01T00:00:00Z';
    const sorted = sortSpaceMembers([
      { space_id: SPACE_ID, user_id: PARTNER_B_ID, role: 'member', joined_at: SAME_TIME, partner_nickname: null },
      { space_id: SPACE_ID, user_id: PARTNER_A_ID, role: 'member', joined_at: SAME_TIME, partner_nickname: null },
      { space_id: SPACE_ID, user_id: ME_ID, role: 'owner', joined_at: SAME_TIME, partner_nickname: null },
    ]);
    expect(sorted.map((m) => m.user_id)).toEqual([ME_ID, PARTNER_A_ID, PARTNER_B_ID]);

    // Even if PARTNER_A_ID has `avatar_config: { dev: true }`, selection is purely (joined_at asc, user_id asc).
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const call = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (call.action === 'rpc' && call.name === 'ensure_player_bootstrap') {
        return Response.json({ user_id: ME_ID, space_id: SPACE_ID, world_id: WORLD_ID });
      }
      if (call.table === 'space_members') {
        return Response.json([
          { space_id: SPACE_ID, user_id: PARTNER_B_ID, role: 'member', joined_at: SAME_TIME, partner_nickname: null },
          { space_id: SPACE_ID, user_id: ME_ID, role: 'owner', joined_at: SAME_TIME, partner_nickname: null },
          { space_id: SPACE_ID, user_id: PARTNER_A_ID, role: 'member', joined_at: SAME_TIME, partner_nickname: null },
        ]);
      }
      if (call.table === 'profiles') {
        return Response.json([
          { id: ME_ID, display_name: 'Player One', avatar_config: { presentation: 'male' } },
          { id: PARTNER_A_ID, display_name: 'Player Two', avatar_config: { dev: true, presentation: 'female' } },
          { id: PARTNER_B_ID, display_name: 'Player Three', avatar_config: { presentation: 'male' } },
        ]);
      }
      if (call.table === 'wardrobe_state') {
        return Response.json([
          { user_id: ME_ID, equipped: { top: 'sage-knit' }, updated_at: '2026-02-01T00:00:00Z' },
          { user_id: PARTNER_A_ID, equipped: { top: 'terracotta-hoodie' }, updated_at: '2026-02-02T00:00:00Z' },
          { user_id: PARTNER_B_ID, equipped: { top: 'oat-turtleneck' }, updated_at: '2026-02-03T00:00:00Z' },
        ]);
      }
      return Response.json([{ id: WORLD_ID }]);
    });

    const loaded = await loadCoupleSession();
    expect(loaded.session.partnerUserId).toBe(PARTNER_A_ID);
    expect(loaded.session.localOutfit.top).toBe('sage-knit');
    expect(loaded.session.partnerOutfit).toMatchObject({
      top: 'terracotta-hoodie',
      presentation: 'female',
    });
    expect(loaded.session.spaceMembers?.map((m) => [m.userId, m.outfit.top])).toEqual([
      [PARTNER_A_ID, 'terracotta-hoodie'],
      [PARTNER_B_ID, 'oat-turtleneck'],
    ]);
    expect(loaded.outfitRevs).toEqual({
      [ME_ID]: Date.parse('2026-02-01T00:00:00Z'),
      [PARTNER_A_ID]: Date.parse('2026-02-02T00:00:00Z'),
      [PARTNER_B_ID]: Date.parse('2026-02-03T00:00:00Z'),
    });

    // Render WardrobeSheet -> Partner tab shows member switcher WITHOUT any "Dev" tag
    store().hydrateSession(loaded.session);
    mounted = await mount(createElement(WardrobeSheet, { onClose: () => {} }));
    await click(byLabel('Dress Partner'));

    const switcher = byLabel('Choose member to dress');
    expect(switcher).not.toBeNull();
    expect(switcher?.textContent).toContain('Player Two');
    expect(switcher?.textContent).toContain('Player Three');
    expect(switcher?.textContent).not.toMatch(/\bDev\b/);

    // Clicking Player Three switches partnerUserId & partner.outfit immediately
    const playerThreeBtn = Array.from(switcher?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Player Three'),
    );
    await click(playerThreeBtn!);
    expect(store().partnerUserId).toBe(PARTNER_B_ID);
    expect(store().partner.outfit.top).toBe('oat-turtleneck');
  });

  it('prefers the selected partner in Presence when multiple co-members are online', () => {
    const onPartnerPresence = vi.fn();
    const me = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: ME_ID,
      displayName: 'Me',
      activity: 'idle',
      outfit: DEFAULT_OUTFIT,
      preferredPartnerUserId: PARTNER_A_ID,
      onPartnerPresence,
    });
    const partnerB = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: PARTNER_B_ID,
      displayName: 'B',
      activity: 'studying',
      outfit: { ...DEFAULT_OUTFIT, top: 'oat-turtleneck' },
    });
    const partnerA = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: PARTNER_A_ID,
      displayName: 'A',
      activity: 'gym',
      outfit: { ...DEFAULT_OUTFIT, top: 'sage-knit' },
    });

    const creds = {
      supabaseUrl: 'https://x.example.test',
      supabaseAnonKey: 'anon',
      accessToken: 'jwt',
    };
    me.connect(creds);
    // Partner B connects first, but preferredPartnerUserId is Partner A -> should stay null
    partnerB.connect(creds);
    expect(onPartnerPresence).toHaveBeenLastCalledWith(null);

    // Partner A connects -> selected immediately
    partnerA.connect(creds);
    expect(onPartnerPresence).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: PARTNER_A_ID, activity: 'gym' }),
    );

    // Switching preferred partner to Partner B immediately emits Partner B's presence
    me.setPreferredPartnerUserId(PARTNER_B_ID);
    expect(onPartnerPresence).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: PARTNER_B_ID, activity: 'studying' }),
    );

    me.disconnect();
    partnerA.disconnect();
    partnerB.disconnect();
  });
});

// ---------------------------------------------------------------------------
// 6. Character Inspector passes outfit to NB3 preview and reacts live
// ---------------------------------------------------------------------------
describe('CharacterInspectorCard outfit forwarding', () => {
  it('passes outfit & presentation into Nb3CharacterPreview and reacts live while open', async () => {
    const initialOutfit: OutfitConfig = {
      ...DEFAULT_OUTFIT,
      top: 'sage-knit',
      presentation: 'male',
    };
    store().hydrateSession(makeSession({ partnerOutfit: initialOutfit }));

    function LiveInspectorHarness() {
      const liveOutfit = useWorldStore((s) => s.partner.outfit);
      const viewModel = buildCharacterInspectorViewModel({
        target: 'partner',
        displayName: 'Partner Alpha',
        online: true,
        outfit: liveOutfit,
        viewerUserId: ME_ID,
        partnerUserId: PARTNER_A_ID,
        today: '2026-04-01',
        data: { checkins: [], goals: [], gymSessions: [] },
      });
      return createElement(CharacterInspectorCard, { viewModel, onClose: () => {} });
    }

    mounted = await mount(createElement(LiveInspectorHarness));

    const sprite = () =>
      document.querySelector<HTMLElement>('[data-testid="inspector-avatar"] [data-nb3-character]');
    expect(sprite()?.getAttribute('data-nb3-character')).toBe('male');
    expect(sprite()?.getAttribute('data-outfit-key')).toBe(nb3OutfitCacheKey(initialOutfit));

    // Mutate store while inspector stays open -> preview updates immediately
    const nextOutfit: OutfitConfig = {
      ...initialOutfit,
      top: 'terracotta-hoodie',
      presentation: 'female',
    };
    store().applyMemberOutfit(PARTNER_A_ID, nextOutfit, undefined, 99_000);
    await new Promise((r) => setTimeout(r, 10));

    expect(sprite()?.getAttribute('data-nb3-character')).toBe('female');
    expect(sprite()?.getAttribute('data-outfit-key')).toBe(nb3OutfitCacheKey(nextOutfit));
  });
});

// ---------------------------------------------------------------------------
// 7. Migration 007 SQL Hygiene & Membership Verification
// ---------------------------------------------------------------------------
describe('007_partner_wardrobe_sync.sql audit', () => {
  const raw = readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/007_partner_wardrobe_sync.sql'),
    'utf8',
  );
  const sql = raw
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();

  it('defines SECURITY DEFINER update_member_outfit with locked search_path, scalar auth.uid, and caller+target membership checks', () => {
    expect(sql).toContain('create or replace function public.update_member_outfit(');
    expect(sql).toContain('security definer');
    expect(sql).toContain('set search_path = public');
    // Scalar subquery only — never bare auth.uid()
    expect(sql).toContain('(select auth.uid())');
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');

    // Checks both caller and target belong to p_space_id
    expect(sql).toContain('from public.space_members');
    expect(sql).toContain('m.user_id = v_caller');
    expect(sql).toContain('m.user_id = p_target_user_id');

    // Merges only allowlisted outfit slots into wardrobe_state.equipped and syncs profiles.avatar_config
    for (const slot of ['skintone', 'hairstyle', 'haircolor', 'top', 'bottom', 'accessory', 'presentation']) {
      expect(sql).toContain(`'${slot}'`);
    }
    expect(sql).toContain('insert into public.wardrobe_state');
    expect(sql).toContain('on conflict (user_id) do update');
    expect(sql).toContain('update public.profiles');
    expect(sql).toContain('avatar_config');
    expect(sql).not.toContain('unlocked_items');

    // Grants & revokes
    expect(sql).toMatch(
      /revoke all on function public\.update_member_outfit\(uuid, uuid, jsonb\) from public, anon, authenticated;/,
    );
    expect(sql).toMatch(
      /grant execute on function public\.update_member_outfit\(uuid, uuid, jsonb\) to authenticated/,
    );

    // Realtime publication & replica identity full (idempotent)
    expect(sql).toContain('alter table public.wardrobe_state replica identity full;');
    expect(sql).toContain('pg_publication_tables');
    expect(sql).toContain('alter publication supabase_realtime add table public.wardrobe_state');
  });

  it('contains zero hardcoded UUIDs, emails, or personal identifiers', () => {
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
  });
});
