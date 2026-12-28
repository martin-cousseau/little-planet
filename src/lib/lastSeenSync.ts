import { parseLastSeenTimestamp } from '@/lib/lastConnected';
import {
  getSpaceMembersLastSeen,
  touchLastSeen,
  type SpaceMemberLastSeen,
} from '@/lib/supabase/client';

/** Periodic own-activity heartbeat interval while the tab is visible. */
export const LAST_SEEN_HEARTBEAT_MS = 60_000;
/** Periodic partner last-seen refresh interval while the partner is offline. */
export const LAST_SEEN_OFFLINE_REFRESH_MS = 60_000;
/** Delay after a Realtime presence leave before refetching the partner's persisted row. */
export const LAST_SEEN_LEAVE_REFETCH_DELAY_MS = 2_500;
/** Deduplicates back-to-back visibilitychange->hidden + pagehide unload events. */
const KEEPALIVE_DEDUP_MS = 1_000;

export interface LastSeenSyncOptions {
  spaceId: string;
  isPartnerOnline: () => boolean;
  hasPartner: () => boolean;
  onMembersLastSeen: (lastSeenByUserId: Record<string, number | null>) => void;
  touch?: (spaceId: string, options?: { keepalive?: boolean }) => Promise<string | null>;
  fetchMembers?: (spaceId: string) => Promise<SpaceMemberLastSeen[]>;
  heartbeatMs?: number;
  offlineRefreshMs?: number;
  leaveRefetchDelayMs?: number;
  now?: () => number;
}

export interface LastSeenSyncController {
  start: () => void;
  stop: () => void;
  notifyPartnerOnline: () => void;
  notifyPartnerLeft: () => void;
  refreshPartnerNow: () => void;
}

/**
 * Manages the signed-in player's persisted last-seen heartbeat and periodic
 * partner last-seen refreshes. Every network failure is swallowed silently so
 * transient connectivity issues never interrupt gameplay.
 */
export function createLastSeenSync(options: LastSeenSyncOptions): LastSeenSyncController {
  const {
    spaceId,
    isPartnerOnline,
    hasPartner,
    onMembersLastSeen,
    touch = touchLastSeen,
    fetchMembers = getSpaceMembersLastSeen,
    heartbeatMs = LAST_SEEN_HEARTBEAT_MS,
    offlineRefreshMs = LAST_SEEN_OFFLINE_REFRESH_MS,
    leaveRefetchDelayMs = LAST_SEEN_LEAVE_REFETCH_DELAY_MS,
    now = () => Date.now(),
  } = options;

  let active = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let offlineRefreshTimer: ReturnType<typeof setInterval> | null = null;
  let leaveRefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let lastKeepaliveAt = -Infinity;
  let refreshInFlight = false;

  const isVisible = () =>
    typeof document === 'undefined' || document.visibilityState === 'visible';

  const sendTouch = (keepalive: boolean) => {
    if (!active && !keepalive) return;
    if (keepalive) {
      const current = now();
      if (current - lastKeepaliveAt < KEEPALIVE_DEDUP_MS) return;
      lastKeepaliveAt = current;
    }
    try {
      void Promise.resolve(touch(spaceId, keepalive ? { keepalive: true } : undefined)).catch(
        () => {},
      );
    } catch {
      // Never let a heartbeat error surface to the app.
    }
  };

  const refreshPartner = () => {
    if (!active || refreshInFlight || !hasPartner() || isPartnerOnline()) return;
    refreshInFlight = true;
    try {
      void Promise.resolve(fetchMembers(spaceId))
        .then((rows) => {
          if (!active || !Array.isArray(rows)) return;
          const mapped: Record<string, number | null> = {};
          for (const row of rows) {
            if (row && typeof row.user_id === 'string') {
              mapped[row.user_id] = parseLastSeenTimestamp(row.last_seen_at);
            }
          }
          onMembersLastSeen(mapped);
        })
        .catch(() => {})
        .finally(() => {
          refreshInFlight = false;
        });
    } catch {
      refreshInFlight = false;
    }
  };

  const cancelLeaveRefetch = () => {
    if (leaveRefetchTimer !== null) {
      clearTimeout(leaveRefetchTimer);
      leaveRefetchTimer = null;
    }
  };

  const onVisibilityChange = () => {
    if (!active) return;
    if (document.visibilityState === 'hidden') {
      sendTouch(true);
    } else if (document.visibilityState === 'visible') {
      sendTouch(false);
      refreshPartner();
    }
  };

  const onPageHide = () => {
    if (!active) return;
    sendTouch(true);
  };

  return {
    start() {
      if (active) return;
      active = true;
      sendTouch(false);

      heartbeatTimer = setInterval(() => {
        if (active && isVisible()) sendTouch(false);
      }, heartbeatMs);

      offlineRefreshTimer = setInterval(() => {
        if (active && isVisible()) refreshPartner();
      }, offlineRefreshMs);

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('pagehide', onPageHide);
      }
    },

    stop() {
      if (!active) return;
      active = false;
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (offlineRefreshTimer !== null) {
        clearInterval(offlineRefreshTimer);
        offlineRefreshTimer = null;
      }
      cancelLeaveRefetch();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide);
      }
    },

    notifyPartnerOnline() {
      cancelLeaveRefetch();
    },

    notifyPartnerLeft() {
      if (!active) return;
      cancelLeaveRefetch();
      leaveRefetchTimer = setTimeout(() => {
        leaveRefetchTimer = null;
        refreshPartner();
      }, leaveRefetchDelayMs);
    },

    refreshPartnerNow() {
      refreshPartner();
    },
  };
}
