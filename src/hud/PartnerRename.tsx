'use client';

import { useState, type FormEvent } from 'react';
import {
  DEFAULT_PARTNER_NICKNAME,
  normalizePartnerNickname,
  PARTNER_NICKNAME_MAX,
} from '@/lib/partnerNickname';
import { useWorldStore } from '@/store/worldStore';

export function PencilIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      className="h-3.5 w-3.5"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m4 16 .8-3.4 8.4-8.4a1.6 1.6 0 0 1 2.3 0l.3.3a1.6 1.6 0 0 1 0 2.3l-8.4 8.4L4 16Z" />
      <path d="m11.8 5.6 2.6 2.6" />
    </svg>
  );
}

export interface PartnerRenameFormProps {
  /** Runs after the new name is in the store. */
  onRenamed?: () => void;
  onClose: () => void;
}

/** Inline rename field. It takes its colors from the pill or sheet around it. */
export function PartnerRenameForm({ onRenamed, onClose }: PartnerRenameFormProps) {
  const current = useWorldStore((state) => state.partnerNickname);
  const setPartnerNickname = useWorldStore((state) => state.setPartnerNickname);
  // The default is a placeholder, not a name to edit.
  const [draft, setDraft] = useState(current === DEFAULT_PARTNER_NICKNAME ? '' : current);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (normalizePartnerNickname(draft) !== current) {
      setPartnerNickname(draft);
      onRenamed?.();
    }
    onClose();
  };

  return (
    <form onSubmit={handleSubmit} className="flex min-w-0 flex-1 items-center gap-1">
      <input
        type="text"
        autoFocus
        autoComplete="off"
        enterKeyHint="done"
        value={draft}
        maxLength={PARTNER_NICKNAME_MAX}
        placeholder={DEFAULT_PARTNER_NICKNAME}
        aria-label="Partner nickname"
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          // The wardrobe also closes on Escape. Only cancel the rename.
          event.stopPropagation();
          onClose();
        }}
        className="w-32 min-w-0 flex-1 rounded-lg bg-current/10 px-2 py-1 text-[13px] text-inherit placeholder:text-current/50 focus:outline-2 focus:outline-[var(--lp-accent-honey)]"
      />
      <button
        type="submit"
        className="shrink-0 rounded-full bg-[var(--lp-accent-sage)] px-2.5 py-1 text-[11px] font-semibold text-[#FAF5EE]"
      >
        Save
      </button>
      <button
        type="button"
        onClick={onClose}
        className="shrink-0 rounded-full px-1.5 py-1 text-[11px] font-medium opacity-70 hover:opacity-100"
      >
        Cancel
      </button>
    </form>
  );
}
