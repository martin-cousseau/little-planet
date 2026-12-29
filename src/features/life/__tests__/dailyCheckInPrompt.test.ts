// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWalkGrid } from '@/engine/pathfinding';
import {
  AudioEngine,
  audioEngine,
  SOUND_IDS,
} from '@/lib/audio';
import { renderSound, SOUND_DEFINITIONS } from '@/lib/audio/synthSfx';
import {
  installMockAudioContext,
  MockAudioContext,
  type InstalledMockAudio,
  type MockAudioContextConfig,
} from '@/lib/audio/__tests__/mockAudioContext';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { Phase23Layer } from '@/features/Phase23Layer';
import { usePinStore } from '@/features/pins/pinStore';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { button, click, mount, press } from '@/features/shared/__tests__/dom';
import { mockProxy } from '@/features/shared/__tests__/server';
import { openDailyCheckIn, useFeatureUi } from '@/features/shared/featureUi';
import type { WorldView } from '@/features/shared/worldView';
import { DailyCheckInPrompt } from '../DailyCheckInPrompt';
import {
  isDailyCheckInPromptHandledForVisit,
  NEW_VISIT_HIDDEN_THRESHOLD_MS,
  resetDailyCheckInPromptVisit,
  schedulePromptChime,
  type DailyCheckInClock,
} from '../dailyCheckInPrompt';
import { useLifeStore } from '../lifeStore';
import type { DailyCheckin } from '../types';

const TEST_SPACE = 'space-test-alpha';
const USER_A = 'user-test-alpha';
const USER_B = 'user-test-beta';
const WORLD_ID = 'world-test-alpha';

const DAY_1 = '2026-05-10';
const DAY_2 = '2026-05-11';

function makeClock(initialIso: string, timeZone = 'UTC'): {
  clock: DailyCheckInClock;
  setNow: (iso: string) => void;
  advanceMs: (ms: number) => void;
} {
  let current = new Date(initialIso);
  return {
    clock: {
      now: () => current,
      timeZone: () => timeZone,
    },
    setNow: (iso: string) => {
      current = new Date(iso);
    },
    advanceMs: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function makeCheckinRow(overrides: Partial<DailyCheckin> = {}): DailyCheckin {
  return {
    id: 'checkin-row-1',
    space_id: TEST_SPACE,
    user_id: USER_A,
    checkin_date: DAY_1,
    mood: 'good',
    energy: 4,
    sleep_hours: 7.5,
    note: null,
    shared_with_partner: true,
    created_at: '2026-05-10T08:00:00.000Z',
    updated_at: '2026-05-10T08:00:00.000Z',
    ...overrides,
  };
}

function setSignedInScope(
  spaceId: string | null,
  userId: string | null,
  worldId: string | null = WORLD_ID,
) {
  useWorldStore.setState({ spaceId, userId, worldId });
}

async function hydrateCheckins(
  rows: DailyCheckin[],
  scope = { spaceId: TEST_SPACE, userId: USER_A, worldId: WORLD_ID },
) {
  setSignedInScope(scope.spaceId, scope.userId, scope.worldId);
  mockProxy((call) => {
    if (call.method === 'select' && call.table === 'daily_checkins') return rows;
    return undefined;
  });
  await useLifeStore.getState().hydrate(scope);
}

const flushMicrotasks = async (turns = 6) => {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
};

const promptDialog = () =>
  document.querySelector<HTMLDialogElement>('[data-testid="daily-checkin-prompt"]');

let installedMock: InstalledMockAudio | null = null;
let unhandledRejections: unknown[] = [];

const onUnhandledRejection = (reason: unknown) => {
  unhandledRejections.push(reason);
};

function setupMockAudio(factory: () => MockAudioContextConfig = () => ({})): InstalledMockAudio {
  installedMock?.restore();
  audioEngine.dispose();
  installedMock = installMockAudioContext(factory);
  return installedMock;
}

beforeEach(() => {
  unhandledRejections = [];
  process.on('unhandledRejection', onUnhandledRejection);
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  });
  try {
    window.localStorage.clear();
  } catch {
    // Ignore if overridden.
  }
  resetDailyCheckInPromptVisit();
  useLifeStore.getState().reset();
  useFeatureUi.getState().close();
  useWorldStore.getState().resetStore();
  useTasksStore.getState().reset();
  usePinStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
  audioEngine.dispose();
});

