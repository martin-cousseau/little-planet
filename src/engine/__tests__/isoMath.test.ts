import { describe, expect, it } from 'vitest';
import {
  clampIntegerZoom,
  ELEVATION_STEP_PX,
  screenToWorld,
  TILE_HEIGHT,
  TILE_WIDTH,
  worldToScreen,
  type CameraState,
} from '@/engine/isoMath';

describe('isoMath (2:1 isometric projection)', () => {
  const camera3x: CameraState = { originX: 400, originY: 200, zoom: 3 };

  it('projects the world origin to the camera origin at z=0', () => {
    expect(worldToScreen({ x: 0, y: 0, z: 0 }, camera3x)).toEqual({ x: 400, y: 200 });
  });

  it('respects the 32px=1m (2:1) ratio and elevation step', () => {
    const cam1x: CameraState = { originX: 0, originY: 0, zoom: 1 };
    expect(worldToScreen({ x: 1, y: 0, z: 0 }, cam1x)).toEqual({
      x: TILE_WIDTH / 2,
      y: TILE_HEIGHT / 2,
    });
    expect(worldToScreen({ x: 0, y: 1, z: 0 }, cam1x)).toEqual({
      x: -TILE_WIDTH / 2,
      y: TILE_HEIGHT / 2,
    });
    expect(worldToScreen({ x: 0, y: 0, z: 2 }, cam1x)).toEqual({
      x: 0,
      y: -2 * ELEVATION_STEP_PX,
    });
  });

  it('round-trips worldToScreen and screenToWorld across elevations and integer zooms', () => {
    for (const zoom of [1, 2, 3, 4] as const) {
      const camera: CameraState = { originX: 320, originY: 180, zoom };
      for (const point of [
        { x: 0, y: 0, z: 0 },
        { x: 7.5, y: 4.25, z: 0 },
        { x: 12, y: 3, z: 2 },
        { x: 5.5, y: 1.5, z: 1.25 },
      ]) {
        const screen = worldToScreen(point, camera);
        const back = screenToWorld(screen, camera, point.z);
        expect(back.x).toBeCloseTo(point.x, 8);
        expect(back.y).toBeCloseTo(point.y, 8);
        expect(back.z).toBeCloseTo(point.z, 8);
      }
    }
  });

  it('clamps arbitrary zoom values to supported integer scales (1..4)', () => {
    expect(clampIntegerZoom(0.2)).toBe(1);
    expect(clampIntegerZoom(2.4)).toBe(2);
    expect(clampIntegerZoom(2.6)).toBe(3);
    expect(clampIntegerZoom(7)).toBe(4);
  });
});
