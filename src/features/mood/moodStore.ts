/**
 * Zustand store for LIT-101 Daily Ephemeral Mood.
 *
 * - Keeps raw records (`rawByUser`) and lazily evaluated display moods (`moodsByUser`)
 *   for BOTH self and partner in sync across RPC writes, raw Realtime `postgres_changes`
 *   rows, broadcast hints, reconnects, and scheduled expiry/midnight timers.
 * - Mirrors the exact kiss ladder, 3-min expiry lock, manual override precedence, and
 *   strict 3-min 3-pet lift locally when signed out (Local Preview mode).
 */

import { create } from 'zustand';
import { ServerClock } from '@/features/pets/petRealtime';
import { deviceTimeZone } from '@/lib/localDate';
import {
  getSpaceEphemeralMoods,
  recordKissEphemeralMood,
  recordPetEphemeralMood,
  setEphemeralMood,
  type EphemeralMoodRow,
  type RecordKissMoodResult,
  type RecordPetMoodResult,
} from '@/lib/supabase/client';
import { sanitizeSingleEmoji } from './emojiSanitizer';
import {
  applyKissMoodTransition,
  applyManualMoodTransition,
  applyPetMoodTransition,
  computeNextMoodTransitionDelayMs,
  evaluateEffectiveMood,
  KISS_MIN_GAP_MS,
  PET_MIN_GAP_MS,
  recordFromRow,
  type EffectiveEphemeralMood,
  type EphemeralMoodRecord,
} from './moodLadder';
import type { EphemeralMoodRealtimeSender } from './moodRealtime';

export const LOCAL_PREVIEW_USER_ID = 'local-player';

export interface MoodScope {
  spaceId: string | null;
  userId: string | null;
}

export interface EphemeralMoodApi {
  list(spaceId: string): Promise<EphemeralMoodRow[]>;
  set(spaceId: string, emoji: string | null): Promise<EphemeralMoodRow>;
  recordKiss(
    spaceId: string,
    targetUserId: string,
    eventId: string,
  ): Promise<RecordKissMoodResult>;
  recordPet(spaceId: string, petId: string, eventId: string): Promise<RecordPetMoodResult>;
}

const defaultMoodApi: EphemeralMoodApi = {
  list: (spaceId) => getSpaceEphemeralMoods(spaceId),
  set: (spaceId, emoji) => setEphemeralMood(spaceId, emoji),
  recordKiss: (spaceId, targetUserId, eventId) =>
    recordKissEphemeralMood(spaceId, targetUserId, eventId),
  recordPet: (spaceId, petId, eventId) => recordPetEphemeralMood(spaceId, petId, eventId),
};

export interface EphemeralMoodStoreState {
  mode: 'local' | 'remote';
  spaceId: string | null;
  userId: string | null;
  rawByUser: Record<string, EphemeralMoodRecord>;
  moodsByUser: Record<string, EffectiveEphemeralMood>;
  loading: boolean;
  saving: boolean;
  notice: string | null;
  tickVersion: number;
}

export interface EphemeralMoodStoreActions {
  hydrate(scope: MoodScope): Promise<void>;
  refresh(): Promise<void>;
  setOwnMood(emoji: string | null): Promise<boolean>;
  recordKiss(targetUserId: string | null | undefined, eventId: string): Promise<void>;
  recordPet(petId: string, eventId: string): Promise<boolean>;
  applyRemoteRow(
    row: EphemeralMoodRow,
    options?: { source?: 'postgres' | 'broadcast' },
  ): void;
  reevaluateNow(): void;
  attachRealtime(sender: EphemeralMoodRealtimeSender | null): void;
  getServerNowMs(): number;
  dismissNotice(): void;
  reset(): void;
}

export type EphemeralMoodStore = EphemeralMoodStoreState & EphemeralMoodStoreActions;

function moodsEqual(a: EffectiveEphemeralMood | undefined, b: EffectiveEphemeralMood): boolean {
  if (!a) return false;
  return (
    a.userId === b.userId &&
    a.moodDate === b.moodDate &&
    a.ownerToday === b.ownerToday &&
    a.ownerTimezone === b.ownerTimezone &&
    a.emoji === b.emoji &&
    a.source === b.source &&
    a.kissStreak === b.kissStreak &&
    a.streakExpiresAtMs === b.streakExpiresAtMs &&
    a.lockedAtMs === b.lockedAtMs &&
    a.petCount === b.petCount &&
    a.petWindowExpiresAtMs === b.petWindowExpiresAtMs &&
    a.isSpicy === b.isSpicy &&
    a.updatedAtMs === b.updatedAtMs
  );
}

