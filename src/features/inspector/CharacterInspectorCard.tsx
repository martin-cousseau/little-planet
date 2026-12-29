'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon, ShirtIcon, SmileIcon } from '@/hud/icons';
import { Nb3CharacterPreview } from '@/hud/Nb3CharacterPreview';
import { useNowTick } from '@/hud/useNowTick';
import { formatLastConnected, parseLastSeenTimestamp } from '@/lib/lastConnected';
import { KissHeartIcon } from '../interactions/icons';
import { DumbbellIcon, MoonIcon, SproutIcon, TargetIcon } from '../shared/icons';
import { ICON_BUTTON, PRIMARY_BUTTON, QUIET, QUIET_BUTTON } from '../shared/ui';
import { formatDay, MoodFace } from '../life/panelKit';
import { formatSleepDuration } from '../life/sleepDuration';
import { BedIcon, BoltIcon, DropletIcon, NoteIcon } from './icons';
import type {
  CharacterInspectorViewModel, InspectorCheckin, InspectorCycle, InspectorEphemeralMood,
  InspectorGoalsSummary, InspectorGymSummary, InspectorIdentity, InspectorMoodBoost, InspectorTarget,
} from './inspectorData';

export interface CharacterInspectorCardProps {
  viewModel: CharacterInspectorViewModel;
  onClose: () => void;
  /** Shown on the player's own card only. */
  onEditAvatar?: () => void;
  onOpenLifeHub?: () => void;
  /** Shown on the player's own card only ("Right now" ephemeral mood controls). */
  onChangeMood?: () => void;
  onClearMood?: () => void;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function SectionHeading({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <h3 className="mb-2.5 flex items-center gap-1.5 text-[13px] font-semibold tracking-[-0.01em]">
      <span className={QUIET}>{icon}</span>
      {children}
    </h3>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return <p className={`rounded-2xl border border-dashed border-[var(--lp-glass-border)] px-3.5 py-3 text-[13px] ${QUIET}`}>{children}</p>;
}

function Stat({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-[var(--lp-glass-wash)] px-3 py-2.5">
      <dt className={`flex items-center gap-1 text-[11px] font-medium ${QUIET}`}>
        {icon}
        {label}
      </dt>
      <dd className="lp-tabular mt-1 truncate text-[14px] font-semibold">{value}</dd>
    </div>
  );
}

function Header({ identity, onClose }: { identity: InspectorIdentity; onClose: () => void }) {
  const hasLastSeen =
    identity.online === false && parseLastSeenTimestamp(identity.lastSeenAt) !== null;
  const now = useNowTick(hasLastSeen);
  const lastConnected = hasLastSeen ? formatLastConnected(identity.lastSeenAt, now) : null;

  return (
    <div className="flex shrink-0 items-center gap-3 pb-2 pl-5 pr-3 pt-4">
      <div
        aria-hidden="true"
        data-testid="inspector-avatar"
        data-presentation={identity.presentation}
        className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)]"
      >
        <Nb3CharacterPreview
          presentation={identity.presentation}
          outfit={identity.outfit}
          variant="avatar"
          className="h-full w-full"
        />
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="break-words text-[17px] font-semibold leading-snug tracking-[-0.015em]">
          {identity.displayName}
        </h2>
        <div className="mt-1 flex items-center gap-2 text-[11px] font-semibold">
          <span
            data-testid="inspector-role"
            className={`rounded-full px-2 py-0.5 ${
              identity.target === 'self'
                ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)]'
                : 'border border-[var(--lp-live)]/60 text-[var(--lp-live)]'
            }`}
          >
            {identity.roleLabel}
          </span>
          {identity.online !== null && (
            <span
              className={`flex flex-col leading-tight font-medium ${QUIET}`}
              aria-label={
                identity.online
                  ? 'Online'
                  : lastConnected
                    ? `Offline, last connected ${lastConnected}`
                    : 'Offline'
              }
            >
              <span className="flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${identity.online ? 'bg-[var(--lp-live)]' : 'bg-[var(--lp-glass-muted)]/50'}`}
                />
                {identity.online ? 'Online' : 'Offline'}
              </span>
              {lastConnected && (
                <span
                  data-testid="inspector-last-connected"
                  className="lp-tabular pl-2.5 text-[11px] font-normal leading-[1.2] text-[var(--lp-glass-muted)]"
                >
                  {lastConnected}
                </span>
              )}
            </span>
          )}
        </div>
      </div>
      <button type="button" onClick={onClose} aria-label="Close profile" className={ICON_BUTTON}>
        <CloseIcon />
      </button>
    </div>
  );
}

