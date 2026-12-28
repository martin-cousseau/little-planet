// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { useWorldStore } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';
import { computeKeyboardInset, readKeyboardInset } from '../useVisualViewportInset';

afterEach(() => {
  useWorldStore.getState().resetStore();
  vi.unstubAllGlobals();
});

describe('computeKeyboardInset', () => {
  it('measures the iOS keyboard covering the bottom of the layout', () => {
    expect(computeKeyboardInset(852, 516, 0)).toBe(336);
  });

  it('accounts for Safari shifting the visual viewport down', () => {
    expect(computeKeyboardInset(852, 516, 44)).toBe(292);
  });

  it('is zero while the keyboard is closed', () => {
    expect(computeKeyboardInset(852, 852, 0)).toBe(0);
  });

  it('ignores small browser-chrome jitter', () => {
    expect(computeKeyboardInset(852, 830, 0)).toBe(0);
  });

  it('is zero on the server or without visualViewport', () => {
    expect(readKeyboardInset(undefined)).toBe(0);
    expect(readKeyboardInset({ innerHeight: 852 } as unknown as Window)).toBe(0);
    expect(computeKeyboardInset(Number.NaN, 516, 0)).toBe(0);
  });
});

type FakeViewport = EventTarget & { height: number; offsetTop: number; scale: number };

function fakeViewport(height: number): FakeViewport {
  const vv = new EventTarget() as FakeViewport;
  vv.height = height;
  vv.offsetTop = 0;
  vv.scale = 1;
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 852, configurable: true });
  return vv;
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function chatInput() {
  return byLabel('Chat bubble message') as HTMLInputElement | null;
}

describe('chat bar above the mobile keyboard', () => {
  it('opens from the chat icon, focuses the field, and stays tappable', async () => {
    fakeViewport(852);
    const view = await mount(createElement(EspressoHud));
    await click(byLabel('Open chat'));

    const input = chatInput();
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input!.className).toContain('text-base');
    expect(input!.className).not.toContain('sm:text-sm');

    const bar = input!.closest('form')!.parentElement!;
    expect(bar.className).toContain('pointer-events-auto');
    expect(bar.className).toContain('z-30');
    expect(bar.className).toContain('[touch-action:manipulation]');
    for (const label of ['Close chat', 'Send an emote', 'Send']) {
      // The HUD root is pointer-events-none; the bar itself must opt back in.
      expect(byLabel(label)!.closest('.pointer-events-auto')).toBe(bar);
    }
    await view.unmount();
  });

  it('lifts the bar above a shrunken visual viewport and drops it back', async () => {
    const vv = fakeViewport(852);
    const view = await mount(createElement(EspressoHud));
    await click(byLabel('Open chat'));
    const dock = () => chatInput()!.closest<HTMLElement>('[data-chat-lift], .fixed.bottom-0')!;
    expect(dock().style.bottom).toBe('');

    vv.height = 516;
    await act(async () => {
      vv.dispatchEvent(new Event('resize'));
    });
    expect(dock().getAttribute('data-chat-lift')).toBe('336');
    expect(dock().style.bottom).toBe('336px');
    expect(dock().style.paddingBottom).toBe('8px');

    vv.height = 516;
    vv.offsetTop = 44;
    await act(async () => {
      vv.dispatchEvent(new Event('scroll'));
    });
    expect(dock().style.bottom).toBe('292px');

    vv.height = 852;
    vv.offsetTop = 0;
    await act(async () => {
      vv.dispatchEvent(new Event('resize'));
    });
    expect(dock().style.bottom).toBe('');
    expect(dock().hasAttribute('data-chat-lift')).toBe(false);
    await view.unmount();
  });

  it('keeps the field focused when Send is pressed, then sends on submit', async () => {
    fakeViewport(516);
    const sent: string[] = [];
    const view = await mount(createElement(EspressoHud, { onSendChat: (text: string) => sent.push(text) }));
    await click(byLabel('Open chat'));
    const input = chatInput()!;
    await act(async () => typeInto(input, 'hello planet'));

    const send = byLabel('Send')!;
    const down = new Event('pointerdown', { bubbles: true, cancelable: true });
    await act(async () => {
      send.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    await click(send);
    expect(sent).toEqual(['hello planet']);
    expect(useWorldStore.getState().bubbles.some((b) => b.text === 'hello planet')).toBe(true);
    await view.unmount();
  });

  it('sends on form submit (Return key) while the keyboard is up', async () => {
    fakeViewport(516);
    const sent: string[] = [];
    const view = await mount(createElement(EspressoHud, { onSendChat: (text: string) => sent.push(text) }));
    await click(byLabel('Open chat'));
    await act(async () => typeInto(chatInput()!, 'from return'));
    const form = byLabel('Send')!.closest('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(sent).toEqual(['from return']);
    await view.unmount();
  });
});

function picker() {
  return byLabel('Quick emotes');
}

async function pointerDown(target: HTMLElement) {
  const down = new Event('pointerdown', { bubbles: true, cancelable: true });
  await act(async () => {
    target.dispatchEvent(down);
  });
  return down;
}

/** iOS blurs the field when a non-focusable button is tapped, with no relatedTarget. */
async function blurWithoutTarget(input: HTMLElement) {
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
  });
}

