import type { Direction8 } from '../types';
import type { SunlitHubLevel } from '../sunlitHubLevel';
import type { Assembly, LayoutDefinitions } from './definitions';
import { mountTrackRise } from './mountTracks';
import { takenBy, tileBlock, type TileBox, type TileRect } from './occupancy';
import type { LayoutState, ObjectOverride, ObjectPosition } from './ops';
import {
  adaptMezzanineRailings, buildLoungePlatformEdges, buildLoungeStepsSegments, cellId, DEFAULT_LOUNGE_CELLS,
  isDefaultLoungeCell, isLoungeConnected, isLoungeStepsHome, isMainStairHome, isMainStairSpot, LOUNGE_STEPS_HOME,
  loungeStepsPlacement, loungeTileRegions, MAIN_STAIR_HOME, mainStairPlacement, MAX_LOUNGE_STEPS_SPAN,
  parsePlatformKey, resolvedLoungeCells, sameLoungeAsDefault, structureKindOf,
} from './structure';

/**
 * Works a space's edits into the default map. Pure, and done before anything is
 * drawn or derived: whatever is stored or was deleted forever is not in the level
 * that comes out, so it has no sprite, no collision, no station and no perch.
 */

/** Furniture from the catalog, as far as something of the default map that stands on it can tell. */
export interface FurnitureHost {
  id: string;
  levelId: string;
  /** The back corner of the footprint. */
  x: number;
  y: number;
  /** Of the footprint before it was turned. */
  width: number;
  depth: number;
  turned: boolean;
  /** How high above the floor its top is. */
  surface: number;
}

/** The part of a shared layout that changes the map itself. Catalog furniture stands on top of the result. */
export type LayoutEdits = Pick<LayoutState, 'objects' | 'deletedObjectIds' | 'surfaces' | 'platforms'> & {
  /** The furniture that carries something of the default map. */
  hosts?: readonly FurnitureHost[];
};

export const NO_EDITS: LayoutEdits = { objects: [], deletedObjectIds: [] };

/**
 * The same for edits that give the same map. Objects that were put back are left out,
 * and so are revisions, so that saving an edit is not mistaken for another one.
 */
export function editsKey({ objects, deletedObjectIds, surfaces = {}, platforms = {}, hosts = [] }: LayoutEdits): string {
  return JSON.stringify([
    objects.flatMap((object) => {
      if (object.state !== 'placed') return object.state === 'stored' ? [[object.object_id]] : [];
      const { object_id, level_id, pos_x, pos_y, rotation, host_key } = object;
      return [[object_id, level_id, pos_x, pos_y, rotation, host_key]];
    }).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    [...deletedObjectIds].sort(),
    Object.keys(surfaces).sort().flatMap(key => surfaces[key]!.value ? [[key, surfaces[key]!.value]] : []),
    Object.keys(platforms).sort().flatMap((key) => {
      const value = platforms[key]!.value;
      const point = parsePlatformKey(key);
      if (!value || !point) return [];
      return (value === 'lounge') !== isDefaultLoungeCell(point.x, point.y) ? [[key, value]] : [];
    }),
    hosts.map(({ id, levelId, x, y, width, depth, turned, surface }) => [id, levelId, x, y, width, depth, turned, surface])
      .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
  ]);
}

type LevelObject = SunlitHubLevel['props'][number];

/**
 * Carries everything around the corner `from` to the corner `to`. Each sprite has one
 * painted view, and its mirror image is the second. Mirroring the picture swaps the
 * two axes of the floor, so a turn does exactly that, and the sprite stays on its tiles.
 */
interface Move {
  from: { x: number; y: number };
  to: { x: number; y: number };
  turned: boolean;
}

/** Where an assembly is, compared to the default map. */
interface Placing {
  /** Applied one after the other. */
  moves: readonly Move[];
  levelId: string;
  /** How much higher above its floor, in elevation steps. */
  rise: number;
  /** Whatever has the same group has kept its place relative to each other. */
  group: string;
  /** The sprite of what it was put on. */
  hostId?: string;
}

export interface ResolvedLevel {
  /** The default level itself if nothing in it has changed. */
  level: SunlitHubLevel;
  /** The assemblies that were given a place of their own, by id. */
  moved: readonly string[];
}

/** What furniture from the catalog is called among everything that is drawn. */
export const furnitureSpriteId = (id: string) => `furniture/${id}`;

