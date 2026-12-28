import { useSyncExternalStore } from 'react';
import { useTasksStore, type TasksStore } from '@/stores/useTasksStore';

/**
 * Subscribes to a stable field/reference on `useTasksStore`, using the live store
 * snapshot on both client and server renders so `renderToStaticMarkup` reflects
 * populated store state while keeping Next.js SSR hydration deterministic.
 */
export function useTasksSnapshot<T>(selector: (state: TasksStore) => T): T {
  return useSyncExternalStore(
    useTasksStore.subscribe,
    () => selector(useTasksStore.getState()),
    () => selector(useTasksStore.getState()),
  );
}
