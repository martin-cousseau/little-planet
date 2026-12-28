// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { useWorldStore } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';

const NICKNAME_FIXTURES = [
  { label: '3-char short', value: 'x'.repeat(3) },
  { label: '8-char medium', value: 'ab'.repeat(4) },
  { label: '12-char medium', value: 'ab'.repeat(6) },
  { label: '18-char long', value: 'ab'.repeat(9) },
  { label: '40-char wide glyph', value: 'W'.repeat(40) },
  { label: 'emoji and wide glyphs', value: `✨${'W'.repeat(12)}🌙` },
];

beforeEach(() => {
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('responsive top-bar partner nickname and HUD layout (LIT-99)', () => {
  it.each(NICKNAME_FIXTURES)(
    'adapts cleanly to $label nickname without fixed shrink or 160px cap',
    async ({ value }) => {
      useWorldStore.getState().setPartnerNickname(value);
      const view = await mount(createElement(EspressoHud));
      try {
        const header = document.querySelector('header');
        expect(header).not.toBeNull();

        // Core controls remain intact.
        expect(document.querySelector('[data-testid="coin-hud-pill"]')).not.toBeNull();
        const hubButton = header!.querySelector<HTMLButtonElement>(
          '[aria-label^="Switch world hub:"]',
        );
        expect(hubButton).not.toBeNull();
        expect(byLabel('Open wardrobe')).not.toBeNull();

        // No inline rename control or input in the top bar (LIT-98 preserved).
        expect(header!.querySelector('input')).toBeNull();
        expect(header!.querySelector('[aria-label^="Rename"]')).toBeNull();

        // Center pill uses intrinsic fit width constrained to available space.
        const identity = header!.querySelector<HTMLElement>('.lp-hud-identity');
        expect(identity).not.toBeNull();
        const centerPill = identity!.firstElementChild as HTMLElement | null;
        expect(centerPill).not.toBeNull();
        expect(centerPill!.classList.contains('w-fit')).toBe(true);
        expect(centerPill!.classList.contains('min-w-0')).toBe(true);
        expect(centerPill!.classList.contains('max-w-full')).toBe(true);

        // Partner slot uses intrinsic flex sizing without shrink-[9999].
        const partnerSlot = header!.querySelector<HTMLElement>('.lp-hud-partner-slot');
        expect(partnerSlot).not.toBeNull();
        expect(partnerSlot!.classList.contains('min-w-0')).toBe(true);
        expect(partnerSlot!.classList.contains('flex-initial')).toBe(true);
        expect(partnerSlot!.className).not.toContain('shrink-[9999]');

        // Nickname preserves full text, truncation utilities, generous max-w, and accessible name.
        const nicknameEl = partnerSlot!.querySelector<HTMLElement>('.lp-hud-nickname');
        expect(nicknameEl).not.toBeNull();
        expect(nicknameEl!.textContent).toBe(value);
        expect(nicknameEl!.classList.contains('min-w-0')).toBe(true);
        expect(nicknameEl!.classList.contains('truncate')).toBe(true);
        expect(nicknameEl!.classList.contains('max-w-[24rem]')).toBe(true);
        expect(nicknameEl!.className).not.toContain('max-w-[160px]');

        const partnerButton = partnerSlot!.querySelector('button');
        expect(partnerButton).not.toBeNull();
        expect(partnerButton!.getAttribute('title')).toBe(value);
        expect(partnerButton!.getAttribute('aria-label')).toBe(`${value}: Local demo`);
      } finally {
        await view.unmount();
      }
    },
  );

  it('updates displayed partner nickname live without remounting the top bar', async () => {
    const view = await mount(createElement(EspressoHud));
    try {
      const header = document.querySelector('header')!;
      const initialSlot = header.querySelector('.lp-hud-partner-slot');
      const nickname = () => header.querySelector('.lp-hud-nickname')?.textContent;

      expect(nickname()).toBe('Partner');

      await act(async () => {
        useWorldStore.getState().setPartnerNickname('abc');
      });
      expect(header.querySelector('.lp-hud-partner-slot')).toBe(initialSlot);
      expect(nickname()).toBe('abc');

      const longName = 'M'.repeat(24);
      await act(async () => {
        useWorldStore.getState().setPartnerNickname(longName);
      });
      expect(header.querySelector('.lp-hud-partner-slot')).toBe(initialSlot);
      expect(nickname()).toBe(longName);
      expect(byLabel(`${longName}: Local demo`)).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('opens partner inspector on offline tap, preserves online tap-to-walk, and keeps Wardrobe-only partner renaming', async () => {
    const onFocusPartner = vi.fn();
    const onInspectPartner = vi.fn();
    const onRenamePartner = vi.fn();
    const view = await mount(
      createElement(EspressoHud, { onFocusPartner, onInspectPartner, onRenamePartner }),
    );
    try {
      // Offline / Local demo partner tap opens the partner inspector instead of no-oping.
      const localDemoBtn = byLabel('Partner: Local demo. View profile.');
      expect(localDemoBtn).not.toBeNull();
      expect(localDemoBtn!.classList.contains('cursor-default')).toBe(false);
      expect(localDemoBtn!.getAttribute('title')).toBe('Partner · Local demo — View profile');
      await click(localDemoBtn);
      expect(onInspectPartner).toHaveBeenCalledTimes(1);
      expect(onFocusPartner).not.toHaveBeenCalled();

      // Connecting partner tap also opens the partner inspector.
      await act(async () => {
        useWorldStore.getState().setConnectionStatus('connecting');
      });
      const connectingBtn = byLabel('Partner: Connecting. View profile.');
      expect(connectingBtn).not.toBeNull();
      expect(connectingBtn!.classList.contains('cursor-default')).toBe(false);
      await click(connectingBtn);
      expect(onInspectPartner).toHaveBeenCalledTimes(2);
      expect(onFocusPartner).not.toHaveBeenCalled();

      // Online partner tap invokes onFocusPartner (walk over) and not onInspectPartner.
      await act(async () => {
        useWorldStore.setState((state) => ({
          connectionStatus: 'connected',
          partner: { ...state.partner, online: true, activity: 'studying' },
        }));
      });
      const onlineBtn = byLabel('Partner is online (Studying). Walk over.');
      expect(onlineBtn).not.toBeNull();
      expect(onlineBtn!.classList.contains('cursor-default')).toBe(false);
      await click(onlineBtn);
      expect(onFocusPartner).toHaveBeenCalledTimes(1);
      expect(onInspectPartner).toHaveBeenCalledTimes(2);

      // Wardrobe rename updates the top-bar nickname cleanly.
      await click(byLabel('Open wardrobe'));
      await click(byLabel('Rename Partner'));
      const input = byLabel('Partner nickname') as HTMLInputElement | null;
      expect(input).not.toBeNull();

      const nextName = 'BuddyLongName12345';
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input!, nextName);
        input!.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click(byLabel('Save'));

      expect(onRenamePartner).toHaveBeenCalledTimes(1);
      expect(useWorldStore.getState().partnerNickname).toBe(nextName);
      expect(document.querySelector('.lp-hud-nickname')?.textContent).toBe(nextName);
    } finally {
      await view.unmount();
    }
  });

  it('re-anchors the hub switcher via ResizeObserver when header geometry changes and removes 116px fallback', async () => {
    const observed: Element[] = [];
    const callbacks: ResizeObserverCallback[] = [];
    let disconnectCount = 0;

    class StubResizeObserver {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        callbacks.push(cb);
      }
      observe(target: Element) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {
        disconnectCount += 1;
      }
    }
    vi.stubGlobal('ResizeObserver', StubResizeObserver);

    let triggerLeft = 96;
    const view = await mount(createElement(EspressoHud));
    try {
      const hubButton = document.querySelector<HTMLButtonElement>(
        '[aria-label^="Switch world hub:"]',
      )!;
      expect(hubButton.getAttribute('title')).toBe('Sunlit Conservatory');
      expect(hubButton.querySelector('.lp-hud-hub-full')?.textContent).toBe('Sunlit Conservatory');
      expect(hubButton.querySelector('.lp-hud-hub-short')?.textContent).toBe('Sunlit');
      expect(hubButton.querySelector('.lp-hud-hub-icon')).not.toBeNull();
      expect(hubButton.querySelector('.lp-hud-hub-chevron')).not.toBeNull();

      // Open once with zero-width rect to verify fallback offset has no hardcoded 116px.
      vi.spyOn(hubButton, 'getBoundingClientRect').mockImplementation(
        () => ({ left: triggerLeft, width: 0, top: 0, right: 0, bottom: 0, height: 40, x: 0, y: 0, toJSON: () => ({}) }),
      );
      await click(hubButton);
      const fallbackDialog = byLabel('Switch world hub')!;
      expect(fallbackDialog.style.left).not.toContain('116px');
      expect(fallbackDialog.style.left).toBe('calc(var(--safe-left) + var(--lp-hud-edge))');
      await click(hubButton);

      // Reopen with measured geometry and simulate coin width change via ResizeObserver.
      vi.spyOn(hubButton, 'getBoundingClientRect').mockImplementation(
        () => ({
          left: triggerLeft,
          width: 120,
          top: 12,
          right: triggerLeft + 120,
          bottom: 52,
          height: 40,
          x: triggerLeft,
          y: 12,
          toJSON: () => ({}),
        }),
      );
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });

      observed.length = 0;
      callbacks.length = 0;
      await click(hubButton);

      const dialog = byLabel('Switch world hub')!;
      expect(dialog.style.left).toBe('96px');
      expect(observed.length).toBeGreaterThanOrEqual(1);

      triggerLeft = 112;
      await act(async () => {
        for (const cb of callbacks) {
          cb([], {} as ResizeObserver);
        }
      });
      expect(dialog.style.left).toBe('112px');

      const disconnectsBeforeClose = disconnectCount;
      await click(hubButton);
      expect(disconnectCount).toBe(disconnectsBeforeClose + 1);
    } finally {
      await view.unmount();
    }
  });

  it('defines intrinsic coin grid, identity container queries, and borderless coin CSS without altering shared glass surfaces', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8');

    expect(css).toContain('grid-template-columns: max-content minmax(0, 1fr) 40px;');
    expect(css).not.toContain('--lp-coin-width');
    expect(css).not.toContain('--lp-partner-min');
    expect(css).toContain('container: hud / inline-size;');
    expect(css).toContain('container: identity / inline-size;');
    expect(css).toContain('@container identity (min-width: 210px)');
    expect(css).toContain('@container identity (min-width: 400px)');
    expect(css).toContain('@container identity (min-width: 520px)');
    expect(css).toContain('.lp-hud-partner-subcue {\n    display: block;\n  }');
    expect(css).toContain('.lp-hud-nickname {\n    line-height: 1.15;\n  }');
    expect(css).toMatch(
      /@container identity \(min-width: 520px\)\s*\{[\s\S]*\.lp-hud-partner-cue\s*\{\s*display:\s*block;\s*\}[\s\S]*\.lp-hud-partner-subcue\s*\{\s*display:\s*none;\s*\}[\s\S]*\.lp-hud-nickname\s*\{\s*line-height:\s*inherit;\s*\}/,
    );

    // Coin pill is borderless and never repaints a glass surface on hover/expanded/celebrating.
    expect(css).not.toMatch(/\.lp-coin-pill:hover\s*\{/);
    expect(css).not.toContain(".lp-coin-pill[aria-expanded='true']");
    expect(css).not.toContain(".lp-coin-pill[data-celebrating='true']");
    expect(css).toContain('color: #fff6db;');
    expect(css).toContain("mask: url('/assets/ui/sunlit-coin-3d.png') center / contain no-repeat;");

    // Shared glass surfaces remain intact for other HUD controls and RewardsPopover.
    expect(css).toContain('.lp-glass-pill,\n  .lp-glass-panel');
    expect(css).toContain('background-color: var(--lp-glass-bg);');
    expect(css).toContain('background-color: var(--lp-glass-bg-dense);');
  });
});