describe('emoji picker inside the chat bar (LIT-88)', () => {
  it('keeps the chat bar open and shows a tappable picker when the emote button is tapped', async () => {
    fakeViewport(516);
    const view = await mount(createElement(EspressoHud));
    await click(byLabel('Open chat'));
    const input = chatInput()!;
    const emote = byLabel('Send an emote')!;

    const down = await pointerDown(emote);
    expect(down.defaultPrevented).toBe(true);
    await blurWithoutTarget(input);
    await click(emote);

    expect(useWorldStore.getState().activeSheet).toBe('chat');
    expect(chatInput()).not.toBeNull();
    const tray = picker();
    expect(tray).not.toBeNull();
    expect(tray!.className).toContain('pointer-events-auto');
    expect(tray!.className).toContain('z-30');
    expect(tray!.closest('.pointer-events-auto')).not.toBeNull();
    expect(byLabel('Send an emote')!.getAttribute('aria-expanded')).toBe('true');
    const items = tray!.querySelectorAll('[role="menuitem"]');
    expect(items.length).toBeGreaterThan(0);
    await view.unmount();
  });

  it('fires onSendEmote when an emoji is picked, without closing the bar first', async () => {
    fakeViewport(516);
    const sent: string[] = [];
    const view = await mount(createElement(EspressoHud, {
      onSendEmote: (emote: string) => sent.push(emote),
    }));
    await click(byLabel('Open chat'));
    await click(byLabel('Send an emote'));
    const tray = picker()!;
    const item = tray.querySelector<HTMLElement>('[role="menuitem"]')!;

    const down = await pointerDown(item);
    expect(down.defaultPrevented).toBe(true);
    await blurWithoutTarget(chatInput()!);
    // The pick has not happened yet: the bar and the tray must still be there.
    expect(chatInput()).not.toBeNull();
    expect(picker()).not.toBeNull();

    await click(item);
    expect(sent).toHaveLength(1);
    expect(useWorldStore.getState().bubbles.some((b) => b.kind === 'emote')).toBe(true);
    expect(picker()).toBeNull();
    expect(useWorldStore.getState().activeSheet).toBe('chat');
    expect(chatInput()).not.toBeNull();
    await view.unmount();
  });

  it('keeps the chat bar open when the field blurs to the OS emoji keyboard', async () => {
    fakeViewport(516);
    const view = await mount(createElement(EspressoHud));
    await click(byLabel('Open chat'));
    await blurWithoutTarget(chatInput()!);
    expect(useWorldStore.getState().activeSheet).toBe('chat');
    expect(chatInput()).not.toBeNull();
    await view.unmount();
  });

  it('still closes an empty chat bar when focus moves to another control', async () => {
    fakeViewport(852);
    const view = await mount(createElement(EspressoHud));
    await click(byLabel('Open chat'));
    const other = byLabel('Open wardrobe')!;
    await act(async () => {
      chatInput()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: other }));
    });
    expect(useWorldStore.getState().activeSheet).toBe('none');
    await view.unmount();
  });

  it('still closes the chat bar on a tap outside the HUD', async () => {
    fakeViewport(852);
    const view = await mount(createElement(EspressoHud));
    await click(byLabel('Open chat'));
    await click(byLabel('Send an emote'));
    expect(picker()).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerup', { bubbles: true }));
    });
    expect(useWorldStore.getState().activeSheet).toBe('none');
    expect(useWorldStore.getState().emoteWheelOpen).toBe(false);
    await view.unmount();
  });
});
