'use client';

import { useEffect } from 'react';
import { CloseIcon, PencilIcon } from '@/hud/icons';
import { useWorldStore } from '@/store/worldStore';
import { audioEngine } from '@/lib/audio';
import { DAILY_CHECKIN_COIN_REWARD, usePlanetRewardsStore } from '../rewards/checkinRewards';
import { PlanetBalanceBadge, SunlitCoinIcon } from '../rewards/PlanetBalanceBadge';
import { TrashIcon } from '../shared/icons';
import {
  DeleteButton, Empty, Field, Group, ICON_BUTTON, NumberInput, PRIMARY_BUTTON, QUIET, SectionTitle,
  TextArea, TextInput, Toggle,
} from '../shared/ui';
import { useLifeStore } from './lifeStore';
import { formatDay, MoodFace, Tag, today, useDraft, useSave } from './panelKit';
import { CHECKIN_MOODS, LIMITS, type CheckinInput, type DailyCheckin } from './types';

const RECENT = 7;

/**
 * Saves the check-in and plays the coin cascade only when coins were actually awarded.
 * The rewards store raises a fresh toast for an award and clears it for same-day edits.
 */
async function saveWithCoinSound(form: CheckinInput): Promise<boolean> {
  const before = usePlanetRewardsStore.getState().toast?.id ?? null;
  const saved = await useLifeStore.getState().saveCheckin(form);
  const toast = usePlanetRewardsStore.getState().toast;
  if (saved && toast && toast.id !== before) audioEngine.play('reward.coinCascade', { coins: toast.amount });
  return saved;
}

function inputOf(row: DailyCheckin): CheckinInput {
  const { checkin_date, mood, energy, sleep_hours, note, shared_with_partner } = row;
  return { checkin_date, mood, energy, sleep_hours, note, shared_with_partner };
}

