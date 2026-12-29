import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLifeStore } from '../../life/lifeStore';
import type { GoalInput } from '../../life/types';
import { mockProxy } from '../../shared/__tests__/server';
import {
  applyGoalCreatedReward,
  GOAL_CREATED_COIN_REWARD,
  GOAL_CREATED_REASON,
  GOAL_CREATED_TOAST_MESSAGE,
  goalCreatedSourceRef,
  usePlanetRewardsStore,
} from '../checkinRewards';

const goal = (change: Partial<GoalInput> = {}): GoalInput => ({
  title: 'Thesis',
  category: 'study',
  status: 'active',
  progress_pct: 20,
  target_date: null,
  shared_with_partner: true,
  ...change,
});

beforeEach(() => {
  useLifeStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('new goal Sunlit Coin reward', () => {
  it('awards 5 coins once per goal and leaves a repeat claim unchanged', () => {
    expect(GOAL_CREATED_COIN_REWARD).toBe(5);
    const goalId = '11111111-1111-4111-8111-111111111111';
    const first = applyGoalCreatedReward([], {
      spaceId: 'space-a',
      userId: 'user-a',
      goalId,
    });
    expect(first.awarded).toBe(true);
    expect(first.balance).toBe(5);
    expect(first.sourceRef).toBe(goalCreatedSourceRef(goalId));
    expect(first.ledger[0]).toMatchObject({ delta: 5, reason: GOAL_CREATED_REASON });

    const again = applyGoalCreatedReward(first.ledger, {
      spaceId: 'space-a',
      userId: 'user-a',
      goalId,
    });
    expect(again.awarded).toBe(false);
    expect(again.balance).toBe(5);

    const second = applyGoalCreatedReward(again.ledger, {
      spaceId: 'space-a',
      userId: 'user-a',
      goalId: '22222222-2222-4222-8222-222222222222',
    });
    expect(second.awarded).toBe(true);
    expect(second.balance).toBe(10);
  });

  it('awards 5 coins in local preview when a goal is added, and not when it is edited', async () => {
    expect(await useLifeStore.getState().createGoal(goal())).toBe(true);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 5,
      toast: { message: GOAL_CREATED_TOAST_MESSAGE, amount: 5, balance: 5 },
    });

    const id = useLifeStore.getState().goals[0]!.id;
    usePlanetRewardsStore.getState().dismissToast();
    expect(await useLifeStore.getState().updateGoal(id, { title: 'Thesis draft' })).toBe(true);
    expect(usePlanetRewardsStore.getState()).toMatchObject({ balance: 5, toast: null });

    expect(await useLifeStore.getState().createGoal(goal({ title: 'Second goal' }))).toBe(true);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 10,
      toast: { amount: 5, balance: 10 },
    });
  });

  it('does not award coins when goal creation is refused', async () => {
    expect(await useLifeStore.getState().createGoal(goal({ title: '   ' }))).toBe(false);
    expect(usePlanetRewardsStore.getState().balance).toBe(0);
    expect(usePlanetRewardsStore.getState().toast).toBeNull();
  });

  it('calls award_goal_created after a signed-in goal insert', async () => {
    const scope = { spaceId: 'space-live', userId: 'user-live', worldId: 'world-live' };
    const rpcCalls: { name?: string; args?: Record<string, unknown> }[] = [];
    let ledgerBalance = 40;
    mockProxy((call) => {
      const rpc = call as unknown as { action?: string; name?: string; args?: Record<string, unknown> };
      if (rpc.action === 'rpc') {
        rpcCalls.push({ name: rpc.name, args: rpc.args });
        if (rpc.name === 'get_space_coin_balance') return ledgerBalance;
        if (rpc.name === 'award_goal_created') {
          ledgerBalance = 45;
          return [{ awarded: true, balance: ledgerBalance }];
        }
      }
      return undefined;
    });

    await useLifeStore.getState().hydrate(scope);
    expect(usePlanetRewardsStore.getState().balance).toBe(40);

    expect(await useLifeStore.getState().createGoal(goal())).toBe(true);
    const goalId = useLifeStore.getState().goals[0]!.id;
    expect(rpcCalls).toContainEqual({
      name: 'award_goal_created',
      args: { p_space_id: 'space-live', p_goal_id: goalId },
    });
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 45,
      mode: 'remote',
      toast: { message: GOAL_CREATED_TOAST_MESSAGE, amount: 5, balance: 45 },
    });

    const awardsBeforeEdit = rpcCalls.filter((call) => call.name === 'award_goal_created').length;
    expect(await useLifeStore.getState().updateGoal(goalId, { progress_pct: 40 })).toBe(true);
    expect(rpcCalls.filter((call) => call.name === 'award_goal_created')).toHaveLength(awardsBeforeEdit);
  });

  it('defines a security-definer award_goal_created RPC for +5 coins and allowlists it', () => {
    const sql = readFileSync(
      path.join(process.cwd(), 'supabase/migrations/012_goal_created_reward.sql'),
      'utf8',
    );
    const route = readFileSync(path.join(process.cwd(), 'app/api/supabase/route.ts'), 'utf8');
    const awardMatch = sql.match(
      /create or replace function public\.award_goal_created(.*?)\$\$(.*?)\$\$;/s,
    );
    expect(awardMatch).not.toBeNull();
    const [, header, body] = awardMatch!;
    expect(header).toContain('returns table (awarded boolean, balance int)');
    expect(header).toContain('security definer set search_path = public');
    expect(body).toContain('(select auth.uid())');
    expect(body).toContain('public.is_space_member(p_space_id)');
    expect(body).toContain('g.user_id = v_user');
    expect(body).toContain('5,');
    expect(body).toContain("'goal_created'");
    expect(body).toContain('on conflict (space_id, source_ref)');
    expect(sql).toMatch(/revoke all on function public\.award_goal_created\(uuid, uuid\)\s+from public, anon, authenticated;/);
    expect(sql).toMatch(/grant execute on function public\.award_goal_created\(uuid, uuid\)\s+to authenticated, service_role;/);
    expect(route).toContain("name: z.literal('award_goal_created')");
  });
});
