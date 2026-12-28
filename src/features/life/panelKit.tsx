'use client';

import { useState } from 'react';
import { deviceTimeZone, localDateInTimeZone } from '@/lib/localDate';
import type { LifeTab } from '../shared/featureUi';
import { PlusIcon } from '../shared/icons';
import { PRIMARY_BUTTON, QUIET, QUIET_BUTTON } from '../shared/ui';
import { useLifeStore } from './lifeStore';
import type { CheckinMood } from './types';

export function today(): string {
  return localDateInTimeZone(deviceTimeZone());
}

/** "Mon 28 Dec", with the year only if it is another one. */
export function formatDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short',
    year: day.slice(0, 4) === today().slice(0, 4) ? undefined : 'numeric',
  });
}

/** "28 Dec", for dates that are close by. */
export function formatShortDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: 'UTC', day: 'numeric', month: 'short',
  });
}

/** An empty date field is no date. */
export const dateOrNull = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

/**
 * A form that outlives its drawer. It is kept in the store, in memory only,
 * until it is sent or discarded.
 */
export function useDraft<T extends object>(tab: LifeTab) {
  const draft = useLifeStore((state) => state.drafts[tab]) as T | undefined;
  const { setDraft } = useLifeStore.getState();
  return {
    draft,
    open: (value: T) => setDraft(tab, value),
    patch: (change: Partial<T>) => {
      const current = useLifeStore.getState().drafts[tab] as T | undefined;
      if (current) setDraft(tab, { ...current, ...change });
    },
    close: () => setDraft(tab, undefined),
  };
}

/** Runs one save at a time, and closes the form only if it worked. */
export function useSave(onSaved: () => void) {
  const [saving, setSaving] = useState(false);
  async function save(request: () => Promise<boolean>) {
    if (saving) return;
    setSaving(true);
    const saved = await request();
    setSaving(false);
    if (saved) onSaved();
  }
  return { saving, save };
}

export function NewButton({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`${PRIMARY_BUTTON} w-full`}>
      <PlusIcon size={16} />
      {children}
    </button>
  );
}

export function FormButtons({
  saving, label, onCancel, disabled,
}: { saving: boolean; label: string; onCancel: () => void; disabled?: boolean }) {
  return (
    <div className="flex gap-2 pt-1">
      <button type="button" onClick={onCancel} className={`${QUIET_BUTTON} min-h-11`}>Cancel</button>
      <button type="submit" disabled={saving || disabled} className={`${PRIMARY_BUTTON} flex-1`}>
        {saving ? 'Saving…' : label}
      </button>
    </div>
  );
}

const MOUTHS: Record<CheckinMood, string> = {
  radiant: 'M7.5 13.5a4.6 4.6 0 0 0 9 0z',
  good: 'M8 14.5s1.5 2 4 2 4-2 4-2',
  calm: 'M8.5 15.2h7',
  tired: 'M10 16h4',
  low: 'M8 16.5s1.5-2 4-2 4 2 4 2',
  stressed: 'm8 16 1.4-1.4 1.3 1.4 1.3-1.4 1.3 1.4 1.3-1.4L16 16',
};
const EYES: Record<CheckinMood, string> = {
  radiant: 'M7.6 9.6a1.5 1.5 0 0 1 2.6 0M13.8 9.6a1.5 1.5 0 0 1 2.6 0',
  good: 'M9 9.2v.6M15 9.2v.6',
  calm: 'M7.8 9.4a1.4 1.4 0 0 0 2.4 0M13.8 9.4a1.4 1.4 0 0 0 2.4 0',
  tired: 'M7.6 10h2.8M13.6 10h2.8',
  low: 'M9 9.6v.6M15 9.6v.6',
  stressed: 'm7.8 8.6 2 1.2M16.2 8.6l-2 1.2',
};

export function MoodFace({ mood, size = 24 }: { mood: string; size?: number }) {
  const known: CheckinMood = mood in MOUTHS ? (mood as CheckinMood) : 'calm';
  return (
    <svg
      aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" className="shrink-0"
      stroke="currentColor" strokeWidth={(1.4 * 24) / size} strokeLinecap="round" strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      <path d={EYES[known]} />
      <path d={MOUTHS[known]} />
    </svg>
  );
}

export function Tag({ children }: { children: string }) {
  return (
    <span className={`inline-block rounded-full bg-[var(--lp-glass-ink)]/10 px-2 py-0.5 text-[11px] font-medium ${QUIET}`}>
      {children}
    </span>
  );
}
