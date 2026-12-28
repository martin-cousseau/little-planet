// @vitest-environment happy-dom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CameraState } from '@/engine/isoMath';
import { button, byLabel, click, mount, press } from '@/features/shared/__tests__/dom';
import { mockProxy, type Call } from '@/features/shared/__tests__/server';
import type { CycleLog, DailyCheckin, GymSession, ProjectGoal } from '../../life/types';
import {
  buildCharacterInspectorViewModel,
  CharacterInspectorCard,
  createLoadingInspectorViewModel,
  isSubjectRow,
  loadCharacterInspectorData,
  NB3_HIT_HEIGHT,
  pickPlayerAtScreenPoint,
  summarizeGoals,
  summarizeGym,
  supabaseInspectorSource,
  TOP_GOALS,
  type BuildInspectorInput,
  type CharacterInspectorViewModel,
  type HittablePlayer,
  type InspectorDataSource,
  type InspectorRawData,
} from '..';

const VIEWER = 'viewer-user';
const PARTNER = 'partner-user';
const TODAY = '2026-03-20';
const STAMP = { created_at: '2026-03-01T08:00:00Z', updated_at: '2026-03-01T08:00:00Z' };
const FEMALE = { presentation: 'female' } as const;
const MALE = { presentation: 'male' } as const;

const checkin = (change: Partial<DailyCheckin>): DailyCheckin => ({
  id: 'c', space_id: 'space', user_id: VIEWER, checkin_date: '2026-03-19', mood: 'calm', energy: 3,
  sleep_hours: 7.5, note: null, shared_with_partner: true, ...STAMP, ...change,
});
const goal = (change: Partial<ProjectGoal>): ProjectGoal => ({
  id: 'g', space_id: 'space', user_id: VIEWER, title: 'Goal', category: 'study', status: 'active',
  progress_pct: 10, target_date: null, shared_with_partner: true, ...STAMP, ...change,
});
const gym = (change: Partial<GymSession>): GymSession => ({
  id: 's', space_id: 'space', user_id: VIEWER, session_date: '2026-03-19', title: 'Session',
  exercises: [], duration_min: null, notes: null, ...STAMP, ...change,
});
const cycleLog = (change: Partial<CycleLog>): CycleLog => ({
  id: 'l', user_id: VIEWER, space_id: 'space', start_date: '2026-03-18', end_date: '2026-03-22',
  flow_level: 'medium', symptoms: ['Cramps'], notes: 'owner-only cycle note', share_phase_summary: false,
  ...STAMP, ...change,
});

/** Everything the space could send back: both players, shared and private. */
const ROWS: Required<InspectorRawData> = {
  checkins: [
    checkin({ id: 'mine-private', user_id: VIEWER, checkin_date: '2026-03-19', mood: 'radiant', energy: 5,
      note: 'my private note', shared_with_partner: false }),
    checkin({ id: 'mine-old', user_id: VIEWER, checkin_date: '2026-03-12', mood: 'low' }),
    checkin({ id: 'theirs-private', user_id: PARTNER, checkin_date: '2026-03-20', mood: 'stressed',
      note: 'partner private note', shared_with_partner: false }),
    checkin({ id: 'theirs-shared', user_id: PARTNER, checkin_date: '2026-03-18', mood: 'good', energy: 4,
      sleep_hours: 8, note: 'partner shared note', shared_with_partner: true }),
  ],
  goals: [
    goal({ id: 'mine-active', title: 'Thesis draft', progress_pct: 40, shared_with_partner: false }),
    goal({ id: 'mine-ahead', title: 'Run a 10k', progress_pct: 80 }),
    goal({ id: 'mine-done', title: 'Old goal', status: 'done', progress_pct: 100 }),
    goal({ id: 'theirs-private', user_id: PARTNER, title: 'Secret plan', progress_pct: 90, shared_with_partner: false }),
    goal({ id: 'theirs-shared', user_id: PARTNER, title: 'Learn guitar', progress_pct: 30 }),
  ],
  gymSessions: [
    gym({ id: 'mine-recent', title: 'Push day', session_date: '2026-03-19', duration_min: 50,
      exercises: [{ id: 'e', name: 'Bench', sets: 3, reps: 8, weight_kg: 40 }] }),
    gym({ id: 'mine-older', title: 'Pull day', session_date: '2026-03-10' }),
    gym({ id: 'theirs', user_id: PARTNER, title: 'Long run', session_date: '2026-03-18', duration_min: 70 }),
  ],
  ownCycleLogs: [cycleLog({})],
  partnerCycle: { start_date: '2026-03-06', end_date: '2026-03-10' },
};

