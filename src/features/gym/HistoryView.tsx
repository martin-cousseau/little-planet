'use client';

import { useState } from 'react';
import { formatDay, formatSet, formatVolume, plural } from './format';
import { CoinIcon, DownIcon, GiftIcon } from './icons';
import { findGift } from './rewards';
import { formatDuration } from './timer';
import type { GymState, GymWriteAction, SetLog, WorkoutLog } from './types';
import { Button, CARD, ConfirmButton, FIELD, MUTED } from './ui';

function groupByExercise(sets: SetLog[]): [string, SetLog[]][] {
  const groups = new Map<string, SetLog[]>();
  for (const set of sets) {
    if (!set.completed) continue;
    groups.set(set.exerciseName, [...(groups.get(set.exerciseName) ?? []), set]);
  }
  return [...groups];
}

function NotesForm({ notes, onSave }: { notes: string; onSave: (notes: string) => void }) {
  const [text, setText] = useState(notes);
  const next = text.trim();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave(next);
      }}
    >
      <label>
        <span className={`mb-1 block text-sm ${MUTED}`}>Notes</span>
        <textarea
          rows={2}
          maxLength={1000}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          placeholder="How did it feel?"
          className={`${FIELD} resize-none py-2.5`}
        />
      </label>
      {next !== notes && (
        <div className="mt-2 flex justify-end gap-2">
          <Button onClick={() => setText(notes)}>Cancel</Button>
          <Button type="submit" tone="primary">
            Save notes
          </Button>
        </div>
      )}
    </form>
  );
}

function WorkoutCard({
  workout,
  write,
}: {
  workout: WorkoutLog;
  write: (write: GymWriteAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const gift = findGift(workout.giftUnlocked);
  const completed = workout.sets.filter((set) => set.completed).length;
  return (
    <li className={CARD}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-start gap-3 rounded-2xl p-4 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className={`block text-sm ${MUTED}`}>{formatDay(workout.finishedAt)}</span>
          <span className="block text-lg font-semibold leading-snug [overflow-wrap:anywhere]">
            {workout.sessionName}
          </span>
          <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-sm tabular-nums">
            <span>{formatDuration(workout.durationSeconds)}</span>
            <span>{plural(completed, 'set')}</span>
            <span>{formatVolume(workout.totalVolumeKg)}</span>
            <span className="inline-flex items-center gap-1 text-[#F59E0B]">
              <CoinIcon size={14} />
              <span className="sr-only">Coins earned: </span>
              {workout.coinsAwarded}
            </span>
          </span>
          {gift && (
            <span className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[#3A2810] px-2.5 py-1 text-sm text-[#FBC56B]">
              <GiftIcon size={15} />
              {gift.label}
            </span>
          )}
        </span>
        <span className={`mt-1 transition-transform motion-reduce:transition-none ${MUTED} ${open ? 'rotate-180' : ''}`}>
          <DownIcon />
        </span>
      </button>
      {open && (
        <div className="space-y-4 border-t border-[rgba(255,246,232,0.08)] p-4">
          <ul className="space-y-3">
            {groupByExercise(workout.sets).map(([name, sets]) => (
              <li key={name}>
                <h3 className="font-semibold [overflow-wrap:anywhere]">{name}</h3>
                <ol className="mt-1 flex flex-wrap gap-1.5">
                  {sets.map((set) => (
                    <li
                      key={set.id}
                      className="rounded-lg bg-[#2A201B] px-2.5 py-1 font-mono text-sm tabular-nums"
                    >
                      {formatSet(set)}
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ul>
          <NotesForm
            key={workout.notes}
            notes={workout.notes}
            onSave={(notes) => write({ action: 'updateWorkoutNotes', workoutId: workout.id, notes })}
          />
          <ConfirmButton
            label="Delete workout"
            question="Delete this workout? You keep its coins and gifts."
            onConfirm={() => write({ action: 'deleteWorkout', workoutId: workout.id })}
          />
        </div>
      )}
    </li>
  );
}

export function HistoryView({
  gym,
  write,
}: {
  gym: GymState;
  write: (write: GymWriteAction) => void;
}) {
  const { workouts, totalWorkouts } = gym;
  return (
    <div className="space-y-3">
      <h2 className="px-1 text-2xl font-bold tracking-tight">History</h2>
      {workouts.length === 0 && (
        <p className={`px-1 ${MUTED}`}>
          Finished workouts show up here, with every set you checked off.
        </p>
      )}
      <ul className="space-y-3">
        {workouts.map((workout) => (
          <WorkoutCard key={workout.id} workout={workout} write={write} />
        ))}
      </ul>
      {totalWorkouts > workouts.length && (
        <p className={`px-1 text-sm ${MUTED}`}>
          Showing the latest {workouts.length} of {totalWorkouts} workouts.
        </p>
      )}
    </div>
  );
}
