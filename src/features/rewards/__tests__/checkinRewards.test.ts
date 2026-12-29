// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_GYM } from '../../gym/state';
import { RewardsView } from '../../gym/RewardsView';
import { CheckInPanel } from '../../life/CheckInPanel';
import { useLifeStore } from '../../life/lifeStore';
import type { CheckinInput } from '../../life/types';
import { button, byLabel, click, mount } from '../../shared/__tests__/dom';
import { mockProxy } from '../../shared/__tests__/server';
import { LiveWorldNotices } from '../RewardToast';
import {
  applyDailyCheckinReward,
  checkinSourceRef,
  DAILY_CHECKIN_COIN_REWARD,
  DAILY_CHECKIN_REASON,
  DAILY_CHECKIN_TOAST_MESSAGE,
  getSpaceBalance,
  usePlanetRewardsStore,
  type SharedCoinLedgerEntry,
} from '../checkinRewards';

const checkin = (change: Partial<CheckinInput> = {}): CheckinInput => ({
  checkin_date: '2026-03-10',
  mood: 'good',
  energy: 4,
  sleep_hours: 7.5,
  note: null,
  shared_with_partner: true,
  ...change,
});

beforeEach(() => {
  useLifeStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('daily check-in reward pure helpers', () => {
  it('exports the 25 coin reward constant and builds deterministic source_ref keys', () => {
    expect(DAILY_CHECKIN_COIN_REWARD).toBe(25);
    expect(checkinSourceRef('user-alpha', '2026-03-10')).toBe('daily_checkin:user-alpha:2026-03-10');
    expect(checkinSourceRef('user-alpha', '2026-03-10T09:15:00Z')).toBe(
      'daily_checkin:user-alpha:2026-03-10',
    );
    expect(() => checkinSourceRef('', '2026-03-10')).toThrow();
    expect(() => checkinSourceRef('user-alpha', 'not-a-date')).toThrow();
  });

  it('awards +25 on the first daily check-in of a calendar day', () => {
    const initial: SharedCoinLedgerEntry[] = [];
    const first = applyDailyCheckinReward(initial, {
      spaceId: 'space-1',
      userId: 'user-a',
      date: '2026-03-10',
    });

    expect(first.awarded).toBe(true);
    expect(first.balance).toBe(25);
    expect(first.sourceRef).toBe('daily_checkin:user-a:2026-03-10');
    expect(first.ledger).toHaveLength(1);
    expect(first.ledger[0]).toMatchObject({
      spaceId: 'space-1',
      userId: 'user-a',
      delta: 25,
      reason: DAILY_CHECKIN_REASON,
      sourceRef: 'daily_checkin:user-a:2026-03-10',
    });
    // Pure: never mutates the caller's array.
    expect(initial).toHaveLength(0);
  });

  it('returns awarded: false and leaves balance unchanged on same-day resubmit', () => {
    const first = applyDailyCheckinReward([], {
      spaceId: 'space-1',
      userId: 'user-a',
      date: '2026-03-10',
    });
    const second = applyDailyCheckinReward(first.ledger, {
      spaceId: 'space-1',
      userId: 'user-a',
      date: '2026-03-10',
    });

    expect(second.awarded).toBe(false);
    expect(second.balance).toBe(25);
    expect(second.ledger).toBe(first.ledger);
    expect(second.ledger).toHaveLength(1);

    // Next calendar day awards again.
    const nextDay = applyDailyCheckinReward(second.ledger, {
      spaceId: 'space-1',
      userId: 'user-a',
      date: '2026-03-11',
    });
    expect(nextDay.awarded).toBe(true);
    expect(nextDay.balance).toBe(50);
  });

  it('combines rewards from two users in the same space to +50', () => {
    const userA = applyDailyCheckinReward([], {
      spaceId: 'space-shared',
      userId: 'user-a',
      date: '2026-03-10',
    });
    const userB = applyDailyCheckinReward(userA.ledger, {
      spaceId: 'space-shared',
      userId: 'user-b',
      date: '2026-03-10',
    });

    expect(userA).toMatchObject({ awarded: true, balance: 25 });
    expect(userB).toMatchObject({ awarded: true, balance: 50 });
    expect(getSpaceBalance(userB.ledger, 'space-shared')).toBe(50);

    // Resubmitting for either member does not change the shared +50 balance.
    const repeatA = applyDailyCheckinReward(userB.ledger, {
      spaceId: 'space-shared',
      userId: 'user-a',
      date: '2026-03-10',
    });
    const repeatB = applyDailyCheckinReward(repeatA.ledger, {
      spaceId: 'space-shared',
      userId: 'user-b',
      date: '2026-03-10',
    });
    expect(repeatA).toMatchObject({ awarded: false, balance: 50 });
    expect(repeatB).toMatchObject({ awarded: false, balance: 50 });
  });

  it('enforces per-user per-day uniqueness across spaces while isolating balances per space', () => {
    const seed: SharedCoinLedgerEntry[] = [
      {
        spaceId: 'space-a',
        userId: 'user-a',
        delta: 60,
        reason: 'gym_workout',
        sourceRef: null,
      },
    ];
    const spaceA = applyDailyCheckinReward(seed, {
      spaceId: 'space-a',
      userId: 'user-a',
      date: '2026-03-10',
    });
    // Same user claiming the same day in a second space must NOT earn a second reward.
    const sameUserSpaceB = applyDailyCheckinReward(spaceA.ledger, {
      spaceId: 'space-b',
      userId: 'user-a',
      date: '2026-03-10',
    });
    // A different user in space-b earns their own +25 without touching space-a's balance.
    const otherUserSpaceB = applyDailyCheckinReward(sameUserSpaceB.ledger, {
      spaceId: 'space-b',
      userId: 'user-b',
      date: '2026-03-10',
    });

    expect(spaceA).toMatchObject({ awarded: true, balance: 85 });
    expect(sameUserSpaceB).toMatchObject({ awarded: false, balance: 0 });
    expect(otherUserSpaceB).toMatchObject({ awarded: true, balance: 25 });
    expect(getSpaceBalance(otherUserSpaceB.ledger, 'space-a')).toBe(85);
    expect(getSpaceBalance(otherUserSpaceB.ledger, 'space-b')).toBe(25);
    expect(getSpaceBalance(otherUserSpaceB.ledger, 'space-empty')).toBe(0);
  });
});

describe('client wiring (local fallback and Supabase RPC)', () => {
  it('awards once per day in local preview and does not re-award on edit or delete+recreate', async () => {
    expect(await useLifeStore.getState().saveCheckin(checkin())).toBe(true);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 25,
      mode: 'local',
      toast: { message: DAILY_CHECKIN_TOAST_MESSAGE, amount: 25, balance: 25 },
    });

    // Editing same day must not award again or show a coin toast.
    expect(await useLifeStore.getState().saveCheckin(checkin({ mood: 'radiant' }))).toBe(true);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 25,
      toast: null,
    });

    // Deleting and recreating on the same day stays idempotent via source_ref.
    const rowId = useLifeStore.getState().checkins[0]!.id;
    expect(await useLifeStore.getState().deleteCheckin(rowId)).toBe(true);
    expect(await useLifeStore.getState().saveCheckin(checkin({ mood: 'calm' }))).toBe(true);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 25,
      toast: null,
    });

    // A new calendar day awards another +25.
    expect(await useLifeStore.getState().saveCheckin(checkin({ checkin_date: '2026-03-11' }))).toBe(
      true,
    );
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 50,
      toast: { message: DAILY_CHECKIN_TOAST_MESSAGE, balance: 50 },
    });
  });

  it('calls Supabase RPCs when signed in and marks remote balance unavailable on scoped 503 without falling back to local mode', async () => {
    const scope = { spaceId: 'space-live', userId: 'user-live', worldId: 'world-live' };
    const rpcCalls: { name?: string; args?: Record<string, unknown> }[] = [];
    let ledgerBalance = 100;
    mockProxy((call) => {
      const rpc = call as unknown as { action?: string; name?: string; args?: Record<string, unknown> };
      if (rpc.action === 'rpc') {
        rpcCalls.push({ name: rpc.name, args: rpc.args });
        if (rpc.name === 'get_space_coin_balance') return ledgerBalance;
        if (rpc.name === 'award_daily_checkin') {
          ledgerBalance = 125;
          return [{ awarded: true, balance: ledgerBalance }];
        }
      }
      return undefined;
    });

    await useLifeStore.getState().hydrate(scope);
    expect(usePlanetRewardsStore.getState()).toMatchObject({ balance: 100, mode: 'remote' });

    expect(await useLifeStore.getState().saveCheckin(checkin())).toBe(true);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 125,
      mode: 'remote',
      toast: { message: DAILY_CHECKIN_TOAST_MESSAGE, balance: 125 },
    });
    expect(rpcCalls).toContainEqual({
      name: 'award_daily_checkin',
      args: { p_space_id: 'space-live', p_checkin_date: '2026-03-10' },
    });

    // Editing same day does not invoke award_daily_checkin again.
    const countBeforeEdit = rpcCalls.filter((c) => c.name === 'award_daily_checkin').length;
    expect(await useLifeStore.getState().saveCheckin(checkin({ note: 'edited' }))).toBe(true);
    expect(rpcCalls.filter((c) => c.name === 'award_daily_checkin')).toHaveLength(countBeforeEdit);
    expect(usePlanetRewardsStore.getState().toast).toBeNull();

    // A scoped 503 SUPABASE_NOT_CONFIGURED must stay remote and unavailable (never switch to guest local mode).
    useLifeStore.getState().reset();
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: { message: 'not configured', code: 'SUPABASE_NOT_CONFIGURED' } }, { status: 503 }),
    );
    await useLifeStore.getState().hydrate(scope);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      mode: 'remote',
      hasBalance: false,
      balanceError: true,
    });
    expect(await useLifeStore.getState().saveCheckin(checkin())).toBe(true);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      mode: 'remote',
      hasBalance: false,
      balanceError: true,
      balance: 0,
      toast: null,
    });
  });

  it('acknowledges a missing reward once when editing an existing previously-unrewarded check-in', async () => {
    const scope = { spaceId: 'space-live', userId: 'user-live', worldId: 'world-live' };
    let awardCalls = 0;
    let ledgerBalance = 50;
    const existingRow = {
      id: 'existing-ci-1',
      space_id: 'space-live',
      user_id: 'user-live',
      checkin_date: '2026-03-10',
      mood: 'calm',
      energy: 3,
      sleep_hours: 7,
      note: null,
      shared_with_partner: true,
      created_at: '2026-03-10T00:05:00Z',
      updated_at: '2026-03-10T00:05:00Z',
    };

    mockProxy((call) => {
      const rpc = call as unknown as { action?: string; name?: string };
      if (call.method === 'select' && call.table === 'daily_checkins') return [existingRow];
      if (rpc.action === 'rpc') {
        if (rpc.name === 'get_space_coin_balance') return ledgerBalance;
        if (rpc.name === 'award_daily_checkin') {
          awardCalls += 1;
          ledgerBalance = 75;
          // Trigger minted +25 on edit and RPC acknowledges it once.
          return [{ awarded: awardCalls === 1, balance: ledgerBalance }];
        }
      }
      return undefined;
    });

    await useLifeStore.getState().hydrate(scope);
    expect(usePlanetRewardsStore.getState().balance).toBe(50);

    // First edit of the unrewarded check-in triggers one acknowledgement and shows toast once.
    expect(await useLifeStore.getState().saveCheckin(checkin({ note: 'recovered' }))).toBe(true);
    expect(awardCalls).toBe(1);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 75,
      toast: { message: DAILY_CHECKIN_TOAST_MESSAGE, amount: 25, balance: 75 },
    });

    // Second edit skips RPC because the day is now confirmed claimed and clears toast.
    expect(await useLifeStore.getState().saveCheckin(checkin({ note: 'second edit' }))).toBe(true);
    expect(awardCalls).toBe(1);
    expect(usePlanetRewardsStore.getState().toast).toBeNull();
  });
});

