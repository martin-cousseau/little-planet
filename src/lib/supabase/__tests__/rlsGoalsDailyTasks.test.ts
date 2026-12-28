import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../../../../app/api/supabase/route';
import {
  awardDailyTasksClear,
  awardGoalCompleted,
  awardTaskCompleted,
  toggleDailyTask,
} from '../client';
import { goalsApi } from '../features';

vi.mock('server-only', () => ({}));

const raw = readFileSync(
  path.resolve(process.cwd(), 'supabase/migrations/014_goals_and_daily_tasks.sql'),
  'utf8',
);
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();

const site = 'https://planet.example.com';
const upstream = 'https://project.example.test';
const userId = '11111111-1111-4111-8111-111111111111';
const spaceId = '33333333-3333-4333-8333-333333333333';
const taskId = '44444444-4444-4444-8444-444444444444';
const goalId = '55555555-5555-4555-8555-555555555555';
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function jwt(secondsLeft = 3600): string {
  const claims = { sub: userId, exp: Math.floor(Date.now() / 1000) + secondsLeft };
  return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
}

function post(body: unknown, cookies: Record<string, string> = { 'lp-access': jwt() }) {
  const request = new NextRequest(`${site}/api/supabase`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: site, host: 'planet.example.com' },
    body: JSON.stringify(body),
  });
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
  return POST(request);
}

function answer(...values: { status?: number; body: unknown }[]) {
  for (const { status = 200, body } of values) {
    network.mockResolvedValueOnce(Response.json(body, { status }));
  }
}

function sent(index: number) {
  const [url, init] = network.mock.calls[index]!;
  return {
    url: decodeURIComponent(url),
    method: init.method,
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
}

function connectClient(cookies: Record<string, string> = { 'lp-access': jwt() }) {
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    url === '/api/supabase' ? post(JSON.parse(init.body as string), cookies) : network(url, init),
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', network);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', upstream);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  network.mockReset();
});

// ---------------------------------------------------------------------------
// 1. Migration 013 Static Verification
// ---------------------------------------------------------------------------

describe('014_goals_and_daily_tasks.sql', () => {
  it('is idempotent and never calls auth.uid() outside a scalar subquery', () => {
    expect([...sql.matchAll(/create table (?!if not exists)/g)]).toEqual([]);
    expect([...sql.matchAll(/create (?:unique )?index (?!if not exists)/g)]).toEqual([]);
    expect([...sql.matchAll(/add column (?!if not exists)/g)]).toEqual([]);
    expect([...sql.matchAll(/create function/g)]).toEqual([]);
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
  });

  it('extends project_goals backward-compatibly with column grants for emoji & color_token', () => {
    expect(sql).toContain("add column if not exists emoji text not null default '🎯'");
    expect(sql).toContain("add column if not exists color_token text not null default 'amber'");
    expect(sql).toContain('add column if not exists completed_at timestamptz null');
    expect(sql).toContain('add column if not exists completed_by uuid null references auth.users(id) on delete set null');
    expect(sql).toContain("color_token in ('amber', 'sage', 'sky', 'rose', 'lavender', 'terracotta', 'slate')");
    expect(sql).toContain('grant insert (emoji, color_token) on public.project_goals to authenticated;');
    expect(sql).toContain('grant update (emoji, color_token) on public.project_goals to authenticated;');
  });

  it('creates public.daily_tasks with ON DELETE SET NULL goal FK, standalone schedule check, and indexes', () => {
    expect(sql).toContain('create table if not exists public.daily_tasks');
    expect(sql).toContain('goal_id uuid null references public.project_goals(id) on delete set null');
    expect(sql).toContain('constraint daily_tasks_standalone_schedule_chk check ( goal_id is not null or scheduled_date is not null )');
    expect(sql).toContain('idx_daily_tasks_space_schedule');
    expect(sql).toContain('idx_daily_tasks_goal_id');
    expect(sql).toContain('idx_daily_tasks_space_completed_at');
  });

  it('defines all 5 triggers/helpers, RLS policies, and Realtime REPLICA IDENTITY FULL + publication', () => {
    for (const fn of [
      'handle_daily_tasks_before_write',
      'recompute_goal_progress',
      'handle_daily_tasks_goal_progress',
      'handle_project_goals_before_update',
      'handle_project_goals_sync_sharing',
    ]) {
      expect(sql).toContain(`create or replace function public.${fn}`);
    }

    expect(sql).toContain('alter table public.daily_tasks enable row level security;');
    expect(sql).toContain('revoke all on public.daily_tasks from public, anon, authenticated;');
    expect(sql).toContain('grant select, delete on public.daily_tasks to authenticated;');
    for (const policy of [
      'daily_tasks_identified_user',
      'daily_tasks_select_member',
      'daily_tasks_insert_member',
      'daily_tasks_update_member',
      'daily_tasks_delete_member',
      'project_goals_update_member',
    ]) {
      expect(sql).toContain(`create policy ${policy}`);
    }

    expect(sql).toContain('alter table public.daily_tasks replica identity full;');
    expect(sql).toContain('alter table public.project_goals replica identity full;');
    expect(sql).toContain('alter publication supabase_realtime add table public.daily_tasks;');
    expect(sql).toContain('alter publication supabase_realtime add table public.project_goals;');
  });

  it('defines all 4 security-definer idempotent coin & toggle RPCs with proper grants', () => {
    for (const rpcName of [
      'award_task_completed',
      'award_goal_completed',
      'award_daily_tasks_clear',
      'toggle_daily_task',
    ]) {
      expect(sql).toContain(`create or replace function public.${rpcName}`);
    }
    expect(sql).toContain("on conflict (space_id, source_ref) where source_ref is not null do nothing");
    expect(sql).toContain("if v_daily_count >= 10 then");
    expect(sql).toContain("and v_daily_goal_awards < 3");
    expect(sql).toContain("if v_remaining = 0 and v_completed_today >= 3 then");
    expect(sql).toContain(
      'grant execute on function public.award_task_completed(uuid), public.award_goal_completed(uuid), public.award_daily_tasks_clear(uuid, date), public.toggle_daily_task(uuid, boolean, date) to authenticated, service_role;',
    );
  });

  it('contains no personal data, emails, or project secrets', () => {
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}/);
  });
});

