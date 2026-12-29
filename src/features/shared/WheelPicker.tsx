'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { QUIET } from './ui';

export const WHEEL_ROW_HEIGHT = 44;
export const WHEEL_SCROLL_SETTLE_MS = 120;
const PROGRAMMATIC_SCROLL_TIMEOUT_MS = 450;

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function supportsScrollEnd(): boolean {
  return (
    typeof window !== 'undefined' &&
    'onscrollend' in window &&
    (window as Window & { onscrollend?: unknown }).onscrollend !== undefined
  );
}

export interface WheelPickerProps {
  /** Exact accessible label for the spinbutton control. */
  label: string;
  /** Optional short visible heading shown above the wheel. */
  caption?: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
  /** Formats visible option labels (defaults to `String(value)`). */
  formatValue?: (value: number) => string;
  /** Formats `aria-valuetext` (defaults to `formatValue` or `String(value)`). */
  formatAriaValueText?: (value: number) => string;
  /** De-emphasizes the center selection highlight when the parent value is unset. */
  muted?: boolean;
  /**
   * Allows explicit activation of the currently displayed value (clicking the centered row,
   * or pressing Home on min) to emit `onChange` even when `next === value`.
   */
  commitOnActivate?: boolean;
  /**
   * Also commits the displayed value when a navigation key cannot move the wheel
   * (for example ArrowDown at 0 while the value is unset). Never enable this when
   * the displayed value is a clamp of a stored value outside the range.
   */
  commitDisplayedOnKey?: boolean;
}

/**
 * Reusable controlled vertical scroll-snap numeric picker.
 * Shows three 44px rows with a centered selection band, supports touch/mouse scroll,
 * direct row clicks, and accessible `role="spinbutton"` keyboard navigation.
 */
