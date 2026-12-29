'use client';

import { useState, type ReactNode } from 'react';
import { primeChime } from './chime';
import { formatSet, formatWeight, plural } from './format';
import { useNow, useRestChime, useWakeLock } from './hooks';
import { CheckIcon, MinusIcon, PlusIcon, SunIcon, TrashIcon } from './icons';
import { countCompletedSets } from './rewards';
import {
  adjustRestTimer,
  formatDuration,
  getRestProgress,
  getRestRemainingSeconds,
} from './timer';
import type { ActiveExerciseState, ActiveSet, ActiveWorkoutState, RestTimerState } from './types';
import { Button, CARD, FIELD, IconButton, MUTED } from './ui';
import {
  addSet,
  MAX_REPS,
  MAX_SETS,
  MAX_WEIGHT_KG,
  removeSet,
  toggleSet,
  updateSet,
} from './workout';

type Update = (change: (workout: ActiveWorkoutState) => ActiveWorkoutState) => void;

function ElapsedClock({ startedAtMs }: { startedAtMs: number }) {
  const now = useNow(1000);
  return (
    <span className="font-mono tabular-nums" aria-label="Elapsed time">
      {formatDuration((now - startedAtMs) / 1000)}
    </span>
  );
}

function RestTimerBar({
  timer,
  onChange,
}: {
  timer: RestTimerState;
  onChange: (timer: RestTimerState | null) => void;
}) {
  // A new timer can start between two ticks, so the end caps what is shown.
  const now = useNow(200);
  const remaining = Math.min(getRestRemainingSeconds(timer, now), timer.totalSeconds);
  const over = remaining === 0;
  return (
    <section
      aria-label="Rest timer"
      className={`relative shrink-0 overflow-hidden ${over ? 'bg-[#123528]' : 'bg-[#2A201B]'}`}
    >
      <div className="mx-auto flex max-w-2xl items-center gap-2 px-4 py-2">
        <p className="mr-auto leading-none" role="timer">
          <span
            className={`font-mono text-[32px] font-semibold tabular-nums ${over ? 'text-[#34D399]' : 'text-[#F59E0B]'}`}
          >
            {formatDuration(remaining)}
          </span>
          <span className="sr-only"> of rest left</span>
        </p>
        <Button
          className="bg-[#3A2D26] px-3"
          aria-label="15 seconds less"
          disabled={over}
          onClick={() => onChange(adjustRestTimer(timer, -15))}
        >
          −15s
        </Button>
        <Button
          className="bg-[#3A2D26] px-3"
          aria-label="15 seconds more"
          onClick={() => onChange(adjustRestTimer(timer, 15))}
        >
          +15s
        </Button>
        <Button tone={over ? 'done' : 'primary'} onClick={() => onChange(null)}>
          {over ? 'Go' : 'Skip'}
        </Button>
      </div>
      <div
        aria-hidden="true"
        className="h-1 origin-left bg-[#F59E0B]"
        style={{ transform: `scaleX(${getRestProgress(timer, now)})` }}
      />
    </section>
  );
}

function Stepper({
  label,
  value,
  step,
  max,
  decimal = false,
  onChange,
}: {
  label: string;
  value: number;
  step: number;
  max: number;
  decimal?: boolean;
  onChange: (value: number) => void;
}) {
  // Holds what is being typed, such as "82.", which is not a finished number.
  const [typed, setTyped] = useState<string | null>(null);
  const commit = (next: number) => {
    const rounded = decimal ? Math.round(next * 100) / 100 : Math.round(next);
    onChange(Math.min(max, Math.max(0, rounded)));
  };
  const nudge = (delta: number) => {
    setTyped(null);
    commit(value + delta);
  };
  const button =
    'flex h-12 w-11 shrink-0 items-center justify-center text-[#F59E0B] transition-colors hover:bg-[#382B25] active:bg-[#46362E] disabled:opacity-30';
  return (
    <div role="group" aria-label={label} className="min-w-0">
      <p className={`mb-1 text-center text-[13px] ${MUTED}`}>{label}</p>
      <div className="flex overflow-hidden rounded-xl bg-[#2A201B]">
        <button
          type="button"
          className={button}
          aria-label={`${label}: ${step} less`}
          disabled={value <= 0}
          onClick={() => nudge(-step)}
        >
          <MinusIcon />
        </button>
        <input
          type="text"
          inputMode={decimal ? 'decimal' : 'numeric'}
          autoComplete="off"
          aria-label={label}
          className="h-12 w-full min-w-0 select-text bg-transparent text-center font-mono text-xl font-semibold tabular-nums"
          value={typed ?? formatWeight(value)}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            const raw = event.currentTarget.value;
            setTyped(raw);
            const next = Number(raw.replace(',', '.'));
            if (raw.trim() && Number.isFinite(next)) commit(next);
          }}
          onBlur={() => setTyped(null)}
        />
        <button
          type="button"
          className={button}
          aria-label={`${label}: ${step} more`}
          disabled={value >= max}
          onClick={() => nudge(step)}
        >
          <PlusIcon />
        </button>
      </div>
    </div>
  );
}

