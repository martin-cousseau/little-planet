import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUNLIT_STATIONS } from '@/engine/sunlitHubData';
import { mockProxy, SCOPE, type Call } from '../../shared/__tests__/server';
import { createSyncQueue, revertRow } from '../../shared/sync';
import { nearestStation, STATION_ACTIONS } from '../../stations';
import {
  addDays, averageCycleLength, averagePeriodLength, cycleLengths, daysBetween, ovulationDay, phaseOn,
  summarizeCycle,
} from '../cycleMath';
import { filterJournal } from '../journalFilter';
import { isCycleShared, useLifeStore } from '../lifeStore';
import type { CheckinInput, CycleInput, GoalInput, GymInput, JournalInput, TripInput } from '../types';

const store = useLifeStore.getState;

const checkin = (change: Partial<CheckinInput> = {}): CheckinInput => ({
  checkin_date: '2026-03-10', mood: 'calm', energy: 3, sleep_hours: 7.5, note: null, shared_with_partner: true, ...change,
});
const gym = (change: Partial<GymInput> = {}): GymInput => ({
  session_date: '2026-03-10', title: 'Leg day', duration_min: 45, notes: null,
  exercises: [{ id: 'e1', name: 'Squat', sets: 3, reps: 8, weight_kg: 60 }], ...change,
});
const goal = (change: Partial<GoalInput> = {}): GoalInput => ({
  title: 'Thesis', category: 'study', status: 'active', progress_pct: 20, target_date: null, shared_with_partner: true, ...change,
});
const trip = (change: Partial<TripInput> = {}): TripInput => ({
  title: 'Spring', destination: 'Lisbon', start_date: '2026-04-01', end_date: '2026-04-05', status: 'idea',
  notes: null, checklist: [], ...change,
});
const entry = (change: Partial<JournalInput> = {}): JournalInput => ({
  entry_date: '2026-03-10', title: 'A day', body: 'It was good.', tags: [], is_shared: false, ...change,
});
const period = (start_date: string, change: Partial<CycleInput> = {}): CycleInput => ({
  start_date, end_date: null, flow_level: 'medium', symptoms: [], notes: null, ...change,
});
const log = (start_date: string, end_date: string | null = null) => ({ start_date, end_date });

beforeEach(() => store().reset());
afterEach(() => vi.unstubAllGlobals());

describe('daily check-in', () => {
  it('creates, replaces the same day, updates and deletes', async () => {
    expect(await store().saveCheckin(checkin({ note: '  hello ' }))).toBe(true);
    expect(await store().saveCheckin(checkin({ mood: 'good' }))).toBe(true);
    expect(await store().saveCheckin(checkin({ checkin_date: '2026-03-11' }))).toBe(true);
    expect(store().checkins.map((row) => [row.checkin_date, row.mood])).toEqual([
      ['2026-03-11', 'calm'], ['2026-03-10', 'good'],
    ]);
    const { id } = store().checkins[0]!;
    await store().updateCheckin(id, { shared_with_partner: false, energy: 9, sleep_hours: 30 });
    expect(store().checkins[0]).toMatchObject({ shared_with_partner: false, energy: 5, sleep_hours: 24 });
    await store().deleteCheckin(id);
    expect(store().checkins).toHaveLength(1);
  });

  it('keeps blank notes out', async () => {
    await store().saveCheckin(checkin({ note: '   ' }));
    expect(store().checkins[0]!.note).toBeNull();
  });
});

describe('gym sessions', () => {
  it('creates, updates and deletes', async () => {
    const blank = { id: 'e2', name: ' ', sets: 1, reps: 1, weight_kg: null };
    await store().createGymSession(gym({ exercises: [...gym().exercises, blank] }));
    const { id, exercises } = store().gymSessions[0]!;
    expect(exercises.map((item) => item.name)).toEqual(['Squat']);
    await store().updateGymSession(id, { title: 'Push day', duration_min: 9000 });
    expect(store().gymSessions[0]).toMatchObject({ title: 'Push day', duration_min: 600 });
    await store().deleteGymSession(id);
    expect(store().gymSessions).toEqual([]);
  });

  it('needs a title', async () => {
    expect(await store().createGymSession(gym({ title: ' ' }))).toBe(false);
    expect(store()).toMatchObject({ gymSessions: [], notice: 'Give the session a title.' });
  });
});

describe('project goals', () => {
  it('creates, updates and deletes', async () => {
    await store().createGoal(goal({ category: ' ' }));
    const { id, category } = store().goals[0]!;
    expect(category).toBe('general');
    await store().updateGoal(id, { progress_pct: 140, status: 'done' });
    expect(store().goals[0]).toMatchObject({ progress_pct: 100, status: 'done' });
    expect(await store().updateGoal(id, { title: '' })).toBe(false);
    await store().deleteGoal(id);
    expect(store().goals).toEqual([]);
  });
});