export function WheelPicker({
  label,
  caption,
  min,
  max,
  value,
  onChange,
  formatValue,
  formatAriaValueText,
  muted = false,
  commitOnActivate = false,
  commitDisplayedOnKey = false,
}: WheelPickerProps) {
  const safeMax = Math.max(min, max);
  const clampedValue = clampInt(value, min, safeMax);
  const items = useMemo(() => {
    const length = safeMax - min + 1;
    return Array.from({ length }, (_, index) => min + index);
  }, [min, safeMax]);

  const listRef = useRef<HTMLDivElement | null>(null);
  const latestValueRef = useRef(clampedValue);
  const onChangeRef = useRef(onChange);
  const minRef = useRef(min);
  const maxRef = useRef(safeMax);
  const isSyncingRef = useRef(false);
  const programmaticTargetRef = useRef<number | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmaticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useIsomorphicLayoutEffect(() => {
    latestValueRef.current = clampedValue;
    onChangeRef.current = onChange;
    minRef.current = min;
    maxRef.current = safeMax;
  });

  const clearScrollTimer = useCallback(() => {
    if (scrollTimerRef.current !== null) {
      clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
    }
  }, []);

  const clearProgrammaticTimer = useCallback(() => {
    if (programmaticTimerRef.current !== null) {
      clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
  }, []);

  // Synchronize controlled external value changes without feeding back as user scroll changes.
  useIsomorphicLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const targetTop = (clampedValue - min) * WHEEL_ROW_HEIGHT;
    if (
      programmaticTargetRef.current !== null &&
      Math.abs(programmaticTargetRef.current - targetTop) <= 1
    ) {
      return;
    }
    clearScrollTimer();
    clearProgrammaticTimer();
    programmaticTargetRef.current = null;
    if (Math.abs(el.scrollTop - targetTop) <= 0.5) return;
    isSyncingRef.current = true;
    el.scrollTop = targetTop;
    isSyncingRef.current = false;
  }, [clampedValue, clearProgrammaticTimer, clearScrollTimer, min, safeMax]);

  const scrollToValue = useCallback(
    (nextValue: number, animated: boolean) => {
      const el = listRef.current;
      if (!el) return;
      const targetTop = (nextValue - minRef.current) * WHEEL_ROW_HEIGHT;
      clearScrollTimer();
      clearProgrammaticTimer();
      if (Math.abs(el.scrollTop - targetTop) <= 0.5) {
        programmaticTargetRef.current = null;
        return;
      }

      const canAnimate = animated && !prefersReducedMotion() && typeof el.scrollTo === 'function';
      if (canAnimate) {
        programmaticTargetRef.current = targetTop;
        isSyncingRef.current = true;
        try {
          el.scrollTo({ top: targetTop, behavior: 'smooth' });
        } finally {
          isSyncingRef.current = false;
        }
        if (Math.abs(el.scrollTop - targetTop) <= 1) {
          programmaticTargetRef.current = null;
        } else {
          programmaticTimerRef.current = setTimeout(() => {
            programmaticTargetRef.current = null;
            programmaticTimerRef.current = null;
          }, PROGRAMMATIC_SCROLL_TIMEOUT_MS);
        }
        return;
      }

      programmaticTargetRef.current = null;
      isSyncingRef.current = true;
      el.scrollTop = targetTop;
      isSyncingRef.current = false;
    },
    [clearProgrammaticTimer, clearScrollTimer],
  );

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;

    const commitFromScroll = () => {
      const rangeMax = maxRef.current - minRef.current;
      const index = clampInt(Math.round(el.scrollTop / WHEEL_ROW_HEIGHT), 0, rangeMax);
      const nextValue = minRef.current + index;
      if (nextValue !== latestValueRef.current) {
        latestValueRef.current = nextValue;
        onChangeRef.current(nextValue);
      }
    };

    const handleScrollEnd = () => {
      clearScrollTimer();
      clearProgrammaticTimer();
      if (programmaticTargetRef.current !== null) {
        const expected = programmaticTargetRef.current;
        programmaticTargetRef.current = null;
        if (Math.abs(el.scrollTop - expected) <= 1) return;
      }
      commitFromScroll();
    };

    const handleScroll = () => {
      if (isSyncingRef.current) return;
      if (programmaticTargetRef.current !== null) {
        if (Math.abs(el.scrollTop - programmaticTargetRef.current) <= 1) {
          programmaticTargetRef.current = null;
          clearProgrammaticTimer();
          return;
        }
        if (!supportsScrollEnd()) {
          clearProgrammaticTimer();
          programmaticTimerRef.current = setTimeout(() => {
            programmaticTargetRef.current = null;
            programmaticTimerRef.current = null;
          }, WHEEL_SCROLL_SETTLE_MS);
        }
        return;
      }
      if (!supportsScrollEnd()) {
        clearScrollTimer();
        scrollTimerRef.current = setTimeout(() => {
          scrollTimerRef.current = null;
          commitFromScroll();
        }, WHEEL_SCROLL_SETTLE_MS);
      }
    };

    el.addEventListener('scroll', handleScroll, { passive: true });
    el.addEventListener('scrollend', handleScrollEnd, { passive: true });
    return () => {
      el.removeEventListener('scroll', handleScroll);
      el.removeEventListener('scrollend', handleScrollEnd);
      clearScrollTimer();
      clearProgrammaticTimer();
    };
  }, [clearProgrammaticTimer, clearScrollTimer]);

  const releaseProgrammaticScroll = () => {
    if (programmaticTargetRef.current !== null) {
      programmaticTargetRef.current = null;
      clearProgrammaticTimer();
    }
  };

  const handleRowClick = (item: number) => {
    listRef.current?.focus({ preventScroll: true });
    if (item !== clampedValue || commitOnActivate) {
      latestValueRef.current = item;
      scrollToValue(item, true);
      onChange(item);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const pageStep = safeMax - min >= 20 ? 5 : 1;
    let next: number | null = null;

    switch (event.key) {
      case 'ArrowUp':
        next = clampInt(clampedValue + 1, min, safeMax);
        break;
      case 'ArrowDown':
        next = clampInt(clampedValue - 1, min, safeMax);
        break;
      case 'PageUp':
        next = clampInt(clampedValue + pageStep, min, safeMax);
        break;
      case 'PageDown':
        next = clampInt(clampedValue - pageStep, min, safeMax);
        break;
      case 'Home':
        next = min;
        break;
      case 'End':
        next = safeMax;
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        event.preventDefault();
        event.stopPropagation();
        return;
      default:
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    // While the value is unset (or a legacy value sits outside the wheel), confirming
    // the displayed row is a deliberate choice, even when the wheel does not move.
    const isHome = event.key === 'Home';
    if (next !== clampedValue || commitDisplayedOnKey || (isHome && commitOnActivate)) {
      latestValueRef.current = next;
      scrollToValue(next, true);
      onChange(next);
    }
  };

  const formatRow = formatValue ?? String;
  const ariaValueText = formatAriaValueText ? formatAriaValueText(clampedValue) : formatRow(clampedValue);

  return (
    <div className="min-w-0">
      {caption && (
        <p className={`mb-1 text-center text-[11px] font-medium ${QUIET}`} aria-hidden="true">
          {caption}
        </p>
      )}
      <div className="lp-wheel-shell">
        <div aria-hidden="true" className="lp-wheel-selection" />
        <div
          ref={listRef}
          role="spinbutton"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={safeMax}
          aria-valuenow={clampedValue}
          aria-valuetext={ariaValueText}
          data-muted={muted ? 'true' : undefined}
          onKeyDown={handleKeyDown}
          onPointerDown={releaseProgrammaticScroll}
          onTouchStart={releaseProgrammaticScroll}
          onWheel={releaseProgrammaticScroll}
          className="lp-wheel lp-tabular"
        >
          <div aria-hidden="true" className="lp-wheel-spacer" />
          {items.map((item) => {
            const selected = item === clampedValue;
            return (
              <button
                key={item}
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                data-wheel-value={item}
                data-selected={selected ? 'true' : undefined}
                onClick={() => handleRowClick(item)}
                className="lp-wheel-row"
              >
                <span className="lp-wheel-row-pill">{formatRow(item)}</span>
              </button>
            );
          })}
          <div aria-hidden="true" className="lp-wheel-spacer" />
        </div>
      </div>
    </div>
  );
}
