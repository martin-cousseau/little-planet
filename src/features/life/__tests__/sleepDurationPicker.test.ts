// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, byLabel, click, mount } from '../../shared/__tests__/dom';
import { WHEEL_ROW_HEIGHT, WHEEL_SCROLL_SETTLE_MS, WheelPicker } from '../../shared/WheelPicker';
import { CheckInPanel } from '../CheckInPanel';
import { useLifeStore } from '../lifeStore';
import { today } from '../panelKit';
import { SleepDurationPicker } from '../SleepDurationPicker';

beforeEach(() => {
  useLifeStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function wheelRow(wheel: HTMLElement, value: number): HTMLButtonElement {
  const row = wheel.querySelector<HTMLButtonElement>(`[data-wheel-value="${value}"]`);
  if (!row) throw new Error(`Missing wheel row ${value}`);
  return row;
}

async function keyDown(target: HTMLElement, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}

describe('SleepDurationPicker and WheelPicker interactions', () => {
  it('renders accessible spinbuttons, keeps null unset without emitting, allows explicit 0 h and Clear', async () => {
    const changes: Array<number | null> = [];
    function Harness() {
      const [value, setValue] = useState<number | null>(null);
      return createElement(SleepDurationPicker, {
        value,
        onChange: (next) => {
          changes.push(next);
          setValue(next);
        },
      });
    }

    const view = await mount(createElement(Harness));
    try {
      const hoursWheel = byLabel('Sleep hours')!;
      const minutesWheel = byLabel('Sleep minutes')!;
      expect(hoursWheel.getAttribute('role')).toBe('spinbutton');
      expect(hoursWheel.getAttribute('tabindex')).toBe('0');
      expect(hoursWheel.getAttribute('aria-valuemin')).toBe('0');
      expect(hoursWheel.getAttribute('aria-valuemax')).toBe('12');
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('0');
      expect(hoursWheel.getAttribute('aria-valuetext')).toBe('Not set');
      expect(hoursWheel.getAttribute('data-muted')).toBe('true');

      expect(minutesWheel.getAttribute('role')).toBe('spinbutton');
      expect(minutesWheel.getAttribute('aria-valuemin')).toBe('0');
      expect(minutesWheel.getAttribute('aria-valuemax')).toBe('59');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('0');
      expect(minutesWheel.getAttribute('aria-valuetext')).toBe('Not set');

      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('Not set');
      expect(byLabel('Clear sleep')).toBeNull();
      expect(changes).toEqual([]);

      // Explicitly clicking 0 h records 0 h 00 min.
      await click(wheelRow(hoursWheel, 0));
      expect(changes).toEqual([0]);
      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('0 h');
      expect(hoursWheel.getAttribute('data-muted')).toBeNull();
      expect(hoursWheel.getAttribute('aria-valuetext')).toBe('0 hours');
      expect(byLabel('Clear sleep')).not.toBeNull();

      // Clicking 7 h and 30 min records 7.5.
      await click(wheelRow(hoursWheel, 7));
      await click(wheelRow(minutesWheel, 30));
      expect(changes).toEqual([0, 7, 7.5]);
      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('7 h 30 min');
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('7');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('30');
      expect(minutesWheel.getAttribute('aria-valuetext')).toBe('30 minutes');

      // Clearing restores null ("Not set").
      await click(byLabel('Clear sleep'));
      expect(changes).toEqual([0, 7, 7.5, null]);
      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('Not set');
      expect(byLabel('Clear sleep')).toBeNull();

      // Home from unset explicitly commits 0.
      await keyDown(hoursWheel, 'Home');
      expect(changes).toEqual([0, 7, 7.5, null, 0]);
    } finally {
      await view.unmount();
    }
  });

  it('supports keyboard arrows, Home, End, and Page keys while preventing world movement', async () => {
    const windowKeys: string[] = [];
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (!event.defaultPrevented) windowKeys.push(event.key);
    };
    window.addEventListener('keydown', onWindowKeyDown);

    function Harness() {
      const [value, setValue] = useState<number | null>(7.5);
      return createElement(SleepDurationPicker, { value, onChange: setValue });
    }

    const view = await mount(createElement(Harness));
    try {
      const hoursWheel = byLabel('Sleep hours')!;
      const minutesWheel = byLabel('Sleep minutes')!;

      const up = await keyDown(hoursWheel, 'ArrowUp');
      expect(up.defaultPrevented).toBe(true);
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('8');

      const down = await keyDown(hoursWheel, 'ArrowDown');
      expect(down.defaultPrevented).toBe(true);
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('7');

      const end = await keyDown(hoursWheel, 'End');
      expect(end.defaultPrevented).toBe(true);
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('12');

      const home = await keyDown(hoursWheel, 'Home');
      expect(home.defaultPrevented).toBe(true);
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('0');

      // Boundary ArrowDown stays clamped at 0 and still prevents world movement.
      const clamped = await keyDown(hoursWheel, 'ArrowDown');
      expect(clamped.defaultPrevented).toBe(true);
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('0');

      // Horizontal arrows are also prevented so avatar controls never hijack focus.
      const left = await keyDown(hoursWheel, 'ArrowLeft');
      expect(left.defaultPrevented).toBe(true);

      // Minutes step by 5 on PageUp / PageDown and clamp at 0..59.
      await keyDown(minutesWheel, 'PageUp');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('35');
      await keyDown(minutesWheel, 'End');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('59');
      await keyDown(minutesWheel, 'PageDown');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('54');

      expect(windowKeys).toEqual([]);
    } finally {
      window.removeEventListener('keydown', onWindowKeyDown);
      await view.unmount();
    }
  });

  it('displays > 12h59m values as Saved caption with wheels at 12 h 59 min without rewriting until changed', async () => {
    const onChange = vi.fn();
    let setExternalValue!: (next: number | null) => void;

    function Harness() {
      const [value, setValue] = useState<number | null>(14);
      setExternalValue = setValue;
      return createElement(SleepDurationPicker, {
        value,
        onChange: (next) => {
          onChange(next);
          setValue(next);
        },
      });
    }

    const view = await mount(createElement(Harness));
    try {
      const hoursWheel = byLabel('Sleep hours')!;
      const minutesWheel = byLabel('Sleep minutes')!;

      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('Saved: 14 h');
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('12');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('59');
      expect(hoursWheel.scrollTop).toBe(12 * WHEEL_ROW_HEIGHT);
      expect(minutesWheel.scrollTop).toBe(59 * WHEEL_ROW_HEIGHT);
      expect(onChange).not.toHaveBeenCalled();

      // Pressing ArrowUp at ceiling must NOT silently rewrite 14 h to 12.98.
      await keyDown(hoursWheel, 'ArrowUp');
      expect(onChange).not.toHaveBeenCalled();
      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('Saved: 14 h');

      // Moving the wheel down intentionally replaces the value.
      await keyDown(hoursWheel, 'ArrowDown');
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(11.98);
      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('11 h 59 min');

      // External update back to 14.5 re-syncs wheels to 12:59 without calling onChange again.
      onChange.mockClear();
      await act(async () => setExternalValue(14.5));
      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('Saved: 14 h 30 min');
      expect(hoursWheel.scrollTop).toBe(12 * WHEEL_ROW_HEIGHT);
      expect(minutesWheel.scrollTop).toBe(59 * WHEEL_ROW_HEIGHT);
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it('commits scroll deterministically via scrollend, fake-timer debounce fallback, clears timer on unmount, and suppresses programmatic scroll', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    let setExternal!: (next: number) => void;

    function Harness() {
      const [value, setValue] = useState(2);
      setExternal = setValue;
      return createElement(WheelPicker, {
        label: 'Sleep hours',
        min: 0,
        max: 12,
        value,
        onChange: (next) => {
          onChange(next);
          setValue(next);
        },
      });
    }

    const view = await mount(createElement(Harness));
    try {
      const wheel = byLabel('Sleep hours')!;
      expect(wheel.scrollTop).toBe(2 * WHEEL_ROW_HEIGHT);
      expect(onChange).not.toHaveBeenCalled();

      // 1. When scrollend is supported, direct scrollend commits immediately without timers.
      await act(async () => {
        wheel.scrollTop = 6 * WHEEL_ROW_HEIGHT;
        wheel.dispatchEvent(new Event('scroll'));
      });
      expect(onChange).not.toHaveBeenCalled();
      await act(async () => {
        wheel.dispatchEvent(new Event('scrollend'));
      });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(6);

      // 2. When scrollend is unavailable (e.g. older iOS Safari), debounced scroll fallback coalesces deterministically.
      vi.stubGlobal('onscrollend', undefined);
      onChange.mockClear();
      await act(async () => {
        wheel.scrollTop = 7 * WHEEL_ROW_HEIGHT;
        wheel.dispatchEvent(new Event('scroll'));
      });
      await act(async () => {
        vi.advanceTimersByTime(WHEEL_SCROLL_SETTLE_MS - 20);
      });
      expect(onChange).not.toHaveBeenCalled();

      await act(async () => {
        wheel.scrollTop = 9 * WHEEL_ROW_HEIGHT;
        wheel.dispatchEvent(new Event('scroll'));
      });
      await act(async () => {
        vi.advanceTimersByTime(WHEEL_SCROLL_SETTLE_MS);
      });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(9);

      // 3. Programmatic external prop sync updates scrollTop without feeding back as a user change.
      onChange.mockClear();
      await act(async () => setExternal(4));
      expect(wheel.scrollTop).toBe(4 * WHEEL_ROW_HEIGHT);
      await act(async () => {
        wheel.dispatchEvent(new Event('scroll'));
        wheel.dispatchEvent(new Event('scrollend'));
        vi.advanceTimersByTime(WHEEL_SCROLL_SETTLE_MS * 2);
      });
      expect(onChange).not.toHaveBeenCalled();

      // 4. Mid-smooth-scroll events during programmatic click animation are suppressed.
      const scrollToMock = vi.fn();
      wheel.scrollTo = scrollToMock as unknown as typeof wheel.scrollTo;
      await click(wheelRow(wheel, 10));
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(10);
      expect(scrollToMock).toHaveBeenCalledWith({ top: 10 * WHEEL_ROW_HEIGHT, behavior: 'smooth' });

      onChange.mockClear();
      await act(async () => {
        // Intermediate smooth-scroll frame passing row 7 must not emit 7.
        wheel.scrollTop = 7 * WHEEL_ROW_HEIGHT;
        wheel.dispatchEvent(new Event('scroll'));
        vi.advanceTimersByTime(40);
        // Arrives at target row 10 and ends.
        wheel.scrollTop = 10 * WHEEL_ROW_HEIGHT;
        wheel.dispatchEvent(new Event('scrollend'));
      });
      expect(onChange).not.toHaveBeenCalled();

      // 5. Pending debounce timer is cleared on unmount (no post-unmount callback).
      await act(async () => {
        wheel.scrollTop = 11 * WHEEL_ROW_HEIGHT;
        wheel.dispatchEvent(new Event('scroll'));
      });
      await view.unmount();
      await act(async () => {
        vi.advanceTimersByTime(WHEEL_SCROLL_SETTLE_MS * 2);
      });
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it('respects prefers-reduced-motion by jumping scrollTop directly without smooth scrollTo', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    const onChange = vi.fn();
    const view = await mount(
      createElement(WheelPicker, { label: 'Sleep hours', min: 0, max: 12, value: 2, onChange }),
    );
    try {
      const wheel = byLabel('Sleep hours')!;
      const scrollToSpy = vi.fn();
      wheel.scrollTo = scrollToSpy as unknown as typeof wheel.scrollTo;

      await click(wheelRow(wheel, 8));
      expect(scrollToSpy).not.toHaveBeenCalled();
      expect(wheel.scrollTop).toBe(8 * WHEEL_ROW_HEIGHT);
      expect(onChange).toHaveBeenCalledWith(8);
    } finally {
      await view.unmount();
    }
  });
});

describe('CheckInPanel sleep integration, day changes, and date overflow guardrails', () => {
  it('preserves legacy decimal 7.34 and >12h59m 14 h on unrelated edits, and syncs wheels across day switches', async () => {
    const todayDay = today();
    const store = useLifeStore.getState();

    await store.saveCheckin({
      checkin_date: '2026-03-08',
      mood: 'good',
      energy: 4,
      sleep_hours: 7.34,
      note: 'legacy decimal',
      shared_with_partner: true,
    });
    await store.saveCheckin({
      checkin_date: '2026-03-09',
      mood: 'calm',
      energy: 3,
      sleep_hours: 14,
      note: 'long sleep',
      shared_with_partner: true,
    });
    await store.saveCheckin({
      checkin_date: '2026-03-10',
      mood: 'tired',
      energy: 2,
      sleep_hours: 7.5,
      note: null,
      shared_with_partner: true,
    });

    const view = await mount(createElement(CheckInPanel));
    try {
      // Sleep NumberInput is gone; Day is stacked full-width above Sleep wheels.
      expect(view.container.querySelector('input[type="number"]')).toBeNull();
      const dateInput = view.container.querySelector<HTMLInputElement>('input[type="date"]')!;
      expect(dateInput.value).toBe(todayDay);
      expect(dateInput.closest('label')?.className).toContain('min-w-0');
      expect(dateInput.closest('.grid-cols-2')).toBeNull();

      // List renders formatted durations cleanly.
      expect(view.container.textContent).toContain('7 h 30 min sleep');
      expect(view.container.textContent).toContain('14 h sleep');
      expect(view.container.textContent).toContain('7 h 20 min sleep');

      const hoursWheel = byLabel('Sleep hours')!;
      const minutesWheel = byLabel('Sleep minutes')!;

      // Switch Day -> 2026-03-08 (7.34 stored -> displays 7 h 20 min, keeps 7.34 untouched on note edit).
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(dateInput, '2026-03-08');
        dateInput.dispatchEvent(new Event('input', { bubbles: true }));
        dateInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('7');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('20');
      expect(useLifeStore.getState().drafts.checkin).toMatchObject({ sleep_hours: 7.34 });

      // Edit only mood and save -> 7.34 preserved verbatim.
      await click(button('Radiant'));
      await click(button('Update check-in'));
      const savedLegacy = useLifeStore.getState().checkins.find((row) => row.checkin_date === '2026-03-08');
      expect(savedLegacy?.sleep_hours).toBe(7.34);
      expect(savedLegacy?.mood).toBe('radiant');

      // Switch Day -> 2026-03-09 (14 h stored -> displays Saved: 14 h, wheels at 12:59, keeps 14 on unrelated edit).
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(dateInput, '2026-03-09');
        dateInput.dispatchEvent(new Event('input', { bubbles: true }));
        dateInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('Saved: 14 h');
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('12');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('59');
      await click(button('Good'));
      await click(button('Update check-in'));
      const savedOverMax = useLifeStore.getState().checkins.find((row) => row.checkin_date === '2026-03-09');
      expect(savedOverMax?.sleep_hours).toBe(14);
      expect(savedOverMax?.mood).toBe('good');

      // Switch Day -> today (no saved row, sleep stays null until wheel touched).
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(dateInput, todayDay);
        dateInput.dispatchEvent(new Event('input', { bubbles: true }));
        dateInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(document.querySelector('[data-testid="sleep-duration-summary"]')?.textContent).toBe('Not set');
      expect(hoursWheel.getAttribute('aria-valuenow')).toBe('0');
      expect(minutesWheel.getAttribute('aria-valuenow')).toBe('0');
    } finally {
      await view.unmount();
    }
  });

  it('declares shared iOS date sizing rules in globals.css, 44px wheel rules in phase23.css, and min-w-0 on TripEditor date labels', () => {
    const root = process.cwd();
    const globalsCss = readFileSync(path.resolve(root, 'app/globals.css'), 'utf8');
    expect(globalsCss).toMatch(/input\[type=['"]date['"]\]/);
    expect(globalsCss).toContain('min-width: 0;');
    expect(globalsCss).toContain('max-width: 100%;');
    expect(globalsCss).toContain('box-sizing: border-box;');
    expect(globalsCss).toContain('@supports (-webkit-touch-callout: none)');
    expect(globalsCss).toContain('::-webkit-date-and-time-value');

    const phase23Css = readFileSync(path.resolve(root, 'src/features/phase23.css'), 'utf8');
    expect(phase23Css).toContain('--lp-wheel-row: 44px;');
    expect(phase23Css).toContain('scroll-snap-type: y mandatory;');
    expect(phase23Css).toContain('scroll-snap-align: center;');
    expect(phase23Css).toContain('overscroll-behavior: contain;');
    expect(phase23Css).toContain('touch-action: pan-y;');
    expect(phase23Css).toContain('.lp-wheel-selection');

    const tripEditorSource = readFileSync(path.resolve(root, 'src/features/travel/TripEditor.tsx'), 'utf8');
    const dateLabelMatches = [...tripEditorSource.matchAll(/<label className="([^"]+)">\s*(?:Arrival|Departure)/g)];
    expect(dateLabelMatches).toHaveLength(2);
    for (const match of dateLabelMatches) {
      expect(match[1]).toContain('min-w-0');
    }
  });
});
