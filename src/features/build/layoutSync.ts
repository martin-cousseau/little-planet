import {
  applyOps, changedKeys, newlyDeleted, opKey, revisionOf, withBaseRevision, type LayoutOp, type LayoutState,
} from '@/engine/layout/ops';
import { isNotConfigured, RequestError } from '@/lib/supabase/client';
import {
  commitLayoutOps, deleteLayoutObject, fetchLayoutSnapshot, layoutRejection, resetLayout,
} from '@/lib/supabase/worldLayout';
import { createSyncQueue, newId, syncMessage } from '../shared/sync';
import type { Deletion } from './arrange';
import { REFUSALS } from './layoutCommit';
import type { LayoutPlacement, LayoutSnapshot } from './layoutContracts';

type ArrangeOp = LayoutOp<LayoutPlacement>;
type FurnitureLayout = LayoutState<LayoutPlacement>;

interface Mutation {
  id: string;
  ops: readonly ArrangeOp[];
}

export interface LayoutSyncEvents {
  /** What to show: the last confirmed layout with everything on top that is still on its way. */
  onChange: (layout: FurnitureLayout) => void;
  /** Somebody else changed these, so an older version of them must not come back. */
  onForeignChange: (keys: ReadonlySet<string>) => void;
  /** These objects of the map are gone for good, whoever has deleted them. Comes before `onForeignChange`. */
  onDeleted: (objectIds: readonly string[]) => void;
  /** A reset invalidated the entire editing session, even unchanged keys. */
  onReset: () => void;
  /** These edits have been taken back. */
  onDrop: (mutationIds: ReadonlySet<string>) => void;
  onProblem: (message: string) => void;
  /** There is no layout yet, and asking for it has failed. Nobody can tell what the room looks like. */
  onUnavailable: (message: string) => void;
}

/** What has become of a request to delete something for good. */
export type DeletionResult =
  | { status: 'deleted' }
  /** It is no longer what the player was told, so they have to be asked again. */
  | { status: 'changed' }
  /** Nobody was reached, and it is not kept for later. If it was `sent`, it may have got through. */
  | { status: 'offline'; sent: boolean }
  | { status: 'failed'; message: string };

/** What has become of a request to reset the room to its default map. */
export type ResetResult =
  | { status: 'reset' }
  | { status: 'offline'; sent: boolean }
  | { status: 'failed'; message: string };
/** Whether the browser knows that there is no connection. */
export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

function resetProblem(error: unknown): string {
  switch (error instanceof RequestError ? error.code : undefined) {
    case 'LAYOUT_OWNER_REQUIRED': return 'Only the owner of this planet can reset the room.';
    case 'LAYOUT_NOT_MIGRATED': return 'Resetting the room isn’t set up on this server yet.';
    case 'LAYOUT_CLIENT_OUTDATED': return 'The map has been updated. Reload before you reset the room.';
    case 'LAYOUT_BUSY': return 'The room keeps changing right now. Try again in a moment.';
    default: return error instanceof RequestError && error.status === 401
      ? syncMessage(error, '') : 'The room couldn’t be reset. Try again in a moment.';
  }
}

const EMPTY: FurnitureLayout = { revision: 0, furniture: [], objects: [], deletedObjectIds: [] };
/** Waits before asking again, for a connection that is gone only for a moment. */
const RETRY_DELAYS_MS = [400, 1600];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** No answer, or one that says nothing about whether the edit got through. */
function isTransient(error: unknown): boolean {
  if (!(error instanceof RequestError)) return true;
  return error.status >= 500 && error.code !== 'SUPABASE_NOT_CONFIGURED' && error.code !== 'LAYOUT_NOT_MIGRATED';
}

function problemMessage(error: unknown): string {
  const reason = layoutRejection(error)?.reason;
  if (reason) return `That change wasn’t saved. ${REFUSALS[reason]}`;
  switch (error instanceof RequestError ? error.code : undefined) {
    case 'LAYOUT_CONFLICT': return 'Somebody else changed that first, so your change wasn’t kept.';
    case 'LAYOUT_OBJECT_DELETED': return 'That has been deleted forever.';
    case 'LAYOUT_LIMIT_REACHED': return 'There’s no room for more furniture here.';
    case 'LAYOUT_CLIENT_OUTDATED': return 'The map has been updated. Reload to keep arranging.';
    default: return syncMessage(error, 'That change wasn’t saved.');
  }
}

function deletionProblem(error: unknown): string {
  switch (error instanceof RequestError ? error.code : undefined) {
    case 'LAYOUT_OBJECT_LOCKED': return 'This belongs to the building, so it can’t be deleted.';
    case 'LAYOUT_NOT_MIGRATED': return 'Deleting forever isn’t set up on this server yet. You can store it instead.';
    case 'LAYOUT_CLIENT_OUTDATED': return 'The map has been updated. Reload before you delete anything.';
    case 'LAYOUT_BUSY': return 'The room keeps changing right now. Nothing was deleted. Try again in a moment.';
    default: return error instanceof RequestError && error.status === 401
      ? syncMessage(error, '') : 'It couldn’t be deleted. Try again in a moment.';
  }
}