function SetRow({
  exerciseId,
  set,
  number,
  open,
  onOpen,
  onToggled,
  update,
}: {
  exerciseId: string;
  set: ActiveSet;
  number: number;
  open: boolean;
  onOpen: () => void;
  onToggled: () => void;
  update: Update;
}) {
  const change = (patch: Partial<ActiveSet>) =>
    update((workout) => updateSet(workout, exerciseId, set.id, patch));
  return (
    <li className={open ? 'rounded-2xl bg-[#14100E] p-2' : 'px-2'}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={onOpen}
          className="flex min-h-12 flex-1 items-center gap-3 rounded-xl pl-1 text-left"
        >
          <span className={`w-12 shrink-0 text-sm ${MUTED}`}>Set {number}</span>
          <span
            className={`font-mono text-lg font-semibold tabular-nums ${set.completed ? 'text-[#34D399]' : ''}`}
          >
            {formatSet(set)}
          </span>
        </button>
        <button
          type="button"
          role="checkbox"
          aria-checked={set.completed}
          aria-label={`Set ${number} done`}
          onClick={() => {
            // The chime needs a tap to be allowed to play later.
            primeChime();
            update((workout) => toggleSet(workout, exerciseId, set.id));
            onToggled();
          }}
          className={`flex h-12 w-14 shrink-0 items-center justify-center rounded-xl border-2 transition-colors ${
            set.completed
              ? 'border-[#34D399] bg-[#34D399] text-[#14100E]'
              : 'border-[#6B584C] text-[#6B584C] hover:border-[#34D399] hover:text-[#34D399]'
          }`}
        >
          <CheckIcon size={26} />
        </button>
      </div>
      {open && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Stepper
            label="Weight (kg)"
            value={set.weightKg}
            step={2.5}
            max={MAX_WEIGHT_KG}
            decimal
            onChange={(weightKg) => change({ weightKg })}
          />
          <Stepper
            label="Reps"
            value={set.reps}
            step={1}
            max={MAX_REPS}
            onChange={(reps) => change({ reps })}
          />
          <button
            type="button"
            className={`col-span-2 min-h-11 rounded-xl text-sm hover:bg-[#1D1613] ${MUTED}`}
            onClick={() => update((workout) => removeSet(workout, exerciseId, set.id))}
          >
            Remove set {number}
          </button>
        </div>
      )}
    </li>
  );
}

function ExerciseCard({ exercise, update }: { exercise: ActiveExerciseState; update: Update }) {
  // The first open set shows its steppers, until the player taps another one.
  const [chosen, setChosen] = useState<string | null>(null);
  const upNext = exercise.sets.find((set) => !set.completed)?.id;
  const openId = exercise.sets.some((set) => set.id === chosen) ? chosen : upNext;
  const done = countCompletedSets([exercise]);
  const complete = done > 0 && done === exercise.sets.length;
  return (
    <section aria-label={exercise.name} className={`${CARD} p-3`}>
      <header className="flex items-start gap-3 px-1">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold leading-snug [overflow-wrap:anywhere]">
            {exercise.name}
          </h2>
          <p className={`text-sm ${MUTED}`}>
            Target {exercise.targetReps}, rest {formatDuration(exercise.restSeconds)}
          </p>
        </div>
        <span
          className={`font-mono text-sm tabular-nums ${complete ? 'text-[#34D399]' : MUTED}`}
          aria-label={`${done} of ${plural(exercise.sets.length, 'set')} done`}
        >
          {done}/{exercise.sets.length}
        </span>
      </header>
      <p className="mt-1.5 px-1 text-[15px]">
        {exercise.lastSummary ? (
          <>
            Last: <span className="font-semibold text-[#F59E0B]">{exercise.lastSummary}</span>
          </>
        ) : (
          <span className={MUTED}>First time. This sets your baseline.</span>
        )}
      </p>
      {exercise.notes && (
        <p className={`mt-1 px-1 text-sm [overflow-wrap:anywhere] ${MUTED}`}>{exercise.notes}</p>
      )}
      <ul className="mt-2 space-y-1.5">
        {exercise.sets.map((set, index) => (
          <SetRow
            key={set.id}
            exerciseId={exercise.id}
            set={set}
            number={index + 1}
            open={set.id === openId}
            onOpen={() => setChosen(set.id)}
            onToggled={() => setChosen(null)}
            update={update}
          />
        ))}
      </ul>
      <Button
        className="mt-2 w-full"
        disabled={exercise.sets.length >= MAX_SETS}
        onClick={() => update((workout) => addSet(workout, exercise.id))}
      >
        <PlusIcon size={18} /> Add set
      </Button>
    </section>
  );
}

