type LockNavigator = { wakeLock?: Pick<WakeLock, 'request'> };
type LockDocument = Pick<
  Document,
  'visibilityState' | 'addEventListener' | 'removeEventListener'
>;

export type WakeLockHandle = { release: () => void };

/**
 * Keeps the screen on until `release`. The browser drops the lock whenever the
 * page is hidden, so it is requested again when the page comes back. Without
 * support or permission this does nothing. `onChange` tells whether it holds.
 */
export function keepScreenAwake(
  onChange: (active: boolean) => void = () => {},
  nav: LockNavigator = navigator,
  doc: LockDocument = document,
): WakeLockHandle {
  let released = false;
  let requesting = false;
  let sentinel: WakeLockSentinel | null = null;

  async function acquire(): Promise<void> {
    if (released || requesting || sentinel || doc.visibilityState !== 'visible') return;
    requesting = true;
    try {
      const lock = await nav.wakeLock?.request('screen');
      if (!lock) return;
      if (released) {
        await lock.release();
        return;
      }
      sentinel = lock;
      lock.addEventListener('release', () => {
        if (sentinel !== lock) return;
        sentinel = null;
        onChange(false);
      });
      onChange(true);
    } catch {
      // Refused, for example in low power mode. The workout goes on without it.
    } finally {
      requesting = false;
    }
  }

  const onVisibilityChange = () => void acquire();
  doc.addEventListener('visibilitychange', onVisibilityChange);
  void acquire();

  return {
    release() {
      released = true;
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      const lock = sentinel;
      sentinel = null;
      if (lock) {
        onChange(false);
        lock.release().catch(() => {});
      }
    },
  };
}
