'use client';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

export const TASK_MENU_FALLBACK_WIDTH = 196;
export const TASK_MENU_EDGE_MARGIN = 12;
export const TASK_MENU_OFFSET_Y = 6;

export interface TaskMenuAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ClampedTaskMenuPosition {
  left: number;
  top: number;
  placement: 'below' | 'above';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Pure viewport clamping helper for the portal-mounted task overflow menu.
 * Aligns the menu's right edge with the trigger button, flips above when there
 * is not enough vertical room below, and stays inside viewport edge margins.
 */
export function clampTaskActionsMenuPosition(input: {
  triggerRect: TaskMenuAnchorRect;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  edgeMargin?: number;
  offsetY?: number;
}): ClampedTaskMenuPosition {
  const {
    triggerRect,
    menuWidth,
    menuHeight,
    viewportWidth,
    viewportHeight,
    edgeMargin = TASK_MENU_EDGE_MARGIN,
    offsetY = TASK_MENU_OFFSET_Y,
  } = input;

  const effectiveWidth = Math.min(menuWidth, Math.max(0, viewportWidth - edgeMargin * 2));
  const minLeft = edgeMargin;
  const maxLeft = Math.max(minLeft, viewportWidth - edgeMargin - effectiveWidth);
  const left = Math.round(clamp(triggerRect.right - effectiveWidth, minLeft, maxLeft));

  const minTop = edgeMargin;
  const maxTop = Math.max(minTop, viewportHeight - edgeMargin - menuHeight);
  const belowTop = triggerRect.bottom + offsetY;
  const aboveTop = triggerRect.top - menuHeight - offsetY;

  if (belowTop + menuHeight <= viewportHeight - edgeMargin || aboveTop < minTop) {
    return {
      left,
      top: Math.round(clamp(belowTop, minTop, maxTop)),
      placement: 'below',
    };
  }

  return {
    left,
    top: Math.round(clamp(aboveTop, minTop, maxTop)),
    placement: 'above',
  };
}

export interface TaskActionMenuItem {
  id: string;
  testId: string;
  label: string;
  icon: ReactNode;
  accent?: boolean;
  onSelect: () => void;
}

export interface TaskActionsMenuProps {
  taskId: string;
  taskTitle: string;
  items: readonly TaskActionMenuItem[];
}

function MoreDotsIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="currentColor"
    >
      <circle cx={5} cy={12} r={2} />
      <circle cx={12} cy={12} r={2} />
      <circle cx={19} cy={12} r={2} />
    </svg>
  );
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Accessible mobile-only overflow menu (`sm:hidden`) for Goal task row actions.
 *
 * Rendered into `document.body` via portal so overflow-hidden cards and
 * scrolling drawers never clip it. Uses a capture-phase Escape listener so
 * dismissing the menu never closes the parent GlassDrawer, closes on outside
 * pointer/touch interaction, supports Arrow/Home/End keyboard navigation, and
 * restores focus to the trigger button when closed.
 */
