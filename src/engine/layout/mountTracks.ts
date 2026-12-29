import { findAssembly, type Assembly } from './definitions';
import type { TileBox } from './occupancy';
import type { LayoutRotation, ObjectPosition } from './ops';

/**
 * Pure data-driven mount tracks for every `placement: 'mounted'` assembly in the Sunlit Hub.
 * Has no dependency on `sunlitHubLevel.ts` or `resolve.ts` so both the resolver and validator
 * can share the exact same rules without circular imports.
 */

export type MountKind =
  | 'wall_art'
  | 'loft_ivy'
  | 'bar_frame'
  | 'pendant'
  | 'window'
  | 'cornice'
  | 'wall_post'
  | 'corner_post';

/** A linear wall, cornice, overhang, or ceiling beam track for unhosted mounted fixtures. */
export interface MountTrack {
  readonly id: string;
  readonly kinds: readonly MountKind[];
  readonly levelId: string;
  /** 'x' runs along X (fixed Y: back wall, south edge). 'y' runs along Y (fixed X: left wall, east edge). */
  readonly axis: 'x' | 'y';
  /** Fixed integer tile coordinate perpendicular to the track. */
  readonly fixed: number;
  /** Legal fractional coordinate span along the track axis. */
  readonly min: number;
  readonly max: number;
  /** Available wall height (elevation steps) when checking vertical fit for windows / wall art. */
  readonly wallHeight?: number;
  /** Target zOffset override when mounting on this track (e.g. wall-top cornice or underside beam). */
  readonly zOffset?: number;
  /** True when the fixture's long axis must align with `axis`. False for square fixtures (posts, pendants). */
  readonly directional: boolean;
}

/** High-ceiling ground-floor bounds that keep `bar_frame`'s overhead beams inside the atrium/coffee zone. */
export const BAR_FRAME_BOUNDS = {
  minX: 17,
  maxX: 33,
  minY: 2,
  maxY: 15,
} as const;