function evaluateAll(
  rawByUser: Record<string, EphemeralMoodRecord>,
  serverNowMs: number,
): Record<string, EffectiveEphemeralMood> {
  const next: Record<string, EffectiveEphemeralMood> = {};
  for (const [uid, record] of Object.entries(rawByUser)) {
    next[uid] = evaluateEffectiveMood(record, serverNowMs);
  }
  return next;
}

export function createMoodStore(deps?: {
  api?: EphemeralMoodApi;
  localNow?: () => number;
  getDeviceTimeZone?: () => string;
}) {
  const api = deps?.api ?? defaultMoodApi;
  const localNow = deps?.localNow ?? (() => Date.now());
  const getDeviceTz = deps?.getDeviceTimeZone ?? deviceTimeZone;
  const serverClock = new ServerClock(localNow);

  let session = 0;
  let realtimeSender: EphemeralMoodRealtimeSender | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  const seenLocalEvents = new Set<string>();
  const SEEN_EVENT_LIMIT = 128;

  function clearExpiryTimer() {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
  }

  function rememberLocalEvent(key: string): boolean {
    if (seenLocalEvents.has(key)) return false;
    seenLocalEvents.add(key);
    if (seenLocalEvents.size > SEEN_EVENT_LIMIT) {
      const oldest = seenLocalEvents.values().next().value;
      if (oldest !== undefined) seenLocalEvents.delete(oldest);
    }
    return true;
  }

  const store = create<EphemeralMoodStore>()((set, get) => {
    function scheduleNextTransition(rawByUser: Record<string, EphemeralMoodRecord>) {
      clearExpiryTimer();
      const delayMs = computeNextMoodTransitionDelayMs(
        Object.values(rawByUser),
        serverClock.nowMs(),
      );
      if (delayMs === null) return;
      expiryTimer = setTimeout(() => {
        expiryTimer = null;
        get().reevaluateNow();
      }, delayMs);
      if (
        typeof expiryTimer === 'object' &&
        expiryTimer !== null &&
        'unref' in expiryTimer
      ) {
        (expiryTimer as { unref: () => void }).unref();
      }
    }

    function commitRecords(
      nextRaw: Record<string, EphemeralMoodRecord>,
      extra?: Partial<EphemeralMoodStoreState>,
    ) {
      const nowMs = serverClock.nowMs();
      const nextMoods = evaluateAll(nextRaw, nowMs);
      set({
        rawByUser: nextRaw,
        moodsByUser: nextMoods,
        ...extra,
      });
      scheduleNextTransition(nextRaw);
    }

    function mergeAuthoritativeRows(
      rows: readonly EphemeralMoodRow[],
      options?: { replaceAll?: boolean; source?: 'rpc' | 'postgres' | 'broadcast' },
    ) {
      const source = options?.source ?? 'rpc';
      const nowMs = serverClock.nowMs();
      const currentRaw = get().rawByUser;
      const nextRaw: Record<string, EphemeralMoodRecord> = options?.replaceAll
        ? {}
        : { ...currentRaw };
      let changed = Boolean(options?.replaceAll);

      for (const row of rows) {
        if (!row.user_id) continue;
        const existing = currentRaw[row.user_id];
        const fallbackTz =
          existing?.ownerTimezone ||
          (get().mode === 'local' ? getDeviceTz() : 'UTC');
        const incoming = recordFromRow(row, fallbackTz, nowMs);

        // Monotonic guard: reject older broadcast hints against newer authoritative rows.
        if (source === 'broadcast' && existing && incoming.updatedAtMs < existing.updatedAtMs) {
          continue;
        }
        // Preserve known lastPetAtMs when incoming row does not carry it.
        if (existing && incoming.lastPetAtMs === null) {
          incoming.lastPetAtMs = existing.lastPetAtMs;
        }
        // Preserve known lastKissAtMs when RPC (e.g. set_ephemeral_mood) omits it unless reset.
        if (existing && incoming.kissStreak > 0 && incoming.lastKissAtMs === null) {
          incoming.lastKissAtMs = existing.lastKissAtMs;
        }
        nextRaw[row.user_id] = incoming;
        changed = true;
      }

      if (changed) {
        commitRecords(nextRaw);
      }
    }

    return {
      mode: 'local',
      spaceId: null,
      userId: null,
      rawByUser: {},
      moodsByUser: {},
      loading: false,
      saving: false,
      notice: null,
      tickVersion: 0,

      async hydrate(scope) {
        const prev = get();
        const nextMode = scope.spaceId && scope.userId ? 'remote' : 'local';
        if (
          prev.spaceId === scope.spaceId &&
          prev.userId === scope.userId &&
          prev.mode === nextMode &&
          nextMode === 'local'
        ) {
          return;
        }

        const mine = ++session;
        clearExpiryTimer();
        seenLocalEvents.clear();
        serverClock.reset();

        if (nextMode === 'local') {
          set({
            mode: 'local',
            spaceId: null,
            userId: scope.userId,
            rawByUser: {},
            moodsByUser: {},
            loading: false,
            saving: false,
            notice: null,
          });
          return;
        }

        set({
          mode: 'remote',
          spaceId: scope.spaceId,
          userId: scope.userId,
          rawByUser: {},
          moodsByUser: {},
          loading: true,
          notice: null,
        });

        const reqStart = localNow();
        try {
          const rows = await api.list(scope.spaceId!);
          const reqEnd = localNow();
          if (mine !== session) return;
          const serverNow = rows.find((r) => r.server_now)?.server_now;
          if (serverNow) serverClock.recordSample(serverNow, reqStart, reqEnd);
          mergeAuthoritativeRows(rows, { replaceAll: true, source: 'rpc' });
          set({ loading: false });
        } catch {
          if (mine !== session) return;
          set({ loading: false });
        }
      },

      async refresh() {
        const { mode, spaceId } = get();
        if (mode !== 'remote' || !spaceId) {
          get().reevaluateNow();
          return;
        }
        const mine = session;
        const reqStart = localNow();
        try {
          const rows = await api.list(spaceId);
          const reqEnd = localNow();
          if (mine !== session) return;
          const serverNow = rows.find((r) => r.server_now)?.server_now;
          if (serverNow) serverClock.recordSample(serverNow, reqStart, reqEnd);
          mergeAuthoritativeRows(rows, { replaceAll: true, source: 'rpc' });
        } catch {
          // Keep existing state on transient refresh errors; re-evaluate local timers anyway.
          if (mine === session) get().reevaluateNow();
        }
      },

      async setOwnMood(emoji) {
        const clean = emoji === null ? null : sanitizeSingleEmoji(emoji);
        if (emoji !== null && clean === null) {
          set({ notice: 'Pick a single emoji.' });
          return false;
        }

        const { mode, spaceId, userId, rawByUser } = get();
        const actorId = userId ?? LOCAL_PREVIEW_USER_ID;
        const nowMs = serverClock.nowMs();
        const prevRecord = rawByUser[actorId];
        const ownerTimezone =
          prevRecord?.ownerTimezone || (mode === 'local' ? getDeviceTz() : 'UTC');

        const optimistic = applyManualMoodTransition(prevRecord, {
          userId: actorId,
          spaceId,
          emoji: clean,
          nowMs,
          ownerTimezone,
        });

        commitRecords(
          { ...rawByUser, [actorId]: optimistic },
          { saving: mode === 'remote', notice: null },
        );

        if (mode !== 'remote' || !spaceId) {
          return true;
        }

        const mine = session;
        const reqStart = localNow();
        try {
          const row = await api.set(spaceId, clean);
          const reqEnd = localNow();
          if (mine !== session) return false;
          if (row.server_now) serverClock.recordSample(row.server_now, reqStart, reqEnd);
          mergeAuthoritativeRows([row], { source: 'rpc' });
          realtimeSender?.sendMoodUpdated(row);
          set({ saving: false });
          return true;
        } catch {
          if (mine !== session) return false;
          // Roll back optimistic state on RPC failure.
          const current = { ...get().rawByUser };
          if (prevRecord) current[actorId] = prevRecord;
          else delete current[actorId];
          commitRecords(current, {
            saving: false,
            notice: 'Could not update mood right now.',
          });
          return false;
        }
      },

      async recordKiss(targetUserId, eventId) {
        const trimmedEvent = eventId.trim();
        if (!trimmedEvent || !targetUserId) return;

        const { mode, spaceId, userId, rawByUser } = get();
        const actorId = userId ?? LOCAL_PREVIEW_USER_ID;
        if (targetUserId === actorId) return;

        if (mode !== 'remote' || !spaceId) {
          if (!rememberLocalEvent(`kiss:${trimmedEvent}`)) return;
          const nowMs = serverClock.nowMs();
          const lastPairKiss = Math.max(
            rawByUser[actorId]?.lastKissAtMs ?? -Infinity,
            rawByUser[targetUserId]?.lastKissAtMs ?? -Infinity,
          );
          if (Number.isFinite(lastPairKiss) && nowMs - lastPairKiss < KISS_MIN_GAP_MS) {
            return;
          }
          const tz = getDeviceTz();
          const nextActor = applyKissMoodTransition(rawByUser[actorId], {
            userId: actorId,
            spaceId: null,
            nowMs,
            ownerTimezone: rawByUser[actorId]?.ownerTimezone || tz,
          });
          const nextPartner = applyKissMoodTransition(rawByUser[targetUserId], {
            userId: targetUserId,
            spaceId: null,
            nowMs,
            ownerTimezone: rawByUser[targetUserId]?.ownerTimezone || tz,
          });
          commitRecords({
            ...rawByUser,
            [actorId]: nextActor,
            [targetUserId]: nextPartner,
          });
          return;
        }

        const mine = session;
        const reqStart = localNow();
        try {
          const res = await api.recordKiss(spaceId, targetUserId, trimmedEvent);
          const reqEnd = localNow();
          if (mine !== session) return;
          serverClock.recordSample(res.serverNow, reqStart, reqEnd);
          mergeAuthoritativeRows(res.rows, { source: 'rpc' });
          if (!res.deduplicated && !res.rateLimited) {
            for (const row of res.rows) {
              realtimeSender?.sendMoodUpdated(row);
            }
          }
        } catch {
          // Non-fatal: Realtime or next refresh will reconcile.
        }
      },

      async recordPet(petId, eventId) {
        const trimmedEvent = eventId.trim();
        if (!trimmedEvent || !petId) return false;

        const { mode, spaceId, userId, rawByUser } = get();
        const actorId = userId ?? LOCAL_PREVIEW_USER_ID;

        if (mode !== 'remote' || !spaceId) {
          if (!rememberLocalEvent(`pet:${trimmedEvent}`)) return false;
          const nowMs = serverClock.nowMs();
          const prev = rawByUser[actorId];
          if (prev?.lastPetAtMs !== null && prev?.lastPetAtMs !== undefined) {
            if (nowMs - prev.lastPetAtMs < PET_MIN_GAP_MS) return false;
          }
          const { record, lifted } = applyPetMoodTransition(prev, {
            userId: actorId,
            spaceId: null,
            nowMs,
            ownerTimezone: prev?.ownerTimezone || getDeviceTz(),
          });
          commitRecords({
            ...rawByUser,
            [actorId]: record,
          });
          return lifted;
        }

        const mine = session;
        const reqStart = localNow();
        try {
          const res = await api.recordPet(spaceId, petId, trimmedEvent);
          const reqEnd = localNow();
          if (mine !== session) return false;
          serverClock.recordSample(res.serverNow, reqStart, reqEnd);
          if (res.row) {
            mergeAuthoritativeRows([res.row], { source: 'rpc' });
            if (res.lifted) {
              realtimeSender?.sendMoodUpdated(res.row);
            }
          }
          return res.lifted;
        } catch {
          return false;
        }
      },

      applyRemoteRow(row, options) {
        const { mode, spaceId } = get();
        if (mode === 'remote' && spaceId && row.space_id && row.space_id !== spaceId) return;
        mergeAuthoritativeRows([row], { source: options?.source ?? 'postgres' });
      },

      reevaluateNow() {
        const { rawByUser, moodsByUser, tickVersion } = get();
        const nowMs = serverClock.nowMs();
        const nextMoods = evaluateAll(rawByUser, nowMs);
        let changed = Object.keys(nextMoods).length !== Object.keys(moodsByUser).length;
        if (!changed) {
          for (const [uid, mood] of Object.entries(nextMoods)) {
            if (!moodsEqual(moodsByUser[uid], mood)) {
              changed = true;
              break;
            }
          }
        }
        if (changed) {
          set({ moodsByUser: nextMoods, tickVersion: tickVersion + 1 });
        }
        scheduleNextTransition(rawByUser);
      },

      attachRealtime(sender) {
        realtimeSender = sender;
      },

      getServerNowMs() {
        return serverClock.nowMs();
      },

      dismissNotice() {
        if (get().notice) set({ notice: null });
      },

      reset() {
        session += 1;
        clearExpiryTimer();
        seenLocalEvents.clear();
        serverClock.reset();
        realtimeSender = null;
        set({
          mode: 'local',
          spaceId: null,
          userId: null,
          rawByUser: {},
          moodsByUser: {},
          loading: false,
          saving: false,
          notice: null,
          tickVersion: 0,
        });
      },
    };
  });

  return store;
}

export const useMoodStore = createMoodStore();
