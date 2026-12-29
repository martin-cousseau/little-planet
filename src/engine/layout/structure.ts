import levelJson from '@/data/sunlitHubLevel.json';
import type { ScreenPoint } from '../isoMath';
import type { SunlitHubLevel } from '../sunlitHubLevel';
import { findAssembly } from './definitions';
import type { ObjectPosition } from './ops';

/**
 * Pure geometry and rules for movable hub structures (LIT-164):
 * - Main staircase (`main_staircase`): south or east edge of the loft, updating
 *   art, handrails, stair tiles with flight id, landings, and balcony railings.
 * - Lounge steps (`lounge_steps`): any exposed east- or south-facing edge of the
 *   lounge platform (3..9 tiles wide), updating art, stair tiles with flight id,
 *   and landings.
 * - Lounge platform (`p:<x>:<y>`): raise/lower cells inside the lounge footprint
 *   bounds, regenerating seamless floor regions and NB3 edge trim.
 * - Support columns (`column_0`..`column_4`): movable anywhere under the loft,
 *   storable and permanently deletable.
 */

export const PLATFORM_BOUNDS = {
  minX: 1,
  maxX: 19,
  minY: 17,
  maxY: 33,
} as const;

export const LOFT_BOUNDS = {
  minX: 1,
  maxX: 15,
  minY: 1,
  maxY: 16,
} as const;

export const LOUNGE_ELEVATION = 0.686;
export const MEZZANINE_ELEVATION = 4.899;

export const MIN_LOUNGE_STEPS_SPAN = 3;
export const MAX_LOUNGE_STEPS_SPAN = 9;

export type PlatformValue = 'lounge' | 'ground' | null;
export type Platforms = Record<string, { value: PlatformValue; revision: number }>;
export type PlatformOp = { kind: 'platform.set'; key: string; value: PlatformValue; baseRevision: number };

export type StructureKind = 'main_staircase' | 'lounge_steps' | 'lounge_platform' | 'column';

export const MAIN_STAIR_HOME: ObjectPosition = {
  level_id: 'ground', pos_x: 10, pos_y: 17, rotation: 0, host_key: null,
};

export const LOUNGE_STEPS_HOME: ObjectPosition = {
  level_id: 'lounge', pos_x: 16, pos_y: 25, rotation: 0, host_key: null,
};

/** Exact step heights along the 6-tile flight to the mezzanine, matching sunlitHubLevel.json. */
const MAIN_STAIR_STEPS = [4.899, 4.083, 3.266, 2.45, 1.633, 0.817, 0.0] as const;

const PLATFORM_KEY_RE = /^p:([1-9]\d?):([1-9]\d?)$/;

export const platformKey = (x: number, y: number) => `p:${x}:${y}`;
export const isPlatformKey = (key: string) => key.startsWith('p:');
export const cellId = (x: number, y: number) => `${x},${y}`;

export function parsePlatformKey(key: string): ScreenPoint | null {
  const match = PLATFORM_KEY_RE.exec(key);
  if (!match) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  if (
    x < PLATFORM_BOUNDS.minX || x > PLATFORM_BOUNDS.maxX ||
    y < PLATFORM_BOUNDS.minY || y > PLATFORM_BOUNDS.maxY
  ) return null;
  return { x, y };
}

export function isPlatformValue(value: unknown): value is PlatformValue {
  return value === null || value === 'lounge' || value === 'ground';
}

export function isDefaultLoungeCell(x: number, y: number): boolean {
  return DEFAULT_LOUNGE_CELLS.has(cellId(x, y));
}

export const DEFAULT_LOUNGE_CELLS: ReadonlySet<string> = (() => {
  const cells = new Set<string>();
  const lounge = levelJson.levels.find(l => l.id === 'lounge');
  if (lounge) {
    for (const r of lounge.tileRegions) {
      for (let y = Math.ceil(r.y - 0.5); y + 0.5 < r.y + r.depth; y++) {
        for (let x = Math.ceil(r.x - 0.5); x + 0.5 < r.x + r.width; x++) {
          cells.add(cellId(x, y));
        }
      }
    }
  }
  return cells;
})();

