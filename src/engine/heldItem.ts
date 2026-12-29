import { ELEVATION_STEP_PX, worldToScreen, type ScreenPoint } from './isoMath';
import type { PixelContext } from './paperDoll';
import { logical } from './pixelBlock';
import type { HeldItem } from './types';

/** The green and the red of build mode, which phase23.css has for everything that is not on a canvas. */
const TONES = {
  ok: { outline: '#37b87f', fill: 'rgba(71, 201, 143, 0.55)', line: 'rgba(226, 255, 241, 0.8)' },
  bad: { outline: '#e2483d', fill: 'rgba(229, 88, 74, 0.38)', line: 'rgba(255, 226, 221, 0.7)' },
  /** The very tiles that are in the way. */
  wrong: { outline: '#e2483d', fill: 'rgba(214, 45, 34, 0.78)', line: 'rgba(255, 226, 221, 0.95)' },
};
const CELL_INSET = 0.04;
const SHADOW_INSET = 0.2;
const SHADOW_COLOR = 'rgba(24, 14, 10, 0.3)';
/** World pixels that the shadow reaches further than its box, with round corners. */
const SHADOW_EDGE = 6;

/** In world pixels, the way from tile (0, 0) at height 0 to where an item is held. */
export const heldOffset = ({ at }: HeldItem): ScreenPoint => worldToScreen(at, logical);

/** What has to be shown again if any of it changes: an item at rest is painted once. */
export function sameHeld(a: HeldItem, b: HeldItem): boolean {
  return a.objects === b.objects && a.furniture === b.furniture && a.cells === b.cells && a.ok === b.ok &&
    a.at.x === b.at.x && a.at.y === b.at.y && a.at.z === b.at.z;
}

function diamond(ctx: PixelContext, x: number, y: number, width: number, depth: number, z: number, inset: number) {
  const corners = [
    [x + inset, y + inset], [x + width - inset, y + inset],
    [x + width - inset, y + depth - inset], [x + inset, y + depth - inset],
  ] as const;
  ctx.beginPath();
  corners.forEach(([cx, cy], i) => {
    const point = worldToScreen({ x: cx, y: cy, z }, logical);
    if (i) ctx.lineTo(point.x, point.y);
    else ctx.moveTo(point.x, point.y);
  });
  ctx.closePath();
}

/**
 * The tiles below an item in hand, green where it fits and red where it does not, and its
 * shadow. `hairline` is one pixel of the screen in world pixels.
 */
export function drawHeldFootprint(ctx: PixelContext, { at, ok, footprint, cells, lift }: HeldItem, hairline: number) {
  ctx.save();
  ctx.lineJoin = 'round';
  for (const cell of cells) {
    const tone = TONES[!cell.ok ? 'wrong' : ok ? 'ok' : 'bad'];
    diamond(ctx, cell.x, cell.y, cell.width, cell.depth, at.z, CELL_INSET);
    ctx.fillStyle = tone.fill;
    ctx.fill();
    ctx.strokeStyle = tone.line;
    ctx.lineWidth = hairline;
    ctx.stroke();
  }
  const { width, depth } = footprint;
  diamond(ctx, at.x, at.y, width, depth, at.z, 0);
  ctx.strokeStyle = TONES[ok ? 'ok' : 'bad'].outline;
  ctx.lineWidth = 2.5 * hairline;
  ctx.stroke();
  // The higher it is held, the smaller its shadow.
  const inset = Math.min(SHADOW_INSET + lift / ELEVATION_STEP_PX / 8, width / 3, depth / 3);
  diamond(ctx, at.x, at.y, width, depth, at.z, inset);
  ctx.fillStyle = ctx.strokeStyle = SHADOW_COLOR;
  ctx.fill();
  ctx.lineWidth = SHADOW_EDGE;
  ctx.globalAlpha = 0.35;
  ctx.stroke();
  ctx.restore();
}
