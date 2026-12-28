// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, click, mount } from '@/features/shared/__tests__/dom';
import { useWorldStore } from '@/store/worldStore';
import { AnalyticsDashboard } from '../AnalyticsDashboard';
import { makeCheckin, makeScope } from './fixtures';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-28T18:00:00Z'));
  useWorldStore.getState().resetStore();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useWorldStore.getState().resetStore();
});

describe('analytics loading lifecycle, cancellation, and recovery', () => {
  it('aborts unresolved requests on close and avoids re-downloading history on horizon switch', async () => {
    const scope = makeScope();
    useWorldStore.setState({ userId: scope.userId, spaceId: scope.spaceId });

    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {
        // stays unresolved until unmount aborts
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    expect(signals.length).toBeGreaterThanOrEqual(3);
    expect(signals.some((s) => s.aborted)).toBe(false);

    await view.unmount();
    expect(signals.every((s) => s.aborted)).toBe(true);

    // Horizon switching after initial load does not re-fetch checkins/journal/workouts
    const resolvedMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { afterId?: string };
      return Response.json({
        viewerId: scope.userId,
        spaceId: scope.spaceId,
        rows: payload.afterId ? [] : [],
        nextAfterId: null,
      });
    });
    vi.stubGlobal('fetch', resolvedMock);

    const view2 = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      const initialCalls = resolvedMock.mock.calls.length;
      await click(button('7D'));
      await click(button('90D'));
      await click(button('1Y'));
      await click(button('ALL'));
      expect(resolvedMock.mock.calls.length).toBe(initialCalls);
    } finally {
      await view2.unmount();
    }
  });

  it('preserves working sections on partial feed failure and recovers via Retry', async () => {
    const scope = makeScope();
    useWorldStore.setState({ userId: scope.userId, spaceId: scope.spaceId });

    let failJournal = true;
    const checkin = makeCheckin({ day: '2026-12-27', mood: 'radiant', energy: 5, sleepHours: 8 });

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { feed?: string; afterId?: string };
      if (payload.feed === 'journal' && failJournal) {
        return Response.json({ error: { message: 'Temporary error' } }, { status: 503 });
      }
      if (payload.afterId) {
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [],
          nextAfterId: null,
        });
      }
      const rows = payload.feed === 'checkins' ? [checkin] : [];
      return Response.json({
        viewerId: scope.userId,
        spaceId: scope.spaceId,
        rows,
        nextAfterId: rows[0]?.id ?? null,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      const dialog = document.querySelector('[data-testid="analytics-dashboard"]')!;
      // Working check-ins KPI still renders while journal shows Retry
      expect(dialog.textContent).toContain('8 h');
      expect(button('Retry')).not.toBeNull();

      failJournal = false;
      await click(button('Retry'));
      expect(dialog.textContent).toContain('Your journal activity will appear here after your first entry.');
    } finally {
      await view.unmount();
    }
  });

  it('clears all personal data immediately on 401/403 and revalidates when returning to foreground', async () => {
    const scope = makeScope();
    useWorldStore.setState({ userId: scope.userId, spaceId: scope.spaceId });

    let revokeNext = false;
    const checkin = makeCheckin({ day: '2026-12-27', mood: 'radiant', energy: 5, sleepHours: 7.5 });

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { feed?: string; afterId?: string };
      if (revokeNext) {
        return Response.json({ error: { message: 'Sign in required.' } }, { status: 401 });
      }
      if (payload.afterId) {
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [],
          nextAfterId: null,
        });
      }
      const rows = payload.feed === 'checkins' ? [checkin] : [];
      return Response.json({
        viewerId: scope.userId,
        spaceId: scope.spaceId,
        rows,
        nextAfterId: rows[0]?.id ?? null,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      const dialog = document.querySelector('[data-testid="analytics-dashboard"]')!;
      expect(dialog.textContent).toContain('7.5 h');

      // Foreground visibilitychange triggers revalidation; 401 clears data immediately!
      revokeNext = true;
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(dialog.textContent).not.toContain('7.5 h');
      expect(dialog.textContent).toContain('no longer active');
    } finally {
      await view.unmount();
    }
  });

  it('ignores late responses from a previous scope', async () => {
    const scopeA = makeScope();
    const scopeB = makeScope();
    useWorldStore.setState({ userId: scopeA.userId, spaceId: scopeA.spaceId });

    let resolveLateA: ((res: Response) => void) | null = null;
    const staleCheckin = makeCheckin({ day: '2026-12-27', mood: 'radiant', energy: 5, sleepHours: 9.2 });

    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { spaceId: string; feed?: string };
      if (payload.spaceId === scopeA.spaceId && payload.feed === 'checkins') {
        return new Promise<Response>((resolve) => {
          resolveLateA = resolve;
        });
      }
      return Promise.resolve(
        Response.json({
          viewerId: payload.spaceId === scopeA.spaceId ? scopeA.userId : scopeB.userId,
          spaceId: payload.spaceId,
          rows: [],
          nextAfterId: null,
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      await act(async () => {
        useWorldStore.setState({ userId: scopeB.userId, spaceId: scopeB.spaceId });
      });

      // Resolve late response from scope A after switching to scope B
      await act(async () => {
        resolveLateA?.(
          Response.json({
            viewerId: scopeA.userId,
            spaceId: scopeA.spaceId,
            rows: [staleCheckin],
            nextAfterId: null,
          }),
        );
      });

      const dialog = document.querySelector('[data-testid="analytics-dashboard"]')!;
      expect(dialog.textContent).not.toContain('9.2 h');
    } finally {
      await view.unmount();
    }
  });
});
