import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Mounts into the page of the DOM test environment, and lets pending promises settle. */
export async function mount(element: ReactElement) {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  await act(async () => root.render(element));
  return {
    container,
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

/** Anything a screen reader would find by this exact name, wherever it was mounted. */
export function byLabel(label: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
}

export function button(text: string): HTMLButtonElement | null {
  return [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === text) ?? null;
}

export async function click(target: HTMLElement | null) {
  if (!target) throw new Error('Nothing to click');
  await act(async () => target.click());
}

export async function press(key: string) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

/** Replaces the frame clock. Each call runs the callbacks that are due, `ms` later. */
export function mockFrames() {
  let now = 0;
  let nextId = 0;
  let queue = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    queue.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  return async (ms: number) => {
    now += ms;
    const due = queue;
    queue = new Map();
    await act(async () => due.forEach((callback) => callback(now)));
  };
}
