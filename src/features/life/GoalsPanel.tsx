'use client';

import { useState } from 'react';
import { PencilIcon } from '@/hud/icons';
import { useWorldStore } from '@/store/worldStore';
import { audioEngine } from '@/lib/audio';
import { usePlanetRewardsStore } from '../rewards/checkinRewards';
import { TrashIcon } from '../shared/icons';
import {
  Choices, DeleteButton, Empty, Field, Group, ICON_BUTTON, QUIET, SectionTitle, TextInput, Toggle,
} from '../shared/ui';
import { useLifeStore } from './lifeStore';
import { dateOrNull, FormButtons, formatDay, NewButton, Tag, useDraft, useSave } from './panelKit';
import { GOAL_STATUSES, LIMITS, type GoalInput, type ProjectGoal } from './types';

type Draft = GoalInput & { id: string | null };

/** Saves when the slider is let go, not on every step on the way. */
function Progress({ value, label, onCommit }: { value: number; label: string; onCommit: (value: number) => void }) {
  const [dragged, setDragged] = useState<number | null>(null);
  const shown = dragged ?? value;
  function commit() {
    if (dragged !== null && dragged !== value) onCommit(dragged);
    setDragged(null);
  }
  return (
    <div className="flex items-center gap-3">
      <input
        type="range" min={0} max={100} step={5} value={shown} aria-label={label} className="lp-range"
        aria-valuetext={`${shown}%`}
        onChange={(event) => setDragged(event.target.valueAsNumber)}
        onPointerUp={commit} onKeyUp={commit} onBlur={commit}
      />
      <span className="lp-tabular w-10 shrink-0 text-right text-[13px] font-semibold">{shown}%</span>
    </div>
  );
}

function GoalForm() {
  const partner = useWorldStore((state) => state.partnerNickname);
  const { draft, patch, close } = useDraft<Draft>('goals');
  const { saving, save } = useSave(close);
  if (!draft) return null;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const { id, ...input } = draft;
        const { createGoal, updateGoal } = useLifeStore.getState();
        void save(async () => {
          if (id) return updateGoal(id, input);
          const before = usePlanetRewardsStore.getState().toast?.id ?? null;
          const saved = await createGoal(input);
          const toast = usePlanetRewardsStore.getState().toast;
          if (saved && toast && toast.id !== before) {
            audioEngine.play('reward.coinCascade', { coins: toast.amount });
          }
          return saved;
        });
      }}
    >
      <Field label="Goal">
        <TextInput
          required value={draft.title} maxLength={LIMITS.title} placeholder="Finish the thesis draft"
          onChange={(event) => patch({ title: event.target.value })}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Category">
          <TextInput
            value={draft.category} maxLength={LIMITS.category} placeholder="general"
            onChange={(event) => patch({ category: event.target.value })}
          />
        </Field>
        <Field label="Target date">
          <TextInput
            type="date" value={draft.target_date ?? ''}
            onChange={(event) => patch({ target_date: dateOrNull(event.target.value) })}
          />
        </Field>
      </div>
      <Group label="Status">
        <Choices label="Status" items={GOAL_STATUSES} value={draft.status} onChange={(status) => patch({ status })} />
      </Group>
      <Group label="Progress">
        <Progress label="Progress" value={draft.progress_pct} onCommit={(progress_pct) => patch({ progress_pct })} />
      </Group>
      <Toggle
        label={`Share with ${partner}`}
        description={draft.shared_with_partner ? 'They can follow this goal.' : 'Only you can see this goal.'}
        checked={draft.shared_with_partner}
        onChange={(shared_with_partner) => patch({ shared_with_partner })}
      />
      <FormButtons saving={saving} label={draft.id ? 'Save changes' : 'Add goal'} onCancel={close} />
    </form>
  );
}