/** The outer shell holds the room together. Nothing may move or remove it, whatever a request says. */
export const isFixed = ({ movable }: Pick<Assembly, 'movable'>) => !movable;

const box = ({ tileX, tileY, footprint }: LevelObject): TileBox => ({ tileX, tileY, ...footprint });

function movePoint({ x, y }: { x: number; y: number }, moves: readonly Move[]) {
  return moves.reduce((point, { from, to, turned }) => {
    const [dx, dy] = [point.x - from.x, point.y - from.y];
    return turned ? { x: to.x + dy, y: to.y + dx } : { x: to.x + dx, y: to.y + dy };
  }, { x, y });
}

function moveBox<T extends { tileX: number; tileY: number; width: number; depth: number }>(
  moved: T, moves: readonly Move[],
): T {
  const { x, y } = movePoint({ x: moved.tileX, y: moved.tileY }, moves);
  const [width, depth] = isTurned(moves) ? [moved.depth, moved.width] : [moved.width, moved.depth];
  return { ...moved, tileX: x, tileY: y, width, depth };
}

/** Undefined between two tiles, where the footprint has to be measured again. */
function moveTaken(taken: TileRect | null, moves: readonly Move[]): TileRect | null | undefined {
  if (!taken) return null;
  const { x, y, width, depth } = taken;
  const { tileX, tileY, ...size } = moveBox({ tileX: x, tileY: y, width, depth }, moves);
  return Number.isInteger(tileX) && Number.isInteger(tileY) ? { x: tileX, y: tileY, ...size } : undefined;
}

const isTurned = (moves: readonly Move[]) => moves.filter(({ turned }) => turned).length % 2 === 1;

const MIRRORED: Record<Direction8, Direction8> = {
  N: 'N', S: 'S', E: 'W', W: 'E', NE: 'NW', NW: 'NE', SE: 'SW', SW: 'SE',
};

/** The default level, indexed by what the assemblies refer to. */
class DefaultMap {
  readonly assemblies: ReadonlyMap<string, Assembly>;
  private readonly owners = new Map<string, Assembly>();
  private readonly objects: ReadonlyMap<string, LevelObject>;
  private readonly elevations: ReadonlyMap<string, number>;

  constructor(readonly level: SunlitHubLevel, { assemblies }: LayoutDefinitions) {
    this.assemblies = new Map(assemblies.map((assembly) => [assembly.id, assembly]));
    for (const assembly of assemblies) {
      const { members, station, perches, spots } = assembly;
      for (const id of [...members, ...perches, ...spots, ...(station ? [station] : [])]) this.owners.set(id, assembly);
    }
    this.objects = new Map([...level.segments, ...level.props].map((object) => [object.id, object]));
    this.elevations = new Map(level.levels.map(({ id, elevationSteps }) => [id, elevationSteps]));
  }

  /** Of a sprite, a station or a pet anchor. */
  ownerOf(id: string): Assembly | undefined {
    return this.owners.get(id);
  }

  hasTile({ level_id, pos_x, pos_y }: ObjectPosition): boolean {
    return this.elevations.has(level_id) && pos_x < this.level.grid.cols && pos_y < this.level.grid.rows;
  }

  elevation(levelId: string): number {
    return this.elevations.get(levelId) ?? 0;
  }

  partsOf({ members }: Assembly): LevelObject[] {
    return members.flatMap((id) => this.objects.get(id) ?? []);
  }

  /** The floor that an assembly stands on. */
  levelOf(assembly: Assembly): string {
    return this.partsOf(assembly)[0]?.levelId ?? '';
  }

  /** The tiles that its position refers to. What is solid says where something stands. A tree is wider than its pot. */
  blockOf(assembly: Assembly) {
    const parts = this.partsOf(assembly);
    if (assembly.id === 'main_staircase' && parts[0]) return tileBlock([box(parts[0])]);
    const solid = parts.filter((part) => part.solid);
    return tileBlock((solid.length > 0 ? solid : parts).map(box));
  }
}

/** Follows every assembly to where it is now. */
class Placer {
  private readonly edits: ReadonlyMap<string, ObjectOverride>;
  private readonly deleted: ReadonlySet<string>;
  private readonly furniture: ReadonlyMap<string, FurnitureHost>;
  private readonly known = new Map<Assembly, Placing | null>();

