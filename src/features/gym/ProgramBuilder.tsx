'use client';

import { useState, type FormEvent } from 'react';
import { plural } from './format';
import { BackIcon, DownIcon, PencilIcon, PlusIcon, TrashIcon, UpIcon } from './icons';
import { newId } from './ids';
import { bySortOrder } from './state';
import { createStarterProgram } from './templates';
import { formatDuration, MAX_REST_SECONDS } from './timer';
import type { GymState, GymWriteAction, Program, ProgramSession, SessionExercise } from './types';
import { Button, CARD, ConfirmButton, FIELD, IconButton, Label, MUTED } from './ui';
import { MAX_SETS } from './workout';

type Write = (write: GymWriteAction) => void;

/** Handles a submit with the trimmed form fields. */
const submit = (handler: (field: (name: string) => string) => void) => (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  handler((name) => String(data.get(name) ?? '').trim());
};

function clampInt(text: string, min: number, max: number, fallback: number): number {
  const value = Number.parseInt(text, 10);
  return Number.isNaN(value) ? fallback : Math.min(max, Math.max(min, value));
}

const nextOrder = (items: { sortOrder: number }[]) =>
  items.reduce((highest, item) => Math.max(highest, item.sortOrder), -1) + 1;

function ExerciseForm({
  exercise,
  onSave,
  onCancel,
}: {
  exercise?: SessionExercise;
  onSave: (values: Omit<SessionExercise, 'id' | 'sessionId' | 'sortOrder'>) => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="space-y-3 rounded-2xl bg-[#14100E] p-3"
      onSubmit={submit((field) => {
        if (!field('name')) return;
        onSave({
          name: field('name'),
          targetSets: clampInt(field('sets'), 1, MAX_SETS, 3),
          targetReps: field('reps') || '8-12',
          restSeconds: clampInt(field('rest'), 0, MAX_REST_SECONDS, 90),
          notes: field('notes'),
        });
      })}
    >
      <Label text="Exercise">
        <input
          name="name"
          required
          autoFocus
          maxLength={100}
          autoComplete="off"
          defaultValue={exercise?.name}
          placeholder="Bench Press"
          className={`${FIELD} h-11`}
        />
      </Label>
      <div className="grid grid-cols-3 gap-2">
        <Label text="Sets">
          <input
            name="sets"
            inputMode="numeric"
            defaultValue={exercise?.targetSets ?? 3}
            className={`${FIELD} h-11`}
          />
        </Label>
        <Label text="Reps">
          <input
            name="reps"
            maxLength={32}
            autoComplete="off"
            defaultValue={exercise?.targetReps ?? '8-12'}
            className={`${FIELD} h-11`}
          />
        </Label>
        <Label text="Rest (s)">
          <input
            name="rest"
            inputMode="numeric"
            defaultValue={exercise?.restSeconds ?? 90}
            className={`${FIELD} h-11`}
          />
        </Label>
      </div>
      <Label text="Notes">
        <input
          name="notes"
          maxLength={400}
          autoComplete="off"
          defaultValue={exercise?.notes}
          placeholder="Bench on hole 4, slow on the way down"
          className={`${FIELD} h-11`}
        />
      </Label>
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" tone="primary">
          {exercise ? 'Save' : 'Add exercise'}
        </Button>
      </div>
    </form>
  );
}

function ExerciseRow({
  exercise,
  onEdit,
  onMove,
  first,
  last,
}: {
  exercise: SessionExercise;
  onEdit: () => void;
  onMove: (by: -1 | 1) => void;
  first: boolean;
  last: boolean;
}) {
  return (
    <div className="flex items-center">
      <button
        type="button"
        onClick={onEdit}
        aria-label={`Edit ${exercise.name}`}
        className="min-h-14 min-w-0 flex-1 rounded-xl py-1.5 pl-1 text-left hover:bg-[#2A201B]"
      >
        <span className="block font-semibold leading-snug [overflow-wrap:anywhere]">
          {exercise.name}
        </span>
        <span className={`block text-sm ${MUTED}`}>
          {exercise.targetSets} × {exercise.targetReps}, rest {formatDuration(exercise.restSeconds)}
        </span>
      </button>
      <IconButton label={`Move ${exercise.name} up`} disabled={first} onClick={() => onMove(-1)}>
        <UpIcon />
      </IconButton>
      <IconButton label={`Move ${exercise.name} down`} disabled={last} onClick={() => onMove(1)}>
        <DownIcon />
      </IconButton>
    </div>
  );
}

