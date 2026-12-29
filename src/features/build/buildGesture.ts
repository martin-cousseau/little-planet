import type { ScreenPoint } from '@/engine/isoMath';

/**
 * What the fingers and the mouse mean in build mode, without React or the DOM.
 *
 * Nothing in here ever saves an edit of a finger: a touch can only aim, and saving
 * takes a button. A second finger ends whatever the first one was doing, and
 * nothing starts again before all of them have left.
 */

export const LONG_PRESS_MS = 350;
export const TOUCH_SLOP_PX = 10;
export const MOUSE_SLOP_PX = 4;

export type GesturePointer = 'mouse' | 'touch';

export interface GestureSample extends ScreenPoint {
  id: number;
  type: GesturePointer;
}

export type GestureTarget =
  | { kind: 'item'; id: string }
  /** The item in hand. */
  | { kind: 'ghost' }
  | { kind: 'floor' };

export interface GestureHost {
  /** Whether something is waiting to be put down. */
  holding: () => boolean;
  /** Takes an existing item in hand. False if it has to stay where it is. */
  pickUp: (id: string) => boolean;
  dragStart: (point: ScreenPoint, type: GesturePointer) => void;
  dragMove: (point: ScreenPoint, type: GesturePointer) => void;
  /** The item was let go of. A mouse puts it down, a finger leaves it to the buttons. */
  dragEnd: (type: GesturePointer) => void;
  /** Everything goes back to how it was before the drag. */
  dragCancel: () => void;
  pan: (dx: number, dy: number) => void;
  tapItem: (id: string) => void;
  tapFloor: (point: ScreenPoint, type: GesturePointer) => void;
  hover: (point: ScreenPoint) => void;
}

interface Press {
  phase: 'pressed' | 'dragging' | 'panning';
  target: GestureTarget;
  type: GesturePointer;
  id: number;
  start: ScreenPoint;
  last: ScreenPoint;
}

export class BuildGesture {
  private press: Press | null = null;
  private readonly down = new Set<number>();
  /** Several fingers are down, or were a moment ago. */
  private blocked = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly host: GestureHost) {}

  pointerDown({ id, type, x, y }: GestureSample, target: GestureTarget): void {
    this.down.add(id);
    if (this.down.size > 1 || this.blocked) {
      this.block();
      return;
    }
    const at = { x, y };
    this.press = { phase: 'pressed', target, type, id, start: at, last: at };
    if (type === 'touch' && target.kind === 'item' && !this.host.holding()) {
      this.timer = setTimeout(() => this.longPress(target.id), LONG_PRESS_MS);
    }
  }

  /** A finger came down somewhere else on the page. */
  otherPointerDown(id: number): void {
    if (this.press && this.press.type === 'touch' && this.press.id !== id) this.block();
  }

  pointerMove({ id, type, x, y }: GestureSample): void {
    const { press } = this;
    const at = { x, y };
    if (!press) {
      if (type === 'mouse' && this.down.size === 0) this.host.hover(at);
      return;
    }
    if (press.id !== id) return;
    if (press.phase === 'pressed') {
      const slop = type === 'mouse' ? MOUSE_SLOP_PX : TOUCH_SLOP_PX;
      if (Math.hypot(x - press.start.x, y - press.start.y) <= slop) return;
      this.stopTimer();
      this.startMoving(press);
    }
    if (press.phase === 'dragging') this.host.dragMove(at, type);
    else this.host.pan(x - press.last.x, y - press.last.y);
    press.last = at;
  }

  pointerUp({ id, type, x, y }: GestureSample): void {
    const { press } = this;
    this.release(id);
    if (!press || press.id !== id) return;
    this.stopTimer();
    this.press = null;
    if (press.phase === 'dragging') this.host.dragEnd(type);
    else if (press.phase === 'pressed') {
      if (press.target.kind === 'item' && !this.host.holding()) this.host.tapItem(press.target.id);
      // A tap on the item in hand leaves it where it is. A click with the mouse puts it down.
      else if (press.target.kind !== 'ghost' || type === 'mouse') this.host.tapFloor({ x, y }, type);
    }
  }

  /** The system has taken the pointer away, for a gesture of its own or because the page was left. */
  pointerCancel(id: number): void {
    if (this.press?.id === id) this.abort();
    this.release(id);
  }

  /** Forgets everything. For when build mode is left in the middle of a gesture. */
  dispose(): void {
    this.abort();
    this.down.clear();
    this.blocked = false;
  }

  private longPress(id: string): void {
    const { press } = this;
    if (press?.phase !== 'pressed') return;
    if (this.host.pickUp(id)) {
      press.phase = 'dragging';
      this.host.dragStart(press.last, press.type);
    } else {
      // Refused. The finger that is still down does nothing more.
      this.press = null;
    }
  }

  private startMoving(press: Press): void {
    const { target, type } = press;
    const holding = this.host.holding();
    // Without a long press a finger that starts on furniture moves the map, as anywhere else.
    const drag = target.kind === 'ghost' ? holding
      : target.kind === 'item' && type === 'mouse' && !holding && this.host.pickUp(target.id);
    press.phase = drag ? 'dragging' : 'panning';
    if (drag) this.host.dragStart(press.start, type);
  }

  private block(): void {
    this.abort();
    this.blocked = this.down.size > 0;
  }

  private abort(): void {
    this.stopTimer();
    const { press } = this;
    this.press = null;
    if (press?.phase === 'dragging') this.host.dragCancel();
  }

  private release(id: number): void {
    this.down.delete(id);
    if (this.down.size === 0) this.blocked = false;
  }

  private stopTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
