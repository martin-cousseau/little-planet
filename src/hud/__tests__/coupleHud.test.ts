import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EspressoHud } from '../EspressoHud';
import { WardrobeSheet } from '../WardrobeSheet';

// Server rendering reads the store's initial state, which is the local preview.
describe('couple controls', () => {
  it('names the partner and offers a rename in the HUD pill', () => {
    const html = renderToStaticMarkup(createElement(EspressoHud));
    expect(html).toContain('aria-label="Partner: Local demo"');
    expect(html).toContain('aria-label="Rename Partner"');
  });

  it('opens the wardrobe on Me, with the partner one tap away', () => {
    const html = renderToStaticMarkup(createElement(WardrobeSheet, { onClose: () => {} }));
    expect(html).toMatch(/aria-pressed="true" aria-label="Dress Me"/);
    expect(html).toMatch(/aria-pressed="false" aria-label="Dress Partner"/);
    expect(html).toContain('aria-label="Rename Partner"');
  });

  it('keeps the chat bar and both emote triggers on screen, closed', () => {
    const html = renderToStaticMarkup(createElement(EspressoHud));
    expect(html).toContain('aria-label="Chat bubble message"');
    expect(html).toContain('aria-expanded="false" aria-label="Open chat bubble composer"');
    expect(html).toContain('aria-expanded="false" aria-label="Open wardrobe"');
    expect(html).toContain('aria-expanded="false" aria-label="Open emote picker"');
    expect(html).toContain('aria-expanded="false" aria-label="Send an emote"');
    expect(html).not.toContain('role="dialog"');
  });
});