function SessionCard({
  session,
  exercises,
  write,
}: {
  session: ProgramSession;
  exercises: SessionExercise[];
  write: Write;
}) {
  /** ID of the exercise being edited, or 'new'. */
  const [editing, setEditing] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);

  const move = (index: number, by: -1 | 1) => {
    const ids = exercises.map((exercise) => exercise.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + by, 0, moved!);
    write({ action: 'reorderExercises', sessionId: session.id, exerciseIds: ids });
  };

  return (
    <section aria-label={session.name} className={`${CARD} p-3`}>
      {renaming ? (
        <form
          className="flex gap-2"
          onSubmit={submit((field) => {
            const name = field('name');
            if (!name) return;
            write({ action: 'saveSession', session: { ...session, name } });
            setRenaming(false);
          })}
        >
          <input
            name="name"
            required
            autoFocus
            maxLength={80}
            autoComplete="off"
            aria-label="Session name"
            defaultValue={session.name}
            className={`${FIELD} h-11`}
          />
          <Button type="submit" tone="primary">
            Save
          </Button>
        </form>
      ) : (
        <header className="flex items-center pl-1">
          <h3 className="min-w-0 flex-1 text-lg font-semibold [overflow-wrap:anywhere]">
            {session.name}
          </h3>
          <IconButton label={`Rename ${session.name}`} onClick={() => setRenaming(true)}>
            <PencilIcon />
          </IconButton>
        </header>
      )}

      {exercises.length > 0 && (
        <ul className="mt-1 divide-y divide-[rgba(255,246,232,0.07)]">
          {exercises.map((exercise, index) => (
            <li key={exercise.id} className="py-0.5">
              {editing === exercise.id ? (
                <div className="space-y-2 py-1.5">
                  <ExerciseForm
                    exercise={exercise}
                    onCancel={() => setEditing(null)}
                    onSave={(values) => {
                      write({ action: 'saveExercise', exercise: { ...exercise, ...values } });
                      setEditing(null);
                    }}
                  />
                  <ConfirmButton
                    label="Delete exercise"
                    question={`Delete ${exercise.name}?`}
                    onConfirm={() => write({ action: 'deleteExercise', exerciseId: exercise.id })}
                  />
                </div>
              ) : (
                <ExerciseRow
                  exercise={exercise}
                  first={index === 0}
                  last={index === exercises.length - 1}
                  onEdit={() => setEditing(exercise.id)}
                  onMove={(by) => move(index, by)}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-2 space-y-2">
        {editing === 'new' ? (
          <ExerciseForm
            onCancel={() => setEditing(null)}
            onSave={(values) => {
              write({
                action: 'saveExercise',
                exercise: {
                  ...values,
                  id: newId(),
                  sessionId: session.id,
                  sortOrder: nextOrder(exercises),
                },
              });
              setEditing(null);
            }}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button className="flex-1" onClick={() => setEditing('new')}>
              <PlusIcon size={18} /> Add exercise
            </Button>
            <ConfirmButton
              label={
                <>
                  <TrashIcon size={18} />
                  <span className="sr-only">Delete {session.name}</span>
                </>
              }
              question={`Delete ${session.name} and its exercises?`}
              onConfirm={() => write({ action: 'deleteSession', sessionId: session.id })}
            />
          </div>
        )}
      </div>
    </section>
  );
}

function ProgramForm({
  program,
  onSave,
  onCancel,
}: {
  program?: Program;
  onSave: (values: Pick<Program, 'name' | 'description'>) => void;
  onCancel: () => void;
}) {
  return (
    <form
      className={`${CARD} space-y-3 p-4`}
      onSubmit={submit((field) => {
        if (field('name')) onSave({ name: field('name'), description: field('description') });
      })}
    >
      <Label text="Program name">
        <input
          name="name"
          required
          autoFocus
          maxLength={80}
          autoComplete="off"
          defaultValue={program?.name}
          placeholder="Push / Pull / Legs"
          className={`${FIELD} h-11`}
        />
      </Label>
      <Label text="Description">
        <textarea
          name="description"
          rows={2}
          maxLength={400}
          defaultValue={program?.description}
          className={`${FIELD} resize-none py-2.5`}
        />
      </Label>
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" tone="primary">
          {program ? 'Save' : 'Create program'}
        </Button>
      </div>
    </form>
  );
}

function ProgramDetail({
  program,
  gym,
  write,
  onBack,
}: {
  program: Program;
  gym: GymState;
  write: Write;
  onBack: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const sessions = gym.sessions
    .filter((session) => session.programId === program.id)
    .sort(bySortOrder);
  return (
    <div className="space-y-3">
      <Button className="-ml-1 bg-transparent px-2" onClick={onBack}>
        <BackIcon size={18} /> All programs
      </Button>
      {editing ? (
        <ProgramForm
          program={program}
          onCancel={() => setEditing(false)}
          onSave={(values) => {
            write({ action: 'saveProgram', program: { ...program, ...values } });
            setEditing(false);
          }}
        />
      ) : (
        <header className="flex items-start gap-2 px-1">
          <div className="min-w-0 flex-1">
            <h2 className="text-2xl font-bold tracking-tight [overflow-wrap:anywhere]">
              {program.name}
            </h2>
            {program.description && (
              <p className={`mt-1 [overflow-wrap:anywhere] ${MUTED}`}>{program.description}</p>
            )}
          </div>
          <IconButton label="Edit program" onClick={() => setEditing(true)}>
            <PencilIcon />
          </IconButton>
        </header>
      )}

      <button
        type="button"
        role="switch"
        aria-checked={program.isActive}
        onClick={() =>
          write({ action: 'saveProgram', program: { ...program, isActive: !program.isActive } })
        }
        className={`${CARD} flex min-h-14 w-full items-center justify-between px-4 text-left`}
      >
        <span>Show in Train</span>
        <span
          aria-hidden="true"
          className={`flex h-7 w-12 items-center rounded-full p-1 transition-colors ${program.isActive ? 'bg-[#34D399]' : 'bg-[#4A3B33]'}`}
        >
          <span
            className={`h-5 w-5 rounded-full bg-[#14100E] transition-transform motion-reduce:transition-none ${program.isActive ? 'translate-x-5' : ''}`}
          />
        </span>
      </button>

      {sessions.map((session) => (
        <SessionCard
          key={session.id}
          session={session}
          exercises={gym.exercises
            .filter((exercise) => exercise.sessionId === session.id)
            .sort(bySortOrder)}
          write={write}
        />
      ))}

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          const form = event.currentTarget;
          submit((field) => {
            const name = field('name');
            if (!name) return;
            write({
              action: 'saveSession',
              session: { id: newId(), programId: program.id, name, sortOrder: nextOrder(sessions) },
            });
            form.reset();
          })(event);
        }}
      >
        <input
          name="name"
          required
          maxLength={80}
          autoComplete="off"
          aria-label="New session name"
          placeholder={sessions.length ? 'New session' : 'First session, such as Upper 1'}
          className={`${FIELD} h-11`}
        />
        <Button type="submit" className="shrink-0">
          Add session
        </Button>
      </form>

      <div className="pt-4">
        <ConfirmButton
          label="Delete program"
          question="Delete this program? Your logged workouts stay."
          onConfirm={() => {
            write({ action: 'deleteProgram', programId: program.id });
            onBack();
          }}
        />
      </div>
    </div>
  );
}

export function ProgramBuilder({ gym, write }: { gym: GymState; write: Write }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const open = gym.programs.find((program) => program.id === openId);
  if (open) {
    return (
      <ProgramDetail
        key={open.id}
        program={open}
        gym={gym}
        write={write}
        onBack={() => setOpenId(null)}
      />
    );
  }

  return (
    <div className="space-y-3">
      <h2 className="px-1 text-2xl font-bold tracking-tight">Programs</h2>
      {gym.programs.length === 0 && !creating && <StarterCard write={write} />}
      {gym.programs.map((program) => {
        const sessions = gym.sessions.filter((session) => session.programId === program.id);
        return (
          <button
            key={program.id}
            type="button"
            onClick={() => setOpenId(program.id)}
            className={`${CARD} block w-full p-4 text-left transition-colors hover:bg-[#2A201B]`}
          >
            <span className="block text-lg font-semibold [overflow-wrap:anywhere]">
              {program.name}
            </span>
            <span className={`block text-sm ${MUTED}`}>
              {plural(sessions.length, 'session')}
              {!program.isActive && ', hidden from Train'}
            </span>
          </button>
        );
      })}
      {creating ? (
        <ProgramForm
          onCancel={() => setCreating(false)}
          onSave={(values) => {
            const id = newId();
            write({ action: 'saveProgram', program: { ...values, id, isActive: true } });
            setCreating(false);
            setOpenId(id);
          }}
        />
      ) : (
        <Button className="w-full" onClick={() => setCreating(true)}>
          <PlusIcon size={18} /> New program
        </Button>
      )}
    </div>
  );
}

/** Shown while there are no programs, here and in the Train tab. */
export function StarterCard({ write }: { write: Write }) {
  return (
    <section className={`${CARD} p-5`}>
      <h3 className="text-xl font-semibold">Upper / Lower 4-Day</h3>
      <p className={`mt-1 ${MUTED}`}>
        A ready-made program: Upper 1, Lower 1, Upper 2 and Lower 2, with sets, reps and rest times.
        You can change everything later.
      </p>
      <Button
        tone="primary"
        className="mt-4 w-full"
        onClick={() => write(createStarterProgram())}
      >
        Use this program
      </Button>
    </section>
  );
}