function build(change: Partial<BuildInspectorInput> = {}): CharacterInspectorViewModel {
  return buildCharacterInspectorViewModel({
    target: 'self', displayName: 'Player A', outfit: FEMALE, viewerUserId: VIEWER, partnerUserId: PARTNER,
    today: TODAY, data: ROWS, ...change,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('self view model', () => {
  it('shows the latest own check-in, even one that is not shared', () => {
    const model = build();
    expect(model.status).toBe('ready');
    expect(model.identity).toEqual({
      target: 'self', displayName: 'Player A', roleLabel: 'You', online: null, presentation: 'female',
    });
    expect(model.checkin).toEqual({
      date: '2026-03-19', mood: 'radiant', moodLabel: 'Radiant', energy: 5, sleepHours: 7.5, note: 'my private note',
    });
  });

  it('summarizes own goals and gym sessions, and none of the partner’s', () => {
    const { goals, gym: gymSummary } = build();
    expect(goals).toMatchObject({ total: 3, active: 2, completed: 1, averageActiveProgress: 60 });
    expect(goals.topActive.map((item) => item.title)).toEqual(['Run a 10k', 'Thesis draft']);
    expect(gymSummary).toEqual({
      recentCount: 1, recentWindowDays: 7, totalCount: 2,
      lastSession: { date: '2026-03-19', title: 'Push day', durationMin: 50, exerciseCount: 1, notes: null },
    });
  });

  it('works out the cycle day and phase from own logs for a non-male presentation', () => {
    expect(build().cycle).toEqual({ source: 'own-logs', cycleDay: 3, phase: 'Menstrual', averageCycleDays: 28 });
    // Explicit female presentation (engine or store outfit shape) or pleated-skirt inference.
    expect(build({ outfit: { presentation: 'female', hair: 'wavy-long' } }).cycle?.phase).toBe('Menstrual');
    expect(
      build({ outfit: { presentation: 'female', hairStyle: 'wavy-long', bottom: 'charcoal-trousers' } }).cycle?.phase,
    ).toBe('Menstrual');
    expect(build({ outfit: { bottom: 'pleated-skirt' } }).cycle?.phase).toBe('Menstrual');
    expect(build({ outfit: { pants: 'pleated-skirt' } }).cycle?.phase).toBe('Menstrual');
  });

  it('has no cycle section for a male presentation, logs or not', () => {
    expect(build({ outfit: MALE }).cycle).toBeNull();
    expect(build({ outfit: { presentation: 'male', hairStyle: 'wavy-long' } }).cycle).toBeNull();
    // Wavy-long hair alone does not switch an unset presentation to female.
    expect(build({ outfit: { hair: 'wavy-long' } }).cycle).toBeNull();
    expect(build({ outfit: { hairStyle: 'wavy-long', bottom: 'charcoal-trousers' } }).cycle).toBeNull();
    expect(build({ outfit: {} }).cycle).toBeNull();
  });

  it('has no cycle section before a period is logged, even with a partner summary in hand', () => {
    expect(build({ data: { ...ROWS, ownCycleLogs: [] } }).cycle).toBeNull();
  });

  it('excludes known partner rows from self even when viewerUserId is null', () => {
    expect(isSubjectRow({ user_id: PARTNER }, { target: 'self', viewerUserId: null, partnerUserId: PARTNER })).toBe(false);
    expect(isSubjectRow({ user_id: 'local' }, { target: 'self', viewerUserId: null, partnerUserId: PARTNER })).toBe(true);
  });

  it('caps top active goals at TOP_GOALS and respects the 7-day gym window', () => {
    const manyGoals = [10, 95, 55, 70, 40].map((progress_pct, i) =>
      goal({ id: `g-${i}`, title: `Goal ${i}`, progress_pct }),
    );
    const goalSummary = summarizeGoals(manyGoals);
    expect(goalSummary.active).toBe(5);
    expect(goalSummary.topActive).toHaveLength(TOP_GOALS);
    expect(goalSummary.topActive.map((item) => item.progressPct)).toEqual([95, 70, 55]);

    const gymSummary = summarizeGym([
      gym({ id: 'future', session_date: '2026-03-25', title: 'Planned' }),
      gym({ id: 'today', session_date: '2026-03-20', title: 'Today' }),
      gym({ id: 'edge-in', session_date: '2026-03-14', title: 'Edge in' }),
      gym({ id: 'edge-out', session_date: '2026-03-13', title: 'Edge out' }),
    ], TODAY);
    expect(gymSummary.recentCount).toBe(2);
    expect(gymSummary.totalCount).toBe(3);
    expect(gymSummary.lastSession?.title).toBe('Today');
  });
});

describe('partner view model', () => {
  const partner = (change: Partial<BuildInspectorInput> = {}) =>
    build({ target: 'partner', displayName: 'Player B', online: true, outfit: FEMALE, ...change });

  it('shows only the latest shared check-in of the partner', () => {
    const model = partner();
    expect(model.identity.roleLabel).toBe('Partner');
    expect(model.identity.online).toBe(true);
    expect(model.checkin).toMatchObject({ date: '2026-03-18', moodLabel: 'Good', note: 'partner shared note' });
  });

  it('never exposes a private check-in, even as the only one', () => {
    const onlyPrivate = { ...ROWS, checkins: ROWS.checkins.filter((row) => row.id === 'theirs-private') };
    expect(partner({ data: onlyPrivate }).checkin).toBeNull();
    // Without the partner's id, the viewer's own rows are still never the partner's.
    const model = partner({ partnerUserId: null });
    expect(model.checkin?.note).toBe('partner shared note');
    expect(JSON.stringify(model)).not.toMatch(/private note|Secret plan/);
  });

  it('counts shared goals only', () => {
    const { goals } = partner();
    expect(goals).toMatchObject({ total: 1, active: 1, completed: 0, averageActiveProgress: 30 });
    expect(goals.topActive.map((item) => item.title)).toEqual(['Learn guitar']);
  });

  it('summarizes the partner’s gym sessions', () => {
    expect(partner().gym).toMatchObject({ recentCount: 1, totalCount: 1, lastSession: { title: 'Long run' } });
  });

  it('shows the opt-in cycle summary, and nothing when it is not shared', () => {
    expect(partner().cycle).toEqual({ source: 'partner-summary', cycleDay: 15, phase: 'Ovulation', averageCycleDays: 28 });
    expect(partner({ data: { ...ROWS, partnerCycle: null } }).cycle).toBeNull();
    expect(partner({ data: { ...ROWS, partnerCycle: undefined } }).cycle).toBeNull();
  });

  it('never reads raw cycle logs for the partner', () => {
    const partnerLogs = [cycleLog({ user_id: PARTNER, notes: 'raw partner log' })];
    const model = partner({ data: { ...ROWS, ownCycleLogs: partnerLogs, partnerCycle: null } });
    expect(model.cycle).toBeNull();
    expect(JSON.stringify(model)).not.toContain('raw partner log');
  });

  it('never carries journal entries, whatever the caller passes in', () => {
    const withJournal = { ...ROWS, journal_entries: [{ id: 'j', user_id: PARTNER, body: 'dear diary' }] };
    for (const target of ['self', 'partner'] as const) {
      expect(JSON.stringify(build({ target, data: withJournal }))).not.toContain('dear diary');
    }
  });
});

describe('loadCharacterInspectorData', () => {
  const scope = { spaceId: 'space', userId: VIEWER, worldId: 'world' };

  /** The real Supabase helpers against a stand-in proxy, so table and RPC names are checked. */
  function answerFromRows(call: Call) {
    if (call.name === 'get_partner_cycle_phase_summary') return [ROWS.partnerCycle];
    switch (call.table) {
      case 'daily_checkins': return ROWS.checkins;
      case 'project_goals': return ROWS.goals;
      case 'gym_sessions': return ROWS.gymSessions;
      case 'cycle_logs': return ROWS.ownCycleLogs;
      default: return [];
    }
  }
  const tablesOf = (calls: Call[]) => calls.map((call) => call.table ?? call.name);

  it('asks the partner’s cycle of the opt-in RPC only, and never touches journals', async () => {
    const calls = mockProxy(answerFromRows);
    const model = await loadCharacterInspectorData({
      target: 'partner', displayName: 'Player B', outfit: FEMALE, partnerUserId: PARTNER, scope, today: TODAY,
    });
    expect(tablesOf(calls).sort()).toEqual(
      ['daily_checkins', 'get_partner_cycle_phase_summary', 'gym_sessions', 'project_goals'],
    );
    expect(calls.find((call) => call.name)).toMatchObject({ args: { p_space_id: 'space' } });
    expect(model.cycle).toMatchObject({ source: 'partner-summary', cycleDay: 15 });
    expect(model.checkin?.note).toBe('partner shared note');
  });

  it('reads own cycle logs for a non-male self, and neither logs nor RPC for a male self', async () => {
    let calls = mockProxy(answerFromRows);
    const female = await loadCharacterInspectorData({
      target: 'self', displayName: 'Player A', outfit: FEMALE, scope, today: TODAY,
    });
    expect(tablesOf(calls)).toContain('cycle_logs');
    expect(tablesOf(calls)).not.toContain('get_partner_cycle_phase_summary');
    expect(female.cycle).toMatchObject({ source: 'own-logs', cycleDay: 3 });

    calls = mockProxy(answerFromRows);
    const male = await loadCharacterInspectorData({
      target: 'self', displayName: 'Player A', outfit: MALE, scope, today: TODAY,
    });
    expect(tablesOf(calls).sort()).toEqual(['daily_checkins', 'gym_sessions', 'project_goals']);
    expect(male.cycle).toBeNull();
  });

  it('offers no way to read journals at all', () => {
    expect(Object.keys(supabaseInspectorSource).sort()).toEqual(
      ['checkins', 'goals', 'gymSessions', 'ownCycleLogs', 'partnerCycleSummary'],
    );
  });

  it('works with an injected source, and turns a failure into an error state', async () => {
    const source: InspectorDataSource = {
      checkins: vi.fn(async () => ROWS.checkins),
      goals: vi.fn(async () => ROWS.goals),
      gymSessions: vi.fn(async () => ROWS.gymSessions),
      ownCycleLogs: vi.fn(async () => ROWS.ownCycleLogs),
      partnerCycleSummary: vi.fn(async () => ROWS.partnerCycle),
    };
    const model = await loadCharacterInspectorData({
      target: 'partner', displayName: 'Player B', outfit: MALE, scope, source, today: TODAY,
    });
    expect(source.ownCycleLogs).not.toHaveBeenCalled();
    expect(source.partnerCycleSummary).toHaveBeenCalledWith(scope);
    expect(model.goals.topActive.map((item) => item.title)).toEqual(['Learn guitar']);

    const failing = { ...source, goals: vi.fn(async () => Promise.reject(new Error('offline'))) };
    const failed = await loadCharacterInspectorData({
      target: 'self', displayName: 'Player A', outfit: MALE, scope, source: failing, today: TODAY,
    });
    expect(failed.status).toBe('error');
    expect(failed.errorMessage).toBeTruthy();
    expect(failed.checkin).toBeNull();
  });
});

describe('pickPlayerAtScreenPoint', () => {
  const camera: CameraState = { originX: 400, originY: 300, zoom: 1 };
  const self: HittablePlayer = { isLocal: true, position: { x: 2, y: 2, z: 0 } };
  const partner: HittablePlayer = { isLocal: false, position: { x: 3, y: 3, z: 0 } };
  // Self's soles land at (400, 364): (2 + 2) × 16 below the origin.

  it('hits the head, the torso and the feet of the ~156 px figure', () => {
    expect(NB3_HIT_HEIGHT).toBeCloseTo(156, 0);
    for (const y of [364 - 150, 300, 362]) {
      expect(pickPlayerAtScreenPoint({ x: 400, y }, [self], camera)).toBe('self');
    }
    expect(pickPlayerAtScreenPoint({ x: 425, y: 300 }, [self], camera)).toBe('self');
  });

  it('misses above the hair, beside the arms and below the shoes', () => {
    for (const point of [{ x: 400, y: 364 - 162 }, { x: 440, y: 300 }, { x: 360, y: 300 }, { x: 400, y: 380 }]) {
      expect(pickPlayerAtScreenPoint(point, [self], camera)).toBeNull();
    }
    expect(pickPlayerAtScreenPoint({ x: 400, y: 300 }, [], camera)).toBeNull();
  });

  it('follows the camera zoom and pan', () => {
    const zoomed: CameraState = { originX: 100, originY: 50, zoom: 2 };
    // Soles at (100, 50 + 64 × 2) = (100, 178). The figure is 312 px tall now.
    expect(pickPlayerAtScreenPoint({ x: 100, y: 178 - 300 }, [self], zoomed)).toBe('self');
    expect(pickPlayerAtScreenPoint({ x: 160, y: 100 }, [self], zoomed)).toBe('self');
    expect(pickPlayerAtScreenPoint({ x: 100, y: 178 - 320 }, [self], zoomed)).toBeNull();
    expect(pickPlayerAtScreenPoint({ x: 175, y: 100 }, [self], zoomed)).toBeNull();
    // The unzoomed box would have missed this.
    expect(pickPlayerAtScreenPoint({ x: 400, y: 214 }, [self], zoomed)).toBeNull();
  });

  it('lifts the box with the elevation', () => {
    const raised: HittablePlayer = { isLocal: true, position: { x: 2, y: 2, z: 1 } };
    // One step lifts the soles 32 px, to 332.
    expect(pickPlayerAtScreenPoint({ x: 400, y: 345 }, [self], camera)).toBe('self');
    expect(pickPlayerAtScreenPoint({ x: 400, y: 345 }, [raised], camera)).toBeNull();
    expect(pickPlayerAtScreenPoint({ x: 400, y: 332 - 150 }, [raised], camera)).toBe('self');
  });

  it('gives an overlap to whoever is drawn in front', () => {
    const point = { x: 400, y: 330 };
    expect(pickPlayerAtScreenPoint(point, [self, partner], camera)).toBe('partner');
    expect(pickPlayerAtScreenPoint(point, [partner, self], camera)).toBe('partner');
    const selfInFront: HittablePlayer = { ...self, position: { x: 3, y: 3, z: 0 } };
    const partnerBehind: HittablePlayer = { ...partner, position: { x: 2, y: 2, z: 0 } };
    expect(pickPlayerAtScreenPoint(point, [partnerBehind, selfInFront], camera)).toBe('self');
    // Above the partner's head, only self is there.
    expect(pickPlayerAtScreenPoint({ x: 400, y: 220 }, [self, partner], camera)).toBe('self');
  });

  it('widens the boxes by the touch padding', () => {
    expect(pickPlayerAtScreenPoint({ x: 440, y: 300 }, [self], camera)).toBeNull();
    expect(pickPlayerAtScreenPoint({ x: 440, y: 300 }, [self], camera, { paddingPx: 8 })).toBe('self');
  });

  it('defaults missing elevation to 0, tie-breaks equal depth by elevation, and guards invalid cameras', () => {
    const flatSelf: HittablePlayer = { isLocal: true, position: { x: 2, y: 2 } };
    expect(pickPlayerAtScreenPoint({ x: 400, y: 300 }, [flatSelf], camera)).toBe('self');

    const upperPartner: HittablePlayer = { isLocal: false, position: { x: 2, y: 2, z: 1 } };
    expect(pickPlayerAtScreenPoint({ x: 400, y: 300 }, [self, upperPartner], camera)).toBe('partner');
    expect(pickPlayerAtScreenPoint({ x: 400, y: 300 }, [upperPartner, self], camera)).toBe('partner');

    expect(pickPlayerAtScreenPoint({ x: 400, y: 300 }, [self], { ...camera, zoom: 0 }, { paddingPx: 20 })).toBeNull();
    expect(pickPlayerAtScreenPoint({ x: 400, y: 300 }, [self], { ...camera, zoom: -1 }, { paddingPx: 20 })).toBeNull();
    expect(pickPlayerAtScreenPoint({ x: Number.NaN, y: 300 }, [self], camera)).toBeNull();
  });
});

describe('CharacterInspectorCard', () => {
  let view: Awaited<ReturnType<typeof mount>> | null = null;

  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const section = (label: string) => byLabel(label);

  async function render(viewModel: CharacterInspectorViewModel, handlers: {
    onClose?: () => void; onEditAvatar?: () => void; onOpenLifeHub?: () => void;
  } = {}) {
    await view?.unmount();
    view = null;
    const onClose = handlers.onClose ?? vi.fn();
    view = await mount(createElement(CharacterInspectorCard, { viewModel, ...handlers, onClose }));
    return onClose;
  }

  it('renders the own card with every section and an accessible dialog', async () => {
    await render(build());
    const node = dialog();
    expect(node?.getAttribute('aria-modal')).toBe('true');
    expect(node?.getAttribute('aria-label')).toBe('Player A profile');
    expect(node?.classList.contains('lp-glass-panel')).toBe(true);
    expect(document.querySelector('[data-testid="inspector-role"]')?.textContent).toBe('You');
    const avatar = document.querySelector<HTMLElement>('[data-testid="inspector-avatar"]');
    expect(avatar?.getAttribute('data-presentation')).toBe('female');
    expect(avatar?.textContent?.trim()).toBe('');
    const sprite = avatar?.querySelector<HTMLElement>('[data-nb3-character="female"]');
    expect(sprite?.style.backgroundImage).toContain('/assets/characters/female_nb3_4x3.png');
    expect(sprite?.className).not.toContain('pixelated');
    expect(section('Check-in')?.textContent).toContain('Radiant');
    expect(section('Check-in')?.textContent).toContain('my private note');
    expect(section('Goals and gym')?.textContent).toContain('2 active goals');
    expect(section('Goals and gym')?.textContent).toContain('Push day');
    expect(section('Goals and gym')?.textContent).toContain('1 exercise');
    expect(section('Cycle phase')?.textContent).toContain('Day 3 · Menstrual phase');
    expect(document.querySelectorAll('[role="progressbar"]')).toHaveLength(2);
    expect(document.querySelector('img')).toBeNull();
  });

  it('renders the partner card from shared data only, with presence', async () => {
    await render(build({ target: 'partner', displayName: 'Player B', online: false }));
    expect(document.querySelector('[data-testid="inspector-role"]')?.textContent).toBe('Partner');
    expect(dialog()?.textContent).toContain('Offline');
    expect(section('Check-in')?.textContent).toContain('partner shared note');
    expect(dialog()?.textContent).not.toMatch(/private note|Secret plan/);
    expect(section('Cycle phase')?.textContent).toContain('Ovulation');
  });

  it('hides the cycle badge when there is no cycle, and shows the empty states', async () => {
    await render(build({ target: 'partner', data: { checkins: [], goals: [], gymSessions: [], partnerCycle: null } }));
    expect(section('Cycle phase')).toBeNull();
    expect(dialog()?.textContent).toContain('No shared check-in yet.');
    expect(dialog()?.textContent).toContain('No shared goals yet.');
    expect(dialog()?.textContent).toContain('No gym sessions yet.');
  });

  it('hides the cycle badge on a male own card and renders the male NB3 avatar thumbnail', async () => {
    await render(build({ outfit: MALE }));
    expect(section('Cycle phase')).toBeNull();
    const avatar = document.querySelector<HTMLElement>('[data-testid="inspector-avatar"]');
    expect(avatar?.getAttribute('data-presentation')).toBe('male');
    const sprite = avatar?.querySelector<HTMLElement>('[data-nb3-character="male"]');
    expect(sprite?.style.backgroundImage).toContain('/assets/characters/male_nb3_4x3.png');
  });

  it('shows the loading and error states, and notes extra active goals', async () => {
    await render(createLoadingInspectorViewModel({
      target: 'self', displayName: 'Player A', outfit: MALE, viewerUserId: VIEWER,
    }));
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Loading…');
    expect(section('Check-in')).toBeNull();

    await render({
      ...build(),
      status: 'error',
      errorMessage: 'Network unavailable.',
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Network unavailable.');

    const fiveActive = [10, 20, 30, 40, 50].map((progress_pct, i) =>
      goal({ id: `extra-${i}`, title: `Active ${i}`, progress_pct }),
    );
    await render(build({ data: { ...ROWS, goals: fiveActive }, online: true }));
    expect(dialog()?.textContent).toContain('Online');
    expect(section('Goals and gym')?.textContent).toContain('+2 more active');
  });

  it('closes on Escape and on the backdrop, but not on a click inside or other keys', async () => {
    const onClose = await render(build());
    await click(dialog());
    await click(section('Check-in'));
    await press('Enter');
    expect(onClose).not.toHaveBeenCalled();
    await press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    await click(byLabel('Close profile backdrop'));
    expect(onClose).toHaveBeenCalledTimes(2);
    await click(byLabel('Close profile'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('renders cleanly during SSR without document', () => {
    vi.stubGlobal('document', undefined);
    const html = renderToStaticMarkup(
      createElement(CharacterInspectorCard, { viewModel: build(), onClose: () => {} }),
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('lp-glass-panel');
    expect(html).toContain('Player A');
  });

  it('runs the quick actions', async () => {
    const onEditAvatar = vi.fn();
    const onOpenLifeHub = vi.fn();
    await render(build(), { onEditAvatar, onOpenLifeHub });
    await click(button('Edit Avatar'));
    await click(button('Open Life Hub'));
    expect(onEditAvatar).toHaveBeenCalledTimes(1);
    expect(onOpenLifeHub).toHaveBeenCalledTimes(1);
  });

  it('offers Edit Avatar on the own card only, and no footer without actions', async () => {
    await render(build({ target: 'partner' }), { onEditAvatar: vi.fn(), onOpenLifeHub: vi.fn() });
    expect(button('Edit Avatar')).toBeNull();
    expect(button('Open Life Hub')).not.toBeNull();

    await render(build());
    expect(button('Edit Avatar')).toBeNull();
    expect(button('Open Life Hub')).toBeNull();
  });
});
