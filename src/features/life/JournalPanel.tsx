'use client';

import { useEffect, useId, useState } from 'react';
import { BookIcon, PlusIcon } from '../shared/icons';
import { Field, PRIMARY_BUTTON, QUIET, TextArea, TextInput } from '../shared/ui';
import { JournalDashboard } from './JournalDashboard';
import { useJournalIdentity, type JournalIdentity } from './journalIdentity';
import { useLifeStore } from './lifeStore';
import { FormButtons, today, useDraft, useSave } from './panelKit';
import { LIMITS, type JournalInput, type JournalMode } from './types';

/** Creation-only draft. Tags are typed as one line and split on save. */
type Draft = Omit<JournalInput, 'tags'> & {
  tags: string;
  audienceKey: string;
};

function ChevronRightIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="shrink-0 opacity-75"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function audienceKeyFor(identity: JournalIdentity): string {
  return `${identity.spaceId ?? ''}:${identity.partnerId ?? ''}`;
}

function JournalForm({ identity }: { identity: JournalIdentity }) {
  const { draft, patch, close } = useDraft<Draft>('journal');
  const { saving, save } = useSave(close);
  const sharingDescId = useId();

  const canShare = Boolean(identity.viewerId && identity.spaceId);
  const currentAudienceKey = audienceKeyFor(identity);

  // If the selected audience changes while a draft is checked for sharing,
  // clear the checkbox so the author makes a fresh sharing decision.
  useEffect(() => {
    if (!draft) return;
    if (draft.audienceKey !== currentAudienceKey) {
      patch({
        audienceKey: currentAudienceKey,
        ...(draft.is_shared ? { is_shared: false } : {}),
      });
    }
  }, [currentAudienceKey, draft, patch]);

  if (!draft) return null;

  const shareLabel = identity.hasPartner
    ? `Share with ${identity.partnerNickname}`
    : 'Share with planet';

  let sharingHint =
    'Planet members can see which days you write. Your words are shared only when you tick this box.';
  if (!canShare) {
    sharingHint = 'Sharing is available when signed in.';
  } else if (draft.is_shared) {
    sharingHint = identity.hasPartner
      ? 'Everyone in this planet can read this entry, including its title and tags.'
      : 'Everyone in this planet (including future members) can read this entry, including its title and tags.';
  }

  return (
    <form
      className="lp-journal-form space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const input: JournalInput = {
          entry_date: draft.entry_date,
          title: draft.title,
          body: draft.body,
          is_shared: canShare ? Boolean(draft.is_shared) : false,
          tags: draft.tags.split(/[,\s]+/),
        };
        const { createJournalEntry } = useLifeStore.getState();
        void save(() => createJournalEntry(input));
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_140px] gap-3">
        <Field label="Title" hint="optional">
          <TextInput
            value={draft.title}
            maxLength={LIMITS.journalTitle}
            onChange={(event) => patch({ title: event.target.value })}
          />
        </Field>
        <Field label="Day">
          <TextInput
            type="date"
            required
            value={draft.entry_date}
            onChange={(event) => event.target.value && patch({ entry_date: event.target.value })}
          />
        </Field>
      </div>

      <Field label="Entry">
        <TextArea
          required
          value={draft.body}
          maxLength={LIMITS.journalBody}
          rows={10}
          placeholder="Dear diary…"
          onChange={(event) => patch({ body: event.target.value })}
        />
      </Field>

      <Field label="Tags" hint="separated by spaces">
        <TextInput
          value={draft.tags}
          maxLength={300}
          placeholder="gratitude family"
          autoCapitalize="none"
          onChange={(event) => patch({ tags: event.target.value })}
        />
      </Field>

      <div className="rounded-2xl border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-3.5 py-2.5">
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={canShare ? draft.is_shared : false}
            disabled={saving || !canShare}
            aria-describedby={sharingDescId}
            onChange={(event) => patch({ is_shared: event.currentTarget.checked })}
            className="h-5 w-5 shrink-0 rounded accent-[var(--lp-accent-sage)] disabled:cursor-default disabled:opacity-50"
          />
          <span className="min-w-0 flex-1 break-words text-[13px] font-semibold">
            {shareLabel}
          </span>
        </label>
        <p id={sharingDescId} className={`mt-1 pl-8 text-xs leading-snug ${QUIET}`}>
          {sharingHint}
        </p>
      </div>

      <FormButtons
        saving={saving}
        disabled={!draft.body.trim()}
        onCancel={close}
        label="Save entry"
      />
    </form>
  );
}

const SUBMENU_SECONDARY_BUTTON =
  'flex min-h-12 w-full items-center gap-3 rounded-2xl border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-4 py-3 text-left text-sm font-semibold text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-bg-hover)] active:scale-[0.99]';

export function JournalPanel() {
  const identity = useJournalIdentity();
  const { draft, open } = useDraft<Draft>('journal');
  const [dashboardMode, setDashboardMode] = useState<JournalMode | null>(null);

  // If the user signs out or loses the partner while viewing Partner Journal, close cleanly.
  const activeDashboardMode =
    dashboardMode === 'partner' && !identity.hasPartner ? null : dashboardMode;

  if (draft) {
    return <JournalForm identity={identity} />;
  }

  return (
    <>
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => setDashboardMode('self')}
          className={SUBMENU_SECONDARY_BUTTON}
        >
          <BookIcon size={18} />
          <span className="min-w-0 flex-1 break-words">Open my journal</span>
          <ChevronRightIcon size={16} />
        </button>

        <button
          type="button"
          onClick={() =>
            open({
              entry_date: today(),
              title: '',
              body: '',
              tags: '',
              is_shared: false,
              audienceKey: audienceKeyFor(identity),
            })
          }
          className={`${PRIMARY_BUTTON} min-h-12 w-full`}
        >
          <PlusIcon size={16} />
          <span>New entry</span>
        </button>

        {identity.hasPartner ? (
          <button
            type="button"
            onClick={() => setDashboardMode('partner')}
            className={SUBMENU_SECONDARY_BUTTON}
          >
            <BookIcon size={18} />
            <span className="min-w-0 flex-1 break-words">
              Read {identity.partnerNickname}&apos;s journal
            </span>
            <ChevronRightIcon size={16} />
          </button>
        ) : (
          <p className={`rounded-2xl border border-[var(--lp-glass-border)]/70 px-4 py-3 text-center text-xs leading-relaxed ${QUIET}`}>
            Your partner’s journal will appear here when they join.
          </p>
        )}
      </div>

      {activeDashboardMode && (
        <JournalDashboard
          mode={activeDashboardMode}
          viewerId={identity.viewerId}
          spaceId={identity.spaceId}
          targetUserId={
            activeDashboardMode === 'self' ? identity.viewerId : identity.partnerId
          }
          nickname={identity.partnerNickname}
          onClose={() => setDashboardMode(null)}
        />
      )}
    </>
  );
}
