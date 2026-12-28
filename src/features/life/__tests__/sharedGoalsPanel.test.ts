// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { mockProxy, SCOPE, type Call } from '../../shared/__tests__/server';
import { mount } from '../../shared/__tests__/dom';
import { GoalsPanel, splitGoals } from '../GoalsPanel';
import { useLifeStore } from '../lifeStore';
import type { GoalInput, ProjectGoal } from '../types';

const store = useTasksStore.getState;

const input = (change: Partial<GoalInput> = {}): GoalInput => ({
  title: 'Run a half marathon', category: 'health', status: 'active', progress_pct: 10,
  target_date: null, shared_with_partner: true, ...change,
});

const row = (change: Partial<ProjectGoal>): ProjectGoal => ({
  ...input(), id: 'g1', user_id: 'me', space_id: 'space',
  emoji: '🎯', color_token: 'amber', completed_at: null, completed_by: null,
  created_at: '2026-03-10T08:00:00Z', updated_at: '2026-03-10T08:00:00Z', ...change,
});

beforeEach(() => {
  store().reset();
  useLifeStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function panelText(): Promise<string> {
  const view = await mount(createElement(GoalsPanel));
  try {
    return view.container.textContent ?? '';
  } finally {
    await view.unmount();
  }
}

const partner = () => useWorldStore.getState().partnerNickname;
const emptyCopy = () => `Nothing shared with ${partner()} yet`;

describe('shared goals list', () => {
  it('splits private own goals from every shared goal, whoever wrote it', () => {
    const goals = [
      row({ id: 'a', shared_with_partner: false }),
      row({ id: 'b', shared_with_partner: true }),
      row({ id: 'c', user_id: 'partner', shared_with_partner: true }),
      row({ id: 'd', user_id: 'partner', shared_with_partner: false }),
    ];
    const split = splitGoals(goals, 'me');
    expect(split.privateMine.map((goal) => goal.id)).toEqual(['a']);
    expect(split.shared.map((goal) => goal.id).sort()).toEqual(['b', 'c']);
    expect(split.hasOwn).toBe(true);
  });

  it('shows a goal the creator shared in the shared list, without the empty-state tag', async () => {
    mockProxy();
    await store().hydrate(SCOPE);
    expect(await store().createGoal(input({ shared_with_partner: true }))).not.toBeNull();

    const text = await panelText();
    expect(text).toContain(`Shared with ${partner()}`);
    expect(text).toContain('Run a half marathon');
    expect(text).not.toContain(emptyCopy());
    expect(text).not.toContain('Nothing shared by');
    expect(text).not.toContain('What are you working towards?');
  });

  it('keeps the shared goal in the shared list after a reload', async () => {
    const saved: ProjectGoal[] = [];
    mockProxy((call: Call) => {
      if (call.table !== 'project_goals') return undefined;
      if (call.method === 'insert') {
        saved.push({ ...row({}), ...(call.values as Partial<ProjectGoal>) });
        return [saved[saved.length - 1]];
      }
      if (call.method === 'select') return saved;
      return undefined;
    });
    await store().hydrate(SCOPE);
    await store().createGoal(input({ title: 'Saved shared goal' }));
    expect(saved[0]).toMatchObject({ shared_with_partner: true });

    store().reset();
    await store().hydrate(SCOPE);
    expect(Object.values(store().goalsById).map((goal) => goal.title)).toEqual(['Saved shared goal']);
    const text = await panelText();
    expect(text).toContain('Saved shared goal');
    expect(text).toContain(`Shared with ${partner()}`);
    expect(text).not.toContain(emptyCopy());
  });

  it("shows the partner a goal the other member shared, without the empty-state tag", async () => {
    const theirs = row({ id: 'p1', user_id: 'partner', title: 'Partner shared goal' });
    mockProxy((call: Call) => (call.method === 'select' && call.table === 'project_goals' ? [theirs] : undefined));
    await store().hydrate(SCOPE);

    const text = await panelText();
    expect(text).toContain('Partner shared goal');
    expect(text).toContain(`Shared with ${partner()}`);
    expect(text).not.toContain(emptyCopy());
  });

  it('still says nothing is shared when every goal is private', async () => {
    mockProxy();
    await store().hydrate(SCOPE);
    await store().createGoal(input({ title: 'Private goal', shared_with_partner: false }));

    const text = await panelText();
    expect(text).toContain('Private goal');
    expect(text).toContain('only you');
    expect(text).toContain(emptyCopy());
    expect(text).not.toContain(`Shared with ${partner()}`);
  });

  it('moves a goal into the shared list when it is shared later, and back when unshared', async () => {
    mockProxy();
    await store().hydrate(SCOPE);
    const created = await store().createGoal(input({ title: 'Later shared', shared_with_partner: false }));
    expect(created).not.toBeNull();
    const { id } = created!;

    await store().updateGoal(id, { shared_with_partner: true });
    let text = await panelText();
    expect(text).toContain(`Shared with ${partner()}`);
    expect(text).not.toContain(emptyCopy());

    await store().updateGoal(id, { shared_with_partner: false });
    text = await panelText();
    expect(text).not.toContain(`Shared with ${partner()}`);
    expect(text).toContain(emptyCopy());
  });
});
