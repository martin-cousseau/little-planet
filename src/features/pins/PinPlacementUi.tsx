'use client';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { worldToScreen } from '@/engine/isoMath';
import { getElevationAt, type WalkGrid } from '@/engine/pathfinding';
import { CloseIcon, PinIcon } from '@/hud/icons';
import { readSafeAreaInsets, useVisualViewportInset } from '@/hud/useVisualViewportInset';
import { ICON_BUTTON } from '../shared/ui';
import { deriveCamera, type WorldView } from '../shared/worldView';
import {
  clampPinComposerPosition,
  PIN_COMPOSER_EST_HEIGHT_CSS,
  PIN_COMPOSER_WIDTH_CSS,
  PIN_MAX_LENGTH,
  sanitizePinText,
} from './pinHelpers';
import { usePinStore } from './pinStore';

const COUNTER_FROM = PIN_MAX_LENGTH - 40;

function stopWorldEvent(event: SyntheticEvent) {
  event.stopPropagation();
}

export interface PinPlacementUiProps {
  view: RefObject<WorldView | null>;
  grid: WalkGrid;
}

/**
 * Placement-mode instruction banner and keyboard-safe mini note composer for
 * pinning a 24h note anywhere on the map.
 */
export function PinPlacementUi({ view, grid }: PinPlacementUiProps) {
  const placementMode = usePinStore((state) => state.placementMode);
  const pendingPoint = usePinStore((state) => state.pendingPoint);
  const saving = usePinStore((state) => state.saving);
  const notice = usePinStore((state) => state.notice);

  const [draft, setDraft] = useState('');
  const [anchorPos, setAnchorPos] = useState<{ left: number; top: number } | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const keyboardInset = useVisualViewportInset(Boolean(pendingPoint));

  // Escape cancels placement mode or composer.
  useEffect(() => {
    if (!placementMode && !pendingPoint) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        usePinStore.getState().cancelComposer();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [placementMode, pendingPoint]);

  // Reset draft and auto-focus when a new spot is picked on the map.
  useEffect(() => {
    if (!pendingPoint) {
      setDraft('');
      return;
    }
    setDraft('');
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [pendingPoint]);

  // Auto-dismiss transient sync errors after 4.5s.
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => usePinStore.getState().dismissNotice(), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Anchor the mini composer near the tapped spot, clamped inside safe viewport & above keyboard.
  useLayoutEffect(() => {
    if (!pendingPoint) {
      setAnchorPos(null);
      return;
    }

    const computePosition = () => {
      let anchorScreen: { x: number; y: number } | null = null;
      let zoom = 1;

      if (view.current) {
        const camera = deriveCamera(view.current);
        if (Number.isFinite(camera.zoom) && camera.zoom > 0) {
          zoom = camera.zoom;
          const elevation = getElevationAt(grid, pendingPoint.x, pendingPoint.y);
          const screen = worldToScreen(
            { x: pendingPoint.x, y: pendingPoint.y, z: elevation },
            camera,
          );
          if (Number.isFinite(screen.x) && Number.isFinite(screen.y)) {
            anchorScreen = screen;
          }
        }
      }

      const safeInsets = readSafeAreaInsets(overlayRef.current);
      const cardEl = composerRef.current;
      const cardRect = cardEl?.getBoundingClientRect();
      const measuredWidth =
        cardEl && cardEl.offsetWidth > 0
          ? cardEl.offsetWidth
          : cardRect && cardRect.width > 0
            ? cardRect.width
            : PIN_COMPOSER_WIDTH_CSS;
      const measuredHeight =
        cardEl && cardEl.offsetHeight > 0
          ? cardEl.offsetHeight
          : cardRect && cardRect.height > 0
            ? cardRect.height
            : PIN_COMPOSER_EST_HEIGHT_CSS;

      const { left, top } = clampPinComposerPosition({
        anchorScreen,
        zoom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        keyboardInset,
        safeTop: safeInsets.top,
        safeBottom: safeInsets.bottom,
        safeLeft: safeInsets.left,
        safeRight: safeInsets.right,
        composerWidth: measuredWidth,
        composerHeight: measuredHeight,
      });
      setAnchorPos((prev) =>
        prev && prev.left === left && prev.top === top ? prev : { left, top },
      );
    };

    computePosition();
    window.addEventListener('resize', computePosition);
    window.addEventListener('orientationchange', computePosition);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && composerRef.current) {
      observer = new ResizeObserver(computePosition);
      observer.observe(composerRef.current);
    }

    return () => {
      window.removeEventListener('resize', computePosition);
      window.removeEventListener('orientationchange', computePosition);
      observer?.disconnect();
    };
  }, [pendingPoint, keyboardInset, view, grid]);

  const cleanDraft = sanitizePinText(draft);
  const canValidate = cleanDraft !== null && !saving;

  async function handleSubmit(event?: FormEvent) {
    event?.preventDefault();
    if (!pendingPoint || !canValidate) return;
    await usePinStore.getState().createPin({
      x: pendingPoint.x,
      y: pendingPoint.y,
      text: draft,
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      usePinStore.getState().cancelComposer();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    }
  }

  return (
    <>
      {placementMode && !pendingPoint && (
        <div
          role="status"
          data-testid="pin-placement-banner"
          onPointerDown={stopWorldEvent}
          onPointerUp={stopWorldEvent}
          onTouchStart={stopWorldEvent}
          onTouchEnd={stopWorldEvent}
          onClick={stopWorldEvent}
          className="lp-glass-panel lp-arrive pointer-events-auto fixed left-1/2 z-30 flex w-max max-w-[calc(100vw-var(--safe-left)-var(--safe-right)-28px)] -translate-x-1/2 items-center gap-2.5 rounded-full py-1 pl-3.5 pr-1 text-[13px] font-medium text-[var(--lp-glass-ink)]"
          style={{ top: 'var(--lp-hud-floating-top)' }}
        >
          <PinIcon size={15} />
          <span className="min-w-0 leading-snug">Tap the map to pin a note</span>
          <button
            type="button"
            onClick={() => usePinStore.getState().exitPlacementMode()}
            aria-label="Cancel pin placement"
            className="flex min-h-11 shrink-0 items-center justify-center rounded-full bg-[var(--lp-glass-wash)] px-3.5 text-xs font-semibold text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-bg-hover)] sm:min-h-8"
          >
            Cancel
          </button>
        </div>
      )}

      {pendingPoint && (
        <div
          ref={overlayRef}
          className="pointer-events-auto fixed inset-0 z-30"
          style={{
            paddingTop: 'var(--safe-top)',
            paddingRight: 'var(--safe-right)',
            paddingBottom: 'var(--safe-bottom)',
            paddingLeft: 'var(--safe-left)',
          }}
          onPointerDown={stopWorldEvent}
          onPointerUp={stopWorldEvent}
          onTouchStart={stopWorldEvent}
          onTouchEnd={stopWorldEvent}
          onClick={stopWorldEvent}
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label="Cancel pinned note"
            onClick={() => usePinStore.getState().cancelComposer()}
            className="fixed inset-0 cursor-default bg-[#120d0b]/25"
          />
          <section
            ref={composerRef}
            role="dialog"
            aria-label="Pin a 24h note"
            data-testid="pin-composer"
            onWheel={stopWorldEvent}
            className="lp-glass-panel lp-arrive fixed z-40 w-[min(296px,calc(100vw-var(--safe-left)-var(--safe-right)-28px))] rounded-[20px] p-3.5 text-[var(--lp-glass-ink)]"
            style={
              anchorPos
                ? { left: `${anchorPos.left}px`, top: `${anchorPos.top}px` }
                : {
                    left: '50%',
                    bottom: `${Math.max(16, keyboardInset + 12)}px`,
                    transform: 'translateX(-50%)',
                  }
            }
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <PinIcon size={15} />
                <h2 className="truncate text-[13px] font-semibold tracking-[-0.01em]">
                  Pin a 24h note
                </h2>
                <span className="rounded-full bg-[#ffda73]/18 px-2 py-0.5 text-[10px] font-semibold text-[var(--lp-coin-light)]">
                  +1 coin
                </span>
              </div>
              <button
                type="button"
                onClick={() => usePinStore.getState().cancelComposer()}
                aria-label="Close note composer"
                className={ICON_BUTTON}
              >
                <CloseIcon size={14} />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmit(e)} className="mt-2.5 space-y-2.5">
              <textarea
                ref={inputRef}
                rows={3}
                value={draft}
                maxLength={PIN_MAX_LENGTH}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Leave a little note here for 24h…"
                aria-label="Pinned note message"
                className="lp-field min-h-[74px] resize-none text-[16px] sm:text-[13px]"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="lp-tabular text-[11px] text-[var(--lp-glass-muted)]">
                  {draft.length >= COUNTER_FROM
                    ? `${PIN_MAX_LENGTH - draft.length} left`
                    : 'Visible for 24h'}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => usePinStore.getState().cancelComposer()}
                    className="inline-flex min-h-11 items-center justify-center rounded-full px-3.5 py-1.5 text-xs font-medium text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:min-h-9"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={!canValidate}
                    className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--lp-cream)] px-4 py-1.5 text-xs font-semibold text-[var(--lp-espresso)] transition-opacity hover:opacity-95 disabled:opacity-45 sm:min-h-9"
                  >
                    {saving ? 'Pinning…' : 'Validate'}
                  </button>
                </div>
              </div>
            </form>
          </section>
        </div>
      )}

      {notice && (
        <p
          role="status"
          className="lp-glass-panel lp-arrive pointer-events-none fixed left-1/2 z-50 max-w-[calc(100vw-var(--safe-left)-var(--safe-right)-152px)] -translate-x-1/2 rounded-[18px] px-3.5 py-1.5 text-xs font-medium text-[var(--lp-glass-ink)]"
          style={{ bottom: 'calc(var(--safe-bottom) + 76px)' }}
        >
          {notice}
        </p>
      )}
    </>
  );
}
