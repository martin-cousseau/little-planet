import { describe, expect, it, vi } from 'vitest';
import { UnifiedMovementController } from '../input/stickController';
import { tileToWorldCenter as center, velocityToDirection8 } from '../isoMath';
import { buildWalkGrid, findPath, PLAYER_WALK_SPEED_TILES_PER_SEC } from '../pathfinding';

const sample = (clientX = 0, clientY = 0, timeMs = 0, pointerId = 1) =>
  ({ clientX, clientY, timeMs, pointerId });

describe('unified input', () => {
  it('honors the deadzone, eases, and clamps a captured stick to 56 pixels', () => {
    const control = new UnifiedMovementController();
    control.onPointerDown(sample());
    expect(control.onPointerDown(sample(0, 0, 0, 2))).toBe(false);
    expect(control.onPointerMove(sample(200, 0, 0, 2))).toBe(false);
    control.onPointerMove(sample(5, 0, 250));
    expect(control.input.magnitude).toBe(0);
    control.onPointerMove(sample(31, 0, 260));
    expect(control.input.magnitude).toBeCloseTo(0.5);
    control.onPointerMove(sample(120, 160, 300));
    expect(Math.hypot(control.stick!.offsetX, control.stick!.offsetY)).toBeCloseTo(56);
    expect(control.input.magnitude).toBe(1);
    control.onPointerCancel(1);
    expect(control.stick).toBeNull();
    expect(control.input.source).toBe('none');
  });

  it('distinguishes quick taps, exact thresholds and drags returning to origin', () => {
    const onTap = vi.fn();
    const control = new UnifiedMovementController({ onTap });
    for (const up of [sample(9, 0, 219), sample(0, 0, 220), sample(10, 0, 100)]) {
      control.onPointerDown(sample());
      control.onPointerUp(up);
    }
    control.onPointerDown(sample());
    control.onPointerMove(sample(15, 0, 10));
    control.onPointerUp(sample(0, 0, 40));
    expect(onTap).toHaveBeenCalledExactlyOnceWith(9, 0);
  });

  it('ignores editable shortcuts and prioritizes held keys over touch until release', () => {
    const control = new UnifiedMovementController();
    expect(control.onKeyDown('KeyD', true)).toBe(false);
    expect(control.onKeyDown('Enter')).toBe(false);
    control.onPointerDown(sample());
    control.onPointerMove(sample(60));
    control.onKeyDown('w');
    control.onKeyDown('ArrowRight');
    const { source, vx, vy } = control.input;
    expect(source).toBe('keyboard');
    expect(velocityToDirection8(vx, vy)).toBe('NE');
    control.onKeyUp('KeyW');
    expect(velocityToDirection8(control.input.vx, control.input.vy)).toBe('E');
    control.onKeyUp('ArrowRight');
    expect(control.input.source).toBe('touch');
    control.onKeyDown('ArrowDown');
    control.onBlur();
    expect(control.input.source).toBe('none');
    expect(control.activePointerId).toBeUndefined();
  });

  it('can schedule A* on tap and interrupts the path on either manual source', () => {
    const grid = buildWalkGrid(4, 1, []);
    const position = center(0, 0);
    const cancel = vi.fn();
    const control = new UnifiedMovementController({ onCancelPath: cancel });
    const onTap = () => control.setPath(findPath(grid, position, center(3, 0)));
    control.onPointerDown(sample());
    control.onPointerUp(sample(0, 0, 20), onTap);
    expect(control.input.source).toBe('path');
    expect(control.step(position, 1 / PLAYER_WALK_SPEED_TILES_PER_SEC, grid).position).toEqual(center(1, 0));
    control.onKeyDown('a');
    expect(control.hasPath).toBe(false);
    control.onKeyUp('a');
    onTap();
    control.onPointerDown(sample());
    expect(control.hasPath).toBe(true);
    control.onPointerMove(sample(20));
    expect(control.hasPath).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('releases held keys for a text field without dropping the route', () => {
    const controller = new UnifiedMovementController();
    controller.onKeyDown('KeyW');
    controller.releaseKeys();
    expect(controller.input.source).toBe('none');
    controller.setPath([{ x: 1, y: 1, z: 0 }]);
    controller.releaseKeys();
    expect(controller.hasPath).toBe(true);
  });
});