  constructor(private readonly map: DefaultMap, { objects, deletedObjectIds, hosts = [] }: LayoutEdits) {
    this.furniture = new Map(hosts.map((host) => [host.id, host]));
    this.edits = new Map(objects.map((object) => [object.object_id, object]));
    this.deleted = new Set(deletedObjectIds);
  }

  /** Null for what is not on the map: stored, deleted forever, or without the thing that it stood on. */
  placingOf(assembly: Assembly): Placing | null {
    let placing = this.known.get(assembly);
    if (placing === undefined) this.known.set(assembly, placing = this.work(assembly));
    return placing;
  }

  private work(assembly: Assembly): Placing | null {
    const authored: Placing = { moves: [], levelId: this.map.levelOf(assembly), rise: 0, group: '' };
    if (isFixed(assembly)) return authored;
    // The database already lists what replaces a deleted object. This also holds without it.
    // Non-deletable routes (main staircase, lounge steps, lounge platform) can never be stored or deleted.
    if (assembly.deletable && (this.deleted.has(assembly.id) || (assembly.replaces && this.deleted.has(assembly.replaces)))) {
      return null;
    }
    const edit = this.edits.get(assembly.id);
    if (assembly.deletable && edit?.state === 'stored') return null;
    if (edit?.state === 'placed') {
      const moved = this.moved(assembly, edit);
      if (moved !== 'nowhere') return moved;
    }
    const host = assembly.host && this.map.assemblies.get(assembly.host);
    return host ? this.placingOf(host) : authored;
  }

  /** A place that this map does not have says nothing. Then the default is as good as any. */
  private moved(assembly: Assembly, position: ObjectPosition): Placing | null | 'nowhere' {
    const structureKind = structureKindOf(assembly.id);
    if (structureKind === 'lounge_platform' || structureKind === 'lounge_steps') return 'nowhere';
    if (structureKind === 'main_staircase' && !isMainStairSpot(position)) return 'nowhere';
    if (structureKind === 'column' && (position.host_key !== null || position.level_id !== 'ground')) return 'nowhere';
    const parts = this.map.partsOf(assembly);
    const turned = assembly.rotations.includes(position.rotation) && position.rotation % 2 === 1;
    if (position.host_key === null) {
      if (!this.map.hasTile(position)) return 'nowhere';
      const block = this.map.blockOf(assembly);
      // Whatever stood on a table is on the floor now; mounted fixtures adapt to their track height.
      const rise = assembly.placement === 'surface'
        ? -(parts[0]?.zOffset ?? 0)
        : assembly.placement === 'mounted'
          ? mountTrackRise(assembly, block, parts, position)
          : 0;
      const to = { x: position.pos_x, y: position.pos_y };
      return {
        moves: [{ from: block, to, turned }], levelId: position.level_id, rise, group: assembly.id,
      };
    }
    const host = this.hostOf(assembly, position.host_key);
    if (!host) return null;
    if (position.pos_x >= host.width * 2 || position.pos_y >= host.depth * 2) return 'nowhere';
    const from = { x: Math.min(...parts.map((part) => part.tileX)), y: Math.min(...parts.map((part) => part.tileY)) };
    const to = { x: host.x + position.pos_x / 2, y: host.y + position.pos_y / 2 };
    const rise = assembly.placement === 'mounted'
      ? host.rise
      : host.surface - (parts[0]?.zOffset ?? 0);
    return {
      moves: [{ from, to, turned }, ...host.moves], levelId: host.levelId,
      rise, group: `${assembly.id}@${position.host_key}`, hostId: host.spriteId,
    };
  }

  /** What something was put on: where that stands by default, and what has happened to it since. */
  private hostOf(assembly: Assembly, key: string) {
    const id = key.slice(2);
    if (key.startsWith('u:')) {
      const host = this.furniture.get(id);
      if (!host) return null;
      const corner = { x: host.x, y: host.y };
      return { ...host, rise: 0, moves: [{ from: corner, to: corner, turned: host.turned }], spriteId: furnitureSpriteId(id) };
    }
    const host = this.map.assemblies.get(id);
    const placing = host && host !== assembly && host.host === undefined ? this.placingOf(host) : null;
    if (!host || !placing) return null;
    const hostParts = this.map.partsOf(host);
    const [part] = hostParts;
    const ownParent = this.map.partsOf(assembly)[0]?.parentId;
    const spriteId = ownParent && host.members.includes(ownParent) ? ownParent : part?.id;
    return {
      ...this.map.blockOf(host), moves: placing.moves, levelId: placing.levelId, rise: placing.rise,
      surface: placing.rise + (host.surface ?? part?.footprint.height ?? 0), spriteId,
    };
  }
}

