// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildModeDrawer } from '@/features/build/BuildModeDrawer';
import { useBuildStore } from '@/features/build/buildStore';
import { ProgramBuilder } from '@/features/gym/ProgramBuilder';
import { EMPTY_GYM } from '@/features/gym/state';
import { TrainView } from '@/features/gym/TrainView';
import type { ActiveWorkoutState, GymState } from '@/features/gym/types';
import { WorkoutRunner } from '@/features/gym/WorkoutRunner';
import {
  buildCharacterInspectorViewModel,
  CharacterInspectorCard,
} from '@/features/inspector';
import { CheckInPanel } from '@/features/life/CheckInPanel';
import { CyclePanel } from '@/features/life/CyclePanel';
import { JournalYearCalendar } from '@/features/life/JournalCalendar';
import { JournalDashboard } from '@/features/life/JournalDashboard';
import { JournalHistory } from '@/features/life/JournalHistory';
import { LifeModulesDrawer } from '@/features/life/LifeModulesDrawer';
import { useLifeStore } from '@/features/life/lifeStore';
import { TripsPanel } from '@/features/life/TripsPanel';
import { PetsDrawer } from '@/features/pets/PetsDrawer';
import { usePetStore } from '@/features/pets/petStore';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { useFeatureUi } from '@/features/shared/featureUi';
import { SunIcon } from '@/features/shared/icons';
import { Choices, DeleteButton, QUIET_BUTTON, Tabs } from '@/features/shared/ui';
import {
  DEFAULT_OUTFIT,
  useWorldStore,
  type CoupleSession,
  type SpaceMemberSummary,
} from '@/store/worldStore';
import { WardrobeSheet } from '../WardrobeSheet';

const SPACE_ID = '11111111-1111-4111-8111-111111111111';
const WORLD_ID = '22222222-2222-4222-8222-222222222222';
const ME_ID = '33333333-3333-4333-8333-333333333333';
const PARTNER_A_ID = '44444444-4444-4444-8444-444444444444';
const PARTNER_B_ID = '55555555-5555-4555-8555-555555555555';

function makeRect(left: number, width: number): DOMRect {
  return {
    x: left,
    y: 0,
    left,
    right: left + width,
    top: 0,
    bottom: 48,
    width,
    height: 48,
    toJSON: () => ({}),
  };
}

