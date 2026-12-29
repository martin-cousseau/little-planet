import type { ScreenPoint } from '../isoMath';
import { arrangeLevel } from '../sunlitHubLevel';
import { findAssembly, SUNLIT_LAYOUT } from './definitions';
import {
  BAR_FRAME_BOUNDS,
  distinctAssemblyRotations,
  matchMountTrack,
  mountKindOf,
  mountLevelsOf,
  movedMountMetrics,
  SUNLIT_MOUNT_TRACKS,
  trackZOffsetFor,
  type MountKind,
  type MountTrack,
} from './mountTracks';
import { tileBlock, type TileBox } from './occupancy';
import { objectKey, type LayoutRotation, type ObjectPosition } from './ops';
import { NO_EDITS, type LayoutEdits } from './resolve';

export {
  BAR_FRAME_BOUNDS,
  distinctAssemblyRotations,
  mountKindOf,
  mountLevelsOf,
  SUNLIT_MOUNT_TRACKS,
  trackZOffsetFor,
  type MountKind,
  type MountTrack,
};

/** A movable map assembly that carries mounted children (`a:fireplace` -> mantel art, `a:bar_frame` -> pendants). */
export interface MountHost {
  readonly key: string;
  readonly objectId: string;
  readonly kind: Extract<MountKind, 'wall_art' | 'pendant'>;
  readonly levelId: string;
  /** Floor elevation + authored child zOffset. */
  readonly z: number;
  /** Block corner of the host in whole tiles. */
  readonly corner: ScreenPoint;
  /** Whether the host is mirrored (swaps local axes). */
  readonly turned: boolean;
  /** Usable world-space face or beam, including its fractional edges. */
  readonly support: TileBox;
  /** Valid local half-tile offset bounds [min, max] inclusive on the unrotated host. */
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/** A mounted fixture currently placed on the map, for overlap checks. */
export interface MountedPlacement extends TileBox {
  readonly key: string;
  readonly objectId: string;
  readonly kind: MountKind;
  readonly levelId: string;
  readonly bottom: number;
  readonly top: number;
  readonly axis: 'x' | 'y';
  readonly trackId: string | null;
  readonly hostKey: string | null;
}

interface AuthoredMountGeom {
  readonly block: { x: number; y: number; width: number; depth: number };
  readonly box: TileBox;
  readonly height: number;
  readonly zOffset: number;
  readonly levelId: string;
  readonly axis: 'x' | 'y';
  readonly parts: readonly {
    tileX: number;
    tileY: number;
    zOffset: number;
    footprint: { width: number; depth: number; height: number };
  }[];
}

const authoredCache = new Map<string, AuthoredMountGeom | null>();

function authoredGeom(objectId: string): AuthoredMountGeom | null {
  const cached = authoredCache.get(objectId);
  if (cached !== undefined) return cached;
  const assembly = findAssembly(objectId);
  if (!assembly || assembly.placement !== 'mounted') {
    authoredCache.set(objectId, null);
    return null;
  }
  const { segments, props } = arrangeLevel(NO_EDITS);
  const parts = [...segments, ...props].filter(({ id }) => assembly.members.includes(id));
  const [first] = parts;
  if (!first) {
    authoredCache.set(objectId, null);
    return null;
  }
  const solid = parts.filter((part) => part.solid);
  const used = solid.length > 0 ? solid : parts;
  const block = tileBlock(used.map((part) => ({ tileX: part.tileX, tileY: part.tileY, ...part.footprint })));
  const minX = Math.min(...parts.map((part) => part.tileX));
  const minY = Math.min(...parts.map((part) => part.tileY));
  const maxX = Math.max(...parts.map((part) => part.tileX + part.footprint.width));
  const maxY = Math.max(...parts.map((part) => part.tileY + part.footprint.depth));
  const height = Math.max(...parts.map((part) => part.footprint.height));
  const box: TileBox = { tileX: minX, tileY: minY, width: maxX - minX, depth: maxY - minY };
  const axis: 'x' | 'y' = box.width >= box.depth ? 'x' : 'y';
  const geom: AuthoredMountGeom = {
    block,
    box,
    height,
    zOffset: first.zOffset,
    levelId: first.levelId,
    axis,
    parts,
  };
  authoredCache.set(objectId, geom);
  return geom;
}

/** Authored zOffset of a mounted fixture (in elevation steps above its level). */
export function authoredMountZOffset(objectId: string): number {
  return authoredGeom(objectId)?.zOffset ?? 0;
}

/** The axis a mounted fixture runs along at `rotation`. */
export function mountedAxisOf(objectId: string, rotation: LayoutRotation): 'x' | 'y' | null {
  const geom = authoredGeom(objectId);
  if (!geom) return null;
  if (rotation % 2 === 0) return geom.axis;
  return geom.axis === 'x' ? 'y' : 'x';
}

/** Exact fractional footprint box of an unhosted mounted fixture placed at `position`. */
export function mountedBoxAt(objectId: string, position: Pick<ObjectPosition, 'pos_x' | 'pos_y' | 'rotation'>): TileBox | null {
  const geom = authoredGeom(objectId);
  if (!geom) return null;
  return movedMountMetrics(geom.block, geom.parts, position)?.box ?? null;
}

/**
 * Finds the matching mount track for an unhosted mounted fixture at `position`,
 * or null if the placement does not sit on any legal track of its kind.
 */
export function findMatchingTrack(objectId: string, position: ObjectPosition): MountTrack | null {
  const geom = authoredGeom(objectId);
  if (!geom) return null;
  const metrics = movedMountMetrics(geom.block, geom.parts, position);
  return metrics ? matchMountTrack(objectId, position, metrics) : null;
}

const HOST_DEFS: readonly {
  readonly objectId: string;
  readonly kind: MountHost['kind'];
  readonly zOffset: number;
  readonly support: string;
}[] = [
  { objectId: 'fireplace', kind: 'wall_art', zOffset: 4.55, support: 'fireplace' },
  { objectId: 'bar_frame', kind: 'pendant', zOffset: 5.9, support: 'bar_frame_beams' },
];

const hostsCache = new WeakMap<LayoutEdits, readonly MountHost[]>();

/** Active mounted hosts (`a:fireplace`, `a:bar_frame`) currently present on the map. */
export function mountHostsOf(edits: LayoutEdits): readonly MountHost[] {
  const cached = hostsCache.get(edits);
  if (cached) return cached;
  const level = arrangeLevel(edits);
  const objects = new Map([...level.segments, ...level.props].map((object) => [object.id, object]));
  const authored = new Map(
    [...arrangeLevel(NO_EDITS).segments, ...arrangeLevel(NO_EDITS).props].map((o) => [o.id, o]),
  );
  const floors = new Map(level.levels.map(({ id, elevationSteps }) => [id, elevationSteps]));
  const result: MountHost[] = [];

  for (const def of HOST_DEFS) {
    const assembly = findAssembly(def.objectId);
    if (!assembly) continue;
    const parts = assembly.members.flatMap((member) => objects.get(member) ?? []);
    const [first] = parts;
    if (!first) continue;
    const solid = parts.filter((part) => part.solid);
    const used = solid.length > 0 ? solid : parts;
    const block = tileBlock(used.map((part) => ({ tileX: part.tileX, tileY: part.tileY, ...part.footprint })));
    const authoredParts = assembly.members.flatMap((member) => authored.get(member) ?? []);
    const authoredSolid = authoredParts.filter((part) => part.solid);
    const authoredBlock = tileBlock(
      (authoredSolid.length > 0 ? authoredSolid : authoredParts)
        .map((part) => ({ tileX: part.tileX, tileY: part.tileY, ...part.footprint })),
    );
    const turned = first.flipX !== authored.get(first.id)?.flipX;
    const face = objects.get(def.support);
    if (!face) continue;
    const floor = floors.get(first.levelId) ?? 0;
    result.push({
      key: objectKey(def.objectId),
      objectId: def.objectId,
      kind: def.kind,
      levelId: first.levelId,
      z: floor + def.zOffset,
      corner: { x: block.x, y: block.y },
      turned,
      support: { tileX: face.tileX, tileY: face.tileY, ...face.footprint },
      // The resolver addresses only the host's local tile block. The mantel
      // picture hangs on its front plane, the beam spans the frame posts.
      minX: def.kind === 'wall_art' ? 2 : 0,
      maxX: def.kind === 'wall_art' ? 2 : authoredBlock.width * 2 - 1,
      minY: 0,
      maxY: authoredBlock.depth * 2 - 1,
    });
  }

  hostsCache.set(edits, result);
  return result;
}

const swapped = ({ x, y }: ScreenPoint, turned: boolean) => (turned ? { x: y, y: x } : { x, y });

/** World coordinates of a half-tile offset on a mount host. */
export function pointOnMountHost(
  host: Pick<MountHost, 'corner' | 'turned'>,
  { pos_x, pos_y }: Pick<ObjectPosition, 'pos_x' | 'pos_y'>,
): ScreenPoint {
  const { x, y } = swapped({ x: pos_x / 2, y: pos_y / 2 }, host.turned);
  return { x: host.corner.x + x, y: host.corner.y + y };
}

/** Closest half-tile offset on a mount host to a world point. */
export function offsetOnMountHost(
  host: Pick<MountHost, 'corner' | 'turned'>,
  { x, y }: ScreenPoint,
): Pick<ObjectPosition, 'pos_x' | 'pos_y'> {
  const offset = swapped({ x: x - host.corner.x, y: y - host.corner.y }, host.turned);
  return { pos_x: Math.round(offset.x * 2) + 0, pos_y: Math.round(offset.y * 2) + 0 };
}

/** Whether a mounted child fits legally on a mount host at `position`. */
export function fitsMountHost(host: MountHost, objectId: string, position: ObjectPosition): boolean {
  const kind = mountKindOf(objectId);
  if (kind !== host.kind) return false;
  if (kind === 'wall_art' && position.rotation % 2 !== 0) return false;
  const box = mountedBoxOnHost(host, objectId, position);
  if (!box || !supportedBy(host, box)) return false;
  return (
    position.pos_x >= host.minX &&
    position.pos_x <= host.maxX &&
    position.pos_y >= host.minY &&
    position.pos_y <= host.maxY
  );
}

export function supportedBy({ support }: MountHost, box: TileBox): boolean {
  const epsilon = 1e-6;
  return box.tileX >= support.tileX - epsilon && box.tileY >= support.tileY - epsilon &&
    box.tileX + box.width <= support.tileX + support.width + epsilon &&
    box.tileY + box.depth <= support.tileY + support.depth + epsilon;
}

/** World fractional box of a mounted child placed on a mount host. */
export function mountedBoxOnHost(host: MountHost, objectId: string, position: ObjectPosition): TileBox | null {
  const geom = authoredGeom(objectId);
  if (!geom) return null;
  const pt = pointOnMountHost(host, position);
  const turned = (host.turned ? 1 : 0) ^ (position.rotation % 2);
  return turned
    ? { tileX: pt.x, tileY: pt.y, width: geom.box.depth, depth: geom.box.width }
    : { tileX: pt.x, tileY: pt.y, width: geom.box.width, depth: geom.box.depth };
}

const mountedCache = new WeakMap<LayoutEdits, readonly MountedPlacement[]>();

/** All currently placed mounted fixtures on the map, for non-overlap checks. */
export function mountedPlacementsOf(edits: LayoutEdits): readonly MountedPlacement[] {
  const cached = mountedCache.get(edits);
  if (cached) return cached;
  const level = arrangeLevel(edits);
  const objects = new Map([...level.segments, ...level.props].map((o) => [o.id, o]));
  const overrides = new Map(edits.objects.map((o) => [o.object_id, o]));
  const result: MountedPlacement[] = [];

  for (const assembly of SUNLIT_LAYOUT.assemblies) {
    if (assembly.placement !== 'mounted') continue;
    const kind = mountKindOf(assembly.id);
    if (!kind) continue;
    const parts = assembly.members.flatMap((member) => objects.get(member) ?? []);
    const [first] = parts;
    if (!first) continue;
    const minX = Math.min(...parts.map((part) => part.tileX));
    const minY = Math.min(...parts.map((part) => part.tileY));
    const maxX = Math.max(...parts.map((part) => part.tileX + part.footprint.width));
    const maxY = Math.max(...parts.map((part) => part.tileY + part.footprint.depth));
    const width = maxX - minX;
    const depth = maxY - minY;
    const axis: 'x' | 'y' = width >= depth ? 'x' : 'y';

    const edit = overrides.get(assembly.id);
    const hostKey = edit?.state === 'placed'
      ? edit.host_key
      : assembly.host ? objectKey(assembly.host) : null;
    const trackId = hostKey === null && edit?.state === 'placed'
      ? (findMatchingTrack(assembly.id, edit)?.id ?? null)
      : null;

    result.push({
      key: objectKey(assembly.id),
      objectId: assembly.id,
      kind,
      levelId: first.levelId,
      axis,
      bottom: Math.min(...parts.map((part) => part.zOffset)),
      top: Math.max(...parts.map((part) => part.zOffset + part.footprint.height)),
      trackId,
      hostKey,
      tileX: minX,
      tileY: minY,
      width,
      depth,
    });
  }

  mountedCache.set(edits, result);
  return result;
}

// Windows, pictures and posts share wall space. Cornices, hanging plants
// and lamps use their own rails, even where their projections cross.
function collisionGroup(kind: MountKind) {
  return ['window', 'wall_art', 'wall_post', 'corner_post'].includes(kind) ? 'wall' : kind;
}

export function isMountOccupied(
  placements: readonly MountedPlacement[],
  kind: MountKind,
  levelId: string,
  box: TileBox,
  objectId: string,
  bottom: number,
): boolean {
  const top = bottom + authoredGeom(objectId)!.height;
  const overlaps = (a: number, endA: number, b: number, endB: number) => Math.min(endA, endB) - Math.max(a, b) > 1e-6;
  const axis = box.width >= box.depth ? 'x' : 'y';
  return placements.some((other) =>
    other.objectId !== objectId && other.levelId === levelId &&
    // Adjacent cornices meet at right angles at the room corners.
    (kind !== 'cornice' || other.axis === axis) &&
    collisionGroup(other.kind) === collisionGroup(kind) &&
    overlaps(bottom, top, other.bottom, other.top) &&
    overlaps(box.tileX, box.tileX + box.width, other.tileX, other.tileX + other.width) &&
    overlaps(box.tileY, box.tileY + box.depth, other.tileY, other.tileY + other.depth));
}