describe('CheckInPanel and RewardsView UI', () => {
  it('omits in-menu balance badges and raises the world-level reward toast only on first submit', async () => {
    const view = await mount(
      createElement('div', null, createElement(CheckInPanel), createElement(LiveWorldNotices)),
    );
    try {
      // Balance badges moved out of the Check-in drawer into the top-left HUD.
      expect(byLabel('Shared Planet Balance')).toBeNull();
      expect(byLabel('Shared Planet Balance: 0 Sunlit Coins')).toBeNull();
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();

      // Submit first check-in for today -> +25 reward + world-level toast.
      await click(button('Check in'));
      expect(usePlanetRewardsStore.getState().balance).toBe(25);
      const toast = document.querySelector('[data-testid="reward-toast"]');
      expect(toast).not.toBeNull();
      expect(toast?.textContent).toContain(DAILY_CHECKIN_TOAST_MESSAGE);

      // Edit the same day by picking another mood and submitting the update -> no toast or extra coins.
      await click(button('Radiant'));
      await click(button('Update check-in'));
      expect(usePlanetRewardsStore.getState().balance).toBe(25);
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('displays a single accessible Shared Planet Balance summary inside RewardsView', async () => {
    await usePlanetRewardsStore.getState().awardDailyCheckin('2026-03-10');
    const view = await mount(
      createElement(RewardsView, {
        gym: { ...EMPTY_GYM, coinBalance: 50 },
      }),
    );
    try {
      const summaries = document.querySelectorAll(
        '[aria-label="Shared Planet Balance: 75 Sunlit Coins"]',
      );
      expect(summaries).toHaveLength(1);
      expect(document.body.textContent).toContain('25 Sunlit Coins');
    } finally {
      await view.unmount();
    }
  });
});

describe('005_daily_checkin_shared_rewards.sql hygiene and RLS', () => {
  const raw = readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/005_daily_checkin_shared_rewards.sql'),
    'utf8',
  );
  const sql = raw
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const route = readFileSync(path.resolve(process.cwd(), 'app/api/supabase/route.ts'), 'utf8');
  const all = (pattern: RegExp) => [...sql.matchAll(pattern)];

  it('contains no hardcoded UUID literals, emails, or project secrets', () => {
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(raw).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(raw).not.toMatch(/\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/);
  });

  it('is idempotent across table, column, index, view, function, and policy definitions', () => {
    expect(all(/create table (?!if not exists)/g)).toEqual([]);
    expect(all(/add column (?!if not exists)/g)).toEqual([]);
    expect(all(/create (?:unique )?index (?!if not exists)/g)).toEqual([]);
    expect(all(/create (?!or replace )view/g)).toEqual([]);
    expect(all(/create (?!or replace )function/g)).toEqual([]);
    expect(sql).not.toMatch(/drop (table|column)/);
  });

  it('enforces a unique constraint/index on (space_id, source_ref) for daily check-in keys', () => {
    expect(sql).toMatch(
      /create unique index if not exists \w+ on public\.space_currency_ledger \(space_id, source_ref\)/,
    );
    expect(sql).toContain("'daily_checkin:' || v_user::text || ':' || to_char(v_day, 'yyyy-mm-dd')");
  });

  it('enables RLS and defines space-membership policies wrapping auth.uid()', () => {
    expect(sql).toContain('alter table public.space_currency_ledger enable row level security;');
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');

    const policies = all(
      /create policy (\w+) on public\.space_currency_ledger for (\w+) to (\w+) ([^;]+);/g,
    ).map(([, name, command, role, body]) => ({
      name: name!,
      command: command!,
      role: role!,
      body: body!,
    }));

    expect(policies.map((p) => p.command).sort()).toEqual(['delete', 'insert', 'select', 'update']);
    for (const policy of policies) {
      expect(policy.role).toBe('authenticated');
      expect(policy.body).toContain('public.is_space_member(space_id)');
      expect(policy.body).toContain('(select auth.uid())');
      expect(sql).toContain(
        `drop policy if exists ${policy.name} on public.space_currency_ledger; create policy ${policy.name}`,
      );
      if (policy.command === 'insert' || policy.command === 'update') {
        expect(policy.body).toContain('with check');
      }
    }
  });

  it('exposes security-definer award_daily_checkin RPC and shared balance view/RPC with explicit grants', () => {
    const awardMatch = sql.match(
      /create or replace function public\.award_daily_checkin(.*?)\$\$(.*?)\$\$;/,
    );
    expect(awardMatch).not.toBeNull();
    const [, header, body] = awardMatch!;
    expect(header).toContain('returns table (awarded boolean, balance int)');
    expect(header).toContain('security definer set search_path = public');
    expect(body).toContain('(select auth.uid())');
    expect(body).toContain('public.is_space_member(p_space_id)');
    expect(body).toContain('on conflict (space_id, source_ref)');

    expect(sql).toContain('create or replace view public.space_coin_balances');
    expect(sql).toContain('security_invoker = true');
    expect(sql).toContain('create or replace function public.get_space_coin_balance');
    expect(sql).toContain(
      'revoke all on function public.get_space_coin_balance(uuid), public.award_daily_checkin(uuid, date) from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.get_space_coin_balance(uuid), public.award_daily_checkin(uuid, date) to authenticated, service_role;',
    );
  });

  it('registers the reward RPCs on the /api/supabase proxy allowlist', () => {
    expect(route).toContain("name: z.literal('award_daily_checkin')");
    expect(route).toContain("name: z.literal('get_space_coin_balance')");
  });
});

describe('017_atomic_daily_checkin_rewards.sql hygiene, trigger atomicity, timezone safety, and RLS', () => {
  const raw = readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/017_atomic_daily_checkin_rewards.sql'),
    'utf8',
  );
  const sql = raw
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const all = (pattern: RegExp) => [...sql.matchAll(pattern)];

  it('contains no hardcoded UUID literals, emails, personal data, or project secrets', () => {
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(raw).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(raw).not.toMatch(/\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/);
  });

  it('is idempotent, does not weaken RLS, and does not backfill historical rows', () => {
    expect(all(/create (?:unique )?index (?!if not exists)/g)).toEqual([]);
    expect(all(/create (?!or replace )function/g)).toEqual([]);
    expect(sql).not.toMatch(/drop (table|column|policy)/);
    expect(sql).not.toContain('disable row level security');
    // No top-level backfill insert into space_currency_ledger outside functions.
    const outsideFunctions = sql.replace(/\$function\$.*?\$function\$/g, '');
    expect(outsideFunctions).not.toContain('insert into public.space_currency_ledger');
  });

  it('enforces cross-space per-user daily check-in uniqueness and atomic trigger awards', () => {
    expect(sql).toMatch(
      /create unique index if not exists \w+ on public\.space_currency_ledger \(user_id, source_ref\) where reason = 'daily_checkin' and source_ref is not null/,
    );
    expect(sql).toContain('drop trigger if exists daily_checkins_award_coins on public.daily_checkins;');
    expect(sql).toContain(
      'create trigger daily_checkins_award_coins after insert or update on public.daily_checkins for each row execute function public.trg_award_daily_checkin_on_save();',
    );
    expect(sql).toContain('on conflict do nothing');
  });

  it('handles positive/negative UTC offsets via Earth timezone bounds, preserving RPC contract and grants', () => {
    expect(sql).toContain("interval '12 hours'");
    expect(sql).toContain("interval '14 hours'");

    const awardMatch = sql.match(
      /create or replace function public\.award_daily_checkin\((.*?)\)\s*returns table \(awarded boolean, balance int\)(.*?)\$function\$(.*?)\$function\$;/,
    );
    expect(awardMatch).not.toBeNull();
    const [, params, header, body] = awardMatch!;
    expect(params).toContain('p_space_id uuid');
    expect(params).toContain('p_checkin_date date default current_date');
    expect(header).toContain('security definer set search_path = public');
    expect(body).toContain('(select auth.uid())');
    expect(body).toContain('public.is_space_member(p_space_id)');
    expect(body).toContain('public.is_eligible_daily_checkin_date');
    expect(body).toContain("client_notified");

    expect(sql).toContain(
      'revoke all on function public.is_eligible_daily_checkin_date(date, timestamptz), public.trg_award_daily_checkin_on_save() from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.award_daily_checkin(uuid, date) to authenticated, service_role;',
    );
  });
});
