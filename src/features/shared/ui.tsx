'use client';

import {
  useEffect, useId, useRef, useState, type ComponentPropsWithRef, type ReactNode, type RefObject,
  type TextareaHTMLAttributes, type InputHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/hud/icons';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import type { IconProps } from './icons';

export const QUIET = 'text-[var(--lp-glass-muted)]';

export const PRIMARY_BUTTON =
  'flex min-h-11 items-center justify-center gap-2 rounded-full bg-[var(--lp-cream)] px-5 text-sm font-semibold text-[var(--lp-espresso)] transition-[opacity,scale] hover:opacity-90 active:scale-[0.98] disabled:cursor-default disabled:opacity-45';

export const QUIET_BUTTON =
  'flex min-h-10 items-center justify-center gap-1.5 rounded-full border border-[var(--lp-glass-border)] px-3.5 text-[13px] font-semibold transition-colors enabled:hover:bg-[var(--lp-glass-wash)] disabled:cursor-default disabled:opacity-40 max-sm:min-h-11';

export const ICON_BUTTON =
  'relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors after:absolute after:-inset-1 enabled:hover:bg-[var(--lp-glass-wash)] enabled:hover:text-[var(--lp-glass-ink)] disabled:cursor-default disabled:opacity-35';

interface DrawerProps {
  title: string;
  onClose: () => void;
  /** Next to the title. */
  actions?: ReactNode;
  /** side: a sheet on phones, a panel on the right on desktop. bottom: a low tray everywhere. */
  placement: 'side' | 'bottom';
  /** Desktop width preset for side drawers ('wide' expands cleanly up to 920px on >=640px). */
  width?: 'default' | 'wide';
  closeButton?: boolean;
  /** What Escape does first. True means that it has been dealt with. */
  onEscape?: () => boolean;
  /** Fallback element to focus on close when the original opener is missing, body, or disconnected. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/**
 * Frosted glass over the world, which stays in view and playable. It is mounted
 * on the body, because the stage takes every wheel and pinch for the camera.
 */
export function GlassDrawer({
  title, onClose, actions, placement, width = 'default', closeButton = true, onEscape, fallbackFocusRef, children,
}: DrawerProps) {
  const ref = useRef<HTMLElement>(null);
  const fallbackFocusPropRef = useRef(fallbackFocusRef);
  const titleId = useId();
  const keyboardInset = useVisualViewportInset();

  useEffect(() => {
    fallbackFocusPropRef.current = fallbackFocusRef;
  }, [fallbackFocusRef]);

  // The keyboard goes in with the player, and back to the button they came from.
  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      const focusMovedOutside =
        active instanceof HTMLElement &&
        active.isConnected &&
        active !== document.body &&
        active !== document.documentElement;
      if (focusMovedOutside) return;

      const canRestoreOpener =
        opener instanceof HTMLElement &&
        opener.isConnected &&
        opener !== document.body &&
        opener !== document.documentElement;
      if (canRestoreOpener) {
        opener.focus({ preventScroll: true });
        return;
      }

      const fallback = fallbackFocusPropRef.current?.current;
      if (fallback instanceof HTMLElement && fallback.isConnected) {
        fallback.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !onEscape?.()) onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, onEscape]);

  return createPortal(
    <section
      ref={ref}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-drawer-width={placement === 'side' ? width : undefined}
      data-keyboard-inset={keyboardInset > 0 ? keyboardInset : undefined}
      className={`lp-glass-panel lp-arrive fixed z-40 flex flex-col overflow-hidden outline-none ${
        placement === 'side'
          ? width === 'wide'
            ? 'inset-x-0 bottom-[var(--vv-inset-bottom,0px)] h-[min(82dvh,720px,max(240px,calc(100dvh-var(--safe-top)-108px)))] max-h-[calc(100dvh-var(--safe-top)-var(--vv-inset-bottom,0px)-16px)] rounded-t-[26px] sm:inset-x-auto sm:right-[calc(var(--safe-right)+14px)] sm:top-[calc(var(--safe-top)+64px)] sm:bottom-[max(calc(var(--safe-bottom)+14px),calc(var(--vv-inset-bottom,0px)+8px))] sm:h-auto sm:max-h-none sm:w-[min(920px,calc(100vw-var(--safe-left)-var(--safe-right)-88px))] sm:rounded-[26px]'
            : 'inset-x-0 bottom-[var(--vv-inset-bottom,0px)] h-[min(78dvh,680px,max(240px,calc(100dvh-var(--safe-top)-116px)))] max-h-[calc(100dvh-var(--safe-top)-var(--vv-inset-bottom,0px)-16px)] rounded-t-[26px] md:inset-x-auto md:right-[calc(var(--safe-right)+14px)] md:top-[calc(var(--safe-top)+64px)] md:bottom-[max(calc(var(--safe-bottom)+14px),calc(var(--vv-inset-bottom,0px)+8px))] md:h-auto md:max-h-none md:w-[400px] md:rounded-[26px]'
          : 'inset-x-0 bottom-[var(--vv-inset-bottom,0px)] mx-auto max-h-[calc(100dvh-var(--safe-top)-var(--vv-inset-bottom,0px)-16px)] max-w-[720px] rounded-t-[26px] md:bottom-[max(calc(var(--safe-bottom)+14px),calc(var(--vv-inset-bottom,0px)+8px))] md:rounded-[26px]'
      }`}
    >
      <div className="flex shrink-0 items-center gap-1 pb-1 pl-5 pr-3 pt-3">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-[-0.015em]">
          {title}
        </h2>
        {actions}
        {closeButton && (
          <button type="button" onClick={onClose} aria-label={`Close ${title}`} className={ICON_BUTTON}>
            <CloseIcon />
          </button>
        )}
      </div>
      {children}
    </section>,
    document.body,
  );
}

