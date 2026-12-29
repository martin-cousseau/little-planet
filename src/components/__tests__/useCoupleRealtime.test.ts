// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@/features/shared/__tests__/dom';
import { DEFAULT_OUTFIT, useWorldStore } from '@/store/worldStore';

const harness = vi.hoisted(() => ({
  fetchRealtimeToken: vi.fn(),
  verifyConnection: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  setAccessToken: vi.fn(),
  setPreferredPartnerUserId: vi.fn(),
}));

vi.mock('@/lib/supabase/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/supabase/client')>('@/lib/supabase/client');
  return {
    ...actual,
    fetchRealtimeToken: (...args: unknown[]) => harness.fetchRealtimeToken(...args),
  };
});

vi.mock('@/lib/lastSeenSync', () => ({
  createLastSeenSync: () => ({
    start: vi.fn(),
    stop: vi.fn(),
    notifyPartnerOnline: vi.fn(),
    notifyPartnerLeft: vi.fn(),
    refreshPartnerNow: vi.fn(),
  }),
}));

vi.mock('@/lib/realtime/presence', async () => {
  const actual = await vi.importActual<typeof import('@/lib/realtime/presence')>('@/lib/realtime/presence');
  class MockCoupleRealtimeManager {
    connect(...args: unknown[]) {
      harness.connect(...args);
    }
    disconnect() {
      harness.disconnect();
    }
    setAccessToken(token: string) {
      harness.setAccessToken(token);
    }
    setPreferredPartnerUserId(id: string | null) {
      harness.setPreferredPartnerUserId(id);
    }
    getClient() {
      return null;
    }
    verifyConnection() {
      harness.verifyConnection();
    }
  }
  return {
    ...actual,
    CoupleRealtimeManager: MockCoupleRealtimeManager,
  };
});

import { useCoupleRealtime } from '../useCoupleRealtime';

function Harness() {
  useCoupleRealtime(0);
  return null;
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

let view: Awaited<ReturnType<typeof mount>> | null = null;

beforeEach(() => {
  harness.fetchRealtimeToken.mockReset();
  harness.verifyConnection.mockReset();
  harness.connect.mockReset();
  harness.disconnect.mockReset();
  harness.setAccessToken.mockReset();
  harness.setPreferredPartnerUserId.mockReset();

  harness.fetchRealtimeToken.mockResolvedValue({
    accessToken: 'jwt-1',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    userId: 'user-a',
    supabaseUrl: 'https://x.example.test',
    anonKey: 'anon',
  });

  useWorldStore.setState({
    spaceId: 'space-1',
    worldId: 'world-1',
    userId: 'user-a',
    partnerUserId: 'user-b',
    localPlayer: {
      ...useWorldStore.getState().localPlayer,
      id: 'user-a',
      outfit: DEFAULT_OUTFIT,
    },
  });
});

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  useWorldStore.setState({
    spaceId: null,
    worldId: null,
    userId: null,
    partnerUserId: null,
  });
});

describe('useCoupleRealtime resume lifecycle', () => {
  it('probes the socket and refreshes the token on visibilitychange->visible and bfcache pageshow', async () => {
    setVisibility('visible');
    view = await mount(createElement(Harness));
    await Promise.resolve();

    expect(harness.connect).toHaveBeenCalledTimes(1);
    expect(harness.fetchRealtimeToken).toHaveBeenCalledTimes(1);
    expect(harness.verifyConnection).not.toHaveBeenCalled();

    // Hiding the page does not probe or re-authorize.
    setVisibility('hidden');
    expect(harness.verifyConnection).not.toHaveBeenCalled();
    expect(harness.fetchRealtimeToken).toHaveBeenCalledTimes(1);

    // Returning to visibility probes the socket and renews the token.
    setVisibility('visible');
    await Promise.resolve();
    expect(harness.verifyConnection).toHaveBeenCalledTimes(1);
    expect(harness.fetchRealtimeToken).toHaveBeenCalledTimes(2);

    // Non-persisted pageshow (initial load) does not trigger a resume probe.
    const normalPageShow = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(normalPageShow, 'persisted', { value: false });
    window.dispatchEvent(normalPageShow);
    expect(harness.verifyConnection).toHaveBeenCalledTimes(1);
    expect(harness.fetchRealtimeToken).toHaveBeenCalledTimes(2);

    // Persisted pageshow (bfcache restore) probes the socket and renews the token.
    const bfcachePageShow = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(bfcachePageShow, 'persisted', { value: true });
    window.dispatchEvent(bfcachePageShow);
    await Promise.resolve();
    expect(harness.verifyConnection).toHaveBeenCalledTimes(2);
    expect(harness.fetchRealtimeToken).toHaveBeenCalledTimes(3);

    // Cleanup removes listeners cleanly.
    await view.unmount();
    view = null;
    setVisibility('visible');
    window.dispatchEvent(bfcachePageShow);
    expect(harness.verifyConnection).toHaveBeenCalledTimes(2);
  });
});
