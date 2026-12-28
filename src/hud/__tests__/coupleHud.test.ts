import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveNb3Presentation } from '@/engine/paperDoll';
import { useWorldStore } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';
import { Nb3CharacterPreview } from '../Nb3CharacterPreview';
import { WardrobeSheet } from '../WardrobeSheet';

afterEach(() => {
  useWorldStore.getState().resetStore();
});

// Server rendering reads the store's initial state, which is the local preview.
describe('couple controls', () => {
  it('names the partner in the top-bar HUD pill without exposing a rename control', () => {
    const html = renderToStaticMarkup(createElement(EspressoHud));
    expect(html).toContain('aria-label="Partner: Local demo"');
    expect(html).toContain('Partner');
    expect(html).not.toContain('aria-label="Rename');
    expect(html).not.toContain('aria-label="Partner nickname"');
    expect(html).not.toContain('<input');
  });

  it('keeps top-bar hub switcher, coin pill, partner presence, and wardrobe button while limiting rename to the wardrobe', () => {
    const topBarHtml = renderToStaticMarkup(createElement(EspressoHud));
    expect(topBarHtml).toContain('data-testid="coin-hud-pill"');
    expect(topBarHtml).toContain('aria-label="Switch world hub:');
    expect(topBarHtml).toContain('aria-label="Partner: Local demo"');
    expect(topBarHtml).toContain('aria-label="Open wardrobe"');
    expect(topBarHtml).not.toContain('aria-label="Rename');
    expect(topBarHtml).not.toContain('aria-label="Partner nickname"');
    expect(topBarHtml).not.toContain('<input');

    const wardrobeHtml = renderToStaticMarkup(createElement(WardrobeSheet, { onClose: () => {} }));
    expect(wardrobeHtml).toContain('aria-label="Rename Partner"');
  });

  it('opens the wardrobe on Me, with the partner one tap away, and renders a crisp NB3 character preview', () => {
    const html = renderToStaticMarkup(createElement(WardrobeSheet, { onClose: () => {} }));
    expect(html).toMatch(/aria-pressed="true" aria-label="Dress Me"/);
    expect(html).toMatch(/aria-pressed="false" aria-label="Dress Partner"/);
    expect(html).toContain('aria-label="Rename Partner"');
    // Uses crisp NB3 character sprite preview (not pixelated procedural PaperDoll canvas).
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Live avatar outfit preview"');
    expect(html).toContain('/assets/characters/hair/male_soft_bob_nb3_4x3.png');
    expect(html).not.toContain('<canvas');
    expect(html).not.toContain('pixelated');

    // Resolves female NB3 sheet for store outfits with explicit female presentation or pleated-skirt;
    // picking wavy-long hair alone never switches a male/unset avatar to female.
    expect(resolveNb3Presentation({ hairStyle: 'wavy-long', bottom: 'charcoal-trousers' })).toBe('male');
    const femalePres = resolveNb3Presentation({
      presentation: 'female',
      hairStyle: 'wavy-long',
      bottom: 'charcoal-trousers',
    });
    expect(femalePres).toBe('female');
    expect(resolveNb3Presentation({ hairStyle: 'soft-bob', bottom: 'pleated-skirt' })).toBe('female');
    const femaleHtml = renderToStaticMarkup(
      createElement(Nb3CharacterPreview, {
        presentation: femalePres,
        variant: 'full',
        ariaLabel: 'Live avatar outfit preview',
      }),
    );
    expect(femaleHtml).toContain('/assets/characters/female_nb3_4x3.png');
    expect(femaleHtml).toContain('data-nb3-character="female"');
    expect(femaleHtml).toContain('background-size:300% 400%');
    expect(femaleHtml).toContain('background-position:0% 0%');
  });

  it('collapses chat into a single bottom-right icon and omits the top-right emote button', () => {
    const html = renderToStaticMarkup(createElement(EspressoHud));
    expect(html).toContain('aria-expanded="false" aria-label="Open wardrobe"');
    expect(html).not.toContain('aria-label="Open emote picker"');
    expect(html).toContain('aria-expanded="false" aria-label="Open chat"');
    expect(html).not.toContain('aria-label="Chat bubble message"');
    expect(html).not.toContain('role="dialog"');
  });

  it('toggles retractable chat state cleanly via the world store', () => {
    const store = useWorldStore.getState();
    expect(store.activeSheet).toBe('none');
    store.setActiveSheet('chat');
    expect(useWorldStore.getState().activeSheet).toBe('chat');
    store.setActiveSheet('none');
    expect(useWorldStore.getState().activeSheet).toBe('none');
  });
});