export function TaskActionsMenu({ taskId, taskTitle, items }: TaskActionsMenuProps) {
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const initialFocusIndexRef = useRef<'first' | 'last'>('first');

  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<ClampedTaskMenuPosition>({
    left: TASK_MENU_EDGE_MARGIN,
    top: TASK_MENU_EDGE_MARGIN,
    placement: 'below',
  });

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) {
      const trigger = triggerRef.current;
      if (trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    }
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuEl = menuRef.current;
    const fallbackHeight = items.length * 44 + 12;
    const menuWidth =
      menuEl && menuEl.offsetWidth > 0 ? menuEl.offsetWidth : TASK_MENU_FALLBACK_WIDTH;
    const menuHeight =
      menuEl && menuEl.offsetHeight > 0 ? menuEl.offsetHeight : fallbackHeight;

    setPosition(
      clampTaskActionsMenuPosition({
        triggerRect: rect,
        menuWidth,
        menuHeight,
        viewportWidth: window.innerWidth || 375,
        viewportHeight: window.innerHeight || 667,
      }),
    );
  }, [items.length]);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  // Focus the first or last menuitem on open.
  useEffect(() => {
    if (!open) return;
    const menuEl = menuRef.current;
    if (!menuEl) return;
    const buttons = menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    if (buttons.length === 0) return;
    const target =
      initialFocusIndexRef.current === 'last'
        ? buttons[buttons.length - 1]
        : buttons[0];
    target?.focus({ preventScroll: true });
  }, [open]);

  // Capture-phase Escape interception so closing the menu never bubbles to GlassDrawer.
  // Also handles outside pointer/mouse interaction, scroll dismissal, and resize repositioning.
  useEffect(() => {
    if (!open) return;

    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      }
    };

    const onOutsidePointer = (event: Event) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      if (backdropRef.current && target === backdropRef.current) return;

      const clickedNonFocusable =
        !(target instanceof HTMLElement) ||
        target === document.body ||
        target === document.documentElement;
      closeMenu(clickedNonFocusable);
    };

    const onWindowScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      closeMenu(false);
    };

    window.addEventListener('keydown', onWindowKeyDown, true);
    document.addEventListener('pointerdown', onOutsidePointer, true);
    document.addEventListener('mousedown', onOutsidePointer, true);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', onWindowScroll, true);

    return () => {
      window.removeEventListener('keydown', onWindowKeyDown, true);
      document.removeEventListener('pointerdown', onOutsidePointer, true);
      document.removeEventListener('mousedown', onOutsidePointer, true);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', onWindowScroll, true);
    };
  }, [closeMenu, open, updatePosition]);

  if (items.length === 0) return null;

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      initialFocusIndexRef.current = 'first';
      setOpen(true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      initialFocusIndexRef.current = 'last';
      setOpen(true);
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menuEl = menuRef.current;
    if (!menuEl) return;
    const buttons = Array.from(
      menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    );
    if (buttons.length === 0) return;

    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = buttons[(currentIndex + 1 + buttons.length) % buttons.length];
      next?.focus({ preventScroll: true });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prev = buttons[(currentIndex - 1 + buttons.length) % buttons.length];
      prev?.focus({ preventScroll: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      buttons[0]?.focus({ preventScroll: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus({ preventScroll: true });
    } else if (event.key === 'Tab') {
      closeMenu(false);
    }
  };

  const portalContent =
    open && typeof document !== 'undefined'
      ? createPortal(
          <>
            <div
              ref={backdropRef}
              aria-hidden="true"
              data-testid={`task-actions-backdrop-${taskId}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                closeMenu(true);
              }}
              className="fixed inset-0 z-50 bg-transparent"
            />
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={`Actions for ${taskTitle}`}
              data-testid={`task-actions-menu-${taskId}`}
              data-placement={position.placement}
              onKeyDown={handleMenuKeyDown}
              onPointerDown={(event) => event.stopPropagation()}
              style={{
                left: `${position.left}px`,
                top: `${position.top}px`,
              }}
              className="lp-glass-panel lp-arrive fixed z-50 min-w-[188px] max-w-[calc(100vw-24px)] rounded-2xl p-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.42)] outline-none"
            >
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  data-testid={item.testId}
                  onClick={() => {
                    closeMenu(true);
                    item.onSelect();
                  }}
                  className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium transition-colors hover:bg-[var(--lp-glass-wash)] focus-visible:bg-[var(--lp-glass-wash)] ${
                    item.accent
                      ? 'text-[#F6C784]'
                      : 'text-[var(--lp-glass-ink)]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="flex h-5 w-5 shrink-0 items-center justify-center"
                  >
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1">{item.label}</span>
                </button>
              ))}
            </div>
          </>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid={`task-actions-menu-btn-${taskId}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`More actions for ${taskTitle}`}
        title="More actions"
        onKeyDown={handleTriggerKeyDown}
        onClick={() => {
          if (open) {
            closeMenu(false);
          } else {
            initialFocusIndexRef.current = 'first';
            setOpen(true);
          }
        }}
        className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] aria-expanded:bg-[var(--lp-glass-wash)] aria-expanded:text-[var(--lp-glass-ink)] sm:hidden"
      >
        <MoreDotsIcon />
      </button>
      {portalContent}
    </>
  );
}
