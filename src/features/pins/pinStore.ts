/**
 * Zustand store for LIT-118: 24h Pinned Map Notes.
 *
 * - Remote mode (signed-in space): hydrates active pins from `public.map_pinned_notes`,
 *   stays live via `MapPinsRealtimeChannel`, persists create/edit/delete via the proxy,
 *   and awards +1 Sunlit Coin once per newly created pin via `usePlanetRewardsStore`.
 * - Local preview mode (signed-out / unconfigured): stores active pins per space key
 *   in localStorage (with safe fallback) and awards +1 local coin cleanly.
 * - Client-side pruning timer removes pins whose `expires_at <= now` without reload.
 */

import { create } from 'zustand';
import {
  deleteRows,
  insertRows,
  isNotConfigured,
  normalizeMapPinnedNoteRow,
  selectRows,
  updateRows,
  type MapPinnedNote,
} from '@/lib/supabase/client';
import {
  usePlanetRewardsStore,
  type DailyCheckinRewardResult,
} from '../rewards/checkinRewards';
import { LOCAL_OWNER, newId, syncMessage } from '../shared/sync';
import {
  isPinActive,
  isPinAuthor,
  LOCAL_PIN_AUTHOR_ID,
  PIN_PRUNE_INTERVAL_MS,
  PIN_TTL_MS,
  pruneExpiredPins,
  sanitizePinText,
} from './pinHelpers';
import type { PinsRealtimeEventType } from './pinRealtime';

export interface PinScope {
  spaceId: string | null;
  userId: string | null;
}

export interface PendingPinPoint {
  x: number;
  y: number;
}

export interface PinStoreApi {
  list(spaceId: string, nowIso: string): Promise<MapPinnedNote[]>;
  insert(pin: {
    id: string;
    space_id: string;
    user_id: string;
    world_x: number;
    world_y: number;
    text: string;
  }): Promise<MapPinnedNote | null>;
  updateText(pinId: string, text: string): Promise<MapPinnedNote | null>;
  remove(pinId: string): Promise<void>;
}

const defaultPinApi: PinStoreApi = {
  async list(spaceId, nowIso) {
    const rows = await selectRows('map_pinned_notes', {
      filters: [
        { column: 'space_id', op: 'eq', value: spaceId },
        { column: 'expires_at', op: 'gt', value: nowIso },
      ],
      order: [{ column: 'created_at', ascending: true }],
    });
    return rows.map((row) => normalizeMapPinnedNoteRow(row as unknown as Record<string, unknown>));
  },
  async insert(pin) {
    const [created] = await insertRows('map_pinned_notes', pin);
    return created
      ? normalizeMapPinnedNoteRow(created as unknown as Record<string, unknown>)
      : null;
  },
  async updateText(pinId, text) {
    const [updated] = await updateRows(
      'map_pinned_notes',
      { text },
      [{ column: 'id', op: 'eq', value: pinId }],
    );
    return updated
      ? normalizeMapPinnedNoteRow(updated as unknown as Record<string, unknown>)
      : null;
  },
  async remove(pinId) {
    await deleteRows('map_pinned_notes', [{ column: 'id', op: 'eq', value: pinId }]);
  },
};

const LOCAL_STORAGE_PREFIX = 'lp.mapPins.v1.';

function storageKeyFor(spaceId: string | null): string {
  return `${LOCAL_STORAGE_PREFIX}${spaceId ?? LOCAL_OWNER}`;
}

function readLocalPins(spaceId: string | null, nowMs: number): MapPinnedNote[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKeyFor(spaceId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const normalized: MapPinnedNote[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const pin = normalizeMapPinnedNoteRow(item as Record<string, unknown>);
      if (pin.id && pin.text.trim().length > 0 && isPinActive(pin, nowMs)) {
        normalized.push(pin);
      }
    }
    return normalized;
  } catch {
    return [];
  }
}

function writeLocalPins(spaceId: string | null, pins: readonly MapPinnedNote[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKeyFor(spaceId), JSON.stringify(pins));
  } catch {
    // Ignore quota or private-mode errors in local preview.
  }
}

