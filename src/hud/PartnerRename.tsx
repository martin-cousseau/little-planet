'use client';

import { useState, type FormEvent } from 'react';
import {
  DEFAULT_PARTNER_NICKNAME,
  normalizePartnerNickname,
  PARTNER_NICKNAME_MAX,
} from '@/lib/partnerNickname';
import { useWorldStore } from '@/store/worldStore';
import { CheckIcon, CloseIcon } from './icons';

const ACTION =
  'flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-current/10 sm:h-8 sm:w-8';

export interface PartnerRenameFormProps {
  /** Runs after the new name is in the store. */
  onRenamed?: () => void;
  onClose: () => void;
}

/** Inline rename field. It takes its color, height and focus border from the pill around it. */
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
    <form onSubmit={handleSubmit} className="flex h-full min-w-0 flex-1 items-center">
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
        // 16px keeps iOS from zooming in when the field takes focus.
        className="h-full w-0 min-w-0 flex-1 bg-transparent px-3 text-base font-medium text-inherit outline-none placeholder:text-current/45 sm:text-[13px]"
      />
      <button type="submit" aria-label="Save" title="Save" className={ACTION}>
        <CheckIcon size={16} />
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="Cancel"
        title="Cancel"
        className={`${ACTION} opacity-60 hover:opacity-100`}
      >
        <CloseIcon size={16} />
      </button>
    </form>
  );
}