export function resolvedLoungeCells(platforms?: Platforms): Set<string> {
  const cells = new Set(DEFAULT_LOUNGE_CELLS);
  if (!platforms) return cells;
  for (const [key, entry] of Object.entries(platforms)) {
    const point = parsePlatformKey(key);
    if (!point || !entry) continue;
    const id = cellId(point.x, point.y);
    if (entry.value === 'lounge') cells.add(id);
    else if (entry.value === 'ground') cells.delete(id);
    else if (isDefaultLoungeCell(point.x, point.y)) cells.add(id);
    else cells.delete(id);
  }
  return cells;
}

export function sameLoungeAsDefault(cells: ReadonlySet<string>): boolean {
  if (cells.size !== DEFAULT_LOUNGE_CELLS.size) return false;
  for (const id of DEFAULT_LOUNGE_CELLS) if (!cells.has(id)) return false;
  return true;
}

/** True iff the lounge platform is non-empty and forms one 4-connected region. */
export function isLoungeConnected(cells: ReadonlySet<string>): boolean {
  if (cells.size === 0) return false;
  const first = cells.values().next().value!;
  const queue = [first];
  const seen = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const [x, y] = queue[i]!.split(',').map(Number) as [number, number];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const next = cellId(x + dx, y + dy);
      if (cells.has(next) && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen.size === cells.size;
}

/** Classifies a `placement: 'structure'` assembly, or null for non-structure assemblies. */
export function structureKindOf(objectId: string): StructureKind | null {
  const assembly = findAssembly(objectId);
  if (!assembly || assembly.placement !== 'structure') return null;
  if (objectId === 'main_staircase') return 'main_staircase';
  if (objectId === 'lounge_steps') return 'lounge_steps';
  if (objectId === 'lounge_platform') return 'lounge_platform';
  if (objectId.startsWith('column_')) return 'column';
  return null;
}

/** Structures that players select and drag directly in Arrange mode. */
export function isDraggableStructure(objectId: string): boolean {
  const kind = structureKindOf(objectId);
  return kind === 'main_staircase' || kind === 'lounge_steps' || kind === 'column';
}

/** Whether tile `(x, y)` sits underneath the mezzanine deck. */
export function isUnderLoft(x: number, y: number): boolean {
  return x >= LOFT_BOUNDS.minX && x <= LOFT_BOUNDS.maxX && y >= LOFT_BOUNDS.minY && y <= LOFT_BOUNDS.maxY;
}

/** Merges lounge cells into minimal rectangular tileRegions for seamless NB3 tiling. */
export function loungeTileRegions(cells: ReadonlySet<string>): SunlitHubLevel['levels'][number]['tileRegions'] {
  interface Span { x: number; width: number; y: number; depth: number }
  const active = new Map<string, Span>();
  const finished: Span[] = [];
  for (let y = PLATFORM_BOUNDS.minY; y <= PLATFORM_BOUNDS.maxY; y++) {
    const rowSpans = new Set<string>();
    let x = PLATFORM_BOUNDS.minX;
    while (x <= PLATFORM_BOUNDS.maxX) {
      if (!cells.has(cellId(x, y))) {
        x++;
        continue;
      }
      const start = x;
      while (x <= PLATFORM_BOUNDS.maxX && cells.has(cellId(x, y))) x++;
      const width = x - start;
      const key = `${start}:${width}`;
      rowSpans.add(key);
      const prev = active.get(key);
      if (prev) prev.depth++;
      else active.set(key, { x: start, width, y, depth: 1 });
    }
    for (const [key, span] of active) {
      if (!rowSpans.has(key)) {
        finished.push(span);
        active.delete(key);
      }
    }
  }
  finished.push(...active.values());
  return finished
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(({ x, y, width, depth }) => ({
      assetId: 'item_22_lounge_wood_floor_tile', x, y, width, depth, span: 6,
    }));
}

type PlatformEdge = SunlitHubLevel['levels'][number]['platformEdges'][number];
type LevelObject = SunlitHubLevel['segments'][number];
type StairTile = SunlitHubLevel['stairs'][number]['tiles'][number];

const LOUNGE_EDGE_ART_LEN = 4;
const LOUNGE_EDGE_THICK = 0.325;

function loungeCornicePiece(
  id: string, axis: 'x' | 'y', edgeCoord: number, start: number, len: number,
): PlatformEdge {
  const clipMax = Math.min(1, Number(((len + LOUNGE_EDGE_THICK) / (LOUNGE_EDGE_ART_LEN + LOUNGE_EDGE_THICK) + 0.012).toFixed(4)));
  const clip: [number, number][] = [[0, 0], [clipMax, 0], [clipMax, 1], [0, 1]];
  if (axis === 'y') {
    return {
      kind: 'asset', id, assetId: 'item_3_timber_cornice',
      tileX: edgeCoord - LOUNGE_EDGE_THICK, tileY: start, zOffset: -LOUNGE_ELEVATION,
      footprint: { width: LOUNGE_EDGE_THICK, depth: len, height: LOUNGE_ELEVATION },
      anchor: 'bottom_center', layer: 'world', flipX: false, parentId: null,
      solid: false, scaleMultiplier: 1, pitch: 0,
      art: { tileX: edgeCoord - LOUNGE_EDGE_THICK, tileY: start + len - LOUNGE_EDGE_ART_LEN, width: LOUNGE_EDGE_THICK, depth: LOUNGE_EDGE_ART_LEN },
      clip,
    };
  }
  return {
    kind: 'asset', id, assetId: 'item_3_timber_cornice',
    tileX: start, tileY: edgeCoord - LOUNGE_EDGE_THICK, zOffset: -LOUNGE_ELEVATION,
    footprint: { width: len, depth: LOUNGE_EDGE_THICK, height: LOUNGE_ELEVATION },
    anchor: 'bottom_center', layer: 'world', flipX: true, parentId: null,
    solid: false, scaleMultiplier: 1, pitch: 0,
    art: { tileX: start + len - LOUNGE_EDGE_ART_LEN, tileY: edgeCoord - LOUNGE_EDGE_THICK, width: LOUNGE_EDGE_ART_LEN, depth: LOUNGE_EDGE_THICK },
    clip,
  };
}

function loungeCornerCap(x: number, y: number): PlatformEdge {
  return {
    kind: 'asset', id: `lounge_corner_${x}_${y}`, assetId: 'item_2_timber_wall_post',
    tileX: x + 0.65, tileY: y + 0.65, zOffset: -LOUNGE_ELEVATION,
    footprint: { width: 0.35, depth: 0.35, height: LOUNGE_ELEVATION },
    anchor: 'bottom_center', layer: 'world', flipX: false, parentId: null,
    solid: false, scaleMultiplier: 1, pitch: 0,
    art: { tileX: x + 0.65, tileY: y + 0.65, width: 0.35, depth: 0.35 },
    clip: [[0, 0.86], [1, 0.86], [1, 1], [0, 1]],
  };
}

/**
 * Wave B still lacks the lounge platform face and both corner assets.
 * Generates platform edges for a reshaped lounge platform (or moved lounge steps).
 * Every visible non-step drop-off edge gets an NB3 timber cornice fascia (`item_3_timber_cornice`)
 * over its dark-wood riser face, and outer corners get an NB3 timber cap (`item_2_timber_wall_post`).
 */
export function buildLoungePlatformEdges(
  cells: ReadonlySet<string>,
  stepTiles: ReadonlySet<string>,
  stepAxis: 'x' | 'y',
): PlatformEdge[] {
  const result: PlatformEdge[] = [];
  let pieceIdx = 0;

  // East-facing exposed edges (x + 1 is not lounge).
  for (let x = PLATFORM_BOUNDS.minX; x <= PLATFORM_BOUNDS.maxX; x++) {
    let y = PLATFORM_BOUNDS.minY;
    while (y <= PLATFORM_BOUNDS.maxY) {
      const exposed = cells.has(cellId(x, y)) && !cells.has(cellId(x + 1, y));
      if (!exposed) {
        y++;
        continue;
      }
      const start = y;
      while (y <= PLATFORM_BOUNDS.maxY && cells.has(cellId(x, y)) && !cells.has(cellId(x + 1, y))) y++;
      result.push({
        kind: 'face', id: `lounge_face_e_${x + 1}_${start}`, axis: 'y',
        tileX: x + 1, tileY: start, length: y - start, drop: LOUNGE_ELEVATION, color: '#7b4524',
      });
      // Non-step portions along this east edge get NB3 timber fascia.
      let segY = start;
      while (segY < y) {
        const covered = stepAxis === 'x' && stepTiles.has(cellId(x + 1, segY));
        if (covered) {
          segY++;
          continue;
        }
        const runStart = segY;
        while (segY < y && !(stepAxis === 'x' && stepTiles.has(cellId(x + 1, segY)))) segY++;
        for (let at = runStart; at < segY; at += LOUNGE_EDGE_ART_LEN) {
          const len = Math.min(LOUNGE_EDGE_ART_LEN, segY - at);
          result.push(loungeCornicePiece(`lounge_trim_e_${pieceIdx++}`, 'y', x + 1, at, len));
        }
      }
    }
  }

  // South-facing exposed interior edges (y + 1 is inside room <= 33 and not lounge).
  for (let y = PLATFORM_BOUNDS.minY; y < PLATFORM_BOUNDS.maxY; y++) {
    let x = PLATFORM_BOUNDS.minX;
    while (x <= PLATFORM_BOUNDS.maxX) {
      const exposed = cells.has(cellId(x, y)) && !cells.has(cellId(x, y + 1));
      if (!exposed) {
        x++;
        continue;
      }
      const start = x;
      while (x <= PLATFORM_BOUNDS.maxX && cells.has(cellId(x, y)) && !cells.has(cellId(x, y + 1))) x++;
      result.push({
        kind: 'face', id: `lounge_face_s_${start}_${y + 1}`, axis: 'x',
        tileX: start, tileY: y + 1, length: x - start, drop: LOUNGE_ELEVATION, color: '#7b4524',
      });
      let segX = start;
      while (segX < x) {
        const covered = stepAxis === 'y' && stepTiles.has(cellId(segX, y + 1));
        if (covered) {
          segX++;
          continue;
        }
        const runStart = segX;
        while (segX < x && !(stepAxis === 'y' && stepTiles.has(cellId(segX, y + 1)))) segX++;
        for (let at = runStart; at < segX; at += LOUNGE_EDGE_ART_LEN) {
          const len = Math.min(LOUNGE_EDGE_ART_LEN, segX - at);
          result.push(loungeCornicePiece(`lounge_trim_s_${pieceIdx++}`, 'x', y + 1, at, len));
        }
      }
    }
  }

  // Outer corner caps where an exposed east and south edge meet (outside steps).
  for (let y = PLATFORM_BOUNDS.minY; y < PLATFORM_BOUNDS.maxY; y++) {
    for (let x = PLATFORM_BOUNDS.minX; x <= PLATFORM_BOUNDS.maxX; x++) {
      if (!cells.has(cellId(x, y))) continue;
      const eastExposed = !cells.has(cellId(x + 1, y)) && !(stepAxis === 'x' && stepTiles.has(cellId(x + 1, y)));
      const southExposed = !cells.has(cellId(x, y + 1)) && !(stepAxis === 'y' && stepTiles.has(cellId(x, y + 1)));
      if (eastExposed && southExposed) result.push(loungeCornerCap(x, y));
    }
  }

  // Base skirt under wall_left_lounge_0..1 wherever x = 1 was lowered to ground.
  let wallY = PLATFORM_BOUNDS.minY;
  while (wallY <= PLATFORM_BOUNDS.maxY) {
    if (cells.has(cellId(1, wallY))) {
      wallY++;
      continue;
    }
    const start = wallY;
    while (wallY <= PLATFORM_BOUNDS.maxY && !cells.has(cellId(1, wallY))) wallY++;
    for (let at = start; at < wallY; at += LOUNGE_EDGE_ART_LEN) {
      result.push(loungeCornicePiece(`lounge_wall_skirt_${at}`, 'y', 1, at, Math.min(LOUNGE_EDGE_ART_LEN, wallY - at)));
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Main staircase (`main_staircase`)
// ---------------------------------------------------------------------------

export interface MainStairPlacement {
  readonly axis: 'x' | 'y';
  readonly edge: 'south' | 'east';
  readonly openStart: number;
  readonly openEnd: number;
  readonly bodyTiles: readonly ScreenPoint[];
  readonly footLandingTiles: readonly ScreenPoint[];
  readonly headLandingTiles: readonly ScreenPoint[];
  readonly stairTiles: readonly StairTile[];
}

export function isMainStairSpot(pos: ObjectPosition): boolean {
  if (pos.host_key !== null || pos.level_id !== 'ground') return false;
  if (pos.rotation === 0) return pos.pos_y === 17 && pos.pos_x >= 1 && pos.pos_x <= 11;
  if (pos.rotation === 1) return pos.pos_x === 16 && pos.pos_y >= 1 && pos.pos_y <= 12;
  return false;
}

export function isMainStairHome(pos: ObjectPosition): boolean {
  return pos.host_key === null && pos.level_id === 'ground' && pos.pos_x === 10 && pos.pos_y === 17 && pos.rotation === 0;
}

export function mainStairPlacement(pos: ObjectPosition): MainStairPlacement | null {
  if (!isMainStairSpot(pos)) return null;
  const south = pos.rotation === 0;
  const bodyTiles: ScreenPoint[] = [];
  const stairTiles: StairTile[] = [];
  for (let step = 0; step < 6; step++) {
    const zStart = MAIN_STAIR_STEPS[step]!;
    const zEnd = MAIN_STAIR_STEPS[step + 1]!;
    for (let lane = 0; lane < 5; lane++) {
      const tileX = south ? pos.pos_x + lane : pos.pos_x + step;
      const tileY = south ? pos.pos_y + step : pos.pos_y + lane;
      bodyTiles.push({ x: tileX, y: tileY });
      stairTiles.push({ tileX, tileY, zStart, zEnd });
    }
  }
  const footLandingTiles = Array.from({ length: 5 }, (_, lane) =>
    (south ? { x: pos.pos_x + lane, y: pos.pos_y + 6 } : { x: pos.pos_x + 6, y: pos.pos_y + lane }));
  const headLandingTiles = Array.from({ length: 5 }, (_, lane) =>
    (south ? { x: pos.pos_x + lane, y: pos.pos_y - 1 } : { x: pos.pos_x - 1, y: pos.pos_y + lane }));
  const base = south ? pos.pos_x : pos.pos_y;
  return {
    axis: south ? 'y' : 'x',
    edge: south ? 'south' : 'east',
    openStart: base - 0.1,
    openEnd: base + 5.05,
    bodyTiles,
    footLandingTiles,
    headLandingTiles,
    stairTiles,
  };
}

const RAILING_ART_LEN = 8;
const RAILING_THICK = 0.247;
const DEFAULT_STAIR_OPEN_START = 9.9;
const DEFAULT_STAIR_OPEN_END = 15.05;
const MIN_RAILING_LEN = 0.25;

function subtractInterval(start: number, end: number, cutStart: number, cutEnd: number): [number, number][] {
  if (cutEnd <= start + 1e-6 || cutStart >= end - 1e-6) return [[start, end]];
  const out: [number, number][] = [];
  if (cutStart - start > MIN_RAILING_LEN) out.push([start, cutStart]);
  if (end - cutEnd > MIN_RAILING_LEN) out.push([cutEnd, end]);
  return out;
}

function balconyRailingSegment(id: string, edge: 'south' | 'east', start: number, end: number): LevelObject {
  const len = end - start;
  const clipMax = Math.min(1, Number(((len + RAILING_THICK) / (RAILING_ART_LEN + RAILING_THICK) + 0.012).toFixed(4)));
  const clip: [number, number][] = [[0, 0], [clipMax, 0], [clipMax, 1], [0, 1]];
  if (edge === 'south') {
    return {
      id, assetId: 'item_13_balcony_railing', levelId: 'mezzanine',
      tileX: start, tileY: 16.753, zOffset: 0,
      footprint: { width: len, depth: RAILING_THICK, height: 2.2 },
      anchor: 'bottom_center', layer: 'world', flipX: true, parentId: null,
      solid: true, scaleMultiplier: 1, pitch: 0,
      art: { tileX: end - RAILING_ART_LEN, tileY: 16.753, width: RAILING_ART_LEN, depth: RAILING_THICK },
      clip,
    };
  }
  return {
    id, assetId: 'item_13_balcony_railing', levelId: 'mezzanine',
    tileX: 15.753, tileY: start, zOffset: 0,
    footprint: { width: RAILING_THICK, depth: len, height: 2.2 },
    anchor: 'bottom_center', layer: 'world', flipX: false, parentId: null,
    solid: true, scaleMultiplier: 1, pitch: 0,
    art: { tileX: 15.753, tileY: end - RAILING_ART_LEN, width: RAILING_THICK, depth: RAILING_ART_LEN },
    clip,
  };
}

/**
 * Updates mezzanine balcony railings and railing perches when `main_staircase` moves:
 * - Opens a clean passage in surviving railings on the new stair edge.
 * - Closes the vacated default south opening `[9.9, 15.05]` using NB3 `item_13_balcony_railing`.
 * - Never revives any railing assembly that was stored or deleted forever.
 */
export function adaptMezzanineRailings(
  segments: readonly LevelObject[],
  petAnchors: readonly SunlitHubLevel['petAnchors'][number][],
  stairPos: ObjectPosition,
): { segments: LevelObject[]; petAnchors: SunlitHubLevel['petAnchors'] } {
  if (isMainStairHome(stairPos)) return { segments: [...segments], petAnchors: [...petAnchors] };
  const placement = mainStairPlacement(stairPos);
  if (!placement) return { segments: [...segments], petAnchors: [...petAnchors] };

  const { edge, openStart, openEnd } = placement;
  const nextSegments: LevelObject[] = [];
  for (const seg of segments) {
    const isSouth = seg.id.startsWith('railing_south_');
    const isEast = seg.id.startsWith('railing_east_');
    if ((isSouth && edge === 'south') || (isEast && edge === 'east')) {
      const start = isSouth ? seg.tileX : seg.tileY;
      const end = start + (isSouth ? seg.footprint.width : seg.footprint.depth);
      const pieces = subtractInterval(start, end, openStart, openEnd);
      if (pieces.length === 1 && Math.abs(pieces[0]![0] - start) < 1e-6 && Math.abs(pieces[0]![1] - end) < 1e-6) {
        nextSegments.push(seg);
      } else {
        pieces.forEach(([a, b], i) => {
          nextSegments.push(balconyRailingSegment(i === 0 ? seg.id : `${seg.id}_split_${i}`, edge, a, b));
        });
      }
      continue;
    }
    nextSegments.push(seg);
  }

  // Fill the vacated portion(s) of the default south stair opening (never touches user-deleted railings).
  const fillSpans = edge === 'south'
    ? subtractInterval(DEFAULT_STAIR_OPEN_START, DEFAULT_STAIR_OPEN_END, openStart, openEnd)
    : [[DEFAULT_STAIR_OPEN_START, DEFAULT_STAIR_OPEN_END] as [number, number]];
  let fillIndex = 0;
  for (const [start, end] of fillSpans) {
    for (let at = start; at < end - 1e-6; at += 5.5) {
      const pieceEnd = Math.min(end, at + 5.5);
      if (pieceEnd - at > MIN_RAILING_LEN) {
        nextSegments.push(balconyRailingSegment(`railing_south_stair_fill_${fillIndex++}`, 'south', at, pieceEnd));
      }
    }
  }

  // Drop railing perches that now fall inside the open stair head.
  const nextAnchors = petAnchors.filter((anchor) => {
    if (anchor.kind !== 'perch' || !anchor.tags.includes('mezz_railing')) return true;
    const onSouth = anchor.y >= 16.5 && anchor.x >= openStart - 0.15 && anchor.x <= openEnd + 0.15;
    const onEast = anchor.x >= 15.5 && anchor.y >= openStart - 0.15 && anchor.y <= openEnd + 0.15;
    return !(edge === 'south' ? onSouth : onEast);
  });

  return { segments: nextSegments, petAnchors: nextAnchors };
}

// ---------------------------------------------------------------------------
// Lounge steps (`lounge_steps`)
// ---------------------------------------------------------------------------

export interface LoungeStepsPlacement {
  readonly axis: 'x' | 'y';
  readonly span: number;
  readonly bodyTiles: readonly ScreenPoint[];
  readonly headLandingTiles: readonly ScreenPoint[];
  readonly footLandingTiles: readonly ScreenPoint[];
  readonly stairTiles: readonly StairTile[];
}

export function isLoungeStepsHome(pos: ObjectPosition): boolean {
  return pos.host_key === null && (pos.level_id === 'lounge' || pos.level_id === 'ground') &&
    pos.pos_x === 16 && pos.pos_y === 25 && pos.rotation === 0;
}

export function loungeStepsPlacement(
  loungeCells: ReadonlySet<string>,
  pos: ObjectPosition,
): LoungeStepsPlacement | null {
  if (pos.host_key !== null || (pos.level_id !== 'lounge' && pos.level_id !== 'ground')) return null;
  if (pos.rotation !== 0 && pos.rotation !== 1) return null;
  const east = pos.rotation === 0;
  let span = 0;
  if (east) {
    if (pos.pos_x < 2 || pos.pos_x > 40) return null;
    for (let i = 0; i < MAX_LOUNGE_STEPS_SPAN; i++) {
      const y = pos.pos_y + i;
      if (y < PLATFORM_BOUNDS.minY || y > PLATFORM_BOUNDS.maxY) break;
      if (!loungeCells.has(cellId(pos.pos_x - 1, y)) || loungeCells.has(cellId(pos.pos_x, y))) break;
      span++;
    }
  } else {
    if (pos.pos_y < PLATFORM_BOUNDS.minY + 1 || pos.pos_y > PLATFORM_BOUNDS.maxY - 1) return null;
    for (let i = 0; i < MAX_LOUNGE_STEPS_SPAN; i++) {
      const x = pos.pos_x + i;
      if (x < PLATFORM_BOUNDS.minX || x > 41) break;
      if (!loungeCells.has(cellId(x, pos.pos_y - 1)) || loungeCells.has(cellId(x, pos.pos_y))) break;
      span++;
    }
  }
  if (span < MIN_LOUNGE_STEPS_SPAN) return null;

  const bodyTiles: ScreenPoint[] = [];
  const headLandingTiles: ScreenPoint[] = [];
  const footLandingTiles: ScreenPoint[] = [];
  const stairTiles: StairTile[] = [];
  for (let i = 0; i < span; i++) {
    const tileX = east ? pos.pos_x : pos.pos_x + i;
    const tileY = east ? pos.pos_y + i : pos.pos_y;
    bodyTiles.push({ x: tileX, y: tileY });
    headLandingTiles.push(east ? { x: tileX - 1, y: tileY } : { x: tileX, y: tileY - 1 });
    footLandingTiles.push(east ? { x: tileX + 1, y: tileY } : { x: tileX, y: tileY + 1 });
    stairTiles.push({ tileX, tileY, zStart: LOUNGE_ELEVATION, zEnd: 0 });
  }
  return {
    axis: east ? 'x' : 'y',
    span,
    bodyTiles,
    headLandingTiles,
    footLandingTiles,
    stairTiles,
  };
}

const LOUNGE_STEP_ART_LEN = 5.13;
const LOUNGE_STEP_ART_THICK = 1.27;

export function buildLoungeStepsSegments(
  backAuthored: LevelObject,
  frontAuthored: LevelObject,
  pos: ObjectPosition,
  span: number,
): LevelObject[] {
  if (isLoungeStepsHome(pos) && span === MAX_LOUNGE_STEPS_SPAN) {
    return [backAuthored, frontAuthored];
  }
  const turned = pos.rotation === 1;
  if (span >= 6) {
    const half = span / 2;
    const back: LevelObject = {
      ...backAuthored,
      levelId: 'lounge',
      zOffset: -LOUNGE_ELEVATION,
      tileX: pos.pos_x,
      tileY: pos.pos_y,
      footprint: turned ? { width: half, depth: 1, height: 0.68 } : { width: 1, depth: half, height: 0.68 },
      flipX: turned,
      parentId: null,
      clip: undefined,
      art: turned
        ? { tileX: pos.pos_x, tileY: pos.pos_y, width: LOUNGE_STEP_ART_LEN, depth: LOUNGE_STEP_ART_THICK }
        : { tileX: pos.pos_x, tileY: pos.pos_y, width: LOUNGE_STEP_ART_THICK, depth: LOUNGE_STEP_ART_LEN },
    };
    const front: LevelObject = {
      ...frontAuthored,
      levelId: 'lounge',
      zOffset: -LOUNGE_ELEVATION,
      tileX: turned ? pos.pos_x + half : pos.pos_x,
      tileY: turned ? pos.pos_y : pos.pos_y + half,
      footprint: turned ? { width: half, depth: 1, height: 0.68 } : { width: 1, depth: half, height: 0.68 },
      flipX: turned,
      parentId: backAuthored.id,
      clip: undefined,
      art: turned
        ? { tileX: pos.pos_x + span - LOUNGE_STEP_ART_LEN, tileY: pos.pos_y, width: LOUNGE_STEP_ART_LEN, depth: LOUNGE_STEP_ART_THICK }
        : { tileX: pos.pos_x, tileY: pos.pos_y + span - LOUNGE_STEP_ART_LEN, width: LOUNGE_STEP_ART_THICK, depth: LOUNGE_STEP_ART_LEN },
    };
    return [back, front];
  }

  // Compact span (3..5 tiles): keep `lounge_steps` (referenced by stair link segmentId) clipped cleanly.
  const clipMax = Math.min(1, Number(((span + 0.2) / LOUNGE_STEP_ART_LEN).toFixed(4)));
  const single: LevelObject = {
    ...frontAuthored,
    levelId: 'lounge',
    zOffset: -LOUNGE_ELEVATION,
    tileX: pos.pos_x,
    tileY: pos.pos_y,
    footprint: turned ? { width: span, depth: 1, height: 0.68 } : { width: 1, depth: span, height: 0.68 },
    flipX: turned,
    parentId: null,
    art: turned
      ? { tileX: pos.pos_x + span - LOUNGE_STEP_ART_LEN, tileY: pos.pos_y, width: LOUNGE_STEP_ART_LEN, depth: LOUNGE_STEP_ART_THICK }
      : { tileX: pos.pos_x, tileY: pos.pos_y + span - LOUNGE_STEP_ART_LEN, width: LOUNGE_STEP_ART_THICK, depth: LOUNGE_STEP_ART_LEN },
    clip: [[0, 0], [clipMax, 0], [clipMax, 1], [0, 1]],
  };
  return [single];
}
