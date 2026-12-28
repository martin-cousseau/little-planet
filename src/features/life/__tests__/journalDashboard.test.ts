// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JournalEntry, JournalOverviewRow } from '@/lib/supabase/client';
import { DEFAULT_OUTFIT, useWorldStore, type CoupleSession, type SpaceMemberSummary } from '@/store/worldStore';
import { byLabel, button, click, mount, press } from '../../shared/__tests__/dom';
import { useFeatureUi } from '../../shared/featureUi';
import { JournalDashboard, type JournalDashboardProps } from '../JournalDashboard';
import { formatMonthTitle, monthFromDateKey } from '../journalCalendar';
import { LifeModulesDrawer } from '../LifeModulesDrawer';
import { useLifeStore } from '../lifeStore';
import { today } from '../panelKit';

interface ProxyCall {
  action?: string;
  method?: string;
  table?: string;
  name?: string;
  args?: Record<string, unknown>;
  beforeDate?: string;
  filters?: { column: string; op: string; value: unknown }[];
  offset?: number;
  limit?: number;
}

function makeEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: crypto.randomUUID(),
    user_id: crypto.randomUUID(),
    space_id: crypto.randomUUID(),
    entry_date: today(),
    title: 'Sample title',
    body: 'Sample journal entry text.',
    tags: [],
    is_shared: false,
    created_at: '2026-12-28T10:00:00.000Z',
    updated_at: '2026-12-28T10:00:00.000Z',
    ...overrides,
  };
}

function stubJournalServer(options: {
  overviewRows?: (call: ProxyCall) => JournalOverviewRow[] | Promise<JournalOverviewRow[]>;
  historyRows?: (call: ProxyCall) => JournalEntry[] | Promise<JournalEntry[]>;
  overviewStatus?: number;
  historyStatus?: number;
}) {
  const calls: ProxyCall[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const call = JSON.parse(init.body as string) as ProxyCall;
    calls.push(call);
    if (call.action === 'rpc' && call.name === 'get_member_journal_overview') {
      if (options.overviewStatus && options.overviewStatus >= 400) {
        return Response.json(
          { error: { message: 'Failed' } },
          { status: options.overviewStatus },
        );
      }
      const rows = (await options.overviewRows?.(call)) ?? [];
      const paged = call.beforeDate
        ? rows.filter((row) => row.out_entry_date < call.beforeDate!)
        : rows;
      return Response.json(paged);
    }
    if (call.action === 'rest' && call.table === 'journal_entries' && call.method === 'select') {
      if (options.historyStatus && options.historyStatus >= 400) {
        return Response.json(
          { error: { message: 'Failed' } },
          { status: options.historyStatus },
        );
      }
      const rows = (await options.historyRows?.(call)) ?? [];
      return Response.json(rows);
    }
    return Response.json([]);
  });
  return calls;
}

function dialog(): HTMLDialogElement | null {
  return document.querySelector<HTMLDialogElement>('[data-testid="journal-dashboard"]');
}

