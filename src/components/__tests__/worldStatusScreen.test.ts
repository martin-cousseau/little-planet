// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, click, mount } from '@/features/shared/__tests__/dom';
import { WorldStatusScreen, type WorldStatusScreenProps } from '../WorldStatusScreen';

let view: Awaited<ReturnType<typeof mount>>;
afterEach(() => view.unmount());

async function show(props: Omit<WorldStatusScreenProps, 'onRetry'>) {
  const onRetry = vi.fn();
  view = await mount(createElement(WorldStatusScreen, { ...props, onRetry }));
  const text = (role: string) => view.container.querySelector(`[role="${role}"]`)?.textContent;
  const goOnline = () => act(async () => { window.dispatchEvent(new Event('online')); });
  return { onRetry, text, goOnline };
}

describe('WorldStatusScreen', () => {
  it('says that the world is opening, with nothing to press', async () => {
    const { onRetry, text, goOnline } = await show({});
    expect(text('status')).toBe('Opening Little Planet…');
    expect(text('alert')).toBeUndefined();
    expect(button('Try again')).toBeNull();
    await goOnline();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('shows only the backdrop while it is quiet', async () => {
    await show({ quiet: true });
    expect(view.container.textContent).toBe('');
  });

  it('announces an error, even while it is quiet, and tries again on request', async () => {
    const { onRetry, text } = await show({ error: 'No connection.', quiet: true });
    expect(text('alert')).toBe('No connection.');
    expect(text('status')).toBeUndefined();
    await click(button('Try again'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('tries again by itself when the device is back online', async () => {
    const { onRetry, goOnline } = await show({ error: 'No connection.' });
    await goOnline();
    expect(onRetry).toHaveBeenCalledTimes(1);
    await view.unmount();
    await goOnline();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
