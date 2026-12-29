// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getCatalogItemsBySlot,
  getCatalogSets,
  WARDROBE_GROUP_LABELS,
  WARDROBE_GROUPS,
} from '@/data/wardrobeCatalog';
import { clearNb3PreviewCache } from '@/engine/nb3OutfitRecolor';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { DEFAULT_OUTFIT, useWorldStore } from '@/store/worldStore';
import { WardrobeSheet } from '../WardrobeSheet';

const store = useWorldStore.getState;
let mounted: Awaited<ReturnType<typeof mount>> | null = null;

function findTab(label: string): HTMLButtonElement {
  const tab = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
    (el) => el.textContent?.trim() === label,
  );
  if (!tab) throw new Error(`Tab not found: ${label}`);
  return tab;
}

function findButton(label: string, root: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
    (el) => el.textContent?.trim() === label,
  );
}

beforeEach(() => {
  store().resetStore();
  clearNb3PreviewCache();
  vi.clearAllMocks();
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});

describe('WardrobeSheet catalog-driven tabs, group filters & Short Curls (LIT-151)', () => {
  it('lists Short Curls in Body & Hair, selects it cleanly, and resolves the dedicated sheet for each presentation', async () => {
    store().setLocalOutfit({ ...DEFAULT_OUTFIT, presentation: 'female' });
    const onOutfitChange = vi.fn();
    mounted = await mount(createElement(WardrobeSheet, { onClose: () => {}, onOutfitChange }));

    const shortCurlsBtn = findButton('Short Curls');
    expect(shortCurlsBtn).toBeDefined();
    await click(shortCurlsBtn!);

    expect(store().localPlayer.outfit.hairStyle).toBe('short-curly');
    expect(shortCurlsBtn!.getAttribute('aria-pressed')).toBe('true');
    expect(onOutfitChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ hairStyle: 'short-curly', presentation: 'female' }),
      'me',
    );

    const preview = () =>
      document.querySelector<HTMLElement>('[aria-label="Live avatar outfit preview"]');
    expect(preview()?.style.backgroundImage).toContain(
      '/assets/characters/hair/female_short_curly_nb3_4x3.png',
    );

    // Switching Avatar style to Male keeps short-curly selected and shows its male sheet
    const styleGroup = byLabel('Avatar style')!;
    const maleBtn = findButton('Male', styleGroup)!;
    await click(maleBtn);
    expect(store().localPlayer.outfit.hairStyle).toBe('short-curly');
    expect(store().localPlayer.outfit.presentation).toBe('male');
    expect(preview()?.style.backgroundImage).toContain(
      '/assets/characters/hair/male_short_curly_nb3_4x3.png',
    );
  });

  it('drives Tops, Bottoms, Accessories, and Sets from wardrobeCatalog.ts with group filtering', async () => {
    mounted = await mount(createElement(WardrobeSheet, { onClose: () => {} }));

    const tabChecks = [
      { tab: 'Tops', slot: 'top' as const, pickLabel: 'Denim Overshirt', storeKey: 'top' as const, expectedId: 'denim-overshirt' },
      { tab: 'Bottoms', slot: 'bottom' as const, pickLabel: 'Indigo Jeans', storeKey: 'bottom' as const, expectedId: 'indigo-jeans' },
      { tab: 'Accessories', slot: 'accessory' as const, pickLabel: 'Wool Beret', storeKey: 'accessory' as const, expectedId: 'beret' },
    ];

    for (const check of tabChecks) {
      await click(findTab(check.tab));

      const filterBar = byLabel('Filter by style group');
      expect(filterBar).not.toBeNull();
      // Default selection is All
      expect(findButton('All', filterBar!)?.getAttribute('aria-pressed')).toBe('true');
      for (const group of WARDROBE_GROUPS) {
        expect(findButton(WARDROBE_GROUP_LABELS[group], filterBar!)).toBeDefined();
      }

      // Every catalog item offered for the default (male) presentation is shown under All
      const expectedItems = getCatalogItemsBySlot(check.slot, undefined, undefined, 'male');
      for (const item of expectedItems) {
        expect(findButton(item.label)).toBeDefined();
      }
      if (check.slot === 'top') {
        expect(findButton('Dinner Jacket')).toBeDefined();
        expect(findButton('Structured Blazer')).toBeUndefined();
      }

      // Filtering by Classic keeps classic items visible
      await click(findButton('Classic', filterBar!)!);
      expect(findButton('Classic', filterBar!)?.getAttribute('aria-pressed')).toBe('true');
      expect(findButton(check.pickLabel)).toBeDefined();

      // Selecting an item updates the store
      await click(findButton(check.pickLabel)!);
      expect(store().localPlayer.outfit[check.storeKey]).toBe(check.expectedId);

      // Formal: male sees male formal tops and bottoms only; accessories have no Formal items yet
      await click(findButton('Formal', filterBar!)!);
      expect(findButton(check.pickLabel)).toBeUndefined();
      if (check.slot === 'top') {
        expect(findButton('Dinner Jacket')).toBeDefined();
        expect(findButton('Structured Blazer')).toBeUndefined();
        expect(findButton('Velvet Wrap Dress')).toBeUndefined();
      } else if (check.slot === 'bottom') {
        expect(findButton('Pressed Tuxedo Trousers')).toBeDefined();
        expect(findButton('Midi Pleated Skirt')).toBeUndefined();
      } else {
        const emptyStatus = document.querySelector('[role="status"]');
        expect(emptyStatus?.textContent).toContain('Formal');
      }
    }

    // Switching to Sets resets the group filter back to All and shows all catalog sets
    await click(findTab('Sets'));
    const setsFilterBar = byLabel('Filter by style group')!;
    expect(findButton('All', setsFilterBar)?.getAttribute('aria-pressed')).toBe('true');

    for (const set of getCatalogSets()) {
      const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes(set.label),
      );
      expect(btn, `Missing set button for ${set.label}`).toBeDefined();
    }

    // Filtering Sets to Creative shows empty state cleanly
    await click(findButton('Creative', setsFilterBar)!);
    expect(document.querySelector('[role="status"]')?.textContent).toContain('Creative');

    // Back to All -> clicking Gallery Stroll applies the set
    await click(findButton('All', setsFilterBar)!);
    const galleryBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Gallery Stroll'),
    )!;
    await click(galleryBtn);
    expect(store().localPlayer.outfit.top).toBe('oat-turtleneck');
    expect(store().localPlayer.outfit.bottom).toBe('pleated-skirt');
    expect(store().localPlayer.outfit.accessory).toBe('beret');
  });

  it('validates unknown equipped IDs safely when rendering WardrobeSheet', async () => {
    store().setLocalOutfit({
      skinTone: 'warm-ivory',
      hairStyle: 'unknown-future-hair',
      hairColor: 'espresso',
      top: 'removed-top-id',
      bottom: 'removed-bottom-id',
      accessory: 'removed-accessory-id',
    });

    mounted = await mount(createElement(WardrobeSheet, { onClose: () => {} }));

    // Summary falls back cleanly to valid catalog items instead of displaying raw broken IDs
    const dialog = byLabel('Wardrobe')!;
    expect(dialog.textContent).toContain('Cream Cardigan and Charcoal Trousers');
    expect(dialog.textContent).not.toContain('removed-top-id');

    // Body & Hair falls back to Soft Bob as selected
    expect(findButton('Soft Bob')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('hides items not offered for the avatar presentation and falls back when switching', async () => {
    store().setLocalOutfit({ ...DEFAULT_OUTFIT, presentation: 'female', top: 'dinner-jacket' });
    mounted = await mount(createElement(WardrobeSheet, { onClose: () => {} }));

    // A male-only jacket stored on a female avatar renders as the safe fallback top.
    const dialog = byLabel('Wardrobe')!;
    expect(dialog.textContent).toContain('Cream Cardigan');
    expect(dialog.textContent).not.toContain('Dinner Jacket');

    await click(findTab('Tops'));
    expect(findButton('Structured Blazer')).toBeDefined();
    expect(findButton('Dinner Jacket')).toBeUndefined();

    await click(findTab('Body & Hair'));
    const styleGroup = byLabel('Avatar style')!;
    await click(findButton('Male', styleGroup)!);
    await click(findTab('Tops'));
    expect(findButton('Dinner Jacket')).toBeDefined();
    expect(findButton('Structured Blazer')).toBeUndefined();
  });

  it('lets the player pick two-tone saddle boots and return to default footwear', async () => {
    mounted = await mount(createElement(WardrobeSheet, { onClose: () => {} }));
    await click(findTab('Shoes'));
    expect(findButton('Default')?.getAttribute('aria-pressed')).toBe('true');
    expect(findButton('Two-Tone Saddle Boots')).toBeDefined();

    await click(findButton('Two-Tone Saddle Boots')!);
    expect(store().localPlayer.outfit.shoes).toBe('two-tone-saddle-boots');
    expect(findButton('Two-Tone Saddle Boots')?.getAttribute('aria-pressed')).toBe('true');

    await click(findButton('Default')!);
    expect(store().localPlayer.outfit.shoes).toBe('none');
    expect(findButton('Default')?.getAttribute('aria-pressed')).toBe('true');
  });
});
