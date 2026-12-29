'use client';

import { useState } from 'react';
import { CheckIcon, CloseIcon, PencilIcon } from '@/hud/icons';
import { PlusIcon, TrashIcon } from '../shared/icons';
import {
  Choices, DeleteButton, Empty, Field, Group, ICON_BUTTON, QUIET, TextArea, TextInput,
} from '../shared/ui';
import { useLifeStore } from './lifeStore';
import { dateOrNull, FormButtons, formatDay, NewButton, Tag, useDraft, useSave } from './panelKit';
import { LIMITS, TRIP_STATUSES, type Trip, type TripInput } from './types';

/** The checklist is edited on the card, where the partner may be ticking it too. */
type Draft = Omit<TripInput, 'checklist'> & { id: string | null };

function TripForm() {
  const { draft, patch, close } = useDraft<Draft>('trips');
  const { saving, save } = useSave(close);
  if (!draft) return null;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const { id, ...input } = draft;
        const { createTrip, updateTrip } = useLifeStore.getState();
        void save(() => (id ? updateTrip(id, input) : createTrip({ ...input, checklist: [] })));
      }}
    >
      <Field label="Title">
        <TextInput
          required value={draft.title} maxLength={LIMITS.title} placeholder="Spring escape"
          onChange={(event) => patch({ title: event.target.value })}
        />
      </Field>
      <Field label="Destination">
        <TextInput
          required value={draft.destination} maxLength={LIMITS.title} placeholder="Lisbon"
          onChange={(event) => patch({ destination: event.target.value })}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="From">
          <TextInput
            type="date" value={draft.start_date ?? ''}
            onChange={(event) => patch({ start_date: dateOrNull(event.target.value) })}
          />
        </Field>
        <Field label="Until">
          <TextInput
            type="date" min={draft.start_date ?? undefined} value={draft.end_date ?? ''}
            onChange={(event) => patch({ end_date: dateOrNull(event.target.value) })}
          />
        </Field>
      </div>
      <Group label="Status">
        <Choices label="Status" items={TRIP_STATUSES} value={draft.status} onChange={(status) => patch({ status })} />
      </Group>
      <Field label="Notes">
        <TextArea
          value={draft.notes ?? ''} maxLength={LIMITS.tripNotes} placeholder="Places to see, things to eat…"
          onChange={(event) => patch({ notes: event.target.value })}
        />
      </Field>
      <FormButtons saving={saving} label={draft.id ? 'Save changes' : 'Add trip'} onCancel={close} />
    </form>
  );
}

function Checklist({ trip }: { trip: Trip }) {
  const [text, setText] = useState('');
  const { addChecklistItem, toggleChecklistItem, removeChecklistItem } = useLifeStore.getState();
  return (
    <div className="mt-3 border-t border-[var(--lp-glass-border)] pt-2">
      <ul>
        {trip.checklist.map((item) => (
          <li key={item.id} className="flex items-center gap-1">
            <button
              type="button" role="checkbox" aria-checked={item.done}
              onClick={() => void toggleChecklistItem(trip.id, item.id)}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left text-[13px] sm:min-h-10"
            >
              <span
                aria-hidden="true"
                className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border ${
                  item.done
                    ? 'border-transparent bg-[var(--lp-accent-sage)] text-[var(--lp-cream)]'
                    : 'border-[var(--lp-glass-border-focus)]'
                }`}
              >
                {item.done && <CheckIcon size={12} />}
              </span>
              <span className={`min-w-0 break-words ${item.done ? `line-through ${QUIET}` : ''}`}>{item.text}</span>
            </button>
            <button
              type="button" aria-label={`Remove ${item.text}`} className={ICON_BUTTON}
              onClick={() => void removeChecklistItem(trip.id, item.id)}
            >
              <CloseIcon size={13} />
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-1 flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (!text.trim()) return;
          void addChecklistItem(trip.id, text);
          setText('');
        }}
      >
        <TextInput
          value={text} maxLength={160} placeholder="Add to the list" aria-label={`Add to the list for ${trip.title}`}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" disabled={!text.trim()} aria-label="Add" className={ICON_BUTTON}>
          <PlusIcon />
        </button>
      </form>
    </div>
  );
}

function when({ start_date: start, end_date: end }: Trip): string {
  if (start && end && start !== end) return `${formatDay(start)} – ${formatDay(end)}`;
  return start ? formatDay(start) : end ? `until ${formatDay(end)}` : 'No dates yet';
}

export function TripsPanel() {
  const trips = useLifeStore((state) => state.trips);
  const { draft, open } = useDraft<Draft>('trips');
  if (draft) return <TripForm />;
  return (
    <>
      <NewButton
        onClick={() => open({
          id: null, title: '', destination: '', start_date: null, end_date: null, status: 'idea', notes: null,
        })}
      >
        Plan a trip
      </NewButton>
      <p className={`mt-3 text-center text-xs ${QUIET}`}>Trips belong to both of you. Either one can edit them.</p>
      {trips.length === 0 && <Empty>Where to next?</Empty>}
      <ul className="mt-4 space-y-2.5">
        {trips.map((trip) => {
          const { id, title, destination, start_date, end_date, status, notes } = trip;
          return (
            <li key={id} className="lp-card p-3.5">
              <div className="flex items-start gap-1">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold">{title}</p>
                  <p className={`mt-0.5 break-words text-xs ${QUIET}`}>{destination} · {when(trip)}</p>
                  <p className="mt-2"><Tag>{TRIP_STATUSES.find((item) => item.id === status)!.label}</Tag></p>
                </div>
                <button
                  type="button" aria-label={`Edit ${title}`} className={ICON_BUTTON}
                  onClick={() => open({ id, title, destination, start_date, end_date, status, notes })}
                >
                  <PencilIcon size={15} />
                </button>
                <DeleteButton
                  label={`Delete ${title}`} icon={<TrashIcon size={15} />}
                  onDelete={() => void useLifeStore.getState().deleteTrip(id)}
                />
              </div>
              {notes && <p className="mt-2.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed">{notes}</p>}
              <Checklist trip={trip} />
            </li>
          );
        })}
      </ul>
    </>
  );
}