/** The default level with everything where a space has put it. Works for any map, and never changes its input. */
export function resolveLevel(
  level: SunlitHubLevel,
  definitions: LayoutDefinitions,
  edits: LayoutEdits,
  /** Moved assemblies that one can walk through, because they would block the way. */
  passable: ReadonlySet<string> = new Set(),
): ResolvedLevel {
  const map = new DefaultMap(level, definitions);
  const placer = new Placer(map, edits);
  const placingOf = (id: string) => {
    const owner = map.ownerOf(id);
    // What belongs to nothing belongs to the room.
    return owner ? placer.placingOf(owner) : undefined;
  };
  const isHere = (id: string) => placingOf(id) !== null;
  const isChanged = (placing: Placing | null | undefined) => placing === null || (placing !== undefined && placing.group !== '');

  // Resolve lounge platform shape and steps first, falling back to default if a direct DB write left an invalid shape.
  const candidateLounge = resolvedLoungeCells(edits.platforms);
  let loungeCells: ReadonlySet<string> = isLoungeConnected(candidateLounge) ? candidateLounge : DEFAULT_LOUNGE_CELLS;
  const stepsEdit = edits.objects.find(({ object_id }) => object_id === 'lounge_steps');
  let stepsPos: ObjectPosition = stepsEdit?.state === 'placed' ? stepsEdit : LOUNGE_STEPS_HOME;
  let stepsInfo = loungeStepsPlacement(loungeCells, stepsPos);
  if (!stepsInfo && stepsPos !== LOUNGE_STEPS_HOME) {
    stepsPos = LOUNGE_STEPS_HOME;
    stepsInfo = loungeStepsPlacement(loungeCells, stepsPos);
  }
  if (!stepsInfo) {
    loungeCells = DEFAULT_LOUNGE_CELLS;
    stepsPos = LOUNGE_STEPS_HOME;
    stepsInfo = loungeStepsPlacement(loungeCells, stepsPos)!;
  }
  const loungeChanged = !sameLoungeAsDefault(loungeCells);
  const stepsChanged = !isLoungeStepsHome(stepsPos) || stepsInfo.span !== MAX_LOUNGE_STEPS_SPAN;

  const mainStairEdit = edits.objects.find(({ object_id }) => object_id === 'main_staircase');
  const mainStairPos = mainStairEdit?.state === 'placed' && isMainStairSpot(mainStairEdit)
    ? mainStairEdit : MAIN_STAIR_HOME;
  const mainStairInfo = mainStairPlacement(mainStairPos)!;
  const mainStairChanged = !isMainStairHome(mainStairPos);

  if (
    !loungeChanged && !stepsChanged && !mainStairChanged &&
    !definitions.assemblies.some((assembly) => isChanged(placer.placingOf(assembly)))
  ) {
    return { level, moved: [] };
  }

  /** The floor and the height of something that belongs to an assembly, now that it has moved. */
  const lift = (owner: Assembly, { levelId, rise }: Placing) =>
    map.elevation(levelId) + rise - map.elevation(map.levelOf(owner));

  const parentOf = (object: LevelObject, { group, hostId }: Placing): string | null => {
    const { parentId, id } = object;
    const parent = parentId === null ? undefined : placingOf(parentId);
    const sameAssembly = parentId !== null && map.ownerOf(parentId) === map.ownerOf(id);
    // What has moved apart is sorted by where it is. A child of the room itself is in the group ''.
    if (parentId !== null && parent !== null && (sameAssembly || (parent?.group ?? '') === group)) return parentId;
    return hostId ?? null;
  };

  const place = (object: LevelObject): LevelObject[] => {
    const owner = map.ownerOf(object.id);
    const placing = owner && placer.placingOf(owner);
    if (placing === null) return [];
    if (!owner || !placing || placing.group === '') {
      // It may have lost what it was hanging on.
      return object.parentId === null || isHere(object.parentId) && !isChanged(placingOf(object.parentId))
        ? [object] : [{ ...object, parentId: null }];
    }
    const { moves, levelId, rise } = placing;
    const { tileX, tileY, ...footprint } = moveBox({ tileX: object.tileX, tileY: object.tileY, ...object.footprint }, moves);
    const main = map.levelOf(owner);
    // A post that goes through two floors stays in one piece.
    const stays = object.levelId !== main && levelId === main;
    return [{
      ...object, tileX, tileY, footprint, taken: moveTaken(takenBy(object), moves),
      levelId: stays ? object.levelId : levelId,
      zOffset: object.zOffset + rise + (stays ? 0 : map.elevation(object.levelId) - map.elevation(main)),
      parentId: parentOf(object, placing),
      solid: object.solid && !passable.has(owner.id),
      ...(object.art && { art: moveBox(object.art, moves) }),
      ...(isTurned(moves) && { flipX: !object.flipX, pitch: -object.pitch }),
    }];
  };

  const stations = level.stations.flatMap((station) => {
    const owner = map.ownerOf(station.id);
    const placing = owner && placer.placingOf(owner);
    if (placing === null) return [];
    if (!owner || !placing || placing.group === '') return [station];
    return [{ ...station, ...movePoint(station, placing.moves), z: station.z + lift(owner, placing) }];
  });

  const backStepsAuthored = level.segments.find(({ id }) => id === 'lounge_steps_back');
  const frontStepsAuthored = level.segments.find(({ id }) => id === 'lounge_steps');
  let segments = level.segments.flatMap((segment) => {
    if (segment.id === 'lounge_steps_back') {
      return backStepsAuthored && frontStepsAuthored
        ? buildLoungeStepsSegments(backStepsAuthored, frontStepsAuthored, stepsPos, stepsInfo.span)
        : [segment];
    }
    if (segment.id === 'lounge_steps' && backStepsAuthored && frontStepsAuthored) return [];
    return place(segment);
  });

  let petAnchors = level.petAnchors.flatMap((anchor): SunlitHubLevel['petAnchors'] => {
    const owner = map.ownerOf(anchor.id);
    const placing = owner && placer.placingOf(owner);
    if (placing === null) return [];
    if (!owner || !placing || placing.group === '') return [anchor];
    const placePoint = {
      ...movePoint(anchor, placing.moves),
      facing: isTurned(placing.moves) ? MIRRORED[anchor.facing] : anchor.facing,
    };
    return [anchor.kind === 'perch'
      ? { ...anchor, ...placePoint, z: anchor.z + lift(owner, placing) }
      : { ...anchor, ...placePoint, z: map.elevation(placing.levelId) }];
  });

  if (mainStairChanged) {
    ({ segments, petAnchors } = adaptMezzanineRailings(segments, petAnchors, mainStairPos));
  }

  const stairs = level.stairs.map((link) => {
    if (link.id === 'stairs_ground_mezzanine' && mainStairChanged) {
      return { ...link, axis: mainStairInfo.axis, tiles: [...mainStairInfo.stairTiles] };
    }
    if (link.id === 'stairs_ground_lounge' && stepsChanged) {
      return { ...link, axis: stepsInfo.axis, tiles: [...stepsInfo.stairTiles] };
    }
    return link;
  });

  const stepTileSet = new Set(stepsInfo.bodyTiles.map(({ x, y }) => cellId(x, y)));
  const levels = level.levels.map((floor) => {
    if (floor.id === 'lounge' && (loungeChanged || stepsChanged)) {
      return {
        ...floor,
        tileRegions: loungeChanged ? loungeTileRegions(loungeCells) : floor.tileRegions,
        platformEdges: buildLoungePlatformEdges(loungeCells, stepTileSet, stepsInfo.axis),
      };
    }
    return { ...floor, platformEdges: floor.platformEdges.filter(({ id }) => isHere(id)) };
  });

  return {
    level: {
      ...level,
      levels,
      stairs,
      segments,
      props: level.props.flatMap(place),
      stations, petAnchors,
    },
    moved: definitions.assemblies
      .filter(({ id, deletable }) => {
        if (!deletable) return false;
        const group = placer.placingOf(map.assemblies.get(id)!)?.group;
        return group === id || group?.startsWith(`${id}@`);
      })
      .map(({ id }) => id).sort(),
  };
}
