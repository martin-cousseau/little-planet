import { ELEVATION_STEP_PX, TILE_HEIGHT, worldToScreen, type CameraState } from './isoMath';
import type { PixelContext } from './paperDoll';
import type { AABB3D } from './types';

/** Unscaled, unpanned camera. Everything is rasterized in these pixels first. */
export const logical: CameraState = { originX: 0, originY: 0, zoom: 1 };

export function projected(x: number, y: number, z: number) {
  const p = worldToScreen({ x, y, z }, logical);
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

/** Rasterize 2:1 edges as two-pixel runs. Canvas path strokes would blend edge pixels. */
export function block(ctx: PixelContext, box: AABB3D, color: string, grid = false) {
  const { x, y } = projected(box.xMin, box.yMin, box.zMax);
  const w = Math.max(1, Math.round((box.xMax - box.xMin) * TILE_HEIGHT / 2));
  const d = Math.max(1, Math.round((box.yMax - box.yMin) * TILE_HEIGHT / 2));
  const h = Math.round((box.zMax - box.zMin) * ELEVATION_STEP_PX);
  if (h > 0) {
    for (let side = 0; side < 2; side++) {
      const length = side ? d : w;
      const start = side ? w : d;
      const sign = side ? -1 : 1;
      for (let i = 0; i < length; i++) {
        const left = x + sign * (i - start) * 2 - side * 2;
        ctx.fillStyle = color;
        ctx.fillRect(left, y + start + i, 2, h);
        ctx.fillStyle = side ? '#42243b66' : '#6636483a';
        ctx.fillRect(left, y + start + i, 2, h);
        ctx.fillStyle = '#402837';
        ctx.fillRect(left, y + start + i + h - 1, 2, 1);
      }
    }
  }
  for (let i = 0; i < w + d; i++) {
    const left = x + (Math.max(0, i - d) - Math.min(i + 1, d)) * 2;
    const right = x + (Math.min(i + 1, w) - Math.max(0, i - w)) * 2;
    ctx.fillStyle = color;
    ctx.fillRect(left, y + i, right - left, 1);
    ctx.fillStyle = grid ? '#87544527' : '#fff1cc99';
    if (i < d) ctx.fillRect(left, y + i, 2, 1);
    if (i < w) ctx.fillRect(right - 2, y + i, 2, 1);
  }
}