describe('trips', () => {
  it('creates, updates and deletes', async () => {
    await store().createTrip(trip());
    const { id } = store().trips[0]!;
    await store().updateTrip(id, { status: 'booked', end_date: '2026-04-09' });
    expect(store().trips[0]).toMatchObject({ status: 'booked', end_date: '2026-04-09' });
    await store().deleteTrip(id);
    expect(store().trips).toEqual([]);
  });

  it('refuses to end before it starts, also when only one date changes', async () => {
    expect(await store().createTrip(trip({ end_date: '2026-03-01' }))).toBe(false);
    await store().createTrip(trip());
    expect(await store().updateTrip(store().trips[0]!.id, { start_date: '2026-05-01' })).toBe(false);
    expect(store().trips[0]!.start_date).toBe('2026-04-01');
  });

  it('adds, ticks and removes things on the checklist', async () => {
    await store().createTrip(trip());
    const { id } = store().trips[0]!;
    const list = () => store().trips[0]!.checklist;
    await store().addChecklistItem(id, ' Passports ');
    await store().addChecklistItem(id, 'Sunscreen');
    expect(await store().addChecklistItem(id, '  ')).toBe(false);
    expect(list().map((item) => [item.text, item.done])).toEqual([['Passports', false], ['Sunscreen', false]]);
    await store().toggleChecklistItem(id, list()[0]!.id);
    expect(list()[0]!.done).toBe(true);
    await store().removeChecklistItem(id, list()[0]!.id);
    expect(list().map((item) => item.text)).toEqual(['Sunscreen']);
  });
});

describe('private journal', () => {
  it('creates, updates and deletes', async () => {
    await store().createJournalEntry(entry({ tags: ['#Family', 'family', ' ', 'Work'] }));
    const { id, tags } = store().journal[0]!;
    expect(tags).toEqual(['family', 'work']);
    await store().updateJournalEntry(id, { body: 'Even better.' });
    expect(store().journal[0]).toMatchObject({ body: 'Even better.', title: 'A day' });
    expect(await store().updateJournalEntry(id, { body: '  ' })).toBe(false);
    await store().deleteJournalEntry(id);
    expect(store().journal).toEqual([]);
  });

  it('is found by its words and by tag', async () => {
    await store().createJournalEntry(entry({ title: 'Beach', body: 'Long walk', tags: ['summer'] }));
    await store().createJournalEntry(entry({ title: '', body: 'Rain all day', tags: ['home'] }));
    const titles = (search: string, tag?: string) =>
      filterJournal(store().journal, search, tag).map((row) => row.body);
    expect(titles('WALK beach')).toEqual(['Long walk']);
    expect(titles('', 'home')).toEqual(['Rain all day']);
    expect(titles('walk', 'home')).toEqual([]);
    expect(titles('')).toHaveLength(2);
  });

  it('stamps active space and sharing flag on create, and avoids eager journal reads on hydrate', async () => {
    const calls = mockProxy();
    await store().hydrate(SCOPE);
    expect(calls.filter((call) => call.table === 'journal_entries')).toEqual([]);

    expect(await store().createJournalEntry(entry())).toBe(true);
    expect(await store().createJournalEntry(entry({ body: 'Shared note', is_shared: true }))).toBe(true);

    const journalInserts = calls.filter((call) => call.table === 'journal_entries');
    expect(journalInserts).toHaveLength(2);
    expect(journalInserts[0]!.values).toMatchObject({
      user_id: 'me',
      space_id: 'space',
      body: 'It was good.',
      is_shared: false,
    });
    expect(journalInserts[1]!.values).toMatchObject({
      user_id: 'me',
      space_id: 'space',
      body: 'Shared note',
      is_shared: true,
    });
  });

  it('rolls back a failed shared journal insert instead of silently saving privately', async () => {
    mockProxy((call) => {
      if (call.table === 'journal_entries' && call.method === 'insert') throw 500;
    });
    await store().hydrate(SCOPE);
    expect(await store().createJournalEntry(entry({ body: 'Share attempt', is_shared: true }))).toBe(false);
    expect(store().journal).toEqual([]);
    expect(store().notice).toContain('wasn’t saved');
  });

  it('is gone, with its drafts, as soon as another player signs in', async () => {
    mockProxy();
    await store().hydrate(SCOPE);
    await store().createJournalEntry(entry());
    store().setDraft('journal', { body: 'half a thought' });
    const next = store().hydrate({ ...SCOPE, userId: 'partner' });
    expect(store()).toMatchObject({ journal: [], drafts: {}, ownerId: 'partner' });
    await next;
  });
});