interface WorkoutRunnerProps {
  workout: ActiveWorkoutState;
  update: Update;
  onFinish: () => void;
  onDiscard: () => void;
  /** Leaves the gym. The workout stays on the device and keeps its clock. */
  exit: ReactNode;
}

export function WorkoutRunner({ workout, update, onFinish, onDiscard, exit }: WorkoutRunnerProps) {
  const [asking, setAsking] = useState<'finish' | 'discard' | null>(null);
  const awake = useWakeLock();
  useRestChime(workout.restTimer);

  const done = countCompletedSets(workout.exercises);
  const open = workout.exercises.reduce((sum, item) => sum + item.sets.length, 0) - done;
  const finish = () => (done > 0 && open === 0 ? onFinish() : setAsking('finish'));

  return (
    <div className="flex h-full flex-col bg-[#14100E]">
      <header className="shrink-0 border-b border-[rgba(255,246,232,0.08)] bg-[#1D1613] pt-[env(safe-area-inset-top,0px)]">
        <div className="mx-auto flex max-w-2xl items-center gap-1 px-2 py-2">
          {exit}
          <div className="min-w-0 flex-1 px-1">
            <h1 className="line-clamp-2 break-words text-[17px] font-semibold leading-tight">
              {workout.sessionName}
            </h1>
            <p className={`flex items-center gap-2 text-[15px] ${MUTED}`}>
              <ElapsedClock startedAtMs={workout.startedAtMs} />
              {awake && (
                <span
                  role="img"
                  aria-label="Screen stays on"
                  title="Screen stays on"
                  className="text-[#34D399]"
                >
                  <SunIcon size={16} />
                </span>
              )}
            </p>
          </div>
          <IconButton label="Discard workout" onClick={() => setAsking('discard')}>
            <TrashIcon />
          </IconButton>
          <Button tone="primary" onClick={finish}>
            Finish
          </Button>
        </div>
        {asking && (
          <div
            role="alertdialog"
            aria-label={asking === 'finish' ? 'Finish workout' : 'Discard workout'}
            className="mx-auto flex max-w-2xl flex-wrap items-center gap-2 px-4 pb-3"
          >
            <p className="mr-auto text-[15px]">
              {asking === 'discard'
                ? 'Discard this workout? Nothing will be saved.'
                : done === 0
                  ? 'Check off at least one set before you finish.'
                  : `${plural(open, 'set')} not done yet. Finish anyway?`}
            </p>
            <Button autoFocus onClick={() => setAsking(null)}>
              Keep going
            </Button>
            {asking === 'discard' && (
              <Button tone="danger" onClick={onDiscard}>
                Discard
              </Button>
            )}
            {asking === 'finish' && done > 0 && (
              <Button tone="done" onClick={onFinish}>
                Finish
              </Button>
            )}
          </div>
        )}
      </header>

      {workout.restTimer && (
        <RestTimerBar
          timer={workout.restTimer}
          onChange={(restTimer) => update((current) => ({ ...current, restTimer }))}
        />
      )}

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-2xl space-y-3 px-3 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+24px)]">
          {workout.exercises.map((exercise) => (
            <ExerciseCard key={exercise.id} exercise={exercise} update={update} />
          ))}
          <section className={`${CARD} p-4`}>
            <label>
              <span className="mb-2 block font-semibold">Workout notes</span>
              <textarea
                rows={3}
                maxLength={1000}
                placeholder="How did it feel?"
                className={`${FIELD} resize-none py-2.5`}
                value={workout.notes}
                onChange={(event) => {
                  const notes = event.currentTarget.value;
                  update((current) => ({ ...current, notes }));
                }}
              />
            </label>
          </section>
          <Button
            tone={open === 0 && done > 0 ? 'done' : 'primary'}
            className="min-h-14 w-full text-lg"
            disabled={done === 0}
            onClick={onFinish}
          >
            Finish workout
          </Button>
          <p className={`text-center text-sm ${MUTED}`}>
            {done} of {plural(done + open, 'set')} done
          </p>
        </div>
      </main>
    </div>
  );
}