/** Data-driven mount tracks for the Sunlit Conservatory hub. */
export const SUNLIT_MOUNT_TRACKS: readonly MountTrack[] = [
  // Interior wall bays (windows and wall art)
  {
    id: 'wall_mezz_back',
    kinds: ['window', 'wall_art'],
    levelId: 'mezzanine',
    axis: 'x',
    fixed: 1,
    min: 1,
    max: 16,
    wallHeight: 6.1,
    directional: true,
  },
  {
    id: 'wall_mezz_left',
    kinds: ['window', 'wall_art'],
    levelId: 'mezzanine',
    axis: 'y',
    fixed: 1,
    min: 1,
    max: 17,
    wallHeight: 6.1,
    directional: true,
  },
  {
    id: 'wall_ground_back',
    kinds: ['window', 'wall_art'],
    levelId: 'ground',
    axis: 'x',
    fixed: 1,
    min: 17,
    max: 42,
    wallHeight: 9.16,
    directional: true,
  },
  {
    id: 'wall_ground_back_under',
    kinds: ['wall_art'],
    levelId: 'ground',
    axis: 'x',
    fixed: 1,
    min: 1,
    max: 16,
    wallHeight: 4.5,
    directional: true,
  },
  {
    id: 'wall_ground_left_under',
    kinds: ['wall_art'],
    levelId: 'ground',
    axis: 'y',
    fixed: 1,
    min: 1,
    max: 17,
    wallHeight: 4.5,
    directional: true,
  },
  {
    id: 'wall_lounge_left',
    kinds: ['window', 'wall_art'],
    levelId: 'lounge',
    axis: 'y',
    fixed: 1,
    min: 17,
    max: 34,
    wallHeight: 9.16,
    directional: true,
  },

  // Mezzanine loft overhang fascia (trailing ivy)
  {
    id: 'loft_east_edge',
    kinds: ['loft_ivy'],
    levelId: 'mezzanine',
    axis: 'y',
    fixed: 16,
    min: 1,
    max: 17,
    directional: true,
  },
  {
    id: 'loft_south_edge',
    kinds: ['loft_ivy'],
    levelId: 'mezzanine',
    axis: 'x',
    fixed: 17,
    min: 1,
    max: 16,
    directional: true,
  },

  // Wall-top cornice tracks
  {
    id: 'cornice_mezz_left',
    kinds: ['cornice'],
    levelId: 'mezzanine',
    axis: 'y',
    fixed: 0,
    min: 0,
    max: 17.5,
    zOffset: 6.1,
    directional: true,
  },
  {
    id: 'cornice_mezz_back',
    kinds: ['cornice'],
    levelId: 'mezzanine',
    axis: 'x',
    fixed: 0,
    min: 0,
    max: 17.5,
    zOffset: 6.1,
    directional: true,
  },
  {
    id: 'cornice_lounge_left',
    kinds: ['cornice'],
    levelId: 'lounge',
    axis: 'y',
    fixed: 0,
    min: 17,
    max: 34.5,
    zOffset: 9.16,
    directional: true,
  },
  {
    id: 'cornice_ground_back',
    kinds: ['cornice'],
    levelId: 'ground',
    axis: 'x',
    fixed: 0,
    min: 17,
    max: 43,
    zOffset: 9.16,
    directional: true,
  },

  // Mezzanine underside ceiling beams (unhosted pendant lamps)
  {
    id: 'beam_loft_east',
    kinds: ['pendant'],
    levelId: 'ground',
    axis: 'y',
    fixed: 15,
    min: 2,
    max: 17,
    zOffset: 3.2,
    directional: false,
  },
  {
    id: 'beam_loft_south',
    kinds: ['pendant'],
    levelId: 'ground',
    axis: 'x',
    fixed: 16,
    min: 2,
    max: 16,
    zOffset: 3.2,
    directional: false,
  },

  // Decorative wall post tracks
  {
    id: 'post_mezz_left',
    kinds: ['wall_post'],
    levelId: 'mezzanine',
    axis: 'y',
    fixed: 1,
    min: 1,
    max: 17.5,
    directional: false,
  },
  {
    id: 'post_mezz_back',
    kinds: ['wall_post'],
    levelId: 'mezzanine',
    axis: 'x',
    fixed: 1,
    min: 1,
    max: 17.5,
    directional: false,
  },
  {
    id: 'post_lounge_left',
    kinds: ['wall_post'],
    levelId: 'lounge',
    axis: 'y',
    fixed: 1,
    min: 17,
    max: 34.5,
    directional: false,
  },
  {
    id: 'post_ground_back',
    kinds: ['wall_post'],
    levelId: 'ground',
    axis: 'x',
    fixed: 1,
    min: 16,
    max: 42.5,
    directional: false,
  },
  {
    id: 'post_ground_back_under',
    kinds: ['wall_post'],
    levelId: 'ground',
    axis: 'x',
    fixed: 1,
    min: 1,
    max: 17,
    directional: false,
  },
  {
    id: 'post_ground_left_under',
    kinds: ['wall_post'],
    levelId: 'ground',
    axis: 'y',
    fixed: 1,
    min: 1,
    max: 17,
    directional: false,
  },

  // Front-left corner post tracks
  {
    id: 'post_front_left_x',
    kinds: ['corner_post'],
    levelId: 'ground',
    axis: 'x',
    fixed: 34,
    min: 0,
    max: 17,
    directional: false,
  },
  {
    id: 'post_front_left_y',
    kinds: ['corner_post'],
    levelId: 'ground',
    axis: 'y',
    fixed: 0,
    min: 17,
    max: 35,
    directional: false,
  },
];

/** Classifies a mounted assembly by its mount kind, or null for non-mounted assemblies. */
export function mountKindOf(objectId: string): MountKind | null {
  const assembly = findAssembly(objectId);
  if (!assembly || assembly.placement !== 'mounted') return null;
  if (objectId === 'mantel_art') return 'wall_art';
  if (objectId === 'bar_frame') return 'bar_frame';
  if (objectId === 'post_left_corner') return 'corner_post';
  if (objectId.startsWith('ivy_')) return 'loft_ivy';
  if (objectId.startsWith('pendant_')) return 'pendant';
  if (objectId.startsWith('window_')) return 'window';
  if (objectId.startsWith('cornice_')) return 'cornice';
  if (objectId.startsWith('post_')) return 'wall_post';
  return null;
}

/** Levels where this mounted assembly has at least one legal mount (tracks or floor anchor). */
export function mountLevelsOf(objectId: string): readonly string[] {
  const kind = mountKindOf(objectId);
  if (!kind) return [];
  if (kind === 'bar_frame') return ['ground'];
  const levels = new Set<string>();
  for (const track of SUNLIT_MOUNT_TRACKS) {
    if (track.kinds.includes(kind)) levels.add(track.levelId);
  }
  return [...levels];
}

/** Target zOffset for a mounted fixture on a specific track, or null to keep its authored zOffset. */
export function trackZOffsetFor(objectId: string, track: MountTrack): number | null {
  if (track.zOffset !== undefined) return track.zOffset;
  if (mountKindOf(objectId) === 'wall_art' && track.wallHeight !== undefined) {
    if (track.wallHeight <= 4.6) return 1.8;
    if (track.wallHeight <= 6.2) return 3.2;
  }
  return null;
}