describe('cycle logs', () => {
  it('creates, updates and deletes', async () => {
    await store().createCycleLog(period('2026-03-01', { symptoms: ['Cramps'] }));
    const { id } = store().cycleLogs[0]!;
    await store().updateCycleLog(id, { end_date: '2026-03-05', flow_level: 'light' });
    expect(store().cycleLogs[0]).toMatchObject({ end_date: '2026-03-05', flow_level: 'light', symptoms: ['Cramps'] });
    expect(await store().updateCycleLog(id, { end_date: '2026-02-01' })).toBe(false);
    expect(await store().createCycleLog(period('2026-03-01'))).toBe(false);
    await store().deleteCycleLog(id);
    expect(store().cycleLogs).toEqual([]);
  });

  it('shares nothing until told to, for all logs at once', async () => {
    expect(await store().setCycleSharing(true)).toBe(false);
    await store().createCycleLog(period('2026-02-01'));
    expect(isCycleShared(store().cycleLogs)).toBe(false);
    await store().setCycleSharing(true);
    await store().createCycleLog(period('2026-03-01'));
    expect(isCycleShared(store().cycleLogs)).toBe(true);
    await store().setCycleSharing(false);
    expect(store().cycleLogs.map((row) => row.share_phase_summary)).toEqual([false, false]);
  });
});

describe('saving', () => {
  const failing = (method: Call['method'], status = 500) => mockProxy((call) => {
    if (call.method === method) throw status;
  });

  it('takes back a create, an update and a delete that failed', async () => {
    failing('insert');
    await store().hydrate(SCOPE);
    expect(await store().createGoal(goal())).toBe(false);
    expect(store().goals).toEqual([]);
    expect(store().notice).toContain('wasn’t saved');

    mockProxy();
    await store().createGoal(goal());
    const { id } = store().goals[0]!;
    failing('update');
    expect(await store().updateGoal(id, { progress_pct: 80 })).toBe(false);
    expect(store().goals[0]!.progress_pct).toBe(20);
    failing('delete');
    expect(await store().deleteGoal(id)).toBe(false);
    expect(store().goals).toHaveLength(1);
  });

  it('switching sharing off fails loudly, and shows that it is still on', async () => {
    mockProxy();
    await store().hydrate(SCOPE);
    await store().createCycleLog(period('2026-03-01'));
    await store().setCycleSharing(true);
    failing('update');
    expect(await store().setCycleSharing(false)).toBe(false);
    expect(isCycleShared(store().cycleLogs)).toBe(true);
    expect(store().notice).toBeTruthy();
  });

  it('does not touch what the partner wrote', async () => {
    const theirs = { ...goal(), id: 'g', user_id: 'partner', space_id: 'space', created_at: '', updated_at: '' };
    const calls = mockProxy((call) => (call.method === 'select' && call.table === 'project_goals' ? [theirs] : undefined));
    await store().hydrate(SCOPE);
    expect(await store().updateGoal('g', { progress_pct: 100 })).toBe(false);
    expect(await store().deleteGoal('g')).toBe(false);
    expect(store().goals).toEqual([theirs]);
    expect(calls.filter((call) => call.method === 'update' || call.method === 'delete')).toEqual([]);
  });

  it('sends nothing in the local preview, or where Supabase is not set up', async () => {
    const calls = mockProxy();
    await store().hydrate({ spaceId: null, userId: null });
    expect(await store().createTrip(trip())).toBe(true);
    expect(calls).toEqual([]);

    vi.stubGlobal('fetch', async () =>
      Response.json({ error: { message: '', code: 'SUPABASE_NOT_CONFIGURED' } }, { status: 503 }));
    await store().hydrate(SCOPE);
    expect(await store().createTrip(trip())).toBe(true);
    expect(store()).toMatchObject({ status: 'ready', notice: null });
  });

  it('runs writes in order, even after one that failed', async () => {
    const queue = createSyncQueue();
    const done: string[] = [];
    const task = (name: string, ms: number) => () =>
      new Promise<void>((resolve) => setTimeout(() => { done.push(name); resolve(); }, ms));
    void queue.run(task('slow', 15));
    void queue.run(() => Promise.reject(new Error('no'))).catch(() => done.push('failed'));
    void queue.run(task('quick', 0));
    await queue.idle();
    expect(done).toEqual(['slow', 'failed', 'quick']);
  });

  it('a rollback keeps what was edited since', () => {
    const before = { id: 'a', x: 1, y: 1 };
    expect(revertRow([{ id: 'a', x: 2, y: 3 }], 'a', { x: 2, y: 2 }, before)).toEqual([{ id: 'a', x: 1, y: 3 }]);
  });
});

