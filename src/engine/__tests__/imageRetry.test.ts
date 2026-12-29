import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETRY_DELAYS_MS, RetryingImageSet } from '../imageRetry';
import type { SpriteImage } from '../paperDoll';

const [FIRST, SECOND] = RETRY_DELAYS_MS;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** Every url fails as many times as `failures` says before it loads. */
function setup(failures: Record<string, number>) {
  const left = { ...failures };
  const load = vi.fn(async (url: string) => {
    if (left[url]! > 0) {
      left[url]!--;
      throw new Error(`No ${url}`);
    }
    return { src: url } as unknown as SpriteImage;
  });
  const set = new RetryingImageSet(Object.keys(failures), load);
  const requests = (url: string) => load.mock.calls.filter(([requested]) => requested === url).length;
  return { set, load, requests };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('RetryingImageSet', () => {
  it('is ready as soon as every image is there', async () => {
    const { set } = setup({ a: 0, b: 0 });
    expect(set.status).toBe('loading');
    expect(set.get('a')).toBeUndefined();
    await settle();
    expect(set.status).toBe('ready');
    expect(set.get('a')).toEqual({ src: 'a' });
  });

  it('tries an image again after each delay, and only that image', async () => {
    const { set, requests } = setup({ a: 0, b: 2 });
    await settle();
    await vi.advanceTimersByTimeAsync(FIRST - 1);
    expect(requests('b')).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests('b')).toBe(2);
    expect(set.status).toBe('loading');
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(set.status).toBe('ready');
    expect([requests('a'), requests('b')]).toEqual([1, 3]);
  });

  it('gives up after the last attempt, until it is told to retry', async () => {
    const { set, requests } = setup({ a: 0, b: 3 });
    await vi.advanceTimersByTimeAsync(FIRST + SECOND);
    expect(set.status).toBe('failed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests('b')).toBe(3);
    set.retry();
    expect(set.status).toBe('loading');
    await settle();
    expect(set.status).toBe('ready');
    expect([requests('a'), requests('b')]).toEqual([1, 4]);
  });

  it('does not ask twice for what is still on its way', async () => {
    const { set, requests } = setup({ a: 1 });
    set.retry();
    await settle();
    set.retry();
    expect(requests('a')).toBe(1);
  });

  it('stops for good when it is disposed', async () => {
    const { set, requests } = setup({ a: 0, b: 5 });
    await settle();
    set.dispose();
    set.retry();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests('b')).toBe(1);
    expect(set.get('a')).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
