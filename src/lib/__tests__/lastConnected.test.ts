// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatLastConnected,
  formatLastConnectedCompact,
  parseLastSeenTimestamp,
} from '@/lib/lastConnected';
import {
  createLastSeenSync,
  LAST_SEEN_HEARTBEAT_MS,
  LAST_SEEN_LEAVE_REFETCH_DELAY_MS,
  LAST_SEEN_OFFLINE_REFRESH_MS,
} from '@/lib/lastSeenSync';

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-28T18:00:00.000Z');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('parseLastSeenTimestamp', () => {
  it('returns null for nullish, invalid, zero, and negative values', () => {
    for (const bad of [
      null,
      undefined,
      0,
      -1,
      -100_000,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '',
      '   ',
      'not-a-timestamp',
      '1970-01-01T00:00:00.000Z',
      new Date('invalid'),
      new Date(0),
    ]) {
      expect(parseLastSeenTimestamp(bad), String(bad)).toBeNull();
    }
  });

  it('parses valid Unix ms, ISO strings, and Date instances', () => {
    expect(parseLastSeenTimestamp(NOW)).toBe(NOW);
    expect(parseLastSeenTimestamp('2026-12-28T18:00:00.000Z')).toBe(NOW);
    expect(parseLastSeenTimestamp('  2026-12-28T18:00:00Z  ')).toBe(NOW);
    expect(parseLastSeenTimestamp(new Date(NOW))).toBe(NOW);
  });
});

describe('formatLastConnected', () => {
  it('returns null for null, undefined, invalid, and epoch-0 timestamps (never "56 years ago")', () => {
    expect(formatLastConnected(null, NOW)).toBeNull();
    expect(formatLastConnected(undefined, NOW)).toBeNull();
    expect(formatLastConnected(0, NOW)).toBeNull();
    expect(formatLastConnected(-5000, NOW)).toBeNull();
    expect(formatLastConnected(Number.NaN, NOW)).toBeNull();
    expect(formatLastConnected('', NOW)).toBeNull();
    expect(formatLastConnected('invalid', NOW)).toBeNull();
    expect(formatLastConnected('1970-01-01T00:00:00Z', NOW)).toBeNull();
    expect(formatLastConnected(NOW - 5 * MIN, Number.NaN)).toBeNull();
  });

  it('formats future timestamps / clock skew and sub-minute intervals as "just now"', () => {
    expect(formatLastConnected(NOW + 5 * MIN, NOW)).toBe('just now');
    expect(formatLastConnected(NOW + 1, NOW)).toBe('just now');
    expect(formatLastConnected(NOW, NOW)).toBe('just now');
    expect(formatLastConnected(NOW - 30 * SEC, NOW)).toBe('just now');
    expect(formatLastConnected(NOW - (MIN - 1), NOW)).toBe('just now');
  });

  it('formats minutes under an hour', () => {
    expect(formatLastConnected(NOW - 1 * MIN, NOW)).toBe('1m ago');
    expect(formatLastConnected(NOW - 14 * MIN, NOW)).toBe('14m ago');
    expect(formatLastConnected(NOW - (59 * MIN + 59 * SEC), NOW)).toBe('59m ago');
  });

  it('formats 1h to <24h with zero-padded minutes', () => {
    expect(formatLastConnected(NOW - 1 * HOUR, NOW)).toBe('1h00 ago');
    expect(formatLastConnected(NOW - (1 * HOUR + 5 * MIN), NOW)).toBe('1h05 ago');
    expect(formatLastConnected(NOW - 2 * HOUR, NOW)).toBe('2h00 ago');
    expect(formatLastConnected(NOW - (3 * HOUR + 34 * MIN), NOW)).toBe('3h34 ago');
    expect(formatLastConnected(NOW - (23 * HOUR + 59 * MIN), NOW)).toBe('23h59 ago');
  });

  it('formats 24h to <36h as "1 day ago" and 36h to <48h as "1 day and a half ago" (or compact "1½ days ago")', () => {
    expect(formatLastConnected(NOW - 24 * HOUR, NOW)).toBe('1 day ago');
    expect(formatLastConnected(NOW - (35 * HOUR + 59 * MIN), NOW)).toBe('1 day ago');

    expect(formatLastConnected(NOW - 36 * HOUR, NOW)).toBe('1 day and a half ago');
    expect(formatLastConnected(NOW - 42 * HOUR, NOW)).toBe('1 day and a half ago');
    expect(formatLastConnected(NOW - (47 * HOUR + 59 * MIN), NOW)).toBe('1 day and a half ago');

    expect(formatLastConnectedCompact(NOW - 36 * HOUR, NOW)).toBe('1½ days ago');
    expect(formatLastConnected(NOW - 40 * HOUR, NOW, { compact: true })).toBe('1½ days ago');
    expect(formatLastConnectedCompact(NOW - (3 * HOUR + 34 * MIN), NOW)).toBe('3h34 ago');
  });

  it('formats multi-day, week, month, and year intervals cleanly', () => {
    expect(formatLastConnected(NOW - 48 * HOUR, NOW)).toBe('2 days ago');
    expect(formatLastConnected(NOW - 3 * DAY, NOW)).toBe('3 days ago');
    expect(formatLastConnected(NOW - (7 * DAY - MIN), NOW)).toBe('6 days ago');

    expect(formatLastConnected(NOW - 7 * DAY, NOW)).toBe('1 week ago');
    expect(formatLastConnected(NOW - 13 * DAY, NOW)).toBe('1 week ago');
    expect(formatLastConnected(NOW - 14 * DAY, NOW)).toBe('2 weeks ago');
    expect(formatLastConnected(NOW - 21 * DAY, NOW)).toBe('3 weeks ago');
    expect(formatLastConnected(NOW - 29 * DAY, NOW)).toBe('4 weeks ago');

    expect(formatLastConnected(NOW - 30 * DAY, NOW)).toBe('1 month ago');
    expect(formatLastConnected(NOW - 59 * DAY, NOW)).toBe('1 month ago');
    expect(formatLastConnected(NOW - 60 * DAY, NOW)).toBe('2 months ago');
    expect(formatLastConnected(NOW - 180 * DAY, NOW)).toBe('6 months ago');
    expect(formatLastConnected(NOW - 364 * DAY, NOW)).toBe('11 months ago');

    expect(formatLastConnected(NOW - 365 * DAY, NOW)).toBe('1 year ago');
    expect(formatLastConnected(NOW - 730 * DAY, NOW)).toBe('2 years ago');
  });

  it('accepts ISO strings and Date objects', () => {
    const iso = new Date(NOW - (3 * HOUR + 34 * MIN)).toISOString();
    expect(formatLastConnected(iso, new Date(NOW))).toBe('3h34 ago');
  });
});

