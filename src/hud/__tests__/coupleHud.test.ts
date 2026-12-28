import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { useWorldStore } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';
import { WardrobeSheet } from '../WardrobeSheet';

afterEach(() => {
  useWorldStore.getState().resetStore();
});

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
