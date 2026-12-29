import type { ImageLoader, SpriteImage } from './paperDoll';

/** Failed as soon as nothing is loading any more and something is still missing. */
export type LoadStatus = 'loading' | 'ready' | 'failed';

/** The waits before the second and the third attempt. After that an image has failed. */
export const RETRY_DELAYS_MS = [500, 2000] as const;

/** Images that are of use only together. Starts loading them right away. */
export class RetryingImageSet {
  private readonly images = new Map<string, SpriteImage>();
  private readonly pending = new Set<string>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private disposed = false;

  constructor(private urls: readonly string[], private readonly load: ImageLoader) {
    this.retry();
  }

  get status(): LoadStatus {
    if (this.urls.some(url => this.pending.has(url))) return 'loading';
    return this.urls.every(url => this.images.has(url)) ? 'ready' : 'failed';
  }

  get(url: string): SpriteImage | undefined {
    return this.images.get(url);
  }

  /** Changes which images are needed. Whatever has arrived is kept, and only what is missing is asked for. */
  require(urls: readonly string[]) {
    this.urls = urls;
    this.retry();
  }

  /** Asks again for whatever is missing, and only for that. */
  retry() {
    if (this.disposed) return;
    for (const url of this.urls) {
      if (this.images.has(url) || this.pending.has(url)) continue;
      this.pending.add(url);
      this.request(url, 0);
    }
  }

  /** Cancels every attempt that is still to come. */
  dispose() {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.images.clear();
  }

  private request(url: string, attempt: number) {
    this.load(url).then((image) => {
      if (this.disposed) return;
      this.images.set(url, image);
      this.pending.delete(url);
    }, () => {
      if (this.disposed) return;
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        this.pending.delete(url);
        return;
      }
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.request(url, attempt + 1);
      }, delay);
      this.timers.add(timer);
    });
  }
}