function legendText(): string[] {
  const legend = document.querySelector('[aria-label="Calendar legend"]');
  return [...(legend?.querySelectorAll('li') ?? [])].map((li) => li.textContent?.trim() ?? '');
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  useLifeStore.getState().reset();
  useFeatureUi.getState().close();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('JournalDashboard (self mode)', () => {
  it('renders fullscreen My Journal with totals, current-month calendar, self legend, shared badge, and zero edit/delete buttons', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const todayKey = today();
    const monthPrefix = todayKey.slice(0, 7);
    const sharedDate = `${monthPrefix}-04`;
    const privateDate = `${monthPrefix}-02`;

    const entries: JournalEntry[] = [
      makeEntry({
        id: 'b-shared',
        user_id: viewerId,
        space_id: spaceId,
        entry_date: sharedDate,
        title: 'Sunlit walk',
        body: 'Shared reflection with tea.',
        tags: ['walk'],
        is_shared: true,
        created_at: `${sharedDate}T14:00:00.000Z`,
      }),
      makeEntry({
        id: 'a-private',
        user_id: viewerId,
        space_id: spaceId,
        entry_date: privateDate,
        title: 'Quiet evening',
        body: 'Private thought only for me.',
        tags: ['quiet'],
        is_shared: false,
        created_at: `${privateDate}T20:00:00.000Z`,
      }),
    ];

    stubJournalServer({
      overviewRows: () => [
        { out_entry_date: sharedDate, out_status: 'shared', out_total_entries: 2, out_shared_count: 1 },
        { out_entry_date: privateDate, out_status: 'private', out_total_entries: 2, out_shared_count: 1 },
      ],
      historyRows: (call) => {
        const dayFilter = call.filters?.find((f) => f.column === 'entry_date' && f.op === 'eq');
        if (dayFilter) return entries.filter((e) => e.entry_date === dayFilter.value);
        return entries;
      },
    });

    const view = await mount(
      createElement(JournalDashboard, {
        mode: 'self',
        viewerId,
        spaceId,
        targetUserId: viewerId,
        nickname: 'Sunbeam',
        onClose: vi.fn(),
      }),
    );

    try {
      const modal = dialog()!;
      expect(modal).not.toBeNull();
      expect(modal.querySelector('h1')?.textContent).toBe('My Journal');

      // Summary pills reflect RPC totals.
      const summary = modal.querySelector('[aria-label="Journal summary"]')?.textContent ?? '';
      expect(summary).toContain('2 entries');
      expect(summary).toContain('1 shared');

      // Current device month is rendered with 7 weekday headers.
      const expectedMonthTitle = formatMonthTitle(monthFromDateKey(todayKey));
      expect(modal.textContent).toContain(expectedMonthTitle);
      expect(modal.querySelectorAll('th')).toHaveLength(7);

      // Exact self legend labels.
      expect(legendText()).toEqual(['Entered', 'Shared', 'Not entered']);

      // Reverse-chronological cards with Shared badge ONLY on shared entry.
      const cards = [...modal.querySelectorAll('article')];
      expect(cards).toHaveLength(2);
      expect(cards[0]?.textContent).toContain('Sunlit walk');
      expect(cards[0]?.textContent).toContain('Shared');
      expect(cards[1]?.textContent).toContain('Quiet evening');
      expect(cards[1]?.textContent).not.toContain('Shared');

      // Zero edit, delete, or share-mutation buttons anywhere in history.
      const historySection = modal.querySelector('[aria-label="Journal history"]')!;
      const historyButtons = [...historySection.querySelectorAll('button')];
      for (const btn of historyButtons) {
        const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`.toLowerCase();
        expect(text).not.toMatch(/edit|delete|remove|trash|unshare|share/);
      }
      expect(cards.flatMap((c) => [...c.querySelectorAll('button')])).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it('opens a scrollable 12-month yearly view when clicking the calendar, and filters history on month/day tap', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const todayKey = today();
    const currentYear = Number(todayKey.slice(0, 4));
    const janDay = `${currentYear}-01-15`;
    const marDay = `${currentYear}-03-20`;

    const allEntries = [
      makeEntry({ id: 'mar', user_id: viewerId, space_id: spaceId, entry_date: marDay, title: 'March entry', is_shared: true }),
      makeEntry({ id: 'jan', user_id: viewerId, space_id: spaceId, entry_date: janDay, title: 'January entry', is_shared: false }),
    ];

    stubJournalServer({
      overviewRows: () => [
        { out_entry_date: marDay, out_status: 'shared', out_total_entries: 2, out_shared_count: 1 },
        { out_entry_date: janDay, out_status: 'private', out_total_entries: 2, out_shared_count: 1 },
      ],
      historyRows: (call) => {
        const dayEq = call.filters?.find((f) => f.column === 'entry_date' && f.op === 'eq');
        const gte = call.filters?.find((f) => f.column === 'entry_date' && f.op === 'gte');
        const lt = call.filters?.find((f) => f.column === 'entry_date' && f.op === 'lt');
        if (dayEq) return allEntries.filter((e) => e.entry_date === dayEq.value);
        if (gte && lt) {
          return allEntries.filter(
            (e) => e.entry_date >= String(gte.value) && e.entry_date < String(lt.value),
          );
        }
        return allEntries;
      },
    });

    const view = await mount(
      createElement(JournalDashboard, {
        mode: 'self',
        viewerId,
        spaceId,
        targetUserId: viewerId,
        nickname: 'Sunbeam',
        onClose: vi.fn(),
      }),
    );

    try {
      // Clicking the month calendar card surface opens the scrollable 12-month yearly view.
      const monthCard = document.querySelector<HTMLElement>('[data-testid="journal-month-calendar"]')!;
      await click(monthCard);

      const yearContainer = document.querySelector<HTMLElement>('[data-testid="journal-year-calendar"]')!;
      expect(yearContainer).not.toBeNull();
      expect(yearContainer.className).toContain('lp-journal-scroll');
      const monthSections = yearContainer.querySelectorAll('section[data-month]');
      expect(monthSections).toHaveLength(12);
      expect(legendText()).toEqual(['Entered', 'Shared', 'Not entered']);

      // Tapping January heading filters history to January and returns to dashboard.
      await click(byLabel(`Open ${formatMonthTitle({ year: currentYear, month: 1 })}`));
      expect(document.querySelector('[data-testid="journal-year-calendar"]')).toBeNull();
      expect(document.querySelectorAll('article')).toHaveLength(1);
      expect(document.querySelector('article')?.textContent).toContain('January entry');

      // Show all entries restores complete history.
      await click(button('Show all entries'));
      expect(document.querySelectorAll('article')).toHaveLength(2);

      // Open year view via "View year" button and tap a specific day (March 20).
      await click(byLabel(`View ${currentYear} calendar`));
      const marchDayBtn = document.querySelector<HTMLButtonElement>(`button[data-day="${marDay}"]`)!;
      expect(marchDayBtn.dataset.status).toBe('shared');
      await click(marchDayBtn);

      expect(document.querySelector('[data-testid="journal-year-calendar"]')).toBeNull();
      expect(document.querySelectorAll('article')).toHaveLength(1);
      expect(document.querySelector('article')?.textContent).toContain('March entry');
    } finally {
      await view.unmount();
    }
  });
});

describe('JournalDashboard (partner mode, privacy, errors, and lifecycle)', () => {
  it('shows dynamic partner title, partner legend, shared entries only, private-day empty state without extra content fetch, and zero edit/delete buttons', async () => {
    const viewerId = crypto.randomUUID();
    const partnerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const todayKey = today();
    const monthPrefix = todayKey.slice(0, 7);
    const sharedDate = `${monthPrefix}-05`;
    const privateDate = `${monthPrefix}-03`;

    const sharedEntry = makeEntry({
      id: 'partner-shared',
      user_id: partnerId,
      space_id: spaceId,
      entry_date: sharedDate,
      title: 'Shared note from partner',
      body: 'Thinking of our cozy loft.',
      is_shared: true,
    });

    const calls = stubJournalServer({
      overviewRows: () => [
        { out_entry_date: sharedDate, out_status: 'shared', out_total_entries: null, out_shared_count: 1 },
        { out_entry_date: privateDate, out_status: 'private', out_total_entries: null, out_shared_count: 1 },
      ],
      historyRows: () => [sharedEntry],
    });

    const view = await mount(
      createElement(JournalDashboard, {
        mode: 'partner',
        viewerId,
        spaceId,
        targetUserId: partnerId,
        nickname: 'Starlight',
        onClose: vi.fn(),
      }),
    );

    try {
      const modal = dialog()!;
      expect(modal.querySelector('h1')?.textContent).toBe("Starlight's Journal");

      // Summary pills show shared entries and private days (never private entry total).
      const summary = modal.querySelector('[aria-label="Journal summary"]')?.textContent ?? '';
      expect(summary).toContain('1 shared entry');
      expect(summary).toContain('1 private day');

      // Exact partner legend labels.
      expect(legendText()).toEqual([
        'Entered (shared)',
        'Not shared / Private',
        'Not entered',
      ]);

      // History shows shared entry only and zero mutation buttons.
      const cards = [...modal.querySelectorAll('article')];
      expect(cards).toHaveLength(1);
      expect(cards[0]?.textContent).toContain('Shared note from partner');
      expect(cards[0]?.querySelectorAll('button')).toHaveLength(0);

      // Selecting a private-only partner day shows explanatory message WITHOUT firing a history request.
      const historyCallsBefore = calls.filter(
        (c) => c.action === 'rest' && c.table === 'journal_entries',
      ).length;
      const privateDayBtn = modal.querySelector<HTMLButtonElement>(`button[data-day="${privateDate}"]`)!;
      expect(privateDayBtn.dataset.status).toBe('private');
      await click(privateDayBtn);

      const historyCallsAfter = calls.filter(
        (c) => c.action === 'rest' && c.table === 'journal_entries',
      ).length;
      expect(historyCallsAfter).toBe(historyCallsBefore);
      expect(modal.textContent).toContain(
        'There’s an entry on this day, but it hasn’t been shared.',
      );
    } finally {
      await view.unmount();
    }
  });

  it('shows calm empty state when partner has no shared entries and rejects invalid unshared rows from mock', async () => {
    const viewerId = crypto.randomUUID();
    const partnerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();

    stubJournalServer({
      overviewRows: () => [],
      historyRows: () => [],
    });

    const emptyView = await mount(
      createElement(JournalDashboard, {
        mode: 'partner',
        viewerId,
        spaceId,
        targetUserId: partnerId,
        nickname: 'Starlight',
        onClose: vi.fn(),
      }),
    );
    try {
      expect(dialog()?.textContent).toContain('No shared entries yet.');
    } finally {
      await emptyView.unmount();
    }

    // Defensive client validation rejects any unshared partner row before rendering.
    stubJournalServer({
      overviewRows: () => [],
      historyRows: () => [
        makeEntry({
          user_id: partnerId,
          space_id: spaceId,
          title: 'LEAKED PRIVATE TITLE',
          body: 'LEAKED PRIVATE BODY',
          is_shared: false,
        }),
      ],
    });

    const invalidView = await mount(
      createElement(JournalDashboard, {
        mode: 'partner',
        viewerId,
        spaceId,
        targetUserId: partnerId,
        nickname: 'Starlight',
        onClose: vi.fn(),
      }),
    );
    try {
      expect(dialog()?.textContent).not.toContain('LEAKED PRIVATE TITLE');
      expect(dialog()?.textContent).not.toContain('LEAKED PRIVATE BODY');
      expect(dialog()?.textContent).toContain('We couldn’t load this journal. Please try again.');
    } finally {
      await invalidView.unmount();
    }
  });

  it('does not show fake empty calendar while loading, shows retry on RPC error, and keeps calendar visible on history error', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const todayKey = today();

    let resolveOverview!: (rows: JournalOverviewRow[]) => void;
    stubJournalServer({
      overviewRows: () =>
        new Promise<JournalOverviewRow[]>((resolve) => {
          resolveOverview = resolve;
        }),
      historyRows: () => [],
    });

    const loadingView = await mount(
      createElement(JournalDashboard, {
        mode: 'self',
        viewerId,
        spaceId,
        targetUserId: viewerId,
        nickname: 'Sunbeam',
        onClose: vi.fn(),
      }),
    );
    try {
      expect(dialog()?.textContent).toContain('Loading calendar…');
      expect(dialog()?.querySelectorAll('button[data-day]')).toHaveLength(0);
      await act(async () => {
        resolveOverview([]);
      });
    } finally {
      await loadingView.unmount();
    }

    // RPC error shows retry; history error keeps independently loaded calendar visible.
    stubJournalServer({
      overviewStatus: 500,
      historyRows: () => [],
    });
    const rpcErrView = await mount(
      createElement(JournalDashboard, {
        mode: 'self',
        viewerId,
        spaceId,
        targetUserId: viewerId,
        nickname: 'Sunbeam',
        onClose: vi.fn(),
      }),
    );
    try {
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
        'We couldn’t load this journal. Please try again.',
      );
      expect(button('Try again')).not.toBeNull();
    } finally {
      await rpcErrView.unmount();
    }

    stubJournalServer({
      overviewRows: () => [
        { out_entry_date: todayKey, out_status: 'shared', out_total_entries: 1, out_shared_count: 1 },
      ],
      historyStatus: 500,
    });
    const historyErrView = await mount(
      createElement(JournalDashboard, {
        mode: 'self',
        viewerId,
        spaceId,
        targetUserId: viewerId,
        nickname: 'Sunbeam',
        onClose: vi.fn(),
      }),
    );
    try {
      expect(dialog()?.querySelector('[data-testid="journal-month-calendar"]')).not.toBeNull();
      expect(dialog()?.querySelector('[aria-label="Journal summary"]')?.textContent).toContain(
        '1 entry',
      );
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
        'We couldn’t load this journal. Please try again.',
      );
    } finally {
      await historyErrView.unmount();
    }
  });

  it('handles Escape hierarchy (year -> dashboard -> submenu) without closing LifeModulesDrawer and restores opener focus', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const worldId = crypto.randomUUID();
    const partner: SpaceMemberSummary = {
      userId: crypto.randomUUID(),
      role: 'member',
      joinedAt: '2026-01-01T00:00:00Z',
      displayName: 'Starlight',
      profileDisplayName: 'Starlight',
      outfit: { ...DEFAULT_OUTFIT },
      outfitRev: 0,
      online: false,
    };
    const session: CoupleSession = {
      spaceId,
      worldId,
      userId: viewerId,
      partnerUserId: partner.userId,
      partnerNickname: 'Sunbeam',
      spawnIndex: 0,
      worlds: [],
      localOutfit: { ...DEFAULT_OUTFIT },
      partnerOutfit: { ...DEFAULT_OUTFIT },
      wardrobes: {},
      spaceMembers: [partner],
      outfitRevs: {},
    };
    useWorldStore.getState().hydrateSession(session);
    stubJournalServer({ overviewRows: () => [], historyRows: () => [] });
    await useLifeStore.getState().hydrate({ spaceId, userId: viewerId, worldId });
    useFeatureUi.getState().open('life', 'journal');

    const onCloseDrawer = vi.fn();
    const view = await mount(createElement(LifeModulesDrawer, { onClose: onCloseDrawer }));
    try {
      const opener = button('Open my journal')!;
      opener.focus();
      await click(opener);
      expect(dialog()).not.toBeNull();

      // Open yearly view.
      await click(byLabel(`View ${today().slice(0, 4)} calendar`));
      expect(document.querySelector('[data-testid="journal-year-calendar"]')).not.toBeNull();

      // First Escape closes year view back to dashboard without closing Life drawer.
      await press('Escape');
      expect(document.querySelector('[data-testid="journal-year-calendar"]')).toBeNull();
      expect(dialog()).not.toBeNull();
      expect(onCloseDrawer).not.toHaveBeenCalled();

      // Second Escape closes dashboard back to submenu without closing Life drawer, restoring focus.
      await press('Escape');
      expect(dialog()).toBeNull();
      expect(onCloseDrawer).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(opener);
    } finally {
      await view.unmount();
    }
  });

  it('clears previous partner content immediately on partner switch or sign-out and ignores late responses after close', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const partnerA = crypto.randomUUID();
    const partnerB = crypto.randomUUID();

    let resolveBHistory!: (rows: JournalEntry[]) => void;
    stubJournalServer({
      overviewRows: (call) => {
        if (call.args?.p_target_user_id === partnerA) {
          return [{ out_entry_date: today(), out_status: 'shared', out_total_entries: null, out_shared_count: 1 }];
        }
        return [];
      },
      historyRows: (call) => {
        const userFilter = call.filters?.find((f) => f.column === 'user_id')?.value;
        if (userFilter === partnerA) {
          return [
            makeEntry({
              user_id: partnerA,
              space_id: spaceId,
              title: 'Partner A Secret Shared Note',
              is_shared: true,
            }),
          ];
        }
        return new Promise<JournalEntry[]>((resolve) => {
          resolveBHistory = resolve;
        });
      },
    });

    const container = document.body.appendChild(document.createElement('div'));
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(container);

    const renderProps = (props: JournalDashboardProps) =>
      act(async () => {
        root.render(createElement(JournalDashboard, props));
      });

    try {
      await renderProps({
        mode: 'partner',
        viewerId,
        spaceId,
        targetUserId: partnerA,
        nickname: 'Alpha',
        onClose: vi.fn(),
      });
      expect(dialog()?.textContent).toContain('Partner A Secret Shared Note');

      // Switch to partner B while B's history is still pending -> A's content disappears immediately.
      await renderProps({
        mode: 'partner',
        viewerId,
        spaceId,
        targetUserId: partnerB,
        nickname: 'Beta',
        onClose: vi.fn(),
      });
      expect(dialog()?.textContent).not.toContain('Partner A Secret Shared Note');
      expect(dialog()?.textContent).toContain('Loading entries…');

      // Unmount while B is still pending -> resolving late response must not throw or leak.
      await act(async () => {
        root.unmount();
      });
      await act(async () => {
        resolveBHistory([
          makeEntry({ user_id: partnerB, space_id: spaceId, title: 'Late B', is_shared: true }),
        ]);
      });
      expect(dialog()).toBeNull();
    } finally {
      container.remove();
    }
  });

  it('revalidates an open dashboard when document visibility returns to visible', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const calls = stubJournalServer({
      overviewRows: () => [],
      historyRows: () => [],
    });

    const view = await mount(
      createElement(JournalDashboard, {
        mode: 'self',
        viewerId,
        spaceId,
        targetUserId: viewerId,
        nickname: 'Sunbeam',
        onClose: vi.fn(),
      }),
    );
    try {
      const initialCalls = calls.length;
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(calls.length).toBeGreaterThan(initialCalls);
    } finally {
      await view.unmount();
    }
  });
});
