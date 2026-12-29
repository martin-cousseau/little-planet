'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { KissHeartIcon, ProfileUserIcon } from './icons';

export const DEFAULT_MENU_WIDTH = 196;
export const DEFAULT_MENU_HEIGHT = 52;
export const DEFAULT_SAFE_TOP = 68;
export const DEFAULT_SAFE_BOTTOM = 104;
export const DEFAULT_EDGE_MARGIN = 12;

export interface MenuAnchorInput {
  /** Partner head anchor in viewport CSS pixels. */
  anchorX: number;
  anchorY: number;
  /** Partner foot Y in viewport CSS pixels (used when flipping below avatar near top HUD). */
  footY?: number;
  viewportWidth: number;
  viewportHeight: number;
  menuWidth?: number;
  menuHeight?: number;
  /** Top clearance including HUD + safe-area inset. Defaults to 68 px. */
  safeTop?: number;
  /** Bottom clearance including chat bar + safe-area inset. Defaults to 104 px. */
  safeBottom?: number;
  /** Extra horizontal safe-area insets (landscape notch / Dynamic Island). */
  safeLeft?: number;
  safeRight?: number;
  edgeMargin?: number;
}

export interface ClampedMenuPosition {
  left: number;
  top: number;
  placement: 'above' | 'below';
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * Pure viewport clamping helper for the floating PartnerActionMenu pill.
 * Guarantees the pill stays inside the viewport with horizontal margins and safe-area clearances
 * (including 393px mobile screens) and flips below the partner when anchored near the top edge.
 */
export function clampMenuPosition(input: MenuAnchorInput): ClampedMenuPosition {
  const {
    anchorX,
    anchorY,
    footY,
    viewportWidth,
    viewportHeight,
    menuWidth = DEFAULT_MENU_WIDTH,
    menuHeight = DEFAULT_MENU_HEIGHT,
    safeTop = DEFAULT_SAFE_TOP,
    safeBottom = DEFAULT_SAFE_BOTTOM,
    safeLeft = 0,
    safeRight = 0,
    edgeMargin = DEFAULT_EDGE_MARGIN,
  } = input;

  const minLeft = safeLeft + edgeMargin;
  const availableW = Math.max(0, viewportWidth - safeLeft - safeRight - edgeMargin * 2);
  const effectiveW = Math.min(menuWidth, availableW > 0 ? availableW : menuWidth);
  const maxLeft = Math.max(minLeft, viewportWidth - safeRight - edgeMargin - effectiveW);
  const rawLeft = anchorX - effectiveW / 2;
  const left = Math.round(clamp(rawLeft, minLeft, maxLeft));

  const minTop = safeTop;
  const maxTop = Math.max(minTop, viewportHeight - safeBottom - menuHeight);
  const aboveTop = anchorY - menuHeight - 10;

  if (aboveTop >= minTop) {
    return {
      left,
      top: Math.round(clamp(aboveTop, minTop, maxTop)),
      placement: 'above',
    };
  }

  const belowTop = (footY ?? anchorY + 120) + 10;
  return {
    left,
    top: Math.round(clamp(belowTop, minTop, maxTop)),
    placement: 'below',
  };
}

export interface PartnerActionMenuProps {
  partnerName: string;
  anchor: { x: number; y: number };
  footY?: number;
  kissBusy?: boolean;
  kissStatusLabel?: string;
  onKiss: () => void;
  onOpenProfile: () => void;
  onClose: () => void;
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Compact frosted-glass action pill anchored near the tapped partner.
 * Primary action: Kiss; secondary action: Profile (opens CharacterInspectorCard).
 * Dismisses on outside tap or Escape without leaking ground taps to the canvas.
 */
export function PartnerActionMenu({
  partnerName,
  anchor,
  footY,
  kissBusy = false,
  kissStatusLabel,
  onKiss,
  onOpenProfile,
  onClose,
}: PartnerActionMenuProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 393,
    height: typeof window !== 'undefined' ? window.innerHeight : 852,
  }));
  const [measured, setMeasured] = useState({
    width: DEFAULT_MENU_WIDTH,
    height: DEFAULT_MENU_HEIGHT,
  });
  const [safeInsets, setSafeInsets] = useState({
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  });

  // Restore focus cleanly when closed.
  useEffect(() => {
    const opener = document.activeElement;
    menuRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  // Dismiss on Escape.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Track viewport size changes (mobile rotation, keyboard / URL bar resize).
  useEffect(() => {
    function onResize() {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Measure actual pill dimensions and resolved CSS safe-area insets.
  useIsomorphicLayoutEffect(() => {
    const menuEl = menuRef.current;
    if (menuEl) {
      const w = menuEl.offsetWidth;
      const h = menuEl.offsetHeight;
      if (w > 0 && h > 0) {
        setMeasured((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    }
    const overlayEl = overlayRef.current;
    if (overlayEl && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(overlayEl);
      const top = parseFloat(style.paddingTop) || 0;
      const right = parseFloat(style.paddingRight) || 0;
      const bottom = parseFloat(style.paddingBottom) || 0;
      const left = parseFloat(style.paddingLeft) || 0;
      setSafeInsets((prev) =>
        prev.top === top && prev.right === right && prev.bottom === bottom && prev.left === left
          ? prev
          : { top, right, bottom, left },
      );
    }
  }, [viewport.width, viewport.height, kissStatusLabel]);

  const position = useMemo(
    () =>
      clampMenuPosition({
        anchorX: anchor.x,
        anchorY: anchor.y,
        footY,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        menuWidth: measured.width,
        menuHeight: measured.height,
        safeTop: DEFAULT_SAFE_TOP + safeInsets.top,
        safeBottom: DEFAULT_SAFE_BOTTOM + safeInsets.bottom,
        safeLeft: safeInsets.left,
        safeRight: safeInsets.right,
      }),
    [anchor.x, anchor.y, footY, measured.height, measured.width, safeInsets, viewport.height, viewport.width],
  );

  const kissLabel = kissStatusLabel ?? 'Kiss';

  const content = (
    <div
      ref={overlayRef}
      className="pointer-events-auto fixed inset-0 z-30"
      style={{
        paddingTop: 'var(--safe-top)',
        paddingRight: 'var(--safe-right)',
        paddingBottom: 'var(--safe-bottom)',
        paddingLeft: 'var(--safe-left)',
      }}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close partner actions"
        onClick={onClose}
        className="fixed inset-0 cursor-default bg-transparent"
      />
      <div
        ref={menuRef}
        tabIndex={-1}
        role="menu"
        aria-label={`${partnerName} actions`}
        data-testid="partner-action-menu"
        data-placement={position.placement}
        className="lp-glass-panel lp-arrive pointer-events-auto fixed z-30 flex items-center gap-1.5 rounded-full p-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.38)] outline-none"
        style={{
          left: `${position.left}px`,
          top: `${position.top}px`,
          maxWidth: 'calc(100vw - var(--safe-left) - var(--safe-right) - 24px)',
        }}
      >
        <button
          type="button"
          role="menuitem"
          disabled={kissBusy}
          onClick={onKiss}
          aria-label={`Kiss ${partnerName}`}
          className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--lp-cream)] px-3.5 text-[13px] font-semibold text-[var(--lp-espresso)] transition-[transform,opacity,background-color] hover:bg-[#fff6eb] active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-10"
        >
          <KissHeartIcon size={15} className="text-[#d4576b]" />
          <span>{kissLabel}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={onOpenProfile}
          aria-label={`View ${partnerName} profile`}
          className="flex min-h-11 items-center gap-1.5 rounded-full border border-[var(--lp-glass-border)] px-3 text-[13px] font-semibold text-[var(--lp-glass-ink)] transition-[transform,background-color] hover:bg-[var(--lp-glass-wash)] active:scale-95 sm:min-h-10"
        >
          <ProfileUserIcon size={14} className="text-[var(--lp-glass-muted)]" />
          <span>Profile</span>
        </button>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
