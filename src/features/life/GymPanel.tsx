'use client';

import { PencilIcon } from '@/hud/icons';
import { useWorldStore } from '@/store/worldStore';
import { PlusIcon, TrashIcon } from '../shared/icons';
import {
  DeleteButton, Empty, Field, Group, ICON_BUTTON, NumberInput, QUIET, QUIET_BUTTON, TextArea, TextInput,
} from '../shared/ui';
import { newId } from '../shared/sync';
import { useLifeStore } from './lifeStore';
import { FormButtons, formatDay, NewButton, Tag, today, useDraft, useSave } from './panelKit';
import { LIMITS, type GymExercise, type GymInput } from './types';

type Draft = GymInput & { id: string | null };

const exercise = (): GymExercise => ({ id: newId(), name: '', sets: 3, reps: 10, weight_kg: null });

/** "3 × 10 · 40 kg", as much of it as is known. */
function describe({ sets, reps, weight_kg }: GymExercise): string {
  const volume = sets && reps ? `${sets} × ${reps}` : sets ? `${sets} sets` : reps ? `${reps} reps` : '';
  return [volume, weight_kg ? `${weight_kg} kg` : ''].filter(Boolean).join(' · ');
}

function GymForm() {
  const { draft, patch, close } = useDraft<Draft>('gym');
  const { saving, save } = useSave(close);
  if (!draft) return null;
  const change = (id: string, next: Partial<GymExercise>) =>
    patch({ exercises: draft.exercises.map((item) => (item.id === id ? { ...item, ...next } : item)) });

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const { id, ...input } = draft;
        const { createGymSession, updateGymSession } = useLifeStore.getState();
        void save(() => (id ? updateGymSession(id, input) : createGymSession(input)));
      }}
    >
      <Field label="Title">
        <TextInput
          required value={draft.title} maxLength={LIMITS.title} placeholder="Leg day"
          onChange={(event) => patch({ title: event.target.value })}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Day">
          <TextInput
            type="date" required value={draft.session_date}
            onChange={(event) => event.target.value && patch({ session_date: event.target.value })}
          />
        </Field>
        <Field label="Duration" hint="minutes">
          <NumberInput
            min={1} max={600} step={1} inputMode="numeric" placeholder="45" value={draft.duration_min}
            onValue={(duration_min) => patch({ duration_min })}
          />
        </Field>
      </div>
      <Group label="Exercises">
        <ul className="space-y-2">
          {draft.exercises.map((item, index) => (
            <li key={item.id} className="lp-card space-y-2 p-2.5">
              <div className="flex items-center gap-1">
                <TextInput
                  value={item.name} maxLength={80} placeholder="Exercise" aria-label={`Exercise ${index + 1}`}
                  onChange={(event) => change(item.id, { name: event.target.value })}
                />
                <button
                  type="button" aria-label={`Remove exercise ${index + 1}`} className={ICON_BUTTON}
                  onClick={() => patch({ exercises: draft.exercises.filter(({ id }) => id !== item.id) })}
                >
                  <TrashIcon size={15} />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Field label="Sets">
                  <NumberInput
                    min={1} max={99} step={1} inputMode="numeric" value={item.sets}
                    onValue={(sets) => change(item.id, { sets })}
                  />
                </Field>
                <Field label="Reps">
                  <NumberInput
                    min={1} max={999} step={1} inputMode="numeric" value={item.reps}
                    onValue={(reps) => change(item.id, { reps })}
                  />
                </Field>
                <Field label="Weight" hint="kg">
                  <NumberInput
                    min={0} max={999} step="any" value={item.weight_kg}
                    onValue={(weight_kg) => change(item.id, { weight_kg })}
                  />
                </Field>
              </div>
            </li>
          ))}
        </ul>
        <button
          type="button" className={`${QUIET_BUTTON} mt-2 w-full`}
          onClick={() => patch({ exercises: [...draft.exercises, exercise()] })}
        >
          <PlusIcon size={15} />
          Add exercise
        </button>
      </Group>
      <Field label="Notes">
        <TextArea
          value={draft.notes ?? ''} maxLength={LIMITS.notes} rows={2}
          onChange={(event) => patch({ notes: event.target.value })}
        />
      </Field>
      <FormButtons saving={saving} label={draft.id ? 'Save changes' : 'Log session'} onCancel={close} />
    </form>
  );
}

export function GymPanel() {
  const sessions = useLifeStore((state) => state.gymSessions);
  const ownerId = useLifeStore((state) => state.ownerId);
  const partner = useWorldStore((state) => state.partnerNickname);
  const { draft, open } = useDraft<Draft>('gym');
  if (draft) return <GymForm />;

  return (
    <>
      <NewButton
        onClick={() => open({
          id: null, session_date: today(), title: '', exercises: [exercise()], duration_min: null, notes: null,
        })}
      >
        Log a session
      </NewButton>
      <p className={`mt-3 text-center text-xs ${QUIET}`}>You both see each other’s sessions.</p>
      {sessions.length === 0 && <Empty>No sessions yet. The first one is the hardest.</Empty>}
      <ul className="mt-4 space-y-2.5">
        {sessions.map((row) => {
          const { id, session_date, title, exercises, duration_min, notes } = row;
          const mine = row.user_id === ownerId;
          return (
            <li key={id} className="lp-card p-3.5">
              <div className="flex items-start gap-1">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold">{title}</p>
                  <p className={`lp-tabular mt-0.5 text-xs ${QUIET}`}>
                    {formatDay(session_date)}{duration_min && ` · ${duration_min} min`}
                  </p>
                </div>
                {mine ? (
                  <>
                    <button
                      type="button" aria-label={`Edit ${title}`} className={ICON_BUTTON}
                      onClick={() => open({ id, session_date, title, exercises, duration_min, notes })}
                    >
                      <PencilIcon size={15} />
                    </button>
                    <DeleteButton
                      label={`Delete ${title}`} icon={<TrashIcon size={15} />}
                      onDelete={() => void useLifeStore.getState().deleteGymSession(id)}
                    />
                  </>
                ) : <Tag>{partner}</Tag>}
              </div>
              {exercises.length > 0 && (
                <ul className="mt-2.5 space-y-1 text-[13px]">
                  {exercises.map((item) => (
                    <li key={item.id} className="flex justify-between gap-3">
                      <span className="min-w-0 break-words">{item.name}</span>
                      <span className={`lp-tabular shrink-0 ${QUIET}`}>{describe(item)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {notes && <p className={`mt-2.5 whitespace-pre-wrap break-words text-[13px] ${QUIET}`}>{notes}</p>}
            </li>
          );
        })}
      </ul>
    </>
  );
}
