import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildGesture, LONG_PRESS_MS, type GestureHost, type GestureTarget } from '../buildGesture';

const ITEM: GestureTarget = { kind: 'item', id: 'sofa' };
const GHOST: GestureTarget = { kind: 'ghost' };
const FLOOR: GestureTarget = { kind: 'floor' };

let holding: boolean;
let refuse: boolean;
let calls: string[];
let gesture: BuildGesture;

beforeEach(() => {
  vi.useFakeTimers();
  holding = false;
  refuse = false;
  calls = [];
  const log = (name: string) => (...args: unknown[]) => { calls.push([name, ...args.map((arg) =>
    (typeof arg === 'object' ? `${(arg as { x: number }).x},${(arg as { y: number }).y}` : arg))].join(' ')); };
  const host: GestureHost = {
    holding: () => holding,
    pickUp(id) {
      calls.push(`pickUp ${id}`);
      holding = !refuse;
      return holding;
    },
    dragStart: log('dragStart'), dragMove: log('dragMove'), dragEnd: log('dragEnd'),
    dragCancel() {
      calls.push('dragCancel');
      holding = false;
    },
    pan: log('pan'), tapItem: log('tapItem'), tapFloor: log('tapFloor'), hover: log('hover'),
  };
  gesture = new BuildGesture(host);
});
afterEach(() => {
  gesture.dispose();
  vi.useRealTimers();
});

const touch = (x: number, y: number, id = 1) => ({ id, type: 'touch' as const, x, y });
const mouse = (x: number, y: number) => ({ id: 9, type: 'mouse' as const, x, y });

describe('one finger', () => {
  it('selects with a tap', () => {
    gesture.pointerDown(touch(50, 50), ITEM);
    vi.advanceTimersByTime(120);
    gesture.pointerUp(touch(53, 52));
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual(['tapItem sofa']);
  });

  it('picks up after 350 ms, and not a moment before', () => {
    expect(LONG_PRESS_MS).toBe(350);
    gesture.pointerDown(touch(50, 50), ITEM);
    vi.advanceTimersByTime(349);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['pickUp sofa', 'dragStart 50,50 touch']);
    gesture.pointerMove(touch(80, 90));
    gesture.pointerUp(touch(80, 90));
    expect(calls.slice(2)).toEqual(['dragMove 80,90 touch', 'dragEnd touch']);
  });

  it('allows a finger to tremble during a long press', () => {
    gesture.pointerDown(touch(50, 50), ITEM);
    gesture.pointerMove(touch(56, 55));
    vi.advanceTimersByTime(350);
    expect(calls[0]).toBe('pickUp sofa');
  });

  it('moves the map when it slides away before the long press', () => {
    gesture.pointerDown(touch(50, 50), ITEM);
    gesture.pointerMove(touch(80, 50));
    vi.advanceTimersByTime(1000);
    gesture.pointerMove(touch(85, 60));
    gesture.pointerUp(touch(85, 60));
    expect(calls).toEqual(['pan 30 0', 'pan 5 10']);
  });

  it('drags what is in hand without another long press', () => {
    holding = true;
    gesture.pointerDown(touch(50, 50), GHOST);
    gesture.pointerMove(touch(50, 70));
    gesture.pointerUp(touch(50, 70));
    expect(calls).toEqual(['dragStart 50,50 touch', 'dragMove 50,70 touch', 'dragEnd touch']);
  });

  it('leaves what is in hand alone when it is tapped, and moves it with a tap elsewhere', () => {
    holding = true;
    gesture.pointerDown(touch(50, 50), GHOST);
    gesture.pointerUp(touch(50, 50));
    expect(calls).toEqual([]);
    gesture.pointerDown(touch(90, 90), FLOOR);
    gesture.pointerUp(touch(90, 90));
    expect(calls).toEqual(['tapFloor 90,90 touch']);
  });

  it('does nothing more after an item that has to stay', () => {
    refuse = true;
    gesture.pointerDown(touch(50, 50), ITEM);
    vi.advanceTimersByTime(350);
    gesture.pointerMove(touch(90, 90));
    gesture.pointerUp(touch(90, 90));
    expect(calls).toEqual(['pickUp sofa']);
  });

  it('puts everything back when the system takes the touch away', () => {
    gesture.pointerDown(touch(50, 50), ITEM);
    vi.advanceTimersByTime(350);
    gesture.pointerCancel(1);
    gesture.pointerUp(touch(90, 90));
    expect(calls).toEqual(['pickUp sofa', 'dragStart 50,50 touch', 'dragCancel']);
  });
});

