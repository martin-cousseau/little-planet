import { worldToScreen, worldToTile, type CameraState, type WorldPoint } from '@/engine/isoMath';
import { findPath, getElevationAt, isWalkable, MAX_STEP_HEIGHT, type WalkGrid } from '@/engine/pathfinding';
import type { DiagonalFacing } from './kissTypes';

/** Maximum tile distance for initiating a kiss immediately without approaching. */
export const KISS_ADJACENT_MAX_DIST = 1.35;

/** Accepted arrival distance when only a diagonal neighbor tile is walkable (sqrt(2) ≈ 1.414). */
export const KISS_ARRIVAL_FALLBACK_DIST = 1.5;

const UNIT_CAMERA: CameraState = { originX: 0, originY: 0, zoom: 1 };

/** Default screen-space SE unit vector (32, 16) normalized, used if players overlap on the same tile. */
const FALLBACK_SCREEN_UNIT = {
  ux: 32 / Math.hypot(32, 16),
  uy: 16 / Math.hypot(32, 16),
} as const;

const CARDINAL_OFFSETS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const DIAGONAL_OFFSETS: readonly (readonly [number, number])[] = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

export interface AdjacentTileResult {
  tile: { x: number; y: number };
  target: WorldPoint;
  path: WorldPoint[];
  maxArrivalDist: number;
}

export function oppositeDiagonal(dir: DiagonalFacing): DiagonalFacing {
  switch (dir) {
    case 'SE':
      return 'NW';
    case 'NW':
      return 'SE';
    case 'SW':
      return 'NE';
    case 'NE':
      return 'SW';
  }
}

/**
 * Computes which NB3 diagonal direction (`SE`, `SW`, `NW`, `NE`) faces from `from` toward `to`.
 * Recall isoMath: +x points SE (down-right), +y points SW (down-left), -x points NW, -y points NE.
 */
export function computeFacingToward(
  from: Pick<WorldPoint, 'x' | 'y'>,
  to: Pick<WorldPoint, 'x' | 'y'>,
): DiagonalFacing {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return 'SE';
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? 'SE' : 'NW';
  }
  return dy >= 0 ? 'SW' : 'NE';
}

/** Guaranteed opposite face-to-face pair for two interacting characters. */
export function computePairFacings(
  fromPos: Pick<WorldPoint, 'x' | 'y'>,
  toPos: Pick<WorldPoint, 'x' | 'y'>,
): { fromFacing: DiagonalFacing; toFacing: DiagonalFacing } {
  const fromFacing = computeFacingToward(fromPos, toPos);
  return {
    fromFacing,
    toFacing: oppositeDiagonal(fromFacing),
  };
}

/** Unit vector in 2:1 isometric screen space pointing from `fromPos` toward `toPos`. */
export function computeScreenUnitVector(
  fromPos: WorldPoint,
  toPos: WorldPoint,
): { ux: number; uy: number } {
  const a = worldToScreen(fromPos, UNIT_CAMERA);
  const b = worldToScreen(toPos, UNIT_CAMERA);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(len) || len < 1e-4) {
    return { ...FALLBACK_SCREEN_UNIT };
  }
  return { ux: dx / len, uy: dy / len };
}

function measurePathLength(start: Pick<WorldPoint, 'x' | 'y'>, path: readonly WorldPoint[]): number {
  let total = 0;
  let prevX = start.x;
  let prevY = start.y;
  for (const pt of path) {
    total += Math.hypot(pt.x - prevX, pt.y - prevY);
    prevX = pt.x;
    prevY = pt.y;
  }
  return total;
}

function searchCandidateRing(
  grid: WalkGrid,
  fromPos: WorldPoint,
  partnerPos: WorldPoint,
  offsets: readonly (readonly [number, number])[],
  maxArrivalDist: number,
): AdjacentTileResult | null {
  const partnerTile = worldToTile(partnerPos);
  const fromTile = worldToTile(fromPos);

  interface ScoredCandidate {
    result: AdjacentTileResult;
    pathLen: number;
    euclid: number;
    southBias: number;
  }

  let best: ScoredCandidate | null = null;

  for (const [ox, oy] of offsets) {
    const tx = partnerTile.x + ox;
    const ty = partnerTile.y + oy;
    if (tx < 0 || ty < 0 || tx >= grid.width || ty >= grid.height) continue;
    if (!isWalkable(grid, tx, ty, partnerPos.z)) continue;

    const targetX = tx + 0.5;
    const targetY = ty + 0.5;
    const targetZ = getElevationAt(grid, targetX, targetY, partnerPos.z);
    if (Math.abs(targetZ - partnerPos.z) > MAX_STEP_HEIGHT) continue;

    const target: WorldPoint = { x: targetX, y: targetY, z: targetZ };
    let path: WorldPoint[];
    if (fromTile.x === tx && fromTile.y === ty) {
      path = [target];
    } else {
      path = findPath(grid, fromPos, target, { allowNearestReachable: false });
      if (path.length === 0) continue;
    }

    const pathLen = measurePathLength(fromPos, path);
    const euclid = Math.hypot(targetX - fromPos.x, targetY - fromPos.y);
    // Higher tx + ty sits toward the front (south) of the isometric room so faces show nicely.
    const southBias = tx + ty;

    if (
      !best ||
      pathLen < best.pathLen - 1e-4 ||
      (Math.abs(pathLen - best.pathLen) <= 1e-4 &&
        (euclid < best.euclid - 1e-4 ||
          (Math.abs(euclid - best.euclid) <= 1e-4 && southBias > best.southBias)))
    ) {
      best = {
        result: { tile: { x: tx, y: ty }, target, path, maxArrivalDist },
        pathLen,
        euclid,
        southBias,
      };
    }
  }

  return best?.result ?? null;
}

/**
 * Finds the nearest walkable, reachable tile adjacent to `partnerPos` on the same elevation band.
 * Prefers the 4 cardinal neighbors (`dist <= 1.35`), falling back to diagonal neighbors (`dist <= 1.50`)
 * only if all 4 cardinals are blocked or unreachable.
 */
export function findNearestAdjacentTile(
  grid: WalkGrid,
  fromPos: WorldPoint,
  partnerPos: WorldPoint,
): AdjacentTileResult | null {
  const cardinal = searchCandidateRing(
    grid,
    fromPos,
    partnerPos,
    CARDINAL_OFFSETS,
    KISS_ADJACENT_MAX_DIST,
  );
  if (cardinal) return cardinal;

  return searchCandidateRing(
    grid,
    fromPos,
    partnerPos,
    DIAGONAL_OFFSETS,
    KISS_ARRIVAL_FALLBACK_DIST,
  );
}