function GoalCard({ goal, mine, onEdit }: { goal: ProjectGoal; mine: boolean; onEdit: () => void }) {
  const { updateGoal, deleteGoal } = useLifeStore.getState();
  return (
    <li className={`lp-card p-3.5 ${goal.status === 'active' ? '' : 'opacity-75'}`}>
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold">{goal.title}</p>
          <p className={`mt-0.5 text-xs ${QUIET}`}>
            {[
              goal.category,
              goal.status !== 'active' && GOAL_STATUSES.find(({ id }) => id === goal.status)?.label,
              goal.target_date && `by ${formatDay(goal.target_date)}`,
              mine && !goal.shared_with_partner && 'only you',
            ].filter(Boolean).join(' · ')}
          </p>
        </div>
        {mine && (
          <>
            <button type="button" onClick={onEdit} aria-label={`Edit ${goal.title}`} className={ICON_BUTTON}>
              <PencilIcon size={15} />
            </button>
            <DeleteButton
              label={`Delete ${goal.title}`} icon={<TrashIcon size={15} />}
              onDelete={() => void deleteGoal(goal.id)}
            />
          </>
        )}
      </div>
      <div className="mt-2">
        {mine ? (
          <Progress
            label={`Progress of ${goal.title}`} value={goal.progress_pct}
            onCommit={(progress_pct) => void updateGoal(goal.id, { progress_pct })}
          />
        ) : (
          <div className="flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--lp-glass-ink)]/14">
              <div className="h-full rounded-full bg-[var(--lp-live)]" style={{ width: `${goal.progress_pct}%` }} />
            </div>
            <span className="lp-tabular w-10 text-right text-[13px] font-semibold">{goal.progress_pct}%</span>
          </div>
        )}
      </div>
    </li>
  );
}

const STATUS_ORDER = { active: 0, paused: 1, done: 2 };

/**
 * Splits the goals the viewer may see into their own private ones and the shared ones.
 * A shared goal belongs to the shared list whoever wrote it, so the author sees it there too.
 * RLS already hides the partner's private goals; the flag is checked again all the same.
 */
export function splitGoals(goals: readonly ProjectGoal[], ownerId: string) {
  const byStatus = [...goals].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  return {
    privateMine: byStatus.filter((goal) => goal.user_id === ownerId && !goal.shared_with_partner),
    shared: byStatus.filter((goal) => goal.shared_with_partner),
    hasOwn: byStatus.some((goal) => goal.user_id === ownerId),
  };
}

export function GoalsPanel() {
  const goals = useLifeStore((state) => state.goals);
  const ownerId = useLifeStore((state) => state.ownerId);
  const partner = useWorldStore((state) => state.partnerNickname);
  const { draft, open } = useDraft<Draft>('goals');
  if (draft) return <GoalForm />;

  const { privateMine, shared, hasOwn } = splitGoals(goals, ownerId);
  const card = (goal: ProjectGoal) => {
    const { id, title, category, status, progress_pct, target_date, shared_with_partner } = goal;
    return (
      <GoalCard
        key={id} goal={goal} mine={goal.user_id === ownerId}
        onEdit={() => open({ id, title, category, status, progress_pct, target_date, shared_with_partner })}
      />
    );
  };

  return (
    <>
      <NewButton
        onClick={() => open({
          id: null, title: '', category: '', status: 'active', progress_pct: 0, target_date: null,
          shared_with_partner: true,
        })}
      >
        New goal
      </NewButton>
      {!hasOwn
        ? <Empty>What are you working towards? Small goals count too.</Empty>
        : privateMine.length > 0 && <ul className="mt-4 space-y-2.5">{privateMine.map(card)}</ul>}
      {shared.length > 0 && (
        <>
          <SectionTitle>{`Shared with ${partner}`}</SectionTitle>
          <ul className="space-y-2.5">{shared.map(card)}</ul>
        </>
      )}
      {shared.length === 0 && goals.length > 0 && (
        <p className="mt-6 text-center"><Tag>{`Nothing shared with ${partner} yet`}</Tag></p>
      )}
    </>
  );
}