// ---------------------------------------------------------------------------
// 2. Proxy Route Allowlist & Strict Zod Validation
// ---------------------------------------------------------------------------

describe('Supabase proxy — daily_tasks & Goals/Tasks v2 RPCs', () => {
  it('allows select, insert, update, delete on daily_tasks and extended project_goals fields', async () => {
    answer({ body: [] }, { body: [{ id: taskId }] }, { body: [{ id: taskId }] }, { body: [{ id: taskId }] });

    expect(
      (
        await post({
          action: 'rest',
          method: 'select',
          table: 'daily_tasks',
          filters: [{ column: 'space_id', op: 'eq', value: spaceId }],
          order: [{ column: 'sort_order', ascending: true }],
        })
      ).status,
    ).toBe(200);
    expect(sent(0).url).toBe(
      `${upstream}/rest/v1/daily_tasks?select=*&order=sort_order.asc&limit=1000&space_id=eq.${spaceId}`,
    );

    expect(
      (
        await post({
          action: 'rest',
          method: 'insert',
          table: 'daily_tasks',
          values: {
            id: taskId,
            space_id: spaceId,
            user_id: userId,
            title: 'Buy coffee beans',
            scheduled_date: '2026-06-15',
            color_token: 'amber',
            shared_with_partner: false,
          },
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await post({
          action: 'rest',
          method: 'update',
          table: 'project_goals',
          values: { emoji: '✈️', color_token: 'slate' },
          filters: [{ column: 'id', op: 'eq', value: goalId }],
        })
      ).status,
    ).toBe(200);
    expect(sent(2).body).toEqual({ emoji: '✈️', color_token: 'slate' });

    expect(
      (
        await post({
          action: 'rest',
          method: 'delete',
          table: 'daily_tasks',
          filters: [{ column: 'id', op: 'eq', value: taskId }],
        })
      ).status,
    ).toBe(200);
  });

  it('preserves explicit target_date: null through goalsApi.update and the /api/supabase proxy', async () => {
    connectClient();
    answer({
      body: [
        {
          id: goalId,
          space_id: spaceId,
          user_id: userId,
          title: 'Plan autumn trip',
          category: 'travel',
          status: 'active',
          progress_pct: 25,
          target_date: null,
          shared_with_partner: true,
          emoji: '🎯',
          color_token: 'amber',
          completed_at: null,
          completed_by: null,
          created_at: '2026-06-01T08:00:00Z',
          updated_at: '2026-06-15T10:00:00Z',
        },
      ],
    });

    await goalsApi.update({ spaceId, userId }, goalId, { target_date: null });

    expect(network).toHaveBeenCalledTimes(1);
    const req = sent(0);
    expect(req.method).toBe('PATCH');
    expect(req.url).toBe(`${upstream}/rest/v1/project_goals?id=eq.${goalId}`);
    expect(Object.prototype.hasOwnProperty.call(req.body, 'target_date')).toBe(true);
    expect(req.body).toEqual({ target_date: null });
  });

  it('forwards valid toggle_daily_task and coin reward RPC calls via browser client wrappers', async () => {
    connectClient();
    answer(
      {
        body: {
          task: {
            id: taskId,
            is_completed: true,
            completed_at: '2026-06-15T10:00:00Z',
            completed_by: userId,
            updated_at: '2026-06-15T10:00:00Z',
          },
          goal: null,
          rewards: {
            total_delta: 3,
            task_coins: 3,
            goal_coins: 0,
            all_clear_coins: 0,
            cap_reached: false,
            new_balance: 53,
          },
        },
      },
      { body: { awarded: true, delta: 3, cap_reached: false, new_balance: 53, reason: 'awarded' } },
      { body: { awarded: true, delta: 20, eligible: true, new_balance: 73, reason: 'awarded' } },
      { body: { awarded: true, delta: 10, new_balance: 83, reason: 'awarded' } },
    );

    const toggled = await toggleDailyTask(taskId, true, '2026-06-15');
    expect(toggled.rewards.new_balance).toBe(53);
    expect(sent(0)).toMatchObject({
      method: 'POST',
      url: `${upstream}/rest/v1/rpc/toggle_daily_task`,
      body: { p_task_id: taskId, p_completed: true, p_local_date: '2026-06-15' },
    });

    const taskAward = await awardTaskCompleted(taskId);
    expect(taskAward).toMatchObject({ awarded: true, delta: 3, new_balance: 53 });
    expect(sent(1).url).toBe(`${upstream}/rest/v1/rpc/award_task_completed`);

    const goalAward = await awardGoalCompleted(goalId);
    expect(goalAward).toMatchObject({ awarded: true, delta: 20, eligible: true, new_balance: 73 });
    expect(sent(2).url).toBe(`${upstream}/rest/v1/rpc/award_goal_completed`);

    const clearAward = await awardDailyTasksClear(spaceId, '2026-06-15');
    expect(clearAward).toMatchObject({ awarded: true, delta: 10, new_balance: 83 });
    expect(sent(3)).toMatchObject({
      url: `${upstream}/rest/v1/rpc/award_daily_tasks_clear`,
      body: { p_space_id: spaceId, p_local_date: '2026-06-15' },
    });
  });

  it.each([
    ['toggle_daily_task with non-UUID task id', { name: 'toggle_daily_task', args: { p_task_id: 'bad', p_completed: true } }],
    ['toggle_daily_task with non-boolean completed', { name: 'toggle_daily_task', args: { p_task_id: taskId, p_completed: 'yes' } }],
    ['toggle_daily_task with impossible calendar date', { name: 'toggle_daily_task', args: { p_task_id: taskId, p_completed: true, p_local_date: '2026-02-30' } }],
    ['toggle_daily_task with extra unknown arg', { name: 'toggle_daily_task', args: { p_task_id: taskId, p_completed: true, p_delta: 999 } }],
    ['award_task_completed with bad UUID', { name: 'award_task_completed', args: { p_task_id: '123' } }],
    ['award_goal_completed with extra arg', { name: 'award_goal_completed', args: { p_goal_id: goalId, p_force: true } }],
    ['award_daily_tasks_clear with bad space UUID', { name: 'award_daily_tasks_clear', args: { p_space_id: 'nope' } }],
    ['award_daily_tasks_clear with bad date format', { name: 'award_daily_tasks_clear', args: { p_space_id: spaceId, p_local_date: '15-06-2026' } }],
  ])('rejects %s before touching Supabase', async (_label, payload) => {
    const response = await post({ action: 'rpc', ...payload });
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });
});
