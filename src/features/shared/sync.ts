import { RequestError } from '@/lib/supabase/client';

/** A UUID, also on plain http on the local network, where randomUUID is missing. */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/** Owns the rows of the local preview, where nobody is signed in. */
export const LOCAL_OWNER = 'local';

/** Calls that run strictly one after another, so an edit never overtakes its insert. */
export interface SyncQueue {
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Resolves once everything queued so far has settled. */
  idle(): Promise<void>;
}

export function createSyncQueue(): SyncQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run(task) {
      const result = tail.then(task);
      tail = result.catch(() => undefined);
      return result;
    },
    async idle() {
      let seen;
      do {
        seen = tail;
        await seen;
      } while (seen !== tail);
    },
  };
}

type Row = { id: string };

export function patchRow<T extends Row>(
  rows: readonly T[],
  id: string,
  patch: NoInfer<Partial<T>>,
): T[] {
  return rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
}

/**
 * Takes a failed edit back. Fields that have been edited again since keep their
 * newer value.
 */
export function revertRow<T extends Row>(
  rows: readonly T[],
  id: string,
  patch: NoInfer<Partial<T>>,
  before: T,
): T[] {
  return rows.map((row) => {
    if (row.id !== id) return row;
    const reverted = { ...row };
    for (const key of Object.keys(patch) as (keyof T)[]) {
      if (Object.is(row[key], patch[key])) reverted[key] = before[key];
    }
    return reverted;
  });
}

/** What to tell the player when a write did not reach the server. */
export function syncMessage(error: unknown, what: string): string {
  if (error instanceof RequestError) {
    if (error.status === 401) return 'You’ve been signed out. Reload to sign in again.';
    if (error.status === 404) return `Your partner may have removed this. ${what}`;
  }
  return `${what} Check your connection and try again.`;
}