function tokens(el: Element | null | undefined): Set<string> {
  return new Set((el?.className ?? '').split(/\s+/).filter(Boolean));
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  useLifeStore.getState().reset();
  useFeatureUi.getState().close();
  useBuildStore.getState().reset();
  usePetStore.getState().reset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('LIT-135: Life Hub tabs, Inspector mood text, and Journal/Gym titles', () => {
  it('QA-05: compacts icon tab strip for 6 Life Hub tabs with 44px touch targets and keeps all labels readable', async () => {
    useWorldStore.getState().setLocalOutfit({ ...DEFAULT_OUTFIT, presentation: 'female' });
    useFeatureUi.getState().open('life', 'checkin');

    const view = await mount(createElement(LifeModulesDrawer, { onClose: vi.fn() }));
    try {
      const tablist = document.querySelector<HTMLElement>('[role="tablist"]');
      expect(tablist).not.toBeNull();
      const listClasses = tokens(tablist);
      expect(listClasses.has('px-2')).toBe(true);
      expect(listClasses.has('gap-0.5')).toBe(true);
      expect(listClasses.has('overflow-x-auto')).toBe(true);
      expect(listClasses.has('overscroll-x-contain')).toBe(true);

      const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
      expect(tabs.map((el) => el.textContent?.trim())).toEqual([
        'Check-in',
        'Health',
        'Goals & Tasks',
        'Trips',
        'Journal',
        'Cycle',
      ]);

      for (const tab of tabs) {
        const cls = tokens(tab);
        expect(cls.has('min-w-[52px]')).toBe(false);
        expect(cls.has('px-1.5')).toBe(false);
        expect(cls.has('px-0.5')).toBe(true);
        expect(cls.has('min-h-11')).toBe(true);
        expect(cls.has('min-w-11')).toBe(true);
        expect(cls.has('grow')).toBe(true);
      }
    } finally {
      await view.unmount();
    }
  });

  it('QA-05: scrolls overflowing selected tab horizontally inside tablist only, never scrolling ancestors', async () => {
    const items = [
      { id: 'checkin', label: 'Check-in', icon: SunIcon },
      { id: 'health', label: 'Health', icon: SunIcon },
      { id: 'goals', label: 'Goals & Tasks', icon: SunIcon },
      { id: 'trips', label: 'Trips', icon: SunIcon },
      { id: 'journal', label: 'Journal', icon: SunIcon },
      { id: 'cycle', label: 'Cycle', icon: SunIcon },
    ] as const;

    type TabId = (typeof items)[number]['id'];
    let setTabExternal!: (tab: TabId) => void;
    function Harness() {
      const [value, setValue] = useState<TabId>('checkin');
      setTabExternal = setValue;
      return createElement(
        'div',
        { 'data-testid': 'ancestor-scroller' },
        createElement(Tabs<TabId>, {
          label: 'Life modules',
          items,
          value,
          onChange: setValue,
        }),
      );
    }

    const scrollIntoViewSpy = vi.spyOn(Element.prototype, 'scrollIntoView');
    const view = await mount(createElement(Harness));
    try {
      const ancestor = document.querySelector<HTMLElement>('[data-testid="ancestor-scroller"]')!;
      ancestor.scrollTop = 120;
      ancestor.scrollLeft = 50;

      const tablist = document.querySelector<HTMLElement>('[role="tablist"]')!;
      Object.defineProperty(tablist, 'clientWidth', { configurable: true, value: 320 });
      Object.defineProperty(tablist, 'scrollWidth', { configurable: true, value: 380 });
      tablist.scrollLeft = 0;

      // Simulate tab positions inside the 380px-wide strip (shifting with tablist.scrollLeft).
      vi.spyOn(tablist, 'getBoundingClientRect').mockImplementation(() => makeRect(0, 320));
      const positions: Record<string, [number, number]> = {
        'Check-in': [8, 56],
        Health: [66, 48],
        'Goals & Tasks': [116, 86],
        Trips: [204, 48],
        Journal: [254, 52],
        Cycle: [308, 64], // Right edge 372 > 320 viewport -> clipped initially.
      };
      for (const tab of tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
        const [contentLeft, width] = positions[tab.textContent!.trim()]!;
        vi.spyOn(tab, 'getBoundingClientRect').mockImplementation(() =>
          makeRect(contentLeft - tablist.scrollLeft, width),
        );
      }

      // Select clipped Cycle tab -> tablist scrolls horizontally so Cycle [308..372] is in view.
      await act(async () => {
        setTabExternal('cycle');
      });
      expect(tablist.scrollLeft).toBeGreaterThanOrEqual(52);
      expect(tablist.scrollLeft).toBeLessThanOrEqual(60);
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();
      expect(ancestor.scrollTop).toBe(120);
      expect(ancestor.scrollLeft).toBe(50);

      // Switch back to Check-in (now off-screen to the left) -> scrolls back to 0 horizontally.
      await act(async () => {
        setTabExternal('checkin');
      });
      expect(tablist.scrollLeft).toBe(0);
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();
      expect(ancestor.scrollTop).toBe(120);
      expect(ancestor.scrollLeft).toBe(50);
    } finally {
      await view.unmount();
    }
  });

  it('QA-07: wraps Character Inspector mood status instead of truncating beside Change/Clear', async () => {
    const vm = {
      ...buildCharacterInspectorViewModel({
        target: 'self',
        displayName: 'Player A',
        outfit: { ...DEFAULT_OUTFIT },
        viewerUserId: ME_ID,
        partnerUserId: PARTNER_A_ID,
        today: '2026-12-28',
        data: { checkins: [], goals: [], gymSessions: [] },
      }),
      ephemeralMood: {
        emoji: '😘',
        source: 'kiss_locked' as const,
        kissStreak: 0,
        streakExpiresAtMs: null,
        petCount: 0,
      },
    };

    const view = await mount(
      createElement(CharacterInspectorCard, {
        viewModel: vm,
        onClose: vi.fn(),
        onChangeMood: vi.fn(),
        onClearMood: vi.fn(),
      }),
    );
    try {
      const moodSection = document.querySelector<HTMLElement>('[data-testid="inspector-ephemeral-mood"]')!;
      const statusParagraph = [...moodSection.querySelectorAll('p')].find((p) =>
        p.textContent?.includes('From today'),
      );
      expect(statusParagraph).toBeDefined();
      const cls = tokens(statusParagraph);
      expect(cls.has('truncate')).toBe(false);
      expect(cls.has('break-words')).toBe(true);
      expect(cls.has('leading-snug')).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('QA-08: allows JournalDashboard and WorkoutRunner titles to wrap to two lines', async () => {
    vi.stubGlobal('fetch', async () => Response.json([]));

    const journalView = await mount(
      createElement(JournalDashboard, {
        mode: 'partner',
        viewerId: ME_ID,
        spaceId: SPACE_ID,
        targetUserId: PARTNER_A_ID,
        nickname: 'Constellation Keeper',
        onClose: vi.fn(),
      }),
    );
    try {
      const heading = document.querySelector<HTMLElement>('[data-testid="journal-dashboard"] h1');
      expect(heading?.textContent).toBe("Constellation Keeper's Journal");
      const cls = tokens(heading);
      expect(cls.has('truncate')).toBe(false);
      expect(cls.has('line-clamp-2')).toBe(true);
      expect(cls.has('break-words')).toBe(true);
    } finally {
      await journalView.unmount();
    }

    const workout: ActiveWorkoutState = {
      id: 'w1',
      programId: null,
      sessionId: null,
      sessionName: 'Upper Body Strength & Hypertrophy Day 1',
      startedAtMs: Date.now() - 60_000,
      exercises: [],
      notes: '',
      restTimer: null,
    };
    const workoutView = await mount(
      createElement(WorkoutRunner, {
        workout,
        update: vi.fn(),
        onFinish: vi.fn(),
        onDiscard: vi.fn(),
        exit: createElement('button', { type: 'button' }, 'Back'),
      }),
    );
    try {
      const heading = workoutView.container.querySelector<HTMLElement>('header h1');
      expect(heading?.textContent).toBe(workout.sessionName);
      const cls = tokens(heading);
      expect(cls.has('truncate')).toBe(false);
      expect(cls.has('line-clamp-2')).toBe(true);
      expect(cls.has('break-words')).toBe(true);
    } finally {
      await workoutView.unmount();
    }
  });

  it('QA-09: shows two lines of exercises on Gym TrainView session cards', async () => {
    const gym: GymState = {
      ...EMPTY_GYM,
      programs: [{ id: 'p1', name: 'Upper / Lower', description: '', isActive: true }],
      sessions: [{ id: 's1', programId: 'p1', name: 'Upper 1', sortOrder: 0 }],
      exercises: [
        { id: 'e1', sessionId: 's1', name: 'Bench Press', targetSets: 3, targetReps: '8-10', restSeconds: 90, sortOrder: 0, notes: '' },
        { id: 'e2', sessionId: 's1', name: 'Incline Dumbbell Press', targetSets: 3, targetReps: '10-12', restSeconds: 90, sortOrder: 1, notes: '' },
        { id: 'e3', sessionId: 's1', name: 'Cable Row', targetSets: 3, targetReps: '10-12', restSeconds: 90, sortOrder: 2, notes: '' },
        { id: 'e4', sessionId: 's1', name: 'Lateral Raise', targetSets: 3, targetReps: '12-15', restSeconds: 60, sortOrder: 3, notes: '' },
      ],
    };

    const view = await mount(
      createElement(TrainView, {
        gym,
        write: vi.fn(),
        onStart: vi.fn(),
        onOpenPrograms: vi.fn(),
      }),
    );
    try {
      const exerciseList = [...view.container.querySelectorAll('p')].find((p) =>
        p.textContent?.includes('Bench Press, Incline Dumbbell Press'),
      );
      expect(exerciseList).toBeDefined();
      const cls = tokens(exerciseList);
      expect(cls.has('truncate')).toBe(false);
      expect(cls.has('line-clamp-2')).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});

describe('LIT-136: Phone touch targets, Wardrobe layout, and Gym placeholders', () => {
  it('QA-27: raises shared ui.tsx primitives to 44px below sm while preserving desktop sizing', async () => {
    expect(QUIET_BUTTON.split(/\s+/)).toContain('min-h-10');
    expect(QUIET_BUTTON.split(/\s+/)).toContain('max-sm:min-h-11');
    // Desktop callers can still request a larger minimum height.
    expect(QUIET_BUTTON.split(/\s+/)).not.toContain('sm:min-h-10');

    const view = await mount(
      createElement(
        'div',
        null,
        createElement(Tabs, {
          label: 'Text tabs',
          items: [
            { id: 'a', label: 'Alpha' },
            { id: 'b', label: 'Beta' },
          ],
          value: 'a',
          onChange: vi.fn(),
        }),
        createElement(Choices, {
          label: 'Level',
          items: [
            { id: 'low', label: 'Low' },
            { id: 'high', label: 'High' },
          ],
          value: 'low',
          onChange: vi.fn(),
        }),
        createElement(DeleteButton, {
          label: 'Delete item',
          icon: createElement('span', null, 'x'),
          onDelete: vi.fn(),
        }),
      ),
    );
    try {
      for (const tab of view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
        const cls = tokens(tab);
        expect(cls.has('h-11')).toBe(true);
        expect(cls.has('sm:h-9')).toBe(true);
      }

      const choiceGroup = view.container.querySelector('[role="group"][aria-label="Level"]')!;
      for (const btn of choiceGroup.querySelectorAll<HTMLButtonElement>('button')) {
        const cls = tokens(btn);
        expect(cls.has('h-11')).toBe(true);
        expect(cls.has('sm:h-9')).toBe(true);
      }

      await click(byLabel('Delete item'));
      const confirmBtn = byLabel('Confirm: Delete item');
      expect(confirmBtn).not.toBeNull();
      const confirmCls = tokens(confirmBtn);
      expect(confirmCls.has('h-11')).toBe(true);
      expect(confirmCls.has('sm:h-9')).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('QA-27: raises CheckIn, Cycle, Trips, JournalHistory, and JournalCalendar controls to 44px below sm', async () => {
    const checkinView = await mount(createElement(CheckInPanel));
    try {
      for (let level = 1; level <= 5; level += 1) {
        const cls = tokens(byLabel(`${level} of 5`));
        expect(cls.has('h-11')).toBe(true);
        expect(cls.has('sm:h-10')).toBe(true);
      }
    } finally {
      await checkinView.unmount();
    }

    const cycleView = await mount(createElement(CyclePanel));
    try {
      await click(button('Log a period'));
      const symptomGroup = byLabel('Symptoms')!;
      const symptomButtons = [...symptomGroup.querySelectorAll<HTMLButtonElement>('button')];
      expect(symptomButtons.length).toBeGreaterThan(0);
      for (const btn of symptomButtons) {
        const cls = tokens(btn);
        expect(cls.has('h-11')).toBe(true);
        expect(cls.has('sm:h-9')).toBe(true);
      }
    } finally {
      await cycleView.unmount();
    }

    await useLifeStore.getState().createTrip({
      title: 'Coastal trip',
      destination: 'Coast',
      start_date: null,
      end_date: null,
      status: 'idea',
      notes: null,
      checklist: [{ id: 'c1', text: 'Pack umbrella', done: false }],
    });
    const tripsView = await mount(createElement(TripsPanel));
    try {
      const checkbox = tripsView.container.querySelector<HTMLButtonElement>('[role="checkbox"]');
      expect(checkbox).not.toBeNull();
      const cls = tokens(checkbox);
      expect(cls.has('min-h-11')).toBe(true);
      expect(cls.has('sm:min-h-10')).toBe(true);
    } finally {
      await tripsView.unmount();
    }

    const historyView = await mount(
      createElement(JournalHistory, {
        mode: 'self',
        entries: [
          {
            id: 'j1',
            user_id: ME_ID,
            space_id: SPACE_ID,
            entry_date: '2026-12-28',
            title: 'Quiet day',
            body: 'Walked in the park.',
            tags: ['walk', 'calm'],
            is_shared: false,
            created_at: '2026-12-28T10:00:00.000Z',
            updated_at: '2026-12-28T10:00:00.000Z',
          },
        ],
        historyStatus: 'ready',
        historyError: null,
        revoked: false,
        loadingMore: false,
        loadingAllForSearch: false,
        hasMore: false,
        selectedDay: '2026-12-28',
        selectedMonth: null,
        partnerPrivateOnlyDay: false,
        search: '',
        activeTag: null,
        headingRef: { current: null },
        onSearchChange: vi.fn(),
        onTagChange: vi.fn(),
        onClearDateFilter: vi.fn(),
        onLoadMore: vi.fn(),
        onEnsureAllLoaded: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    try {
      const showAllCls = tokens(button('Show all entries'));
      expect(showAllCls.has('min-h-11')).toBe(true);
      expect(showAllCls.has('sm:min-h-10')).toBe(true);

      const tagGroup = byLabel('Filter by tag')!;
      for (const btn of tagGroup.querySelectorAll<HTMLButtonElement>('button')) {
        const cls = tokens(btn);
        expect(cls.has('min-h-11')).toBe(true);
        expect(cls.has('sm:min-h-9')).toBe(true);
      }
    } finally {
      await historyView.unmount();
    }

    const yearView = await mount(
      createElement(JournalYearCalendar, {
        mode: 'self',
        year: 2026,
        initialMonth: 12,
        todayKey: '2026-12-28',
        overview: { days: new Map(), totalEntries: 0, sharedCount: 0, privateDayCount: 0 },
        selectedDay: null,
        onChangeYear: vi.fn(),
        onJumpToday: vi.fn(),
        onSelectMonth: vi.fn(),
        onSelectDay: vi.fn(),
      }),
    );
    try {
      const compactDay = yearView.container.querySelector<HTMLButtonElement>('button[data-day="2026-12-28"]');
      expect(compactDay).not.toBeNull();
      const cls = tokens(compactDay);
      expect(cls.has('h-11')).toBe(true);
      expect(cls.has('sm:h-9')).toBe(true);
    } finally {
      await yearView.unmount();
    }
  });

  it('QA-28 & QA-29: enforces 44px phone targets and max-height:700px preview hide in WardrobeSheet + PartnerRename', async () => {
    const members: SpaceMemberSummary[] = [
      {
        userId: PARTNER_A_ID,
        role: 'member',
        joinedAt: '2026-01-01T00:00:00Z',
        displayName: 'Member One',
        outfit: { ...DEFAULT_OUTFIT },
        outfitRev: 1,
        online: true,
      },
      {
        userId: PARTNER_B_ID,
        role: 'member',
        joinedAt: '2026-01-02T00:00:00Z',
        displayName: 'Member Two',
        outfit: { ...DEFAULT_OUTFIT },
        outfitRev: 1,
        online: false,
      },
    ];
    const session: CoupleSession = {
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: ME_ID,
      partnerUserId: PARTNER_A_ID,
      partnerNickname: 'Member One',
      spawnIndex: 0,
      worlds: [],
      localOutfit: { ...DEFAULT_OUTFIT },
      partnerOutfit: { ...DEFAULT_OUTFIT },
      wardrobes: {},
      spaceMembers: members,
      outfitRevs: {},
    };
    useWorldStore.getState().hydrateSession(session);

    const view = await mount(createElement(WardrobeSheet, { onClose: vi.fn() }));
    try {
      // QA-29: preview hides at max-height:700px (covers iPhone SE 375x667) with matching tab spacing.
      const preview = document.querySelector<HTMLElement>('[aria-label="Live avatar outfit preview"]')!;
      const previewSection = preview.closest('div')?.parentElement;
      expect(previewSection).not.toBeNull();
      expect(tokens(previewSection).has('[@media(max-height:700px)]:hidden')).toBe(true);
      expect(tokens(previewSection).has('[@media(max-height:600px)]:hidden')).toBe(false);

      const tabsWrapper = document.querySelector('[role="tablist"][aria-label="Wardrobe categories"]')?.parentElement;
      expect(tokens(tabsWrapper).has('[@media(max-height:700px)]:mt-2')).toBe(true);
      expect(tokens(tabsWrapper).has('[@media(max-height:600px)]:mt-2')).toBe(false);

      // QA-28: target switcher & rename icon button are 44px on phones.
      const renameBtn = byLabel('Rename Member One')!;
      expect(tokens(renameBtn).has('w-11')).toBe(true);
      expect(tokens(renameBtn).has('sm:w-10')).toBe(true);
      const pill = renameBtn.parentElement?.parentElement;
      expect(tokens(pill).has('h-[46px]')).toBe(true);
      expect(tokens(pill).has('sm:h-10')).toBe(true);

      // Wardrobe category tabs, Avatar style buttons, and Hair style buttons are 44px on phones.
      for (const tab of document.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
        expect(tokens(tab).has('h-11')).toBe(true);
        expect(tokens(tab).has('sm:h-10')).toBe(true);
        expect(tokens(tab).has('min-w-11')).toBe(true);
      }
      for (const btn of byLabel('Avatar style')!.querySelectorAll<HTMLButtonElement>('button')) {
        expect(tokens(btn).has('h-11')).toBe(true);
        expect(tokens(btn).has('sm:h-9')).toBe(true);
      }
      const hairStyleBtn = button('High Bun');
      expect(tokens(hairStyleBtn).has('h-11')).toBe(true);
      expect(tokens(hairStyleBtn).has('sm:h-10')).toBe(true);

      // Switch to partner to inspect member chips.
      await click(byLabel('Dress Member One'));
      const memberGroup = byLabel('Choose member to dress')!;
      for (const chip of memberGroup.querySelectorAll<HTMLButtonElement>('button')) {
        expect(tokens(chip).has('h-11')).toBe(true);
        expect(tokens(chip).has('sm:h-7')).toBe(true);
      }

      // Open PartnerRenameForm -> Save and Cancel are 44x44px on phones and 32x32px on sm+.
      await click(byLabel('Rename Member One'));
      for (const actionLabel of ['Save', 'Cancel']) {
        const cls = tokens(byLabel(actionLabel));
        expect(cls.has('h-11')).toBe(true);
        expect(cls.has('w-11')).toBe(true);
        expect(cls.has('sm:h-8')).toBe(true);
        expect(cls.has('sm:w-8')).toBe(true);
      }
    } finally {
      await view.unmount();
    }
  });

  it('QA-28: enforces 44px phone targets and wrapping swatches in BuildModeDrawer and PetsDrawer', async () => {
    useBuildStore.getState().enter();
    useBuildStore.getState().selectCatalogItem('lp2_linen_sofa');

    const buildView = await mount(createElement(BuildModeDrawer, { onClose: vi.fn() }));
    try {
      const doneBtn = button('Done');
      expect(tokens(doneBtn).has('min-h-11')).toBe(true);
      expect(tokens(doneBtn).has('sm:min-h-10')).toBe(true);

      const colorGroup = byLabel('Color')!;
      expect(tokens(colorGroup).has('flex-wrap')).toBe(true);
      expect(tokens(colorGroup).has('shrink-0')).toBe(false);

      const swatches = [...colorGroup.querySelectorAll<HTMLButtonElement>('button')];
      expect(swatches.length).toBeGreaterThanOrEqual(3);
      for (const swatch of swatches) {
        const cls = tokens(swatch);
        expect(cls.has('h-11')).toBe(true);
        expect(cls.has('w-11')).toBe(true);
        expect(cls.has('sm:h-10')).toBe(true);
        expect(cls.has('sm:w-8')).toBe(true);
      }
    } finally {
      await buildView.unmount();
    }

    usePetStore.setState({
      pets: [
        {
          id: 'pet-responsive-1',
          space_id: 'local',
          species_id: 'cat',
          species: 'cat',
          variant: 'ginger-marmalade',
          name: 'Mochi',
          appearance: {},
          home_world_id: null,
          world_id: null,
          following_user_id: null,
          affection: 50,
          last_cared_at: null,
          created_at: '2026-12-28T12:00:00Z',
          x: 23.6,
          y: 17.8,
          mood: 'happy',
          energy: 80,
          last_petted_at: null,
          created_by: null,
          dying_at: null,
          death_reason: null,
          killed_by: null,
          death_x: null,
          death_y: null,
          death_seq: null,
        },
      ],
    });
    const petsView = await mount(createElement(PetsDrawer, { onClose: vi.fn() }));
    try {
      await click(byLabel('Edit Mochi'));
      const coatSwatches = [...document.querySelectorAll<HTMLButtonElement>('[data-coat-id]')];
      expect(coatSwatches.length).toBeGreaterThan(0);
      for (const swatch of coatSwatches) {
        const cls = tokens(swatch);
        expect(cls.has('h-11')).toBe(true);
        expect(cls.has('w-11')).toBe(true);
        expect(cls.has('sm:h-10')).toBe(true);
        expect(cls.has('sm:w-10')).toBe(true);
      }

      const killBtn = byLabel('Kill Mochi')!;
      expect(tokens(killBtn).has('min-h-11')).toBe(true);
      expect(tokens(killBtn).has('sm:min-h-10')).toBe(true);

      await click(killBtn);
      const confirmKillBtn = byLabel('Confirm kill Mochi')!;
      expect(tokens(confirmKillBtn).has('min-h-11')).toBe(true);
      expect(tokens(confirmKillBtn).has('sm:min-h-10')).toBe(true);
    } finally {
      await petsView.unmount();
    }
  });

  it('QA-30: uses concise placeholders in ProgramBuilder session and exercise forms', async () => {
    const emptyProgramGym: GymState = {
      ...EMPTY_GYM,
      programs: [{ id: 'p1', name: 'Strength', description: '', isActive: true }],
      sessions: [],
      exercises: [],
    };
    const openProgram = (root: ParentNode) =>
      [...root.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
        el.textContent?.includes('Strength'),
      ) ?? null;

    const emptyView = await mount(
      createElement(ProgramBuilder, { gym: emptyProgramGym, write: vi.fn() }),
    );
    try {
      await click(openProgram(emptyView.container));
      const sessionInput = byLabel('New session name') as HTMLInputElement | null;
      expect(sessionInput?.placeholder).toBe('First session');
    } finally {
      await emptyView.unmount();
    }

    const withSessionGym: GymState = {
      ...emptyProgramGym,
      sessions: [{ id: 's1', programId: 'p1', name: 'Upper 1', sortOrder: 0 }],
    };
    const sessionView = await mount(
      createElement(ProgramBuilder, { gym: withSessionGym, write: vi.fn() }),
    );
    try {
      await click(openProgram(sessionView.container));
      await click(button('Add exercise'));
      const notesInput = sessionView.container.querySelector<HTMLInputElement>('input[name="notes"]');
      expect(notesInput?.placeholder).toBe('Bench on hole 4');
    } finally {
      await sessionView.unmount();
    }
  });
});
