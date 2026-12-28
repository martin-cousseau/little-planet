import { createStore, type StoreApi } from 'zustand/vanilla';
import { isNotConfigured, RequestError } from '@/lib/supabase/client';
import { bootstrapGym, sendGymWrite } from '@/lib/supabase/gym';
import { notifyGymSyncCompleted } from '../rewards/rewardsSync';
import {
  deviceStorage,
  discardRejected,
  enqueueWrite,
  flushQueue,
  loadCachedState,
  loadDraft,
  loadQueue,
  ownerStorage,
  readOwner,
  saveCachedState,
  saveDraft,
  switchOwner,
  type StorageLike,
} from './offlineQueue';
import { applyWrite, EMPTY_GYM } from './state';
import type {
  ActiveWorkoutState,
  GymBootstrap,
  GymState,
  GymWriteAction,
  SyncStatus,
} from './types';

export type GymSnapshot = {
  gym: GymState;
  /** The workout in progress. */
  draft: ActiveWorkoutState | null;
  status: SyncStatus;
  /** Writes that the server has not confirmed. */
  pending: number;
  /** The ones among them that the server refused. */
  rejected: number;
};

export type GymApi = {
  bootstrap: (spaceId?: string) => Promise<GymBootstrap>;
  send: (write: GymWriteAction) => Promise<unknown>;
};

export type GymStore = {
  state: StoreApi<GymSnapshot>;
  /** Applies a write here at once, and sends it as soon as possible. */
  write: (write: GymWriteAction) => void;
  setDraft: (draft: ActiveWorkoutState | null) => void;
  /** Sends what is queued and loads the server state. Never rejects. */
  sync: () => Promise<void>;
  /** Drops refused writes and goes back to what the server has. */
  discardRejected: () => Promise<void>;
};

function statusFor(error: unknown): SyncStatus {
  if (isNotConfigured(error)) return 'local';
  return error instanceof RequestError && error.status === 401 ? 'signed-out' : 'offline';
}

/**
 * The gym on this device. Every write goes through the offline queue, so being
 * online only decides how soon it is sent.
 */
export function createGymStore({
  device = deviceStorage(),
  api = { bootstrap: bootstrapGym, send: sendGymWrite },
  userId,
  spaceId,
}: {
  device?: StorageLike;
  api?: GymApi;
  userId?: string;
  spaceId?: string;
} = {}): GymStore {
  let storage =
    userId && userId !== readOwner(device) ? switchOwner(device, userId) : ownerStorage(device);

  const queueCounts = () => {
    const queue = loadQueue(storage);
    return { pending: queue.length, rejected: queue.filter((op) => op.rejected).length };
  };
  const replayQueue = (gym: GymState) =>
    loadQueue(storage).reduce((state, op) => applyWrite(state, op.write), gym);

  const state = createStore<GymSnapshot>(() => ({
    // Without a cache, for example right after a guest signed in, the queue has it all.
    gym: loadCachedState(storage) ?? replayQueue(EMPTY_GYM),
    draft: loadDraft(storage),
    status: 'syncing',
    ...queueCounts(),
  }));

  /** The server has confirmed who is signed in, so queued writes may go out. */
  let connected = false;

  function disconnect(error: unknown): void {
    connected = false;
    state.setState({ status: statusFor(error), ...queueCounts() });
  }

  /** Shows the server state, plus the writes that it does not know about yet. */
  function show(server: GymState): void {
    const gym = replayQueue(server);
    saveCachedState(gym, storage);
    state.setState({ gym });
  }

  async function refresh(): Promise<void> {
    state.setState({ status: 'syncing' });
    try {
      const server = await api.bootstrap(spaceId);
      connected = true;
      if (server.userId !== readOwner(device)) {
        storage = switchOwner(device, server.userId);
        state.setState({ draft: loadDraft(storage) });
      }
      show(server);
      const { sent, unreachable } = await flushQueue(api.send, storage);
      if (unreachable) return disconnect(unreachable);
      if (sent > 0) {
        const latest = await api.bootstrap(spaceId);
        show(latest);
        notifyGymSyncCompleted(latest.spaceId ?? spaceId);
      }
      state.setState({ status: 'synced', ...queueCounts() });
    } catch (error) {
      disconnect(error);
    }
  }

  async function push(): Promise<void> {
    if (!connected) {
      // Without a backend there is nobody to ask again after each edit.
      return state.getState().status === 'local' ? undefined : refresh();
    }
    if (loadQueue(storage).length === 0) return;
    state.setState({ status: 'syncing' });
    const { sent, unreachable } = await flushQueue(api.send, storage);
    if (unreachable) disconnect(unreachable);
    else {
      state.setState({ status: 'synced', ...queueCounts() });
      if (sent > 0) notifyGymSyncCompleted(state.getState().gym.spaceId ?? spaceId);
    }
  }

  // One request sequence at a time. Otherwise a slow bootstrap could overwrite
  // the state with rows from before a write that was sent in the meantime.
  let chain: Promise<void> = Promise.resolve();
  let syncing: Promise<void> | null = null;
  let pushWaiting = false;

  function sync(): Promise<void> {
    syncing ??= chain = chain.then(refresh).finally(() => {
      syncing = null;
    });
    return syncing;
  }

  function schedulePush(): void {
    if (pushWaiting) return;
    pushWaiting = true;
    chain = chain.then(() => {
      pushWaiting = false;
      return push();
    });
  }

  return {
    state,
    write(write) {
      const gym = applyWrite(state.getState().gym, write);
      enqueueWrite(write, storage);
      saveCachedState(gym, storage);
      state.setState({ gym, ...queueCounts() });
      schedulePush();
    },
    setDraft(draft) {
      saveDraft(draft, storage);
      state.setState({ draft });
    },
    sync,
    discardRejected() {
      discardRejected(storage);
      state.setState(queueCounts());
      return sync();
    },
  };
}