/** Which of the edits were made on top of one that failed: to the same thing, or to something standing on it. */
function dependents(failed: Mutation, later: readonly Mutation[]): Mutation[] {
  const keys = new Set(failed.ops.map(opKey));
  return later.filter(({ ops }) => {
    const depends = ops.some((op) => {
      const host = op.kind === 'furniture.insert' ? op.item.host_key
        : op.kind === 'furniture.update' ? op.patch.host_key
          : op.kind === 'object.set' ? op.position.host_key : null;
      return keys.has(opKey(op)) || (host != null && keys.has(host));
    });
    if (depends) for (const op of ops) keys.add(opKey(op));
    return depends;
  });
}

/**
 * Keeps the layout of one world in step with the server, for one player.
 *
 * An edit shows at once and is sent in the background, one after another. What is
 * shown is always worked out anew from the last confirmed layout, so an edit that
 * fails leaves no trace, and one by the partner is never overwritten unseen.
 */
export class LayoutSync {
  private resetRevision = 0;
  private confirmed: FurnitureLayout | null = null;
  private pending: Mutation[] = [];
  private shown: FurnitureLayout = EMPTY;
  private stopped = false;
  private waitingRefresh: Promise<void> | null = null;
  private readonly queue = createSyncQueue();

  /** Without a world everything stays in memory, for the local preview. */
  constructor(private worldId: string | null, private readonly events: LayoutSyncEvents) {
    if (worldId === null) this.confirmed = EMPTY;
  }

  get layout(): FurnitureLayout {
    return this.shown;
  }

  /** False until the layout has arrived. Nothing can be changed before that. */
  get ready(): boolean {
    return this.confirmed !== null;
  }

  /** Whether there is no server behind this, only the local preview. */
  get local(): boolean {
    return this.worldId === null;
  }

  /** Drops whatever is still to come. An edit that is on its way may still arrive at the server. */
  stop(): void {
    this.stopped = true;
  }

  /** Shows an edit, and saves it in the background. Returns its mutation id. */
  commit(ops: readonly ArrangeOp[]): string {
    const mutation: Mutation = { id: newId(), ops };
    this.pending = [...this.pending, mutation];
    if (this.worldId === null) this.settleLocally();
    else void this.queue.run(() => this.send(mutation.id));
    this.show();
    return mutation.id;
  }

  /** Picks up what others have changed. Edits that were made before are sent first. */
  refresh(): Promise<void> {
    this.waitingRefresh ??= this.queue.run(async () => {
      this.waitingRefresh = null;
      await this.load();
    });
    return this.waitingRefresh;
  }

  /** Somebody has announced a revision. Our own are announced too, and are known by the time it is our turn. */
  catchUp(revision: number): Promise<void> {
    return this.queue.run(async () => {
      if ((this.confirmed?.revision ?? -1) < revision) await this.load(true);
    });
  }

  /** Sends every edit so far, and asks for the layout as it is now. False if there is no answer. */
  check(): Promise<boolean> {
    return this.queue.run(() => this.load(true));
  }

  /**
   * Deletes an object of the map for good. Unlike an edit, this is not shown before the server
   * has confirmed it, is tried once, and is forgotten if it does not get through.
   */
  deleteForever(objectId: string, told: Deletion): Promise<DeletionResult> {
    return this.queue.run(async (): Promise<DeletionResult> => {
      const { worldId } = this;
      if (this.stopped || worldId === null || isOffline()) return { status: 'offline', sent: false };
      try {
        const snapshot = await deleteLayoutObject(worldId, newId(), objectId, told);
        if (!this.stopped) {
          this.accept(snapshot);
          this.show();
        }
        return { status: 'deleted' };
      } catch (error) {
        if (this.stopped) return { status: 'offline', sent: true };
        const rejection = layoutRejection(error);
        if (rejection) {
          this.accept(rejection.snapshot);
          this.show();
          return { status: 'changed' };
        }
        // Without an answer it may have been deleted all the same.
        const reached = await this.load(true);
        if (this.confirmed?.deletedObjectIds.includes(objectId)) return { status: 'deleted' };
        const refused = error instanceof RequestError && error.status < 500;
        return reached || refused
          ? { status: 'failed', message: deletionProblem(error) } : { status: 'offline', sent: true };
      }
    });
  }

  /**
   * Resets the world back to its default layout (owner-only on the server).
   * Never optimistic and never queued offline; permanently deleted tombstones stay intact.
   */
  resetRoom(mutationId: string): Promise<ResetResult> {
    return this.queue.run(async (): Promise<ResetResult> => {
      const { worldId } = this;
      if (this.stopped || worldId === null || isOffline()) return { status: 'offline', sent: false };
      try {
        const snapshot = await this.withRetries(() => resetLayout(worldId, mutationId));
        if (!this.stopped) {
          this.accept(snapshot);
          this.show();
        }
        return { status: 'reset' };
      } catch (error) {
        if (this.stopped) return { status: 'offline', sent: true };
        if (isTransient(error)) {
          try {
            const snapshot = await fetchLayoutSnapshot(worldId, mutationId);
            if (this.stopped) return { status: 'offline', sent: true };
            this.accept(snapshot);
            this.show();
            if (snapshot.committedRevision !== null) return { status: 'reset' };
          } catch {
            return { status: 'offline', sent: true };
          }
        }
        return { status: 'failed', message: resetProblem(error) };
      }
    });
  }

