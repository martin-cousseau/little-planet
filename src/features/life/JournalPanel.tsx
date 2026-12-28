'use client';

import { useState } from 'react';
import { LockIcon, PencilIcon } from '@/hud/icons';
import { TrashIcon } from '../shared/icons';
import { DeleteButton, Empty, Field, ICON_BUTTON, QUIET, TextArea, TextInput } from '../shared/ui';
import { useLifeStore } from './lifeStore';
import { FormButtons, formatDay, NewButton, today, useDraft, useSave } from './panelKit';
import { filterJournal } from './journalFilter';
import { LIMITS, type JournalInput } from './types';

/** Tags are typed as one line, and split when the entry is saved. */
type Draft = Omit<JournalInput, 'tags'> & { id: string | null; tags: string };

export function PrivateBadge({ text = 'Private · Only you can read this' }: { text?: string }) {
  return (
    <p className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--lp-accent-sage)]/60 bg-[var(--lp-accent-sage)]/20 px-3 py-2.5 text-[13px] font-semibold">
      <LockIcon size={15} />
      {text}
    </p>
  );
}

function JournalForm() {
  const { draft, patch, close } = useDraft<Draft>('journal');
  const { saving, save } = useSave(close);
  if (!draft) return null;
  return (
    <form
      className="mt-4 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const { id, tags, ...rest } = draft;
        const input = { ...rest, tags: tags.split(/[,\s]+/) };
        const { createJournalEntry, updateJournalEntry } = useLifeStore.getState();
        void save(() => (id ? updateJournalEntry(id, input) : createJournalEntry(input)));
      }}
    >
      <div className="grid grid-cols-[1fr_140px] gap-3">
        <Field label="Title" hint="optional">
          <TextInput
            value={draft.title} maxLength={LIMITS.journalTitle}
            onChange={(event) => patch({ title: event.target.value })}
          />
        </Field>
        <Field label="Day">
          <TextInput
            type="date" required value={draft.entry_date}
            onChange={(event) => event.target.value && patch({ entry_date: event.target.value })}
          />
        </Field>
      </div>
      <Field label="Entry">
        <TextArea
          required value={draft.body} maxLength={LIMITS.journalBody} rows={10} placeholder="Dear diary…"
          onChange={(event) => patch({ body: event.target.value })}
        />
      </Field>
      <Field label="Tags" hint="separated by spaces">
        <TextInput
          value={draft.tags} maxLength={300} placeholder="gratitude family" autoCapitalize="none"
          onChange={(event) => patch({ tags: event.target.value })}
        />
      </Field>
      <FormButtons
        saving={saving} disabled={!draft.body.trim()} onCancel={close}
        label={draft.id ? 'Save changes' : 'Save entry'}
      />
    </form>
  );
}

export function JournalPanel() {
  const journal = useLifeStore((state) => state.journal);
  const { draft, open } = useDraft<Draft>('journal');
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState<string | null>(null);

  if (draft) {
    return (
      <>
        <PrivateBadge />
        <JournalForm />
      </>
    );
  }

  const tags = [...new Set(journal.flatMap((entry) => entry.tags))].sort();
  // A tag whose last entry is gone no longer filters.
  const activeTag = tag && tags.includes(tag) ? tag : null;
  const shown = filterJournal(journal, search, activeTag);

  return (
    <>
      <PrivateBadge />
      <div className="mt-4">
        <NewButton onClick={() => open({ id: null, entry_date: today(), title: '', body: '', tags: '' })}>
          New entry
        </NewButton>
      </div>
      {journal.length > 0 && (
        <TextInput
          type="search" className="mt-3" value={search} placeholder="Search your journal" aria-label="Search your journal"
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      {tags.length > 0 && (
        <div role="group" aria-label="Filter by tag" className="mt-2 flex flex-wrap gap-1.5">
          {tags.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === activeTag}
              onClick={() => setTag(name === activeTag ? null : name)}
              className={`h-8 rounded-full px-3 text-xs font-medium transition-colors ${
                name === activeTag
                  ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)]'
                  : `bg-[var(--lp-glass-ink)]/10 ${QUIET} hover:text-[var(--lp-glass-ink)]`
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 && (
        <Empty>{journal.length === 0 ? 'A quiet place for your thoughts.' : 'Nothing matches.'}</Empty>
      )}
      <ul className="mt-4 space-y-2.5">
        {shown.map((entry) => (
          <li key={entry.id} className="lp-card p-3.5">
            <div className="flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-semibold">{entry.title || formatDay(entry.entry_date)}</p>
                <p className={`mt-0.5 text-xs ${QUIET}`}>
                  {[entry.title && formatDay(entry.entry_date), entry.tags.join(', ')].filter(Boolean).join(' · ')}
                </p>
              </div>
              <button
                type="button" aria-label={`Edit ${entry.title || formatDay(entry.entry_date)}`} className={ICON_BUTTON}
                onClick={() => open({
                  id: entry.id, entry_date: entry.entry_date, title: entry.title, body: entry.body,
                  tags: entry.tags.join(' '),
                })}
              >
                <PencilIcon size={15} />
              </button>
              <DeleteButton
                label={`Delete ${entry.title || formatDay(entry.entry_date)}`} icon={<TrashIcon size={15} />}
                onDelete={() => void useLifeStore.getState().deleteJournalEntry(entry.id)}
              />
            </div>
            <p className="mt-2 select-text whitespace-pre-wrap break-words text-[13px] leading-relaxed">{entry.body}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
