import { describe, expect, it } from 'vitest';
import {
  clampZoom, MAX_ZOOM, MIN_ZOOM,
  footprintToAABB, isoToScreen, pickTileAtScreen, projectAABBToScreenBounds, screenDirectionToIsoVelocity,
  screenToIso, tileToWorldCenter, velocityToDirection8, worldToTile,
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

  it('clamps arbitrary continuous linear zoom values to [MIN_ZOOM, MAX_ZOOM]', () => {
    expect(clampZoom(0.2)).toBe(MIN_ZOOM);
    expect(clampZoom(1.37)).toBeCloseTo(1.37, 8);
    expect(clampZoom(2.4)).toBeCloseTo(2.4, 8);
    expect(clampZoom(7)).toBe(MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(MIN_ZOOM);
  });
});

describe('world geometry', () => {
  const camera = { originX: 100, originY: 50, zoom: 2 } as const;

  it('uses a stable footprint origin during rotation and projects all extremes', () => {
    const size = { width: 3, depth: 1, height: 2 };
    const rotated = footprintToAABB(1, 2, 1, size, 90);
    expect(rotated).toEqual({ xMin: 1, xMax: 2, yMin: 2, yMax: 5, zMin: 1, zMax: 3 });
    expect(footprintToAABB(1, 2, 1, size, 270)).toEqual(rotated);
    expect(footprintToAABB(1, 2, 1, size, 180).xMax).toBe(4);
    expect(projectAABBToScreenBounds(rotated, camera)).toEqual({ left: -156, right: 100, top: -46, bottom: 210 });
  });

  it('round-trips aliases and floors negative tile coordinates', () => {
    const point = tileToWorldCenter(-2, 3, 1.5);
    expect(screenToIso(isoToScreen(point, camera), camera, point.z)).toEqual(point);
    expect(worldToTile(point)).toEqual({ x: -2, y: 3 });
  });

  it('picks the mezzanine before the underlying floor, with safe grid clipping', () => {
    const screen = isoToScreen(tileToWorldCenter(3, 3, 2), camera);
    const height = (x: number, y: number) => {
      expect(x >= 0 && x < 4 && y >= 0 && y < 4).toBe(true);
      return x === 3 && y === 3 ? 2 : 0;
    };
    expect(pickTileAtScreen(screen, camera, height, 8, 4, 4)).toEqual({ x: 3, y: 3, z: 2 });
    expect(pickTileAtScreen(screen, camera, height, 1, 4, 4)).toEqual({ x: 1, y: 1, z: 0 });
    expect(pickTileAtScreen({ x: 999, y: 0 }, camera, height, 8, 4, 4)).toBeNull();
  });

  it('visits fractional surfaces between integer ray samples', () => {
    const screen = isoToScreen({ x: 2.1, y: 3.9, z: 1.5 }, camera);
    expect(pickTileAtScreen(screen, camera, (x, y) => x === 2 && y === 3 ? 1.5 : 0))
      .toEqual({ x: 2, y: 3, z: 1.5 });
  });

  it('preserves joystick strength with 0.72 vertical speed and a stable idle facing', () => {
    const north = screenDirectionToIsoVelocity(0, -1);
    expect(Math.hypot(north.vx, north.vy)).toBeCloseTo(0.72);
    expect(north.vx).toBe(north.vy);
    const east = screenDirectionToIsoVelocity(0.5, 0);
    expect(Math.hypot(east.vx, east.vy)).toBeCloseTo(0.5);
    expect(east.vx).toBe(-east.vy);
    expect(velocityToDirection8(0, 0, 'W')).toBe('W');
  });

  it.each([
    [1, 0, 'SE'], [0, 1, 'SW'], [-1, 0, 'NW'], [0, -1, 'NE'],
    [1, 1, 'S'], [-1, -1, 'N'], [1, -1, 'E'], [-1, 1, 'W'],
  ] as const)('faces with world velocity %i, %i', (vx, vy, facing) => {
    expect(velocityToDirection8(vx, vy)).toBe(facing);
  });
});