  private show(): void {
    this.shown = applyOps(this.confirmed ?? EMPTY, this.pending.flatMap(({ ops }) => ops));
    this.events.onChange(this.shown);
  }

  private settleLocally(): void {
    this.confirmed = applyOps(this.confirmed ?? EMPTY, this.pending.flatMap(({ ops }) => ops));
    this.pending = [];
  }

  /** This deployment has no Supabase after all. */
  private goLocal(): void {
    this.worldId = null;
    this.settleLocally();
    this.show();
  }

  private async withRetries<T>(request: () => Promise<T>): Promise<T> {
    for (const delay of RETRY_DELAYS_MS) {
      try {
        return await request();
      } catch (error) {
        if (this.stopped || !isTransient(error)) throw error;
        await wait(delay);
        if (this.stopped) throw error;
      }
    }
    return request();
  }

  /** Whether the server has answered. */
  private async load(quiet = false): Promise<boolean> {
    const { worldId } = this;
    if (this.stopped || worldId === null) return false;
    try {
      const snapshot = await this.withRetries(() => fetchLayoutSnapshot(worldId));
      if (this.stopped) return false;
      // Nothing has happened since. Whoever compares the list by identity can rest.
      if (this.confirmed?.revision === snapshot.revision) return true;
      this.accept(snapshot);
      this.show();
      return true;
    } catch (error) {
      if (this.stopped) return false;
      if (isNotConfigured(error)) {
        this.goLocal();
        return false;
      }
      if (!this.ready) {
        this.events.onUnavailable(syncMessage(error, 'We couldn’t load your room.'));
      }
      if (!quiet) this.events.onProblem(syncMessage(error, 'Your furniture couldn’t be loaded.'));
      return false;
    }
  }

  private async send(id: string): Promise<void> {
    const mutation = this.pending.find((candidate) => candidate.id === id);
    const { worldId } = this;
    if (this.stopped || !mutation || worldId === null) return;
    try {
      const snapshot = await this.withRetries(() => commitLayoutOps(worldId, id, mutation.ops));
      if (this.stopped) return;
      const { committedRevision } = snapshot;
      const own = new Set(mutation.ops.map(opKey));
      this.pending = this.pending.filter((candidate) => candidate !== mutation).map((later) => ({
        ...later,
        // Made on top of this one, before its revision was known.
        ops: withBaseRevision(later.ops, (key) => (own.has(key) ? committedRevision : null)),
      }));
      this.accept(snapshot, mutation);
      this.show();
    } catch (error) {
      if (this.stopped) return;
      if (isNotConfigured(error)) this.goLocal();
      else await this.fail(mutation, error);
    }
  }

  private accept(snapshot: LayoutSnapshot, committed?: Mutation): void {
    const before = this.confirmed;
    if (before && snapshot.revision < before.revision) return;
    this.confirmed = snapshot;
    if (snapshot.resetRevision > this.resetRevision) {
      this.resetRevision = snapshot.resetRevision;
      if (before) {
        this.pending = [];
        this.events.onReset();
      }
    }
    if (!before) return;
    const foreign = changedKeys(before, snapshot);
    for (const op of committed?.ops ?? []) {
      const key = opKey(op);
      const revision = revisionOf(snapshot, key);
      // Nothing was committed if somebody else had removed it already.
      const ours = snapshot.committedRevision !== null &&
        (op.kind === 'furniture.delete' ? revision === null : revision === snapshot.committedRevision);
      if (ours) foreign.delete(key);
    }
    const deleted = newlyDeleted(before, snapshot);
    if (deleted.length > 0) this.events.onDeleted(deleted);
    if (foreign.size > 0) this.events.onForeignChange(foreign);
  }

  private async fail(mutation: Mutation, error: unknown): Promise<void> {
    const later = this.pending.slice(this.pending.indexOf(mutation) + 1);
    const unreachable = isTransient(error) || (error instanceof RequestError && error.status === 401);
    // Without a connection the rest would only fail one by one.
    const dropped = new Set(unreachable ? this.pending : [mutation, ...dependents(mutation, later)]);
    this.pending = this.pending.filter((candidate) => !dropped.has(candidate));
    const rejection = layoutRejection(error);
    if (rejection) this.accept(rejection.snapshot);
    this.events.onDrop(new Set([...dropped].map(({ id }) => id)));
    this.show();
    this.events.onProblem(problemMessage(error));
    // An edit without an answer may have been saved all the same.
    if (!rejection) await this.load(true);
  }
}
