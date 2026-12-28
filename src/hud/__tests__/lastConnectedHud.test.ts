// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCharacterInspectorViewModel,
  CharacterInspectorCard,
} from '@/features/inspector';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { byLabel, mount } from '@/features/shared/__tests__/dom';
import { loadCoupleSession } from '@/lib/coupleSession';
import { DEFAULT_OUTFIT, useWorldStore, type CoupleSession } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';

const MIN = 60_000;
const HOUR = 60 * MIN;
const BASE_NOW = Date.parse('2026-12-28T18:00:00.000Z');
const SPACE_ID = '33333333-3333-4333-8333-333333333333';
const WORLD_ID = '44444444-4444-4444-8444-444444444444';
const ME_ID = '11111111-1111-4111-8111-111111111111';
const PARTNER_ID = '22222222-2222-4222-8222-222222222222';
const PARTNER_B_ID = '55555555-5555-4555-8555-555555555555';

function makeSession(overrides: Partial<CoupleSession> = {}): CoupleSession {
  return {
    spaceId: SPACE_ID,
    worldId: WORLD_ID,
    userId: ME_ID,
    partnerUserId: PARTNER_ID,
    partnerNickname: 'Star',
    partnerLastSeenAt: BASE_NOW - (3 * HOUR + 34 * MIN),
    spawnIndex: 0,
    worlds: [],
    localOutfit: { ...DEFAULT_OUTFIT },
    partnerOutfit: { ...DEFAULT_OUTFIT },
    wardrobes: {},
    ...overrides,
  };
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('EspressoHud last connected display', () => {
  it('shows last connected below Offline (and compact narrow sub-cue) with aria-label and ticks every 60s', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    useWorldStore.getState().hydrateSession(makeSession());
    useWorldStore.getState().setConnectionStatus('connected');

    const view = await mount(createElement(EspressoHud));
    try {
      const cue = document.querySelector<HTMLElement>('.lp-hud-partner-cue');
      expect(cue?.textContent).toContain('Offline');
      const lastConnectedEl = cue?.querySelector<HTMLElement>(
        '[data-testid="hud-partner-last-connected"]',
      );
      expect(lastConnectedEl?.textContent).toBe('3h34 ago');

      const compactEl = document.querySelector<HTMLElement>(
        '[data-testid="hud-partner-last-connected-compact"]',
      );
      expect(compactEl?.textContent).toBe('Seen 3h34 ago');
      expect(compactEl?.getAttribute('aria-hidden')).toBe('true');
      expect(compactEl?.className).toContain('text-[11px]');
      expect(compactEl?.className).toContain('leading-[1.2]');
      expect(compactEl?.className).not.toContain('/75');

      const partnerBtn = byLabel('Star: Offline, last connected 3h34 ago');
      expect(partnerBtn).not.toBeNull();

      // Advances automatically after 60s while offline.
      await act(async () => {
        vi.advanceTimersByTime(MIN);
      });
      expect(lastConnectedEl?.textContent).toBe('3h35 ago');
      expect(compactEl?.textContent).toBe('Seen 3h35 ago');
      expect(byLabel('Star: Offline, last connected 3h35 ago')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('uses "1 day and a half ago" in the wide cue and "Seen 1½ days ago" in the compact narrow sub-cue', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    useWorldStore
      .getState()
      .hydrateSession(makeSession({ partnerLastSeenAt: BASE_NOW - 40 * HOUR }));
    useWorldStore.getState().setConnectionStatus('connected');

    const view = await mount(createElement(EspressoHud));
    try {
      expect(
        document.querySelector('[data-testid="hud-partner-last-connected"]')?.textContent,
      ).toBe('1 day and a half ago');
      expect(
        document.querySelector('[data-testid="hud-partner-last-connected-compact"]')?.textContent,
      ).toBe('Seen 1½ days ago');
      expect(byLabel('Star: Offline, last connected 1 day and a half ago')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('hides last connected timestamp while still rendering labelled compact status when online, connecting, in Local demo, or when timestamp is missing/zero', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    // 1. Local demo mode (even if partner.lastSeenAt were non-null).
    useWorldStore.setState((state) => ({
      partner: { ...state.partner, online: false, lastSeenAt: BASE_NOW - 10 * MIN },
    }));
    const view = await mount(createElement(EspressoHud));
    try {
      expect(document.querySelector('[data-testid="hud-partner-last-connected"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="hud-partner-last-connected-compact"]'),
      ).toBeNull();
      const compactStatus = () =>
        document.querySelector<HTMLElement>('[data-testid="hud-partner-status-compact"]');
      expect(compactStatus()?.textContent).toBe('Local demo');
      expect(compactStatus()?.getAttribute('aria-hidden')).toBe('true');
      expect(compactStatus()?.className).toContain('text-[11px]');
      expect(compactStatus()?.className).not.toContain('/75');
      expect(byLabel('Partner: Local demo')).not.toBeNull();

      // 2. Signed in + Connecting.
      await act(async () => {
        useWorldStore.getState().hydrateSession(makeSession());
        useWorldStore.getState().setConnectionStatus('connecting');
      });
      expect(document.querySelector('[data-testid="hud-partner-last-connected"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="hud-partner-last-connected-compact"]'),
      ).toBeNull();
      expect(compactStatus()?.textContent).toBe('Connecting');
      expect(byLabel('Star: Connecting')).not.toBeNull();

      // 3. Signed in + Online.
      await act(async () => {
        useWorldStore.getState().setConnectionStatus('connected');
        useWorldStore.getState().setPartnerPresence({ online: true, activity: 'studying' });
      });
      expect(document.querySelector('[data-testid="hud-partner-last-connected"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="hud-partner-last-connected-compact"]'),
      ).toBeNull();
      expect(compactStatus()?.textContent).toBe('Studying');
      expect(byLabel('Star is online (Studying). Walk over.')).not.toBeNull();

      // 4. Signed in + Offline with null timestamp.
      await act(async () => {
        useWorldStore.getState().hydrateSession(makeSession({ partnerLastSeenAt: null }));
        useWorldStore.getState().setConnectionStatus('connected');
      });
      expect(document.querySelector('[data-testid="hud-partner-last-connected"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="hud-partner-last-connected-compact"]'),
      ).toBeNull();
      expect(compactStatus()?.textContent).toBe('Offline');
      expect(byLabel('Star: Offline')).not.toBeNull();

      // 5. Epoch 0 never renders "56 years ago".
      await act(async () => {
        useWorldStore.setState((state) => ({
          partner: { ...state.partner, online: false, lastSeenAt: 0 },
        }));
      });
      expect(document.querySelector('[data-testid="hud-partner-last-connected"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="hud-partner-last-connected-compact"]'),
      ).toBeNull();
      expect(compactStatus()?.textContent).toBe('Offline');
      expect(document.body.textContent).not.toContain('56 years ago');
    } finally {
      await view.unmount();
    }
  });

  it('keeps responsive container rules for wide cue, narrow sub-cue, and compact nickname leading in globals.css', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8');
    expect(css).toContain('.lp-hud-partner-subcue {\n    display: block;\n  }');
    expect(css).toContain('.lp-hud-nickname {\n    line-height: 1.15;\n  }');
    expect(css).toMatch(
      /@container identity \(min-width: 520px\)\s*\{[\s\S]*\.lp-hud-partner-cue\s*\{\s*display:\s*block;\s*\}[\s\S]*\.lp-hud-partner-subcue\s*\{\s*display:\s*none;\s*\}[\s\S]*\.lp-hud-nickname\s*\{\s*line-height:\s*inherit;\s*\}/,
    );
  });
});

describe('CharacterInspectorCard last connected display', () => {
  function partnerViewModel(online: boolean | null, lastSeenAt?: number | null) {
    return buildCharacterInspectorViewModel({
      target: 'partner',
      displayName: 'Star',
      online,
      lastSeenAt,
      outfit: { ...DEFAULT_OUTFIT },
      viewerUserId: ME_ID,
      partnerUserId: PARTNER_ID,
      today: '2026-12-28',
      data: { checkins: [], goals: [], gymSessions: [] },
    });
  }

  it('shows last connected below Offline when offline with a valid timestamp and ticks every 60s', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    const view = await mount(
      createElement(CharacterInspectorCard, {
        viewModel: partnerViewModel(false, BASE_NOW - (3 * HOUR + 34 * MIN)),
        onClose: () => {},
      }),
    );
    try {
      const dialog = document.querySelector('[role="dialog"]');
      expect(dialog?.textContent).toContain('Offline');
      const lastConnected = dialog?.querySelector<HTMLElement>(
        '[data-testid="inspector-last-connected"]',
      );
      expect(lastConnected?.textContent).toBe('3h34 ago');
      expect(lastConnected?.className).toContain('text-[11px]');
      expect(lastConnected?.className).not.toContain('text-[10px]');
      expect(lastConnected?.className).not.toContain('/75');
      expect(byLabel('Offline, last connected 3h34 ago')).not.toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(MIN);
      });
      expect(lastConnected?.textContent).toBe('3h35 ago');
    } finally {
      await view.unmount();
    }
  });

  it('hides last connected in inspector when online, unknown, null, or epoch 0', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    for (const vm of [
      partnerViewModel(true, BASE_NOW - 10 * MIN),
      partnerViewModel(null, BASE_NOW - 10 * MIN),
      partnerViewModel(false, null),
      partnerViewModel(false, 0),
    ]) {
      const view = await mount(
        createElement(CharacterInspectorCard, { viewModel: vm, onClose: () => {} }),
      );
      try {
        expect(document.querySelector('[data-testid="inspector-last-connected"]')).toBeNull();
        expect(document.body.textContent).not.toContain('56 years ago');
      } finally {
        await view.unmount();
      }
    }
  });
});

describe('session hydration and store lastSeenAt transitions', () => {
  it('hydrates partner last_seen_at from loadCoupleSession and handles presence leave & monotonic refreshes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    const partnerSeenIso = new Date(BASE_NOW - 2 * HOUR).toISOString();
    const partnerBSeenIso = new Date(BASE_NOW - 5 * HOUR).toISOString();

    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const call = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (call.action === 'rpc' && call.name === 'ensure_player_bootstrap') {
        return Response.json({ user_id: ME_ID, space_id: SPACE_ID, world_id: WORLD_ID });
      }
      if (call.table === 'space_members') {
        return Response.json([
          {
            space_id: SPACE_ID,
            user_id: ME_ID,
            role: 'owner',
            joined_at: '2026-01-01T00:00:00Z',
            partner_nickname: 'Star',
            last_seen_at: new Date(BASE_NOW - 1 * MIN).toISOString(),
          },
          {
            space_id: SPACE_ID,
            user_id: PARTNER_ID,
            role: 'member',
            joined_at: '2026-01-01T00:01:00Z',
            partner_nickname: null,
            last_seen_at: partnerSeenIso,
          },
          {
            space_id: SPACE_ID,
            user_id: PARTNER_B_ID,
            role: 'member',
            joined_at: '2026-01-01T00:02:00Z',
            partner_nickname: null,
            last_seen_at: partnerBSeenIso,
          },
        ]);
      }
      if (call.table === 'wardrobe_state' || call.table === 'profiles') return Response.json([]);
      return Response.json([{ id: WORLD_ID }]);
    });

    const { session } = await loadCoupleSession();
    const store = useWorldStore.getState;
    store().hydrateSession(session);
    expect(store().partner.lastSeenAt).toBe(Date.parse(partnerSeenIso));

    // Initial offline presence sync preserves the DB timestamp (does not overwrite with now).
    store().setPartnerPresence(null);
    expect(store().partner.lastSeenAt).toBe(Date.parse(partnerSeenIso));

    // Switching partner swaps to that member's persisted lastSeenAt.
    store().selectPartner(PARTNER_B_ID);
    expect(store().partner.lastSeenAt).toBe(Date.parse(partnerBSeenIso));
    store().selectPartner(PARTNER_ID);
    expect(store().partner.lastSeenAt).toBe(Date.parse(partnerSeenIso));

    // Monotonic sync accepts newer timestamps and ignores older/null ones.
    store().syncMembersLastSeen({ [PARTNER_ID]: BASE_NOW - 3 * HOUR });
    expect(store().partner.lastSeenAt).toBe(Date.parse(partnerSeenIso));
    store().syncMembersLastSeen({ [PARTNER_ID]: BASE_NOW - 30 * MIN });
    expect(store().partner.lastSeenAt).toBe(BASE_NOW - 30 * MIN);

    // Partner comes online, stays for 5 minutes, then leaves -> stamps the departure moment.
    store().setPartnerPresence({ online: true });
    vi.setSystemTime(BASE_NOW + 5 * MIN);
    store().setPartnerPresence(null);
    expect(store().partner.online).toBe(false);
    expect(store().partner.lastSeenAt).toBe(BASE_NOW + 5 * MIN);
  });

  it('falls back cleanly if space_members.last_seen_at column does not exist yet', async () => {
    const requestedColumns: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const call = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (call.action === 'rpc' && call.name === 'ensure_player_bootstrap') {
        return Response.json({ user_id: ME_ID, space_id: SPACE_ID, world_id: WORLD_ID });
      }
      if (call.table === 'space_members') {
        requestedColumns.push(call.columns);
        if (Array.isArray(call.columns) && call.columns.includes('last_seen_at')) {
          return Response.json(
            { error: { message: 'Request failed (400)', code: '42703' } },
            { status: 400 },
          );
        }
        return Response.json([
          {
            space_id: SPACE_ID,
            user_id: ME_ID,
            role: 'owner',
            joined_at: '2026-01-01T00:00:00Z',
            partner_nickname: 'Star',
          },
          {
            space_id: SPACE_ID,
            user_id: PARTNER_ID,
            role: 'member',
            joined_at: '2026-01-01T00:01:00Z',
            partner_nickname: null,
          },
        ]);
      }
      if (call.table === 'wardrobe_state' || call.table === 'profiles') return Response.json([]);
      return Response.json([{ id: WORLD_ID }]);
    });

    const { session } = await loadCoupleSession();
    expect(requestedColumns).toHaveLength(2);
    expect(session.partnerUserId).toBe(PARTNER_ID);
    expect(session.partnerLastSeenAt).toBeNull();
  });
});
