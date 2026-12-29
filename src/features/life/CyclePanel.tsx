'use client';

import { LockIcon, PencilIcon } from '@/hud/icons';
import { useWorldStore } from '@/store/worldStore';
import { TrashIcon } from '../shared/icons';
import {
  Choices, DeleteButton, Empty, Field, Group, ICON_BUTTON, QUIET, SectionTitle, TextArea, TextInput, Toggle,
} from '../shared/ui';
import { daysBetween, summarizeCycle, type CycleSummary } from './cycleMath';
import { isCycleShared, useLifeStore } from './lifeStore';
import { dateOrNull, FormButtons, formatDay, formatShortDay, NewButton, today, useDraft, useSave } from './panelKit';
import { FLOW_LEVELS, LIMITS, SYMPTOMS, type CycleInput } from './types';

type Draft = CycleInput & { id: string | null };

function CyclePrivacyBadge({ shared }: { shared: boolean }) {
  return (
    <p className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--lp-accent-sage)]/60 bg-[var(--lp-accent-sage)]/20 px-3 py-2.5 text-[13px] font-semibold">
      <LockIcon size={15} />
      {shared ? 'Private · Only period dates are shared' : 'Private · Only you can read this'}
    </p>
  );
}

function untilNext({ daysUntilNextPeriod: days }: CycleSummary): string {
  if (days === 0) return 'expected today';
  if (days < 0) return `${-days} ${days === -1 ? 'day' : 'days'} late`;
  return `in ${days} ${days === 1 ? 'day' : 'days'}`;
}

function Fact({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2 text-[13px]">
      <dt className={QUIET}>{label}</dt>
      <dd className="text-right font-semibold">
        {value}
        {detail && <span className={`font-normal ${QUIET}`}> · {detail}</span>}
      </dd>
    </div>
  );
}

function SummaryCard({ summary }: { summary: CycleSummary }) {
  return (
    <div className="lp-card px-4 pb-2 pt-4">
      <p className="lp-tabular text-[28px] font-semibold leading-none tracking-[-0.03em]">Day {summary.cycleDay}</p>
      <p className={`mt-1.5 text-[13px] ${QUIET}`}>{summary.phase} phase</p>
      <dl className="mt-3 divide-y divide-[var(--lp-glass-border)]">
        <Fact label="Next period" value={formatDay(summary.nextPeriodStart)} detail={untilNext(summary)} />
        <Fact
          label="Fertile window"
          value={`${formatShortDay(summary.fertileWindow.start)} – ${formatShortDay(summary.fertileWindow.end)}`}
        />
        <Fact
          label="Average cycle" value={`${summary.averageCycleDays} days`}
          detail={summary.estimatedFromLogs ? undefined : 'until two are logged'}
        />
      </dl>
      <p className={`border-t border-[var(--lp-glass-border)] py-2.5 text-xs leading-snug ${QUIET}`}>
        Estimates from the dates you log. Don’t rely on them as contraception.
      </p>
    </div>
  );
}

function CycleForm() {
  const { draft, patch, close } = useDraft<Draft>('cycle');
  const { saving, save } = useSave(close);
  if (!draft) return null;
  return (
    <form
      className="mt-4 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const { id, ...input } = draft;
        const { createCycleLog, updateCycleLog } = useLifeStore.getState();
        void save(() => (id ? updateCycleLog(id, input) : createCycleLog(input)));
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="First day">
          <TextInput
            type="date" required max={today()} value={draft.start_date}
            onChange={(event) => event.target.value && patch({ start_date: event.target.value })}
          />
        </Field>
        <Field label="Last day" hint="if over">
          <TextInput
            type="date" min={draft.start_date} value={draft.end_date ?? ''}
            onChange={(event) => patch({ end_date: dateOrNull(event.target.value) })}
          />
        </Field>
      </div>
      <Group label="Flow">
        <Choices label="Flow" items={FLOW_LEVELS} value={draft.flow_level} onChange={(flow_level) => patch({ flow_level })} />
      </Group>
      <Group label="Symptoms">
        <div className="flex flex-wrap gap-1.5">
          {SYMPTOMS.map((symptom) => {
            const chosen = draft.symptoms.includes(symptom);
            return (
              <button
                key={symptom}
                type="button"
                aria-pressed={chosen}
                onClick={() => patch({
                  symptoms: chosen
                    ? draft.symptoms.filter((item) => item !== symptom)
                    : [...draft.symptoms, symptom],
                })}
                className={`h-11 rounded-full px-3.5 text-[13px] font-medium transition-colors sm:h-9 ${
                  chosen
                    ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)]'
                    : `bg-[var(--lp-glass-ink)]/10 ${QUIET} hover:text-[var(--lp-glass-ink)]`
                }`}
              >
                {symptom}
              </button>
            );
          })}
        </div>
      </Group>
      <Field label="Notes">
        <TextArea
          rows={2} value={draft.notes ?? ''} maxLength={LIMITS.notes}
          onChange={(event) => patch({ notes: event.target.value })}
        />
      </Field>
      <FormButtons saving={saving} label={draft.id ? 'Save changes' : 'Log period'} onCancel={close} />
    </form>
  );
}

