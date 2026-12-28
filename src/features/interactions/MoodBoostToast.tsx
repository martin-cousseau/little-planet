'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { KissHeartIcon, MoodSparkleIcon } from './icons';
import type { MoodToast } from './kissTypes';

export const MOOD_TOAST_DURATION_MS = 3200;

export interface MoodBoostToastProps {
  toast: MoodToast | null;
  onDismiss: () => void;
}

/**
 * Warm floating "+Mood" / "Mood boosted" pill notification.
 * Positioned below the top HUD pill so it never collides with chat bar or left dock.
 */
export function MoodBoostToast({ toast, onDismiss }: MoodBoostToastProps) {
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(onDismiss, MOOD_TOAST_DURATION_MS);
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);

  if (!toast) return null;

  const content = (
    <div
      role="status"
      aria-live="polite"
      data-testid="mood-boost-toast"
      className="lp-glass-panel lp-arrive pointer-events-none fixed left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[#f5a7b3]/40 px-3.5 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.34)]"
      style={{
        top: 'calc(var(--safe-top) + 64px)',
        maxWidth: 'calc(100vw - var(--safe-left) - var(--safe-right) - 28px)',
      }}
    >
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#f06a7e]/20 text-[#ff99a8]">
        <KissHeartIcon size={12} />
      </span>
      <span className="text-[12px] font-semibold text-[#ffe8ed]">{toast.title}</span>
      {toast.subtitle && (
        <span className="truncate text-[12px] font-medium text-[var(--lp-glass-muted)]">
          · {toast.subtitle}
        </span>
      )}
      <MoodSparkleIcon size={13} className="text-[#ffe29a]" />
    </div>
  );

  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