describe('createLastSeenSync', () => {
  function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: state,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('touches on start, heartbeats every 60s only while visible, flushes with keepalive on hide/pagehide, and stops cleanly', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    setVisibility('visible');

    const touch = vi.fn(async () => new Date(Date.now()).toISOString());
    const fetchMembers = vi.fn(async () => [
      { user_id: 'partner-1', last_seen_at: new Date(NOW - 5 * MIN).toISOString() },
    ]);
    const onMembersLastSeen = vi.fn();
    let partnerOnline = false;

    const controller = createLastSeenSync({
      spaceId: 'space-1',
      isPartnerOnline: () => partnerOnline,
      hasPartner: () => true,
      onMembersLastSeen,
      touch,
      fetchMembers,
    });

    controller.start();
    // Immediate touch on connect/join.
    expect(touch).toHaveBeenCalledTimes(1);
    expect(touch).toHaveBeenLastCalledWith('space-1', undefined);

    // Periodic 60s heartbeat and offline partner refresh while visible.
    await vi.advanceTimersByTimeAsync(LAST_SEEN_HEARTBEAT_MS);
    expect(touch).toHaveBeenCalledTimes(2);
    expect(fetchMembers).toHaveBeenCalledTimes(1);
    expect(onMembersLastSeen).toHaveBeenLastCalledWith({ 'partner-1': NOW - 5 * MIN });

    // Going hidden flushes with keepalive: true; an immediate pagehide is deduplicated.
    setVisibility('hidden');
    window.dispatchEvent(new Event('pagehide'));
    expect(touch).toHaveBeenCalledTimes(3);
    expect(touch).toHaveBeenLastCalledWith('space-1', { keepalive: true });

    // No periodic heartbeats or refreshes while hidden.
    await vi.advanceTimersByTimeAsync(LAST_SEEN_HEARTBEAT_MS * 2);
    expect(touch).toHaveBeenCalledTimes(3);
    expect(fetchMembers).toHaveBeenCalledTimes(1);

    // Becoming visible touches own last_seen and refreshes offline partner immediately.
    setVisibility('visible');
    await Promise.resolve();
    expect(touch).toHaveBeenCalledTimes(4);
    expect(touch).toHaveBeenLastCalledWith('space-1', undefined);
    expect(fetchMembers).toHaveBeenCalledTimes(2);

    // While partner is online, periodic offline refresh does not poll the DB.
    partnerOnline = true;
    await vi.advanceTimersByTimeAsync(LAST_SEEN_OFFLINE_REFRESH_MS);
    expect(touch).toHaveBeenCalledTimes(5);
    expect(fetchMembers).toHaveBeenCalledTimes(2);

    // Partner leaves -> scheduled refetch runs after leave delay unless cancelled by rejoin.
    partnerOnline = false;
    controller.notifyPartnerLeft();
    controller.notifyPartnerOnline();
    await vi.advanceTimersByTimeAsync(LAST_SEEN_LEAVE_REFETCH_DELAY_MS);
    expect(fetchMembers).toHaveBeenCalledTimes(2);

    controller.notifyPartnerLeft();
    await vi.advanceTimersByTimeAsync(LAST_SEEN_LEAVE_REFETCH_DELAY_MS);
    expect(fetchMembers).toHaveBeenCalledTimes(3);

    // Stopping cancels all timers and listeners.
    controller.stop();
    setVisibility('hidden');
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(LAST_SEEN_HEARTBEAT_MS * 3);
    expect(touch).toHaveBeenCalledTimes(5);
    expect(fetchMembers).toHaveBeenCalledTimes(3);
  });

  it('swallows network and synchronous failures silently', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    setVisibility('visible');

    const touch = vi.fn(async () => {
      throw new Error('network down');
    });
    const fetchMembers = vi.fn(async () => {
      throw new Error('offline');
    });
    const onMembersLastSeen = vi.fn();

    const controller = createLastSeenSync({
      spaceId: 'space-1',
      isPartnerOnline: () => false,
      hasPartner: () => true,
      onMembersLastSeen,
      touch,
      fetchMembers,
    });

    expect(() => controller.start()).not.toThrow();
    await vi.advanceTimersByTimeAsync(LAST_SEEN_HEARTBEAT_MS);
    expect(touch).toHaveBeenCalledTimes(2);
    expect(fetchMembers).toHaveBeenCalledTimes(1);
    expect(onMembersLastSeen).not.toHaveBeenCalled();
    controller.stop();
  });
});