function RightNowSection({
  mood,
  target,
  onChangeMood,
  onClearMood,
}: {
  mood: InspectorEphemeralMood | null;
  target: InspectorTarget;
  onChangeMood?: () => void;
  onClearMood?: () => void;
}) {
  const emoji = mood?.emoji ?? null;
  let statusText = target === 'self' ? 'No mood set today' : 'No mood set yet';
  if (emoji && mood) {
    if (mood.source === 'kiss_streak' && mood.kissStreak > 0) {
      statusText = `Kisses today · ${mood.kissStreak}×`;
    } else if (mood.source === 'kiss_locked') {
      statusText = "From today’s kisses";
    } else if (mood.source === 'pet_lift') {
      statusText = 'Petted 3×';
    } else {
      statusText = 'Custom mood';
    }
  }

  const canEdit = target === 'self' && (onChangeMood !== undefined || onClearMood !== undefined);

  return (
    <section aria-label="Right now" data-testid="inspector-ephemeral-mood">
      <SectionHeading icon={<SmileIcon size={15} />}>Right now</SectionHeading>
      <div className="flex items-center gap-3 rounded-2xl bg-[var(--lp-glass-wash)] px-3.5 py-2.5">
        <span
          aria-hidden="true"
          data-testid="inspector-ephemeral-emoji"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--lp-glass-border)] bg-[#1a1310]/45 text-[22px] leading-none"
        >
          {emoji ?? '·'}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-[13px] font-semibold leading-snug">{statusText}</p>
          {target === 'partner' && emoji && (
            <p className={`mt-0.5 text-[11px] ${QUIET}`}>Floating mood today</p>
          )}
        </div>
        {canEdit && (
          <div className="flex shrink-0 items-center gap-1.5">
            {onChangeMood && (
              <button
                type="button"
                onClick={onChangeMood}
                className={`${QUIET_BUTTON} min-h-11 px-3 text-[12px] sm:min-h-9`}
              >
                {emoji ? 'Change' : 'Set'}
              </button>
            )}
            {onClearMood && emoji && (
              <button
                type="button"
                onClick={onClearMood}
                className={`${QUIET_BUTTON} min-h-11 px-2.5 text-[12px] sm:min-h-9`}
              >
                Clear
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function CheckinSection({
  checkin,
  moodBoost,
  target,
}: {
  checkin: InspectorCheckin | null;
  moodBoost?: InspectorMoodBoost | null;
  target: InspectorTarget;
}) {
  const showBoost = Boolean(moodBoost && (moodBoost.badge || moodBoost.kissesReceivedToday > 0));
  return (
    <section aria-label="Check-in">
      <SectionHeading icon={<SmileIcon size={15} />}>
        Check-in
        {showBoost && moodBoost && (
          <span
            data-testid="inspector-mood-boost"
            className="inline-flex items-center gap-1 rounded-full border border-[#f5a7b3]/45 bg-[#f06a7e]/15 px-2 py-0.5 text-[11px] font-semibold text-[#ffd3dc]"
          >
            <KissHeartIcon size={11} className="text-[#ff8fa3]" />
            <span>{moodBoost.badge ?? 'Happy +1'}</span>
            {moodBoost.kissesReceivedToday > 0 && (
              <span className="font-medium text-[#ffd3dc]/85">
                · {plural(moodBoost.kissesReceivedToday, 'kiss', 'kisses')}
              </span>
            )}
          </span>
        )}
        {checkin && <span className={`ml-auto text-[11px] font-medium ${QUIET}`}>{formatDay(checkin.date)}</span>}
      </SectionHeading>
      {checkin ? (
        <>
          <dl className="grid grid-cols-3 gap-2">
            <Stat icon={<MoodFace mood={checkin.mood} size={13} />} label="Mood" value={checkin.moodLabel} />
            <Stat icon={<BoltIcon size={12} />} label="Energy" value={`${checkin.energy}/5`} />
            <Stat
              icon={<BedIcon size={12} />} label="Sleep"
              value={checkin.sleepHours === null ? '—' : formatSleepDuration(checkin.sleepHours, { compact: true })}
            />
          </dl>
          {checkin.note && (
            <p className="mt-2 flex gap-2 rounded-2xl bg-[var(--lp-glass-wash)] px-3 py-2.5 text-[13px] leading-relaxed">
              <span className={`mt-0.5 ${QUIET}`}><NoteIcon size={14} /></span>
              <span className="min-w-0 whitespace-pre-wrap break-words">{checkin.note}</span>
            </p>
          )}
        </>
      ) : (
        <EmptyLine>{target === 'self' ? 'No check-in logged yet.' : 'No shared check-in yet.'}</EmptyLine>
      )}
    </section>
  );
}

function GoalsBlock({ goals, target }: { goals: InspectorGoalsSummary; target: InspectorTarget }) {
  if (goals.total === 0) {
    return <EmptyLine>{target === 'self' ? 'No goals yet.' : 'No shared goals yet.'}</EmptyLine>;
  }
  return (
    <div>
      <p className="flex items-center gap-1.5 text-[13px] font-semibold">
        <span className={QUIET}><TargetIcon size={14} /></span>
        {plural(goals.active, 'active goal')}
        <span className={`font-normal ${QUIET}`}>
          · {goals.completed} done
          {goals.averageActiveProgress !== null && ` · ${goals.averageActiveProgress}% avg`}
        </span>
      </p>
      {goals.topActive.length > 0 && (
        <ul className="mt-2 space-y-2">
          {goals.topActive.map((goal) => (
            <li key={goal.id} className="text-[13px]">
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate">{goal.title}</span>
                <span className={`lp-tabular text-[11px] ${QUIET}`}>{goal.progressPct}%</span>
              </div>
              <div
                role="progressbar" aria-label={goal.title}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={goal.progressPct}
                className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--lp-glass-wash)]"
              >
                <div
                  className="h-full rounded-full bg-[var(--lp-accent-sage)]"
                  style={{ width: `${Math.min(100, Math.max(0, goal.progressPct))}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {goals.active > goals.topActive.length && (
        <p className={`mt-2 text-[11px] font-medium ${QUIET}`}>
          +{goals.active - goals.topActive.length} more active
        </p>
      )}
    </div>
  );
}

function GymBlock({ gym }: { gym: InspectorGymSummary }) {
  const last = gym.lastSession;
  if (!last) return <EmptyLine>No gym sessions yet.</EmptyLine>;
  return (
    <div className="rounded-2xl bg-[var(--lp-glass-wash)] px-3 py-2.5 text-[13px]">
      <p className="flex items-center gap-1.5 font-semibold">
        <span className={QUIET}><DumbbellIcon size={14} /></span>
        {plural(gym.recentCount, 'session')}
        <span className={`font-normal ${QUIET}`}>in the last {gym.recentWindowDays} days</span>
      </p>
      <p className={`mt-1 ${QUIET}`}>
        Last: <span className="text-[var(--lp-glass-ink)]">{last.title}</span>
        {' · '}{formatDay(last.date)}
        {last.durationMin !== null && ` · ${last.durationMin} min`}
        {last.exerciseCount > 0 && ` · ${plural(last.exerciseCount, 'exercise')}`}
      </p>
      {last.notes && <p className="mt-1 whitespace-pre-wrap break-words">{last.notes}</p>}
    </div>
  );
}

function CycleBadge({ cycle }: { cycle: InspectorCycle }) {
  return (
    <section aria-label="Cycle phase">
      <SectionHeading icon={<MoonIcon size={15} />}>Cycle</SectionHeading>
      <p className="flex items-center gap-2 rounded-full border border-[var(--lp-accent-honey)]/50 bg-[var(--lp-accent-honey)]/15 px-3.5 py-2 text-[13px]">
        <DropletIcon size={14} />
        <span className="font-semibold">Day {cycle.cycleDay} · {cycle.phase} phase</span>
        <span className={`ml-auto text-[11px] ${QUIET}`}>
          {cycle.source === 'partner-summary' ? 'Shared estimate' : `${cycle.averageCycleDays}-day cycle`}
        </span>
      </p>
    </section>
  );
}

/** A tap on a character brings this up. Escape or a tap outside puts it away. */
export function CharacterInspectorCard({
  viewModel, onClose, onEditAvatar, onOpenLifeHub, onChangeMood, onClearMood,
}: CharacterInspectorCardProps) {
  const ref = useRef<HTMLElement>(null);
  const { identity, status } = viewModel;
  const target = identity.target;
  const showEditAvatar = target === 'self' && onEditAvatar !== undefined;

  // The keyboard goes in with the player, and back to where it was.
  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const content = (
    <div className="pointer-events-auto fixed inset-0 z-40 flex items-end justify-center md:items-center">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close profile backdrop"
        onClick={onClose}
        className="fixed inset-0 cursor-default bg-[#1a1310]/25"
      />
      <section
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`${identity.displayName} profile`}
        data-target={target}
        className="lp-glass-panel lp-arrive relative z-10 flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-[26px] outline-none md:w-[380px] md:rounded-[26px]"
      >
        <Header identity={identity} onClose={onClose} />

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 pb-4 pt-2">
          {status === 'loading' && (
            <p role="status" className={`py-6 text-center text-[13px] ${QUIET}`}>Loading…</p>
          )}
          {status === 'error' && (
            <p role="alert" className="py-6 text-center text-[13px] leading-relaxed text-[#f3b99d]">
              {viewModel.errorMessage ?? 'This profile couldn’t be loaded.'}
            </p>
          )}
          {status === 'ready' && (
            <>
              {(viewModel.ephemeralMood !== undefined || (target === 'self' && onChangeMood)) && (
                <RightNowSection
                  mood={viewModel.ephemeralMood ?? null}
                  target={target}
                  onChangeMood={target === 'self' ? onChangeMood : undefined}
                  onClearMood={target === 'self' ? onClearMood : undefined}
                />
              )}
              <CheckinSection checkin={viewModel.checkin} moodBoost={viewModel.moodBoost} target={target} />
              <section aria-label="Goals and gym">
                <SectionHeading icon={<TargetIcon size={15} />}>Goals &amp; gym</SectionHeading>
                <div className="space-y-3">
                  <GoalsBlock goals={viewModel.goals} target={target} />
                  <GymBlock gym={viewModel.gym} />
                </div>
              </section>
              {viewModel.cycle && <CycleBadge cycle={viewModel.cycle} />}
            </>
          )}
        </div>

        {(showEditAvatar || onOpenLifeHub) && (
          <div
            className="flex shrink-0 gap-2 border-t border-[var(--lp-glass-border)] px-5 pt-3"
            style={{ paddingBottom: 'calc(var(--safe-bottom) + 14px)' }}
          >
            {showEditAvatar && (
              <button type="button" onClick={onEditAvatar} className={`${QUIET_BUTTON} flex-1`}>
                <ShirtIcon size={15} />
                Edit Avatar
              </button>
            )}
            {onOpenLifeHub && (
              <button type="button" onClick={onOpenLifeHub} className={`${PRIMARY_BUTTON} flex-1`}>
                <SproutIcon size={15} />
                Open Life Hub
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );

  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