function roundCoord(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function upsertPin(pins: readonly MapPinnedNote[], incoming: MapPinnedNote): MapPinnedNote[] {
  const index = pins.findIndex((item) => item.id === incoming.id);
  if (index === -1) return [...pins, incoming];
  const next = pins.slice();
  next[index] = incoming;
  return next;
}

export interface PinStoreState {
  mode: 'local' | 'remote';
  spaceId: string | null;
  userId: string | null;
  pins: MapPinnedNote[];
  loading: boolean;
  saving: boolean;
  placementMode: boolean;
  pendingPoint: PendingPinPoint | null;
  editingPinId: string | null;
  manuallyExpandedIds: string[];
  notice: string | null;
  /** Incremented after hydration so the world overlay seeds proximity state silently. */
  hydratedEpoch: number;
}

export interface PinStoreActions {
  hydrate(scope: PinScope): Promise<void>;
  refresh(): Promise<void>;
  enterPlacementMode(): void;
  exitPlacementMode(): void;
  togglePlacementMode(): void;
  setPendingPoint(point: PendingPinPoint | null): void;
  cancelComposer(): void;
  createPin(input: { x: number; y: number; text: string }): Promise<MapPinnedNote | null>;
  startEditing(pinId: string): void;
  cancelEditing(): void;
  updatePin(pinId: string, text: string): Promise<boolean>;
  deletePin(pinId: string): Promise<boolean>;
  toggleManualExpand(pinId: string): void;
  setManualExpanded(pinId: string, expanded: boolean): void;
  applyRealtimeEvent(
    eventType: PinsRealtimeEventType,
    row: MapPinnedNote | Pick<MapPinnedNote, 'id'>,
  ): void;
  pruneExpired(nowMs?: number): void;
  dismissNotice(): void;
  reset(): void;
}

export type PinStore = PinStoreState & PinStoreActions;

export interface CreatePinStoreDeps {
  api?: PinStoreApi;
  now?: () => number;
  awardPinCreated?: (pinId: string) => Promise<DailyCheckinRewardResult>;
  pruneIntervalMs?: number;
}

function initialPinState(): PinStoreState {
  return {
    mode: 'local',
    spaceId: null,
    userId: null,
    pins: [],
    loading: false,
    saving: false,
    placementMode: false,
    pendingPoint: null,
    editingPinId: null,
    manuallyExpandedIds: [],
    notice: null,
    hydratedEpoch: 0,
  };
}

export function createPinStore(deps?: CreatePinStoreDeps) {
  const api = deps?.api ?? defaultPinApi;
  const now = deps?.now ?? (() => Date.now());
  const awardPin =
    deps?.awardPinCreated ??
    ((pinId: string) => usePlanetRewardsStore.getState().awardPinCreated(pinId));
  const pruneIntervalMs = deps?.pruneIntervalMs ?? PIN_PRUNE_INTERVAL_MS;

  let session = 0;
  let pruneTimer: ReturnType<typeof setInterval> | null = null;
  const awardedPinIds = new Set<string>();

  function clearPruneTimer() {
    if (pruneTimer !== null) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
  }

  return create<PinStore>()((set, get) => {
    function startPruneTimer() {
      clearPruneTimer();
      if (pruneIntervalMs <= 0) return;
      pruneTimer = setInterval(() => {
        get().pruneExpired();
      }, pruneIntervalMs);
      if (typeof pruneTimer === 'object' && pruneTimer !== null && 'unref' in pruneTimer) {
        (pruneTimer as { unref: () => void }).unref();
      }
    }

    function currentAuthorId(): string {
      return get().userId ?? LOCAL_PIN_AUTHOR_ID;
    }

    async function awardOnce(pinId: string): Promise<void> {
      if (awardedPinIds.has(pinId)) return;
      awardedPinIds.add(pinId);
      try {
        await awardPin(pinId);
      } catch {
        // Keep the saved pin intact even if the coin reward RPC fails transiently.
      }
    }

    return {
      ...initialPinState(),

      async hydrate(scope) {
        const prev = get();
        const nextMode = scope.spaceId && scope.userId ? 'remote' : 'local';
        const mine = ++session;
        startPruneTimer();

        if (nextMode === 'local') {
          const nowMs = now();
          const localPins = readLocalPins(scope.spaceId, nowMs);
          set({
            mode: 'local',
            spaceId: scope.spaceId,
            userId: scope.userId,
            pins: localPins,
            loading: false,
            saving: false,
            placementMode: false,
            pendingPoint: null,
            editingPinId: null,
            manuallyExpandedIds: [],
            notice: null,
            hydratedEpoch: prev.hydratedEpoch + 1,
          });
          return;
        }

        set({
          mode: 'remote',
          spaceId: scope.spaceId,
          userId: scope.userId,
          pins: [],
          loading: true,
          saving: false,
          placementMode: false,
          pendingPoint: null,
          editingPinId: null,
          manuallyExpandedIds: [],
          notice: null,
        });

        try {
          const nowMs = now();
          const rows = await api.list(scope.spaceId!, new Date(nowMs).toISOString());
          if (mine !== session) return;
          const active = pruneExpiredPins(rows, now());
          set((state) => ({
            pins: active,
            loading: false,
            hydratedEpoch: state.hydratedEpoch + 1,
          }));
        } catch (error) {
          if (mine !== session) return;
          if (isNotConfigured(error)) {
            const nowMs = now();
            set((state) => ({
              mode: 'local',
              pins: readLocalPins(scope.spaceId, nowMs),
              loading: false,
              hydratedEpoch: state.hydratedEpoch + 1,
            }));
            return;
          }
          set((state) => ({
            loading: false,
            hydratedEpoch: state.hydratedEpoch + 1,
          }));
        }
      },

      async refresh() {
        const { mode, spaceId } = get();
        get().pruneExpired();
        if (mode !== 'remote' || !spaceId) return;

        const mine = session;
        try {
          const rows = await api.list(spaceId, new Date(now()).toISOString());
          if (mine !== session) return;
          const active = pruneExpiredPins(rows, now());
          const activeIds = new Set(active.map((pin) => pin.id));
          set((state) => ({
            pins: active,
            manuallyExpandedIds: state.manuallyExpandedIds.filter((id) => activeIds.has(id)),
            editingPinId:
              state.editingPinId && activeIds.has(state.editingPinId) ? state.editingPinId : null,
          }));
        } catch {
          // Keep current pins on transient network hiccups.
        }
      },

      enterPlacementMode() {
        set({
          placementMode: true,
          pendingPoint: null,
          editingPinId: null,
          notice: null,
        });
      },

      exitPlacementMode() {
        set({
          placementMode: false,
          pendingPoint: null,
        });
      },

      togglePlacementMode() {
        if (get().placementMode) {
          get().exitPlacementMode();
        } else {
          get().enterPlacementMode();
        }
      },

      setPendingPoint(point) {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          set({ pendingPoint: null });
          return;
        }
        set({
          pendingPoint: { x: roundCoord(point.x), y: roundCoord(point.y) },
          editingPinId: null,
          notice: null,
        });
      },

      cancelComposer() {
        set({
          placementMode: false,
          pendingPoint: null,
        });
      },

      async createPin(input) {
        const cleanText = sanitizePinText(input.text);
        if (!cleanText) return null;
        if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) return null;

        const { mode, spaceId, saving } = get();
        if (saving) return null;

        const authorId = currentAuthorId();
        const id = newId();
        const world_x = roundCoord(input.x);
        const world_y = roundCoord(input.y);
        const nowMs = now();
        const nowIso = new Date(nowMs).toISOString();
        const expiresIso = new Date(nowMs + PIN_TTL_MS).toISOString();

        const localPin: MapPinnedNote = {
          id,
          space_id: spaceId ?? LOCAL_OWNER,
          user_id: authorId,
          world_x,
          world_y,
          text: cleanText,
          created_at: nowIso,
          updated_at: nowIso,
          expires_at: expiresIso,
        };

        if (mode !== 'remote' || !spaceId) {
          const nextPins = upsertPin(pruneExpiredPins(get().pins, nowMs), localPin);
          writeLocalPins(spaceId, nextPins);
          set({
            pins: nextPins,
            placementMode: false,
            pendingPoint: null,
            notice: null,
          });
          await awardOnce(localPin.id);
          return localPin;
        }

        const mine = session;
        set({ saving: true, notice: null });
        try {
          const saved =
            (await api.insert({
              id,
              space_id: spaceId,
              user_id: authorId,
              world_x,
              world_y,
              text: cleanText,
            })) ?? localPin;

          if (mine !== session) return null;
          set((state) => ({
            pins: upsertPin(pruneExpiredPins(state.pins, now()), saved),
            saving: false,
            placementMode: false,
            pendingPoint: null,
            notice: null,
          }));
          await awardOnce(saved.id);
          return saved;
        } catch (error) {
          if (mine !== session) return null;
          if (isNotConfigured(error)) {
            const nextPins = upsertPin(pruneExpiredPins(get().pins, now()), localPin);
            writeLocalPins(spaceId, nextPins);
            set({
              mode: 'local',
              pins: nextPins,
              saving: false,
              placementMode: false,
              pendingPoint: null,
              notice: null,
            });
            await awardOnce(localPin.id);
            return localPin;
          }
          set({
            saving: false,
            notice: syncMessage(error, 'Could not save pinned note.'),
          });
          return null;
        }
      },

      startEditing(pinId) {
        const pin = get().pins.find((item) => item.id === pinId);
        if (!pin || !isPinAuthor(pin, currentAuthorId())) return;
        set({
          editingPinId: pinId,
          placementMode: false,
          pendingPoint: null,
          notice: null,
        });
      },

      cancelEditing() {
        if (get().editingPinId !== null) {
          set({ editingPinId: null });
        }
      },

      async updatePin(pinId, text) {
        const cleanText = sanitizePinText(text);
        if (!cleanText) return false;

        const { mode, spaceId, pins } = get();
        const existing = pins.find((item) => item.id === pinId);
        if (!existing || !isPinAuthor(existing, currentAuthorId())) return false;

        const nowIso = new Date(now()).toISOString();
        const optimistic: MapPinnedNote = {
          ...existing,
          text: cleanText,
          updated_at: nowIso,
        };

        const nextPins = upsertPin(pins, optimistic);
        if (mode !== 'remote' || !spaceId) {
          writeLocalPins(spaceId, nextPins);
          set({ pins: nextPins, editingPinId: null, notice: null });
          return true;
        }

        const mine = session;
        set({ pins: nextPins, editingPinId: null, saving: true, notice: null });
        try {
          const saved = await api.updateText(pinId, cleanText);
          if (mine !== session) return false;
          set((state) => ({
            pins: saved ? upsertPin(state.pins, saved) : state.pins,
            saving: false,
          }));
          return true;
        } catch (error) {
          if (mine !== session) return false;
          set((state) => ({
            pins: upsertPin(state.pins, existing),
            saving: false,
            notice: syncMessage(error, 'Could not update note.'),
          }));
          return false;
        }
      },

      async deletePin(pinId) {
        const { mode, spaceId, pins } = get();
        const existing = pins.find((item) => item.id === pinId);
        if (!existing || !isPinAuthor(existing, currentAuthorId())) return false;

        const filtered = pins.filter((item) => item.id !== pinId);
        if (mode !== 'remote' || !spaceId) {
          writeLocalPins(spaceId, filtered);
          set((state) => ({
            pins: filtered,
            editingPinId: state.editingPinId === pinId ? null : state.editingPinId,
            manuallyExpandedIds: state.manuallyExpandedIds.filter((id) => id !== pinId),
            notice: null,
          }));
          return true;
        }

        const mine = session;
        set((state) => ({
          pins: filtered,
          editingPinId: state.editingPinId === pinId ? null : state.editingPinId,
          manuallyExpandedIds: state.manuallyExpandedIds.filter((id) => id !== pinId),
          notice: null,
        }));
        try {
          await api.remove(pinId);
          return true;
        } catch (error) {
          if (mine !== session) return false;
          set((state) => ({
            pins: upsertPin(state.pins, existing),
            notice: syncMessage(error, 'Could not delete note.'),
          }));
          return false;
        }
      },

      toggleManualExpand(pinId) {
        set((state) => {
          const exists = state.manuallyExpandedIds.includes(pinId);
          return {
            manuallyExpandedIds: exists
              ? state.manuallyExpandedIds.filter((id) => id !== pinId)
              : [...state.manuallyExpandedIds, pinId],
          };
        });
      },

      setManualExpanded(pinId, expanded) {
        set((state) => {
          const exists = state.manuallyExpandedIds.includes(pinId);
          if (expanded === exists) return state;
          return {
            manuallyExpandedIds: expanded
              ? [...state.manuallyExpandedIds, pinId]
              : state.manuallyExpandedIds.filter((id) => id !== pinId),
          };
        });
      },

      applyRealtimeEvent(eventType, row) {
        const { mode, spaceId } = get();
        if (eventType === 'DELETE') {
          set((state) => ({
            pins: state.pins.filter((item) => item.id !== row.id),
            editingPinId: state.editingPinId === row.id ? null : state.editingPinId,
            manuallyExpandedIds: state.manuallyExpandedIds.filter((id) => id !== row.id),
          }));
          return;
        }

        const fullRow = row as MapPinnedNote;
        if (!fullRow.id) return;
        if (mode === 'remote' && spaceId && fullRow.space_id && fullRow.space_id !== spaceId) {
          return;
        }

        if (!isPinActive(fullRow, now())) {
          set((state) => ({
            pins: state.pins.filter((item) => item.id !== fullRow.id),
            editingPinId: state.editingPinId === fullRow.id ? null : state.editingPinId,
            manuallyExpandedIds: state.manuallyExpandedIds.filter((id) => id !== fullRow.id),
          }));
          return;
        }

        set((state) => ({
          pins: upsertPin(state.pins, fullRow),
        }));
      },

      pruneExpired(nowMs) {
        const currentNow = nowMs ?? now();
        const { pins, mode, spaceId, manuallyExpandedIds, editingPinId } = get();
        const active = pruneExpiredPins(pins, currentNow);
        if (active.length === pins.length) return;
        const activeIds = new Set(active.map((pin) => pin.id));
        if (mode === 'local') {
          writeLocalPins(spaceId, active);
        }
        set({
          pins: active,
          manuallyExpandedIds: manuallyExpandedIds.filter((id) => activeIds.has(id)),
          editingPinId: editingPinId && activeIds.has(editingPinId) ? editingPinId : null,
        });
      },

      dismissNotice() {
        if (get().notice) set({ notice: null });
      },

      reset() {
        session += 1;
        clearPruneTimer();
        awardedPinIds.clear();
        set(initialPinState());
      },
    };
  });
}

export const usePinStore = createPinStore();
