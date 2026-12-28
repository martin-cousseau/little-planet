/**
 * Runs one write at a time and skips to the newest value. Quick taps in the
 * wardrobe would otherwise race, and an older outfit could be stored last.
 */
export function createLatestWriter<T>(
  write: (value: T) => Promise<unknown>,
  /** `superseded` means a newer value is already on its way. */
  onError: (error: unknown, value: T, superseded: boolean) => void,
): (value: T) => void {
  let queued: { value: T } | null = null;
  let running = false;

  async function run() {
    running = true;
    while (queued) {
      const { value } = queued;
      queued = null;
      try {
        await write(value);
      } catch (error) {
        onError(error, value, queued !== null);
      }
    }
    running = false;
  }

  return (value) => {
    queued = { value };
    if (!running) void run();
  };
}