describe('cycle math', () => {
  it('counts days across months, leap days and clock changes', () => {
    expect(daysBetween('2026-01-31', '2026-02-01')).toBe(1);
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2);
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('assumes 28 days until two periods are logged', () => {
    expect(averageCycleLength([])).toBe(28);
    expect(averageCycleLength([log('2026-01-01')])).toBe(28);
  });

  it('averages the logged cycles, in any order', () => {
    const logs = [log('2026-02-27'), log('2026-01-01'), log('2026-01-31')];
    expect(cycleLengths(logs)).toEqual([30, 27]);
    expect(averageCycleLength(logs)).toBe(29);
  });

  it('ignores a gap where a period was not logged, and looks at recent cycles only', () => {
    expect(averageCycleLength([log('2026-01-01'), log('2026-01-31'), log('2026-06-01')])).toBe(30);
    const starts = ['2025-01-01'];
    for (const days of [40, 40, 26, 26, 26, 26, 26, 26]) starts.push(addDays(starts.at(-1)!, days));
    expect(averageCycleLength(starts.map((start) => log(start)))).toBe(26);
  });

  it('measures periods with both ends', () => {
    expect(averagePeriodLength([])).toBe(5);
    expect(averagePeriodLength([log('2026-01-01', '2026-01-04'), log('2026-02-01', '2026-02-06')])).toBe(5);
    expect(averagePeriodLength([log('2026-01-01', '2026-01-03')])).toBe(3);
  });

  it('finds the phase of each day of a 28-day cycle', () => {
    const days = (phase: string) =>
      Array.from({ length: 28 }, (_, i) => i + 1).filter((day) => phaseOn(day, 28, 5) === phase);
    expect(ovulationDay(28)).toBe(14);
    expect(days('Menstrual')).toEqual([1, 2, 3, 4, 5]);
    expect(days('Follicular')).toEqual([6, 7, 8, 9, 10, 11, 12]);
    expect(days('Ovulation')).toEqual([13, 14, 15]);
    expect(days('Luteal')).toHaveLength(13);
  });

  it('summarizes the current cycle and what comes next', () => {
    expect(summarizeCycle([log('2026-03-01', '2026-03-05')], '2026-03-08')).toEqual({
      cycleDay: 8, phase: 'Follicular', averageCycleDays: 28, averagePeriodDays: 5, estimatedFromLogs: false,
      lastPeriodStart: '2026-03-01', nextPeriodStart: '2026-03-29', daysUntilNextPeriod: 21,
      // Ovulation on 14 March, five days before it and one after.
      fertileWindow: { start: '2026-03-09', end: '2026-03-15' },
    });
  });

  it('looks at the next window once this one is over', () => {
    const summary = summarizeCycle([log('2026-03-01')], '2026-03-16')!;
    expect(summary.phase).toBe('Luteal');
    expect(summary.fertileWindow).toEqual({ start: '2026-04-06', end: '2026-04-12' });
  });

  it('trusts a logged end over the average', () => {
    expect(summarizeCycle([log('2026-03-01', '2026-03-03')], '2026-03-04')!.phase).toBe('Follicular');
    expect(summarizeCycle([log('2026-03-01', '2026-03-07')], '2026-03-07')!.phase).toBe('Menstrual');
  });

  it('says so when a period is late', () => {
    expect(summarizeCycle([log('2026-03-01')], '2026-04-01')).toMatchObject({
      cycleDay: 32, phase: 'Luteal', nextPeriodStart: '2026-03-29', daysUntilNextPeriod: -3,
    });
  });

  it('knows nothing without a period, or before the first one', () => {
    expect(summarizeCycle([], '2026-03-01')).toBeNull();
    expect(summarizeCycle([log('2026-04-01')], '2026-03-01')).toBeNull();
  });
});

describe('stations', () => {
  it('every station opens its module', () => {
    expect(SUNLIT_STATIONS.map(({ id, x, y, z }) => {
      const found = nearestStation({ x, y, z })!;
      const { panel, tab } = STATION_ACTIONS[found];
      return [id, found, tab ?? panel];
    })).toEqual([
      ['espresso_bar', 'espresso_bar', 'checkin'],
      ['living_nook', 'living_nook', 'journal'],
      ['goals_desk', 'goals_desk', 'goals'],
      ['botanical_pet_corner', 'botanical_pet_corner', 'pets'],
      ['reading_bookshelf', 'reading_bookshelf', 'journal'],
      ['world_portal', 'world_portal', 'trips'],
    ]);
  });

  it('stays quiet away from them, and on another floor', () => {
    expect(nearestStation({ x: 20.5, y: 22.5, z: 0 })).toBeNull();
    const desk = SUNLIT_STATIONS.find((station) => station.id === 'goals_desk')!;
    expect(nearestStation({ x: desk.x, y: desk.y, z: 0 })).toBeNull();
  });
});