describe('two fingers', () => {
  it('end a long press before it has begun', () => {
    gesture.pointerDown(touch(50, 50), ITEM);
    vi.advanceTimersByTime(200);
    gesture.pointerDown(touch(150, 150, 2), FLOOR);
    vi.advanceTimersByTime(1000);
    gesture.pointerMove(touch(30, 30));
    gesture.pointerUp(touch(30, 30));
    gesture.pointerUp(touch(150, 150, 2));
    expect(calls).toEqual([]);
  });

  it('cancel a drag, and put nothing down however they leave', () => {
    for (const order of [[1, 2], [2, 1]]) {
      calls.length = 0;
      gesture.pointerDown(touch(50, 50), ITEM);
      vi.advanceTimersByTime(350);
      gesture.pointerMove(touch(80, 80));
      gesture.pointerDown(touch(150, 150, 2), FLOOR);
      for (const id of order) {
        gesture.pointerMove(touch(60, 60, id));
        gesture.pointerUp(touch(60, 60, id));
      }
      expect(calls).toEqual(['pickUp sofa', 'dragStart 50,50 touch', 'dragMove 80,80 touch', 'dragCancel']);
    }
  });

  it('never tap, also not the one that stays behind or comes back during the pinch', () => {
    holding = true;
    gesture.pointerDown(touch(50, 50), FLOOR);
    gesture.pointerDown(touch(150, 150, 2), FLOOR);
    gesture.pointerUp(touch(150, 150, 2));
    gesture.pointerDown(touch(150, 150, 3), GHOST);
    gesture.pointerUp(touch(150, 150, 3));
    gesture.pointerUp(touch(50, 50));
    expect(calls).toEqual([]);
    // All of them have left, so the next one counts again.
    gesture.pointerDown(touch(70, 70, 4), FLOOR);
    gesture.pointerUp(touch(70, 70, 4));
    expect(calls).toEqual(['tapFloor 70,70 touch']);
  });

  it('cancel a drag also when the second one is not on the map', () => {
    gesture.pointerDown(touch(50, 50), ITEM);
    vi.advanceTimersByTime(350);
    gesture.otherPointerDown(1);
    expect(calls).not.toContain('dragCancel');
    gesture.otherPointerDown(2);
    gesture.pointerUp(touch(50, 50));
    expect(calls).toEqual(['pickUp sofa', 'dragStart 50,50 touch', 'dragCancel']);
  });
});

describe('the mouse', () => {
  it('drags right away, from where it was pressed', () => {
    gesture.pointerDown(mouse(50, 50), ITEM);
    gesture.pointerMove(mouse(52, 51));
    expect(calls).toEqual([]);
    gesture.pointerMove(mouse(60, 50));
    gesture.pointerUp(mouse(70, 50));
    expect(calls).toEqual(['pickUp sofa', 'dragStart 50,50 mouse', 'dragMove 60,50 mouse', 'dragEnd mouse']);
  });

  it('needs no long press, and holding it still picks nothing up', () => {
    gesture.pointerDown(mouse(50, 50), ITEM);
    vi.advanceTimersByTime(1000);
    gesture.pointerUp(mouse(50, 50));
    expect(calls).toEqual(['tapItem sofa']);
  });

  it('aims while it hovers, and moves the map from the floor', () => {
    gesture.pointerMove(mouse(10, 10));
    gesture.pointerDown(mouse(10, 10), FLOOR);
    gesture.pointerMove(mouse(30, 10));
    gesture.pointerUp(mouse(30, 10));
    gesture.pointerMove(mouse(31, 10));
    expect(calls).toEqual(['hover 10,10', 'pan 20 0', 'hover 31,10']);
  });

  it('puts down what is in hand with a click on it', () => {
    holding = true;
    gesture.pointerDown(mouse(10, 10), GHOST);
    gesture.pointerUp(mouse(10, 10));
    expect(calls).toEqual(['tapFloor 10,10 mouse']);
  });
});

it('forgets a long press when build mode is left', () => {
  gesture.pointerDown(touch(50, 50), ITEM);
  gesture.dispose();
  vi.advanceTimersByTime(1000);
  expect(calls).toEqual([]);
});