/** Small tolerance for authored sub-tile boundaries along wall bays. */
const TRACK_TOLERANCE = 0.25;

export interface MountBoxMetrics {
  readonly box: TileBox;
  readonly height: number;
  readonly zOffset: number;
  readonly axis: 'x' | 'y';
}

/** Matches an unhosted mounted fixture's computed box and metrics against `SUNLIT_MOUNT_TRACKS`. */
export function matchMountTrack(
  objectId: string,
  position: ObjectPosition,
  metrics: MountBoxMetrics,
): MountTrack | null {
  if (position.host_key !== null) return null;
  const kind = mountKindOf(objectId);
  if (!kind || kind === 'bar_frame') return null;

  for (const track of SUNLIT_MOUNT_TRACKS) {
    if (track.levelId !== position.level_id) continue;
    if (!track.kinds.includes(kind)) continue;
    if (track.directional && track.axis !== metrics.axis) continue;

    const fixedPos = track.axis === 'x' ? position.pos_y : position.pos_x;
    if (fixedPos !== track.fixed) continue;

    const start = track.axis === 'x' ? metrics.box.tileX : metrics.box.tileY;
    const length = track.axis === 'x' ? metrics.box.width : metrics.box.depth;
    if (start < track.min - TRACK_TOLERANCE || start + length > track.max + TRACK_TOLERANCE) continue;

    if (kind === 'window' && track.wallHeight !== undefined) {
      if (metrics.zOffset + metrics.height > track.wallHeight + 0.1) continue;
    }

    return track;
  }
  return null;
}

/** Computes the exact fractional footprint box of an unhosted mounted fixture from its authored block & parts. */
export function movedMountMetrics(
  block: { x: number; y: number },
  parts: readonly { tileX: number; tileY: number; zOffset: number; footprint: { width: number; depth: number; height: number } }[],
  position: Pick<ObjectPosition, 'pos_x' | 'pos_y' | 'rotation'>,
): MountBoxMetrics | null {
  const [first] = parts;
  if (!first) return null;
  const minX = Math.min(...parts.map((part) => part.tileX));
  const minY = Math.min(...parts.map((part) => part.tileY));
  const maxX = Math.max(...parts.map((part) => part.tileX + part.footprint.width));
  const maxY = Math.max(...parts.map((part) => part.tileY + part.footprint.depth));
  const width = maxX - minX;
  const depth = maxY - minY;
  const dx = minX - block.x;
  const dy = minY - block.y;
  const turned = position.rotation % 2 === 1;
  const box: TileBox = turned
    ? { tileX: position.pos_x + dy, tileY: position.pos_y + dx, width: depth, depth: width }
    : { tileX: position.pos_x + dx, tileY: position.pos_y + dy, width, depth };
  const authoredAxis: 'x' | 'y' = width >= depth ? 'x' : 'y';
  const axis: 'x' | 'y' = turned ? (authoredAxis === 'x' ? 'y' : 'x') : authoredAxis;
  return {
    box,
    height: Math.max(...parts.map((part) => part.footprint.height)),
    zOffset: first.zOffset,
    axis,
  };
}

/** Extra z-rise (in elevation steps) for an unhosted mounted fixture moved to `position`. */
export function mountTrackRise(
  assembly: Assembly,
  block: { x: number; y: number },
  parts: readonly { tileX: number; tileY: number; zOffset: number; footprint: { width: number; depth: number; height: number } }[],
  position: ObjectPosition,
): number {
  if (assembly.placement !== 'mounted' || position.host_key !== null) return 0;
  const metrics = movedMountMetrics(block, parts, position);
  if (!metrics) return 0;
  const track = matchMountTrack(assembly.id, position, metrics);
  if (!track) return 0;
  const targetZ = trackZOffsetFor(assembly.id, track);
  return targetZ === null ? 0 : targetZ - metrics.zOffset;
}

/**
 * Distinct legal rotations for an assembly, excluding visual no-op turns.
 * Without separate rear art, rotations 2 and 3 look identical to 0 and 1.
 */
export function distinctAssemblyRotations(
  assembly: Pick<Assembly, 'rotations'>,
  hasRearArt = false,
): readonly LayoutRotation[] {
  const distinct: LayoutRotation[] = [];
  const seen = new Set<string>();
  for (const r of assembly.rotations) {
    const visualKey = `${hasRearArt && r >= 2 ? 'rear' : 'front'}:${r % 2}`;
    if (seen.has(visualKey)) continue;
    seen.add(visualKey);
    distinct.push(r);
  }
  return distinct;
}