function Entry({ row, mine, onEdit }: { row: DailyCheckin; mine: boolean; onEdit?: () => void }) {
  const mood = CHECKIN_MOODS.find((item) => item.id === row.mood)?.label ?? row.mood;
  return (
    <li className="flex items-start gap-3 py-3">
      <MoodFace mood={row.mood} />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold">
          {mood} <span className={`font-normal ${QUIET}`}>· {formatDay(row.checkin_date)}</span>
        </p>
        <p className={`lp-tabular mt-0.5 text-xs ${QUIET}`}>
          Energy {row.energy} of 5{row.sleep_hours !== null && ` · ${row.sleep_hours} h sleep`}
        </p>
        {row.note && <p className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed">{row.note}</p>}
        {mine && !row.shared_with_partner && <p className="mt-1.5"><Tag>Only you</Tag></p>}
      </div>
      {mine && (
        <span className="flex">
          <button type="button" onClick={onEdit} aria-label={`Edit ${formatDay(row.checkin_date)}`} className={ICON_BUTTON}>
            <PencilIcon size={15} />
          </button>
          <DeleteButton
            label={`Delete ${formatDay(row.checkin_date)}`} icon={<TrashIcon size={15} />}
            onDelete={() => void useLifeStore.getState().deleteCheckin(row.id)}
          />
        </span>
      )}
    </li>
  );
}

export function CheckInPanel() {
  const checkins = useLifeStore((state) => state.checkins);
  const ownerId = useLifeStore((state) => state.ownerId);
  const partner = useWorldStore((state) => state.partnerNickname);
  const planetBalance = usePlanetRewardsStore((state) => state.balance);
  const rewardToast = usePlanetRewardsStore((state) => state.toast);
  const { draft, open, close } = useDraft<CheckinInput>('checkin');
  const { saving, save } = useSave(close);

  useEffect(() => {
    if (!rewardToast) return;
    const timer = window.setTimeout(() => {
      usePlanetRewardsStore.getState().dismissToast();
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [rewardToast]);

  const mine = checkins.filter((row) => row.user_id === ownerId);
  const theirs = checkins.filter((row) => row.user_id !== ownerId);
  const on = (day: string) => mine.find((row) => row.checkin_date === day);

  const day = today();
  const checkedInToday = Boolean(on(day));
  const saved = on(draft?.checkin_date ?? day);
  const form: CheckinInput = draft ?? (saved ? inputOf(saved) : {
    checkin_date: day, mood: 'good', energy: 3, sleep_hours: null, note: null, shared_with_partner: true,
  });
  const patch = (change: Partial<CheckinInput>) => open({ ...form, ...change });

  return (
    <>
      <section
        aria-label="Shared Planet Balance"
        className="lp-card mb-4 flex items-center justify-between gap-3 px-4 py-3"
      >
        <div className="min-w-0">
          <p className={`text-[11px] font-semibold uppercase tracking-[0.06em] ${QUIET}`}>
            Shared Planet Balance
          </p>
          <p className={`mt-0.5 text-xs ${QUIET}`}>
            {checkedInToday
              ? `Shared with ${partner}`
              : `+${DAILY_CHECKIN_COIN_REWARD} Sunlit Coins on first check-in today`}
          </p>
        </div>
        <PlanetBalanceBadge balance={planetBalance} />
      </section>

      {rewardToast && (
        <div
          role="status"
          aria-live="polite"
          className="lp-arrive mb-4 flex items-center gap-2.5 rounded-2xl border border-[var(--lp-accent-honey)]/55 bg-[var(--lp-accent-honey)]/18 py-2 pl-3.5 pr-1.5 text-[13px] font-medium text-[var(--lp-cream)]"
        >
          <SunlitCoinIcon size={18} />
          <span className="min-w-0 flex-1">{rewardToast.message}</span>
          <button
            type="button"
            onClick={() => usePlanetRewardsStore.getState().dismissToast()}
            aria-label="Dismiss reward notice"
            className={ICON_BUTTON}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          void save(() => saveWithCoinSound(form));
        }}
      >
        <div role="group" aria-label="How are you?" className="grid grid-cols-6 gap-1">
          {CHECKIN_MOODS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={form.mood === id}
              onClick={() => patch({ mood: id })}
              className={`flex flex-col items-center gap-1.5 rounded-2xl py-2.5 text-[11px] font-semibold transition-colors ${
                form.mood === id
                  ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)]'
                  : `${QUIET} hover:bg-[var(--lp-glass-wash)]`
              }`}
            >
              <MoodFace mood={id} size={26} />
              {label}
            </button>
          ))}
        </div>
        <Group label="Energy">
          <div className="flex gap-1.5">
            {[1, 2, 3, 4, 5].map((level) => (
              <button
                key={level}
                type="button"
                aria-pressed={form.energy === level}
                aria-label={`${level} of 5`}
                onClick={() => patch({ energy: level })}
                className="group flex h-10 flex-1 items-center"
              >
                <span
                  aria-hidden="true"
                  className={`h-2.5 w-full rounded-full transition-colors ${
                    level <= form.energy
                      ? 'bg-[var(--lp-live)]'
                      : 'bg-[var(--lp-glass-ink)]/14 group-hover:bg-[var(--lp-glass-ink)]/25'
                  }`}
                />
              </button>
            ))}
          </div>
        </Group>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Day">
            <TextInput
              type="date" required max={day} value={form.checkin_date}
              onChange={(event) => {
                const next = event.target.value;
                if (!next) return;
                const existing = on(next);
                // Another day brings up what was saved for it.
                open(existing ? inputOf(existing) : { ...form, checkin_date: next });
              }}
            />
          </Field>
          <Field label="Sleep" hint="hours">
            <NumberInput
              min={0} max={24} step={0.25} placeholder="7.5" value={form.sleep_hours}
              onValue={(sleep_hours) => patch({ sleep_hours })}
            />
          </Field>
        </div>
        <Field label="Note">
          <TextArea
            value={form.note ?? ''} maxLength={LIMITS.notes} placeholder="Anything on your mind?"
            onChange={(event) => patch({ note: event.target.value })}
          />
        </Field>
        <Toggle
          label={`Share with ${partner}`}
          description={form.shared_with_partner ? 'They can read this check-in.' : 'Only you can read this check-in.'}
          checked={form.shared_with_partner}
          onChange={(shared_with_partner) => patch({ shared_with_partner })}
        />
        <button type="submit" disabled={saving || (!!saved && !draft)} className={`${PRIMARY_BUTTON} w-full`}>
          {saving ? 'Saving…' : saved ? (draft ? 'Update check-in' : 'Checked in') : 'Check in'}
        </button>
      </form>

      <SectionTitle>{partner}</SectionTitle>
      {theirs.length === 0 ? (
        <Empty>No shared check-ins yet.</Empty>
      ) : (
        <ul className="divide-y divide-[var(--lp-glass-border)]">
          {theirs.slice(0, RECENT).map((row) => <Entry key={row.id} row={row} mine={false} />)}
        </ul>
      )}

      <SectionTitle>Your last days</SectionTitle>
      {mine.length === 0 ? (
        <Empty>Your check-ins will show up here.</Empty>
      ) : (
        <ul className="divide-y divide-[var(--lp-glass-border)]">
          {mine.slice(0, RECENT).map((row) => (
            <Entry key={row.id} row={row} mine onEdit={() => open(inputOf(row))} />
          ))}
        </ul>
      )}
    </>
  );
}