export function CyclePanel() {
  const logs = useLifeStore((state) => state.cycleLogs);
  const partnerCycle = useLifeStore((state) => state.partnerCycle);
  const partner = useWorldStore((state) => state.partnerNickname);
  const { draft, open } = useDraft<Draft>('cycle');
  const shared = isCycleShared(logs);
  const badge = <CyclePrivacyBadge shared={shared} />;

  if (draft) {
    return (
      <>
        {badge}
        <CycleForm />
      </>
    );
  }

  const day = today();
  const summary = summarizeCycle(logs, day);
  const theirs = partnerCycle && summarizeCycle([partnerCycle], day);

  return (
    <>
      {badge}
      <div className="mt-4 space-y-4">
        {summary
          ? <SummaryCard summary={summary} />
          : <Empty>Log the first day of your last period to see where you are in your cycle.</Empty>}
        <NewButton
          onClick={() => open({
            id: null, start_date: day, end_date: null, flow_level: 'medium', symptoms: [], notes: null,
          })}
        >
          Log a period
        </NewButton>
        <Toggle
          label={`Share my phase with ${partner}`}
          description={
            shared
              ? 'On. They see the dates of your latest period, never flow, symptoms or notes.'
              : logs.length > 0
                ? 'Off. Nothing here is shared.'
                : 'Off. You can turn this on once you’ve logged a period.'
          }
          checked={shared}
          disabled={logs.length === 0}
          onChange={(next) => void useLifeStore.getState().setCycleSharing(next)}
        />
      </div>

      {theirs && (
        <>
          <SectionTitle>{partner}</SectionTitle>
          <p className="lp-card px-4 py-3 text-[13px]">
            Day {theirs.cycleDay}, {theirs.phase.toLowerCase()} phase
            <span className={QUIET}> · estimated from a {theirs.averageCycleDays}-day cycle</span>
          </p>
        </>
      )}

      {logs.length > 0 && (
        <>
          <SectionTitle>Logged periods</SectionTitle>
          <ul className="divide-y divide-[var(--lp-glass-border)]">
            {logs.map(({ id, start_date, end_date, flow_level, symptoms, notes }) => (
              <li key={id} className="flex items-start gap-1 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold">
                    {formatDay(start_date)}
                    {end_date && end_date !== start_date && ` – ${formatDay(end_date)}`}
                  </p>
                  <p className={`mt-0.5 text-xs ${QUIET}`}>
                    {[
                      FLOW_LEVELS.find((item) => item.id === flow_level)?.label,
                      end_date && `${daysBetween(start_date, end_date) + 1} days`,
                      ...symptoms,
                    ].filter(Boolean).join(' · ')}
                  </p>
                  {notes && <p className="mt-1.5 whitespace-pre-wrap break-words text-[13px]">{notes}</p>}
                </div>
                <button
                  type="button" aria-label={`Edit ${formatDay(start_date)}`} className={ICON_BUTTON}
                  onClick={() => open({ id, start_date, end_date, flow_level, symptoms, notes })}
                >
                  <PencilIcon size={15} />
                </button>
                <DeleteButton
                  label={`Delete ${formatDay(start_date)}`} icon={<TrashIcon size={15} />}
                  onDelete={() => void useLifeStore.getState().deleteCycleLog(id)}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