/** The part of a drawer that scrolls. */
export function DrawerBody({ children, labelledBy }: { children: ReactNode; labelledBy?: string }) {
  return (
    <div
      role={labelledBy ? 'tabpanel' : undefined}
      aria-labelledby={labelledBy}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-4 pb-[calc(var(--safe-bottom)+20px)] [[data-keyboard-inset]_&]:pb-5"
    >
      {children}
    </div>
  );
}

export function Notice({ text, onDismiss }: { text: string | null; onDismiss: () => void }) {
  if (!text) return null;
  return (
    <div
      role="status"
      className="mx-5 mb-1 mt-2 flex shrink-0 items-center gap-2 rounded-2xl border border-[var(--lp-accent-honey)]/50 bg-[var(--lp-accent-honey)]/15 py-1 pl-3.5 pr-1 text-[13px]"
    >
      <span className="min-w-0 flex-1">{text}</span>
      <button type="button" onClick={onDismiss} aria-label="Dismiss" className={ICON_BUTTON}>
        <CloseIcon size={14} />
      </button>
    </div>
  );
}

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: (props: IconProps) => ReactNode;
}

/** Icon over a short label, or the label alone. */
export function Tabs<T extends string>({
  label, items, value, onChange, idPrefix,
}: {
  label: string;
  items: readonly TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Gives each tab an id, for the panel to point at. */
  idPrefix?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const hasIcons = items.some((item) => Boolean(item.icon));
  const itemKey = items.map((item) => item.id).join('\0');

  // Keep the selected tab visible if a narrow viewport overflows the strip,
  // scrolling only the tablist horizontally without nudging ancestor containers.
  useEffect(() => {
    const list = listRef.current;
    const active = tabRefs.current.get(value);
    if (!list || !active) return;
    const maxScroll = list.scrollWidth - list.clientWidth;
    if (maxScroll <= 0) return;

    const listRect = list.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const hasLayoutRects = activeRect.width > 0 || listRect.width > 0;
    const activeLeft = hasLayoutRects
      ? activeRect.left - listRect.left + list.scrollLeft
      : active.offsetLeft;
    const activeWidth = hasLayoutRects ? activeRect.width : active.offsetWidth;
    const activeRight = activeLeft + activeWidth;
    const viewLeft = list.scrollLeft;
    const viewRight = viewLeft + list.clientWidth;

    const margin = 8;
    let nextLeft: number | null = null;
    if (activeLeft < viewLeft) {
      nextLeft = Math.max(0, activeLeft - margin);
    } else if (activeRight > viewRight) {
      nextLeft = Math.min(maxScroll, activeRight - list.clientWidth + margin);
    }

    if (nextLeft !== null && Math.abs(nextLeft - list.scrollLeft) > 0.5) {
      list.scrollLeft = nextLeft;
    }
  }, [value, itemKey]);

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      className={`relative flex shrink-0 overflow-x-auto overscroll-x-contain border-b border-[var(--lp-glass-border)] pb-2.5 pt-1 [scrollbar-width:none] ${
        hasIcons ? 'gap-0.5 px-2' : 'gap-1 px-4'
      }`}
    >
      {items.map(({ id, label: name, icon: Icon }) => {
        const selected = id === value;
        return (
          <button
            key={id}
            ref={(node) => {
              if (node) tabRefs.current.set(id, node);
              else tabRefs.current.delete(id);
            }}
            id={idPrefix && `${idPrefix}-${id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(id)}
            className={`flex shrink-0 items-center justify-center rounded-2xl font-semibold tracking-[-0.01em] transition-colors ${
              Icon
                ? 'min-h-11 min-w-11 grow flex-col gap-1 whitespace-nowrap px-0.5 py-2 text-[11px]'
                : 'h-11 whitespace-nowrap px-3.5 text-[13px] sm:h-9'
            } ${
              selected
                ? 'bg-[var(--lp-glass-ink)]/14 text-[var(--lp-glass-ink)]'
                : `${QUIET} hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]`
            }`}
          >
            {Icon && <Icon />}
            {name}
          </button>
        );
      })}
    </div>
  );
}

export function Field({
  label, hint, children, className = '',
}: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className={`mb-1.5 block text-xs font-medium ${QUIET}`}>
        {label}
        {hint && <span className="font-normal"> · {hint}</span>}
      </span>
      {children}
    </label>
  );
}

/** A group of controls under one caption, where a <label> would only name the first. */
export function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <p className={`mb-1.5 text-xs font-medium ${QUIET}`}>{label}</p>
      {children}
    </div>
  );
}

export function TextInput(props: ComponentPropsWithRef<'input'>) {
  return <input type="text" autoComplete="off" {...props} className={`lp-field ${props.className ?? ''}`} />;
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={3} {...props} className={`lp-field resize-none ${props.className ?? ''}`} />;
}

/** An empty field means "not given", not zero. */
export function NumberInput({
  value, onValue, ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: number | null;
  onValue: (value: number | null) => void;
}) {
  return (
    <TextInput
      {...props}
      type="number"
      inputMode="decimal"
      value={value ?? ''}
      onChange={(event) => {
        const next = event.target.valueAsNumber;
        onValue(Number.isFinite(next) ? next : null);
      }}
    />
  );
}

export function Choices<T extends string>({
  label, items, value, onChange,
}: {
  label: string;
  items: readonly { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-[13px] bg-[var(--lp-glass-wash)] p-[3px]">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={item.id === value}
          onClick={() => onChange(item.id)}
          className={`h-11 min-w-0 flex-1 truncate rounded-[10px] px-1.5 text-[13px] font-semibold transition-colors sm:h-9 ${
            item.id === value
              ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)]'
              : `${QUIET} hover:text-[var(--lp-glass-ink)]`
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  label, description, checked, onChange, disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={`${id}-label`}
      aria-describedby={description ? `${id}-text` : undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex min-h-11 w-full items-center gap-3 text-left disabled:cursor-default disabled:opacity-50"
    >
      <span className="min-w-0 flex-1">
        <span id={`${id}-label`} className="block text-[13px] font-semibold">{label}</span>
        {description && (
          <span id={`${id}-text`} className={`mt-0.5 block text-xs leading-snug ${QUIET}`}>{description}</span>
        )}
      </span>
      <span
        aria-hidden="true"
        className={`relative h-[26px] w-[44px] shrink-0 rounded-full border transition-colors ${
          checked
            ? 'border-transparent bg-[var(--lp-accent-sage)]'
            : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)]'
        }`}
      >
        <span
          className={`absolute left-[2px] top-[2px] h-5 w-5 rounded-full bg-[var(--lp-cream)] transition-transform duration-200 ease-[var(--lp-ease-spring)] ${
            checked ? 'translate-x-[18px]' : ''
          }`}
        />
      </span>
    </button>
  );
}

/** Asks once more, in place, before something is gone for good. */
export function DeleteButton({
  onDelete, label, icon,
}: { onDelete: () => void; label: string; icon: ReactNode }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 4000);
    return () => clearTimeout(timer);
  }, [asking]);
  return asking ? (
    <button
      type="button"
      onClick={onDelete}
      onBlur={() => setAsking(false)}
      autoFocus
      aria-label={`Confirm: ${label}`}
      className="h-11 shrink-0 rounded-full bg-[#d9705f] px-3 text-xs font-semibold text-[#2a1310] sm:h-9"
    >
      Delete?
    </button>
  ) : (
    <button type="button" onClick={() => setAsking(true)} aria-label={label} title={label} className={ICON_BUTTON}>
      {icon}
    </button>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className={`py-6 text-center text-[13px] leading-relaxed text-balance ${QUIET}`}>{children}</p>;
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-7 text-[13px] font-semibold tracking-[-0.01em]">{children}</h3>;
}
