'use client';

import { useEffect, useState } from 'react';

/** Anything smaller than this is browser-chrome jitter, not a keyboard. */
export const KEYBOARD_JITTER_PX = 40;

/** Root CSS custom property published with the active soft-keyboard inset (e.g. `336px`). */
export const KEYBOARD_INSET_CSS_VAR = '--vv-inset-bottom';

/** Root `<html>` attribute present (`"true"`) while the soft keyboard is open. */
export const KEYBOARD_OPEN_ATTR = 'data-keyboard-open';

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * How much of the layout viewport the soft keyboard (and any visual-viewport
 * shift) covers at the bottom. iOS Safari and standalone PWAs keep the layout
 * viewport, and so every `position: fixed; bottom: 0` element, where it was,
 * while the keyboard covers the lower part of the screen.
 */
export function computeKeyboardInset(
  layoutHeight: number,
  visualHeight: number,
  visualOffsetTop: number,
): number {
  if (![layoutHeight, visualHeight, visualOffsetTop].every((value) => Number.isFinite(value))) {
    return 0;
  }
  const inset = Math.max(0, Math.round(layoutHeight - (visualHeight + visualOffsetTop)));
  return inset < KEYBOARD_JITTER_PX ? 0 : inset;
}

/** Reads the current inset, or 0 on the server and where `visualViewport` is missing. */
export function readKeyboardInset(
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
): number {
  const vv = win?.visualViewport;
  if (!win || !vv) return 0;
  // Pinch-zoom also shrinks the visual viewport; that is not a keyboard.
  if (vv.scale && Math.abs(vv.scale - 1) > 0.01) return 0;
  return computeKeyboardInset(win.innerHeight, vv.height, vv.offsetTop);
}

function parseCssPx(raw: string | null | undefined): number {
  if (!raw) return 0;
  const value = Number.parseFloat(raw.trim());
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Measures resolved CSS safe-area insets (`--safe-top/right/bottom/left`).
 * When `probeElement` is passed (with `padding-*: var(--safe-*)`), reads directly from
 * its computed padding; otherwise measures via a transient zero-size probe and falls
 * back to resolved `--safe-*` custom properties on `:root`.
 */
export function readSafeAreaInsets(probeElement?: Element | null): SafeAreaInsets {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  const getStyle = typeof window.getComputedStyle === 'function' ? window.getComputedStyle : null;
  const rootStyle = getStyle ? getStyle(document.documentElement) : null;
  const fromRoot: SafeAreaInsets = {
    top: parseCssPx(rootStyle?.getPropertyValue('--safe-top')),
    right: parseCssPx(rootStyle?.getPropertyValue('--safe-right')),
    bottom: parseCssPx(rootStyle?.getPropertyValue('--safe-bottom')),
    left: parseCssPx(rootStyle?.getPropertyValue('--safe-left')),
  };

  if (!getStyle) return fromRoot;

  let target = probeElement ?? null;
  let transientProbe: HTMLDivElement | null = null;
  if (!target && document.body) {
    transientProbe = document.createElement('div');
    transientProbe.setAttribute('aria-hidden', 'true');
    transientProbe.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
      'padding-top:var(--safe-top,0px);padding-right:var(--safe-right,0px);' +
      'padding-bottom:var(--safe-bottom,0px);padding-left:var(--safe-left,0px);';
    document.body.appendChild(transientProbe);
    target = transientProbe;
  }

  try {
    if (target) {
      const style = getStyle(target);
      return {
        top: parseCssPx(style.paddingTop) || fromRoot.top,
        right: parseCssPx(style.paddingRight) || fromRoot.right,
        bottom: parseCssPx(style.paddingBottom) || fromRoot.bottom,
        left: parseCssPx(style.paddingLeft) || fromRoot.left,
      };
    }
  } finally {
    transientProbe?.remove();
  }

  return fromRoot;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let currentInset = 0;
let attachedViewport: VisualViewport | null = null;
let listening = false;

function applyRootKeyboardInset(inset: number): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  root.style.setProperty(KEYBOARD_INSET_CSS_VAR, `${inset}px`);
  if (inset > 0) {
    root.setAttribute(KEYBOARD_OPEN_ATTR, 'true');
  } else {
    root.removeAttribute(KEYBOARD_OPEN_ATTR);
  }
}

function clearRootKeyboardInset(): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  root.style.removeProperty(KEYBOARD_INSET_CSS_VAR);
  root.removeAttribute(KEYBOARD_OPEN_ATTR);
}

function syncKeyboardInset(): void {
  const next = readKeyboardInset();
  applyRootKeyboardInset(next);
  if (next !== currentInset) {
    currentInset = next;
    for (const listener of listeners) {
      listener();
    }
  }
}

function detachGlobalListeners(): void {
  if (!listening || typeof window === 'undefined') return;
  attachedViewport?.removeEventListener('resize', syncKeyboardInset);
  attachedViewport?.removeEventListener('scroll', syncKeyboardInset);
  window.removeEventListener('resize', syncKeyboardInset);
  window.removeEventListener('orientationchange', syncKeyboardInset);
  attachedViewport = null;
  listening = false;
  currentInset = 0;
  clearRootKeyboardInset();
}

function attachGlobalListeners(): void {
  if (typeof window === 'undefined') return;
  const vv = window.visualViewport ?? null;
  if (listening && attachedViewport === vv) {
    syncKeyboardInset();
    return;
  }
  if (listening) {
    detachGlobalListeners();
  }
  listening = true;
  attachedViewport = vv;
  vv?.addEventListener('resize', syncKeyboardInset);
  vv?.addEventListener('scroll', syncKeyboardInset);
  window.addEventListener('resize', syncKeyboardInset);
  window.addEventListener('orientationchange', syncKeyboardInset);
  syncKeyboardInset();
}

/**
 * Subscribes to the shared app-wide keyboard inset listener. Keeps only one set of
 * `visualViewport` / `window` listeners active and publishes `--vv-inset-bottom`
 * and `data-keyboard-open` on `document.documentElement`.
 */
export function subscribeKeyboardInset(listener: Listener): () => void {
  listeners.add(listener);
  attachGlobalListeners();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachGlobalListeners();
    }
  };
}

/**
 * Follows the soft keyboard through one shared `visualViewport` subscription,
 * publishing `--vv-inset-bottom` on `:root` and returning the numeric inset for JS layouts.
 */
export function useVisualViewportInset(enabled = true): number {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const update = () => {
      setInset((previous) => (previous === currentInset ? previous : currentInset));
    };
    const unsubscribe = subscribeKeyboardInset(update);
    update();
    return unsubscribe;
  }, [enabled]);

  return enabled ? inset : 0;
}

/**
 * App-level effect mounted once in `app/layout.tsx` so `--vv-inset-bottom` and
 * `data-keyboard-open` stay live on `:root` across every route, drawer, and modal.
 */
export function VisualViewportInsetSync(): null {
  useVisualViewportInset(true);
  return null;
}