afterEach(async () => {
  await flushMicrotasks();
  audioEngine.dispose();
  installedMock?.restore();
  installedMock = null;
  resetDailyCheckInPromptVisit();
  useLifeStore.getState().reset();
  useFeatureUi.getState().close();
  useWorldStore.getState().resetStore();
  useTasksStore.getState().reset();
  usePinStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.off('unhandledRejection', onUnhandledRejection);
  expect(unhandledRejections).toEqual([]);
});

// ---------------------------------------------------------------------------
// 1. Sound registration & synth recipe (checkin.promptChime)
// ---------------------------------------------------------------------------

describe('checkin.promptChime synth SFX', () => {
  it('registers checkin.promptChime on the sfx bus and renders a valid two-tone chime that cleans up', () => {
    expect(SOUND_IDS).toContain('checkin.promptChime');
    expect(SOUND_DEFINITIONS['checkin.promptChime']).toMatchObject({
      bus: 'sfx',
      priority: 2,
    });

    const ctx = new MockAudioContext({ initialState: 'running' });
    ctx.currentTime = 1.0;
    const startAt = ctx.currentTime + 0.005;

    const voice = renderSound(
      ctx as unknown as BaseAudioContext,
      ctx.destination as unknown as AudioNode,
      'checkin.promptChime',
      startAt,
      {},
      () => 0.5,
    );

    expect(ctx.oscillators).toHaveLength(2);
    expect(ctx.filters.some((filter) => filter.type === 'lowpass')).toBe(true);
    for (const osc of ctx.oscillators) {
      expect(osc.startTime).not.toBeNull();
      expect(osc.stopTime).not.toBeNull();
      expect(osc.stopTime!).toBeGreaterThan(osc.startTime!);
      expect(osc.frequency.value).toBeGreaterThan(0);
    }

    ctx.advanceTime(0.6);
    expect(voice.ended).toBe(true);
    for (const node of [...ctx.gains, ...ctx.oscillators, ...ctx.filters]) {
      expect(node.disconnected).toBe(true);
    }
  });

  it('respects mute, master, and sfx bus preferences when played through AudioEngine', async () => {
    const mock = setupMockAudio();
    const eng = new AudioEngine({ random: () => 0.5 });
    try {
      await eng.unlock();
      const ctx = mock.latest();

      expect(eng.play('checkin.promptChime')).not.toBeNull();
      expect(eng.activeVoiceCount).toBe(1);
      ctx.advanceTime(0.6);
      expect(eng.activeVoiceCount).toBe(0);

      eng.setPrefs({ muted: true });
      expect(eng.play('checkin.promptChime')).toBeNull();

      eng.setPrefs({ muted: false, sfx: 0 });
      expect(eng.play('checkin.promptChime')).toBeNull();

      eng.setPrefs({ sfx: 0.85, master: 0 });
      expect(eng.play('checkin.promptChime')).toBeNull();

      eng.setPrefs({ master: 0.8, ui: 0 });
      expect(eng.play('checkin.promptChime')).not.toBeNull();
    } finally {
      eng.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Reliable Supabase-backed check-in loading state in lifeStore
// ---------------------------------------------------------------------------

describe('lifeStore atomic checkinsStatus', () => {
  it('publishes checkinsStatus ready atomically with check-in rows, flags errors, and retries discarded stale initial reads', async () => {
    let resolveCheckins!: (rows: DailyCheckin[]) => void;
    const pendingCheckins = new Promise<DailyCheckin[]>((resolve) => {
      resolveCheckins = resolve;
    });

    mockProxy((call) => {
      if (call.method === 'select' && call.table === 'daily_checkins') {
        return pendingCheckins;
      }
      return undefined;
    });

    const scope = { spaceId: TEST_SPACE, userId: USER_A, worldId: WORLD_ID };
    const observedReadyEmpty: boolean[] = [];
    const unsubscribe = useLifeStore.subscribe((state) => {
      if (state.checkinsStatus === 'ready' && state.checkins.length === 0) {
        observedReadyEmpty.push(true);
      }
    });

    try {
      const hydrating = useLifeStore.getState().hydrate(scope);
      await flushMicrotasks();
      expect(useLifeStore.getState().checkinsStatus).toBe('loading');

      resolveCheckins([makeCheckinRow()]);
      await hydrating;

      expect(useLifeStore.getState().checkinsStatus).toBe('ready');
      expect(useLifeStore.getState().checkins).toHaveLength(1);
      // Rows and ready status must arrive together, never exposing a transient ready+empty state.
      expect(observedReadyEmpty).toEqual([]);
    } finally {
      unsubscribe();
    }

    // Failed check-ins read must publish 'error' even when other tables succeed.
    useLifeStore.getState().reset();
    mockProxy((call) => {
      if (call.method === 'select' && call.table === 'daily_checkins') throw 500;
      return undefined;
    });
    await useLifeStore.getState().hydrate(scope);
    expect(useLifeStore.getState().status).toBe('ready');
    expect(useLifeStore.getState().checkinsStatus).toBe('error');

    // Stale initial read discarded by a concurrent local mutation must NOT falsely publish
    // stale rows, and must retry cleanly once the queued write completes so the prompt isn't lost.
    useLifeStore.getState().reset();
    let checkinSelectCount = 0;
    let releaseFirstRead!: (rows: DailyCheckin[]) => void;
    const firstReadPromise = new Promise<DailyCheckin[]>((resolve) => {
      releaseFirstRead = resolve;
    });
    mockProxy((call) => {
      if (call.method === 'select' && call.table === 'daily_checkins') {
        checkinSelectCount += 1;
        return checkinSelectCount === 1 ? firstReadPromise : [makeCheckinRow()];
      }
      return undefined;
    });
    const staleHydrate = useLifeStore.getState().hydrate(scope);
    await flushMicrotasks();
    expect(useLifeStore.getState().checkinsStatus).toBe('loading');

    // Concurrent local mutation bumps revision while the initial check-in read is in flight.
    const tripWrite = useLifeStore.getState().createTrip({
      title: 'Weekend',
      destination: 'Kyoto',
      start_date: '2026-06-01',
      end_date: '2026-06-03',
      status: 'idea',
      notes: null,
      checklist: [],
    });
    releaseFirstRead([]);
    await Promise.all([staleHydrate, tripWrite]);

    expect(checkinSelectCount).toBe(2);
    expect(useLifeStore.getState().checkinsStatus).toBe('ready');
    expect(useLifeStore.getState().checkins).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 3. Prompt eligibility, per-visit dismissal, navigation, and accessibility
// ---------------------------------------------------------------------------

describe('DailyCheckInPrompt behavior', () => {
  it('shows on first visit for a signed-in user without today check-in and plays chime once', async () => {
    const mock = setupMockAudio();
    const playSpy = vi.spyOn(audioEngine, 'play');
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);

    await hydrateCheckins([makeCheckinRow({ checkin_date: '2026-05-09' })]);

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      const dialog = promptDialog();
      expect(dialog).not.toBeNull();
      expect(dialog!.tagName).toBe('DIALOG');
      expect(dialog!.parentElement).toBe(document.body);

      const labelledBy = dialog!.getAttribute('aria-labelledby');
      expect(labelledBy).toBeTruthy();
      expect(document.getElementById(labelledBy!)?.textContent).toContain('Daily check-in');

      const checkInBtn = button('Check in now');
      const laterBtn = button('Later');
      expect(checkInBtn).not.toBeNull();
      expect(laterBtn).not.toBeNull();
      expect(checkInBtn!.className).toContain('min-h-11');
      expect(laterBtn!.className).toContain('min-h-11');

      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playSpy).toHaveBeenCalledWith('checkin.promptChime');
      expect(mock.latest().oscillators).toHaveLength(2);
    } finally {
      await view.unmount();
    }
  });

  it('does not show while check-ins are still loading or failed to load', async () => {
    setupMockAudio();
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    setSignedInScope(TEST_SPACE, USER_A);

    let resolveCheckins!: (rows: DailyCheckin[]) => void;
    mockProxy((call) => {
      if (call.method === 'select' && call.table === 'daily_checkins') {
        return new Promise<DailyCheckin[]>((resolve) => {
          resolveCheckins = resolve;
        });
      }
      return undefined;
    });

    const pendingHydrate = useLifeStore.getState().hydrate({
      spaceId: TEST_SPACE,
      userId: USER_A,
      worldId: WORLD_ID,
    });
    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).toBeNull();

      await act(async () => {
        resolveCheckins([]);
        await pendingHydrate;
      });
      expect(promptDialog()).not.toBeNull();
    } finally {
      await view.unmount();
    }

    // Failed check-ins read must stay silent.
    useLifeStore.getState().reset();
    mockProxy((call) => {
      if (call.method === 'select' && call.table === 'daily_checkins') throw 500;
      return undefined;
    });
    await useLifeStore.getState().hydrate({
      spaceId: TEST_SPACE,
      userId: USER_A,
      worldId: WORLD_ID,
    });
    const errorView = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).toBeNull();
    } finally {
      await errorView.unmount();
    }
  });

  it('never shows when today check-in is already completed, but still shows for partner-only rows and signed-in users only', async () => {
    setupMockAudio();
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);

    // Signed out local preview -> never shows.
    setSignedInScope(null, null, null);
    await useLifeStore.getState().hydrate({ spaceId: null, userId: null, worldId: null });
    const signedOutView = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).toBeNull();
    } finally {
      await signedOutView.unmount();
    }

    // Own check-in completed today -> never shows.
    await hydrateCheckins([makeCheckinRow({ user_id: USER_A, checkin_date: DAY_1 })]);
    const doneView = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).toBeNull();
    } finally {
      await doneView.unmount();
    }

    // Partner checked in today, local user has not -> prompt must show.
    useLifeStore.getState().reset();
    await hydrateCheckins([
      makeCheckinRow({ id: 'partner-row', user_id: USER_B, checkin_date: DAY_1 }),
    ]);
    const partnerOnlyView = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).not.toBeNull();
    } finally {
      await partnerOnlyView.unmount();
    }
  });

  it('Later suppresses for the current visit across remounts, reappears on reload, and isolates users', async () => {
    setupMockAudio();
    const playSpy = vi.spyOn(audioEngine, 'play');
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    const firstView = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).not.toBeNull();
      expect(playSpy).toHaveBeenCalledTimes(1);

      await click(button('Later'));
      expect(promptDialog()).toBeNull();
      expect(isDailyCheckInPromptHandledForVisit(USER_A)).toBe(true);
      expect(useLifeStore.getState().checkins).toEqual([]);
    } finally {
      await firstView.unmount();
    }

    // Remounting within the same page load / visit stays suppressed.
    const sameVisitRemount = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).toBeNull();
    } finally {
      await sameVisitRemount.unmount();
    }

    // Another user in the same visit is unaffected and still sees the prompt.
    useLifeStore.getState().reset();
    await hydrateCheckins([], { spaceId: TEST_SPACE, userId: USER_B, worldId: WORLD_ID });
    const otherUserView = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).not.toBeNull();
    } finally {
      await otherUserView.unmount();
    }

    // A fresh page load (reload) resets per-visit memory and prompts User A again with chime.
    resetDailyCheckInPromptVisit();
    playSpy.mockClear();
    useLifeStore.getState().reset();
    await hydrateCheckins([], { spaceId: TEST_SPACE, userId: USER_A, worldId: WORLD_ID });
    const reloadedView = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).not.toBeNull();
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playSpy).toHaveBeenCalledWith('checkin.promptChime');
    } finally {
      await reloadedView.unmount();
    }
  });

  it('reappears after >= 30 minutes hidden (after fresh Supabase read) with chime, but not after a short hide', async () => {
    setupMockAudio();
    const playSpy = vi.spyOn(audioEngine, 'play');
    const { clock, advanceMs } = makeClock(`${DAY_1}T09:00:00.000Z`);

    let remoteRows: DailyCheckin[] = [];
    setSignedInScope(TEST_SPACE, USER_A, WORLD_ID);
    mockProxy((call) => {
      if (call.method === 'select' && call.table === 'daily_checkins') {
        return remoteRows;
      }
      return undefined;
    });
    await useLifeStore.getState().hydrate({ spaceId: TEST_SPACE, userId: USER_A, worldId: WORLD_ID });

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).not.toBeNull();
      expect(playSpy).toHaveBeenCalledTimes(1);

      // Dismiss with Later in visit 0.
      await click(button('Later'));
      expect(promptDialog()).toBeNull();

      // Short hide (29 minutes 59 seconds): still same visit -> stays suppressed.
      await act(async () => {
        setDocumentVisibility('hidden');
      });
      advanceMs(NEW_VISIT_HIDDEN_THRESHOLD_MS - 1_000);
      await act(async () => {
        setDocumentVisibility('visible');
        await flushMicrotasks();
      });
      expect(promptDialog()).toBeNull();
      expect(playSpy).toHaveBeenCalledTimes(1);

      // Long hide (>= 30 minutes): starts a new visit, MUST wait for fresh Supabase read first!
      let resolveFreshRead!: (rows: DailyCheckin[]) => void;
      mockProxy((call) => {
        if (call.method === 'select' && call.table === 'daily_checkins') {
          return new Promise<DailyCheckin[]>((resolve) => {
            resolveFreshRead = resolve;
          });
        }
        return undefined;
      });
      await act(async () => {
        setDocumentVisibility('hidden');
      });
      advanceMs(NEW_VISIT_HIDDEN_THRESHOLD_MS);
      await act(async () => {
        setDocumentVisibility('visible');
        await flushMicrotasks();
      });
      // Still waiting for fresh Supabase check-in read -> must NOT appear yet.
      expect(promptDialog()).toBeNull();

      // Fresh read completes with still no check-in -> reappears and chimes once for new visit!
      await act(async () => {
        resolveFreshRead([]);
        await flushMicrotasks(10);
      });
      expect(promptDialog()).not.toBeNull();
      expect(playSpy).toHaveBeenCalledTimes(2);

      // If prompt is ALREADY visible, returning from a short or long hide does NOT reshuffle or re-chime.
      const dialogNode = promptDialog();
      mockProxy((call) => {
        if (call.method === 'select' && call.table === 'daily_checkins') return [];
        return undefined;
      });
      await act(async () => {
        setDocumentVisibility('hidden');
      });
      advanceMs(10 * 60 * 1000);
      await act(async () => {
        setDocumentVisibility('visible');
        await flushMicrotasks();
      });
      expect(promptDialog()).toBe(dialogNode);
      expect(playSpy).toHaveBeenCalledTimes(2);

      // Now dismiss again, hide >= 30 min, and simulate user checking in on another device!
      await click(button('Later'));
      expect(promptDialog()).toBeNull();
      remoteRows = [makeCheckinRow({ checkin_date: DAY_1 })];
      mockProxy((call) => {
        if (call.method === 'select' && call.table === 'daily_checkins') return remoteRows;
        return undefined;
      });
      await act(async () => {
        setDocumentVisibility('hidden');
      });
      advanceMs(NEW_VISIT_HIDDEN_THRESHOLD_MS + 60_000);
      await act(async () => {
        setDocumentVisibility('visible');
        await flushMicrotasks(10);
      });
      // Checked in on another device -> prompt stays hidden!
      expect(promptDialog()).toBeNull();
      expect(playSpy).toHaveBeenCalledTimes(2);
    } finally {
      await view.unmount();
    }
  });

  it('defers while other UI is open and treats opening the existing check-in menu as handling the visit', async () => {
    setupMockAudio();
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    // Non-checkin HUD sheet defers without dismissing the visit.
    useWorldStore.getState().setActiveSheet('rewards');
    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).toBeNull();

      // Quick-add sheet defers too.
      await act(async () => {
        useWorldStore.getState().setActiveSheet('none');
        useTasksStore.getState().setQuickAddOpen(true);
      });
      expect(promptDialog()).toBeNull();

      // Opening Life Hub on a non-checkin tab (trips) defers without marking check-in handled.
      await act(async () => {
        useTasksStore.getState().setQuickAddOpen(false);
        useFeatureUi.getState().open('life', 'trips');
      });
      expect(promptDialog()).toBeNull();
      expect(isDailyCheckInPromptHandledForVisit(USER_A)).toBe(false);

      // Opening the existing check-in tab handles the prompt for the current visit.
      await act(async () => {
        useFeatureUi.getState().setLifeTab('checkin');
      });
      expect(promptDialog()).toBeNull();
      expect(isDailyCheckInPromptHandledForVisit(USER_A)).toBe(true);

      // Closing the check-in menu without saving does NOT pop up the prompt in the same visit.
      await act(async () => {
        useFeatureUi.getState().close();
      });
      expect(promptDialog()).toBeNull();
    } finally {
      await view.unmount();
    }

    // Blocked prop (inspector or gym modal open) defers cleanly on a fresh visit.
    resetDailyCheckInPromptVisit();
    const blockedView = await mount(createElement(DailyCheckInPrompt, { clock, blocked: true }));
    try {
      expect(promptDialog()).toBeNull();
    } finally {
      await blockedView.unmount();
    }
  });

  it('Escape counts as Later, dismisses for the current visit, and restores opener focus', async () => {
    setupMockAudio();
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    const opener = document.body.appendChild(document.createElement('button'));
    opener.textContent = 'Trigger';
    opener.focus();

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).not.toBeNull();
      expect(document.activeElement).toBe(button('Check in now'));

      await press('Escape');
      expect(promptDialog()).toBeNull();
      expect(isDailyCheckInPromptHandledForVisit(USER_A)).toBe(true);
      expect(document.activeElement).toBe(opener);
    } finally {
      await view.unmount();
      opener.remove();
    }

    // Native dialog cancel event also dismisses cleanly on a new visit.
    resetDailyCheckInPromptVisit();
    const cancelView = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      const dialog = promptDialog()!;
      await act(async () => {
        dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      });
      expect(promptDialog()).toBeNull();
      expect(isDailyCheckInPromptHandledForVisit(USER_A)).toBe(true);
    } finally {
      await cancelView.unmount();
    }
  });

  it('Check in now opens the existing Life Hub check-in tab, preserves unsaved drafts, and stays dismissed for the visit', async () => {
    setupMockAudio();
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    useFeatureUi.getState().setLifeTab('trips');
    useLifeStore.getState().setDraft('checkin', {
      checkin_date: DAY_1,
      mood: 'calm',
      energy: 4,
      sleep_hours: 8,
      note: 'Morning coffee draft',
      shared_with_partner: true,
    });

    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();

    const view = await mount(
      createElement(DailyCheckInPrompt, { clock, onOpenCheckIn: openDailyCheckIn }),
    );
    try {
      expect(promptDialog()).not.toBeNull();
      await click(button('Check in now'));

      expect(promptDialog()).toBeNull();
      expect(useWorldStore.getState().activeSheet).toBe('none');
      expect(useFeatureUi.getState()).toMatchObject({
        panel: 'life',
        lifeTab: 'checkin',
      });
      expect(useLifeStore.getState().drafts.checkin).toMatchObject({
        note: 'Morning coffee draft',
      });
      expect(useLifeStore.getState().checkins).toEqual([]);
      expect(usePlanetRewardsStore.getState().balance).toBe(0);
      expect(document.activeElement).not.toBe(opener);

      // Closing the drawer without saving must not reopen the prompt in the same visit.
      await act(async () => {
        useFeatureUi.getState().close();
      });
      expect(promptDialog()).toBeNull();
    } finally {
      await view.unmount();
      opener.remove();
    }
  });

  it('traps Tab/Shift+Tab focus inside the dialog and prevents movement keys from leaking to world controls', async () => {
    setupMockAudio();
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    const worldKeyEvents: string[] = [];
    const onWorldKey = (event: KeyboardEvent) => {
      if (!event.defaultPrevented) worldKeyEvents.push(event.key);
    };
    window.addEventListener('keydown', onWorldKey);

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      const checkInBtn = button('Check in now')!;
      const laterBtn = button('Later')!;
      expect(document.activeElement).toBe(checkInBtn);

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(laterBtn);

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(checkInBtn);

      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(document.activeElement).toBe(laterBtn);

      await act(async () => {
        checkInBtn.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', bubbles: true, cancelable: true }),
        );
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', bubbles: true, cancelable: true }),
        );
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true }),
        );
      });
      expect(worldKeyEvents).toEqual([]);
    } finally {
      window.removeEventListener('keydown', onWorldKey);
      await view.unmount();
    }
  });

  it('integrates inside Phase23Layer: respects inspectorOpen and opens the existing LifeModulesDrawer CheckInPanel', async () => {
    setupMockAudio();
    setSignedInScope(TEST_SPACE, USER_A, WORLD_ID);
    mockProxy((call) => {
      if (call.method === 'select' && call.table === 'daily_checkins') return [];
      return undefined;
    });

    const grid = buildWalkGrid(8, 8, Array.from({ length: 8 }, () => Array(8).fill(0)));
    const rendererRef = createRef<WorldView | null>();

    const blockedView = await mount(
      createElement(Phase23Layer, { rendererRef, grid, inspectorOpen: true }),
    );
    try {
      await flushMicrotasks(10);
      expect(useLifeStore.getState().checkinsStatus).toBe('ready');
      expect(promptDialog()).toBeNull();
    } finally {
      await blockedView.unmount();
    }

    const liveView = await mount(
      createElement(Phase23Layer, { rendererRef, grid, inspectorOpen: false }),
    );
    try {
      await flushMicrotasks(10);
      expect(promptDialog()).not.toBeNull();

      await click(button('Check in now'));
      expect(promptDialog()).toBeNull();
      expect(useFeatureUi.getState()).toMatchObject({ panel: 'life', lifeTab: 'checkin' });
      expect(document.querySelector('h2')?.textContent).toBe('Daily check-in');
      expect(button('Check in')).not.toBeNull();
    } finally {
      await liveView.unmount();
    }
  });

  it('re-evaluates local day across midnight on foreground return (for a user who checked in on Day 1)', async () => {
    setupMockAudio();
    const { clock, setNow } = makeClock(`${DAY_1}T23:55:00.000Z`, 'UTC');
    await hydrateCheckins([makeCheckinRow({ checkin_date: DAY_1 })]);

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).toBeNull();

      setNow(`${DAY_2}T00:05:00.000Z`);
      await act(async () => {
        setDocumentVisibility('visible');
        await flushMicrotasks();
      });
      expect(promptDialog()).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Audio prefs, mute, autoplay-blocked deferred playback & cancellation
// ---------------------------------------------------------------------------

describe('DailyCheckInPrompt audio & deferred autoplay playback', () => {
  it('suppresses chime when muted or volume is zero', async () => {
    const mock = setupMockAudio();
    audioEngine.setPrefs({ muted: true });
    const playSpy = vi.spyOn(audioEngine, 'play');
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      expect(promptDialog()).not.toBeNull();
      expect(playSpy).not.toHaveBeenCalled();
      expect(mock.instances).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it('defers playback to the first non-closing interaction when autoplay resume rejects, and plays only once', async () => {
    let blocked = true;
    const mock = setupMockAudio(() => ({
      resumeBehavior: (ctx) => {
        if (blocked) {
          return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
        }
        ctx.simulateStateChange('running');
        return Promise.resolve();
      },
    }));
    const playSpy = vi.spyOn(audioEngine, 'play');
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      await flushMicrotasks();
      expect(promptDialog()).not.toBeNull();
      expect(playSpy).not.toHaveBeenCalled();
      expect(mock.latest().oscillators).toHaveLength(0);

      blocked = false;
      await act(async () => {
        window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        await flushMicrotasks();
      });

      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playSpy).toHaveBeenCalledWith('checkin.promptChime');
      expect(mock.latest().oscillators).toHaveLength(2);

      await act(async () => {
        window.dispatchEvent(new Event('click', { bubbles: true }));
        await flushMicrotasks();
      });
      expect(playSpy).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it('supersedes a hung non-gesture autoplay resume on the first real user gesture', async () => {
    let callCount = 0;
    const mock = setupMockAudio(() => ({
      resumeBehavior: (ctx) => {
        callCount += 1;
        if (callCount === 1) return new Promise<void>(() => {});
        ctx.simulateStateChange('running');
        return Promise.resolve();
      },
    }));
    const playSpy = vi.spyOn(audioEngine, 'play');
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      await flushMicrotasks();
      expect(callCount).toBe(1);
      expect(playSpy).not.toHaveBeenCalled();

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        await flushMicrotasks();
      });

      expect(callCount).toBe(2);
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playSpy).toHaveBeenCalledWith('checkin.promptChime');
      expect(mock.latest().oscillators).toHaveLength(2);
    } finally {
      await view.unmount();
    }
  });

  it('cancels deferred playback when the prompt closes before interaction (Later, Escape, remote completion, or late resume)', async () => {
    let blocked = true;
    setupMockAudio(() => ({
      resumeBehavior: (ctx) => {
        if (blocked) {
          return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
        }
        ctx.simulateStateChange('running');
        return Promise.resolve();
      },
    }));
    const playSpy = vi.spyOn(audioEngine, 'play');
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    // 1. Dismiss with Later -> cancelled.
    const view1 = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      await flushMicrotasks();
      blocked = false;
      await click(button('Later'));
      expect(promptDialog()).toBeNull();

      await act(async () => {
        window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        await flushMicrotasks();
      });
      expect(playSpy).not.toHaveBeenCalled();
    } finally {
      await view1.unmount();
    }

    // 2. Dismiss with Escape -> cancelled.
    resetDailyCheckInPromptVisit();
    audioEngine.dispose();
    blocked = true;
    const view2 = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      await flushMicrotasks();
      blocked = false;
      await press('Escape');
      expect(promptDialog()).toBeNull();

      await act(async () => {
        window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        await flushMicrotasks();
      });
      expect(playSpy).not.toHaveBeenCalled();
    } finally {
      await view2.unmount();
    }

    // 3. Remote completion closes prompt -> cancelled.
    resetDailyCheckInPromptVisit();
    audioEngine.dispose();
    blocked = true;
    const view3 = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      await flushMicrotasks();
      await act(async () => {
        useLifeStore.setState({ checkins: [makeCheckinRow()] });
      });
      expect(promptDialog()).toBeNull();

      blocked = false;
      await act(async () => {
        window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        await flushMicrotasks();
      });
      expect(playSpy).not.toHaveBeenCalled();
    } finally {
      await view3.unmount();
    }

    // 4. Async resume resolving after prompt closes -> cancelled.
    resetDailyCheckInPromptVisit();
    useLifeStore.setState({ checkins: [] });
    let releaseResume!: () => void;
    setupMockAudio(() => ({
      resumeBehavior: (ctx) =>
        new Promise<void>((resolve) => {
          releaseResume = () => {
            ctx.simulateStateChange('running');
            resolve();
          };
        }),
    }));
    const playSpy2 = vi.spyOn(audioEngine, 'play');
    const view4 = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      await click(button('Later'));
      await act(async () => {
        releaseResume();
        await flushMicrotasks();
      });
      expect(playSpy2).not.toHaveBeenCalled();
    } finally {
      await view4.unmount();
    }
  });

  it('rechecks mute and sfx preferences at deferred playback time, retries touchstart->touchend, and never throws when unsupported', async () => {
    let blocked = true;
    setupMockAudio(() => ({
      resumeBehavior: (ctx) => {
        if (blocked) {
          return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
        }
        ctx.simulateStateChange('running');
        return Promise.resolve();
      },
    }));
    const playSpy = vi.spyOn(audioEngine, 'play');
    const { clock } = makeClock(`${DAY_1}T09:00:00.000Z`);
    await hydrateCheckins([]);

    const view = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      await flushMicrotasks();
      audioEngine.setPrefs({ muted: true });
      blocked = false;
      await act(async () => {
        window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        await flushMicrotasks();
      });
      expect(playSpy).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }

    // sfx=0 toggled before first interaction also suppresses playback.
    resetDailyCheckInPromptVisit();
    audioEngine.dispose();
    audioEngine.setPrefs({ muted: false, sfx: 0.85 });
    blocked = true;
    const view2 = await mount(createElement(DailyCheckInPrompt, { clock }));
    try {
      await flushMicrotasks();
      audioEngine.setPrefs({ sfx: 0 });
      blocked = false;
      await act(async () => {
        window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        await flushMicrotasks();
      });
      expect(playSpy).not.toHaveBeenCalled();
    } finally {
      await view2.unmount();
    }

    // touchstart fails -> touchend succeeds plays once.
    let attempts = 0;
    const mock = setupMockAudio(() => ({
      resumeBehavior: (ctx) => {
        attempts += 1;
        if (attempts <= 2) {
          return Promise.reject(new DOMException('Needs touchend activation', 'NotAllowedError'));
        }
        ctx.simulateStateChange('running');
        return Promise.resolve();
      },
    }));
    audioEngine.setPrefs({ muted: false, master: 0.8, sfx: 0.85 });
    const playSpy3 = vi.spyOn(audioEngine, 'play');
    const cancel = schedulePromptChime(audioEngine);
    try {
      await flushMicrotasks();
      window.dispatchEvent(new Event('touchstart', { bubbles: true }));
      await flushMicrotasks();
      expect(playSpy3).not.toHaveBeenCalled();

      window.dispatchEvent(new Event('touchend', { bubbles: true }));
      await flushMicrotasks();
      expect(playSpy3).toHaveBeenCalledTimes(1);
      expect(mock.latest().oscillators).toHaveLength(2);
    } finally {
      cancel();
    }

    // Missing AudioContext fails silently and never throws.
    installedMock?.restore();
    installedMock = null;
    audioEngine.dispose();
    const scope = globalThis as unknown as Record<string, unknown>;
    const prevAudio = scope.AudioContext;
    const prevWebkit = scope.webkitAudioContext;
    scope.AudioContext = undefined;
    scope.webkitAudioContext = undefined;
    try {
      let unsupportedCancel = () => {};
      expect(() => {
        unsupportedCancel = schedulePromptChime(audioEngine);
      }).not.toThrow();
      await flushMicrotasks();
      expect(() => window.dispatchEvent(new Event('pointerdown', { bubbles: true }))).not.toThrow();
      unsupportedCancel();
    } finally {
      scope.AudioContext = prevAudio;
      scope.webkitAudioContext = prevWebkit;
    }
  });
});
