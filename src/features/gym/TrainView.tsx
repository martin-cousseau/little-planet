'use client';

import { formatDay, plural } from './format';
import { StarterCard } from './ProgramBuilder';
import { bySortOrder } from './state';
import type { GymState, GymWriteAction, ProgramSession } from './types';
import { Button, CARD, MUTED } from './ui';
import { nextSession } from './workout';

export function TrainView({
  gym,
  write,
  onStart,
  onOpenPrograms,
}: {
  gym: GymState;
  write: (write: GymWriteAction) => void;
  onStart: (session: ProgramSession) => void;
  onOpenPrograms: () => void;
}) {
  const programs = gym.programs.filter((program) => program.isActive);
  if (programs.length === 0) {
    return (
      <div className="space-y-3">
        <h2 className="px-1 text-2xl font-bold tracking-tight">Pick a program to start</h2>
        {gym.programs.length === 0 && <StarterCard write={write} />}
        <Button className="w-full" onClick={onOpenPrograms}>
          {gym.programs.length === 0 ? 'Build your own' : 'Open programs'}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {programs.map((program) => {
        const upNext = nextSession(program.id, gym)?.id;
        const sessions = gym.sessions
          .filter((session) => session.programId === program.id)
          .sort(bySortOrder);
        return (
          <section key={program.id} aria-label={program.name}>
            <h2 className="px-1 text-2xl font-bold tracking-tight [overflow-wrap:anywhere]">
              {program.name}
            </h2>
            {sessions.length === 0 && (
              <Button className="mt-3 w-full" onClick={onOpenPrograms}>
                Add a session first
              </Button>
            )}
            <ul className="mt-3 space-y-3">
              {sessions.map((session) => {
                const exercises = gym.exercises
                  .filter((exercise) => exercise.sessionId === session.id)
                  .sort(bySortOrder);
                const last = gym.workouts.find((workout) => workout.sessionId === session.id);
                const isNext = session.id === upNext;
                return (
                  <li
                    key={session.id}
                    className={`${CARD} flex items-center gap-3 p-4 ${isNext ? 'border-[#F59E0B]' : ''}`}
                  >
                    <div className="min-w-0 flex-1">
                      <h3 className="text-lg font-semibold [overflow-wrap:anywhere]">
                        {session.name}
                      </h3>
                      <p className={`line-clamp-2 break-words text-sm ${MUTED}`}>
                        {exercises.map((exercise) => exercise.name).join(', ') ||
                          'No exercises yet'}
                      </p>
                      <p className={`mt-1 text-sm ${MUTED}`}>
                        {isNext && <span className="font-semibold text-[#F59E0B]">Up next. </span>}
                        {last
                          ? `Last trained ${formatDay(last.finishedAt)}`
                          : plural(
                              exercises.reduce((sum, exercise) => sum + exercise.targetSets, 0),
                              'set',
                            )}
                      </p>
                    </div>
                    {exercises.length > 0 ? (
                      <Button
                        tone={isNext ? 'primary' : 'quiet'}
                        aria-label={`Start ${session.name}`}
                        onClick={() => onStart(session)}
                      >
                        Start
                      </Button>
                    ) : (
                      <Button onClick={onOpenPrograms}>Edit</Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
