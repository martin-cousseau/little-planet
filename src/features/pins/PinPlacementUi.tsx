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
import { CloseIcon } from '@/hud/icons';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import { deriveCamera, type WorldView } from '../shared/worldView';
import { PIN_MAX_LENGTH, sanitizePinText } from './pinHelpers';
import { usePinStore } from './pinStore';

const COMPOSER_WIDTH = 296;
const COMPOSER_EST_HEIGHT = 176;
const EDGE_MARGIN = 14;
const TOP_CLEARANCE = 68;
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
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const keyboardInset = useVisualViewportInset();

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
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const cardWidth = Math.min(COMPOSER_WIDTH, Math.max(220, vw - EDGE_MARGIN * 2));
      const availableBottom = Math.max(TOP_CLEARANCE + COMPOSER_EST_HEIGHT, vh - keyboardInset - 12);

      let targetX = vw / 2;
      let targetY = availableBottom - COMPOSER_EST_HEIGHT / 2;

      if (view.current) {
        const camera = deriveCamera(view.current);
        if (Number.isFinite(camera.zoom) && camera.zoom > 0) {
          const elevation = getElevationAt(grid, pendingPoint.x, pendingPoint.y);
          const screen = worldToScreen(
            { x: pendingPoint.x, y: pendingPoint.y, z: elevation },
            camera,
          );
          if (Number.isFinite(screen.x) && Number.isFinite(screen.y)) {
            targetX = screen.x;
            // Prefer floating slightly above the pin tip; flip below if near top header.
            targetY = screen.y - COMPOSER_EST_HEIGHT - 18;
            if (targetY < TOP_CLEARANCE) {
              targetY = screen.y + 24;
            }
          }
        }
      }

      const left = Math.round(
        Math.max(EDGE_MARGIN, Math.min(targetX - cardWidth / 2, vw - cardWidth - EDGE_MARGIN)),
      );
      const top = Math.round(
        Math.max(TOP_CLEARANCE, Math.min(targetY, availableBottom - COMPOSER_EST_HEIGHT)),
      );
      setAnchorPos({ left, top });
    };

    computePosition();
    window.addEventListener('resize', computePosition);
    return () => window.removeEventListener('resize', computePosition);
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
          className="lp-glass-panel lp-arrive pointer-events-auto fixed left-1/2 z-30 flex w-max max-w-[calc(100vw-var(--safe-left)-var(--safe-right)-28px)] -translate-x-1/2 items-center gap-2.5 rounded-full py-1.5 pl-3.5 pr-1.5 text-[13px] font-medium text-[var(--lp-glass-ink)]"
          style={{ top: 'var(--lp-hud-overlay-top)' }}
        >
          <span aria-hidden="true" className="text-[15px] leading-none">
            📌
          </span>
          <span className="truncate">Tap anywhere on the map to pin a 24h note</span>
          <button
            type="button"
            onClick={() => usePinStore.getState().exitPlacementMode()}
            aria-label="Cancel pin placement"
            className="rounded-full bg-[var(--lp-glass-wash)] px-3 py-1 text-xs font-semibold text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-bg-hover)]"
          >
            Cancel
          </button>
        </div>
      )}

      {pendingPoint && (
        <div
          className="pointer-events-auto fixed inset-0 z-30"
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
                <span aria-hidden="true" className="text-[15px] leading-none">
                  📌
                </span>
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
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]"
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
                    className="rounded-full px-3 py-1.5 text-xs font-medium text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={!canValidate}
                    className="rounded-full bg-[var(--lp-cream)] px-3.5 py-1.5 text-xs font-semibold text-[var(--lp-espresso)] transition-opacity hover:opacity-95 disabled:opacity-45"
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
          className="lp-glass-panel lp-arrive pointer-events-none fixed left-1/2 z-50 max-w-[calc(100vw-28px)] -translate-x-1/2 rounded-full px-3.5 py-1.5 text-xs font-medium text-[var(--lp-glass-ink)]"
          style={{ bottom: 'calc(var(--safe-bottom) + 76px)' }}
        >
          {notice}
        </p>
      )}
    </>
  );
}
