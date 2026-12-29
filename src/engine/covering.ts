import { screenToWorld } from './isoMath';
import { logical } from './pixelBlock';
import type { AABB3D, ScreenBounds } from './types';

/** Opacity of whatever is in front of the place that something is being arranged at. */
export const COVER_ALPHA = 0.35;

/** Something that is drawn, with where it stands and where it is seen. */
export interface Coverer {
  id: string;
  aabb: AABB3D;
  screenBounds: ScreenBounds;
}

const EPS = 1e-6;

/** Whether `a` is nearer to the viewer than `b`. Two boxes that share some of the floor are side by side. */
function isInFront(a: AABB3D, b: AABB3D): boolean {
  const nearer = a.xMin >= b.xMax - EPS || a.yMin >= b.yMax - EPS || a.zMin >= b.zMax - EPS;
  const farther = a.xMax <= b.xMin + EPS || a.yMax <= b.yMin + EPS || a.zMax <= b.zMin + EPS;
  return nearer && !farther;
}

/** Whether a rectangle of the screen shows any of the floor of a box. */
function showsFloor({ left, right, top, bottom }: ScreenBounds, { xMin, xMax, yMin, yMax, zMin }: AABB3D): boolean {
  // Seen from the floor, a rectangle is a diamond. The two are apart if one of the axes of either tells them apart.
  const at = (x: number, y: number) => screenToWorld({ x, y }, logical, zMin);
  if (at(left, top).x >= xMax || at(right, bottom).x <= xMin) return false;
  if (at(right, top).y >= yMax || at(left, bottom).y <= yMin) return false;
  const middle = at((left + right) / 2, (top + bottom) / 2);
  const across = at(right, top).x - at(left, top).x;
  const down = at(left, bottom).x - at(left, top).x;
  // Across the screen x - y grows, and down the screen x + y does.
  return middle.x - middle.y - across < xMax - yMin && middle.x - middle.y + across > xMin - yMax &&
    middle.x + middle.y - down < xMax + yMax && middle.x + middle.y + down > xMin + yMin;
}

/** Everything that hides a part of the floor below `place` from the viewer. */
export function coveringIds(place: AABB3D, sprites: readonly Coverer[]): string[] {
  return sprites.filter(({ aabb, screenBounds }) => isInFront(aabb, place) && showsFloor(screenBounds, place))
    .map(({ id }) => id);
}
