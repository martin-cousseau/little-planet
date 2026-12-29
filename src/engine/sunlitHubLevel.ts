import { z } from 'zod';
import assetCatalogJson from '@/data/sunlitHubAssets.json';
import levelJson from '@/data/sunlitHubLevel.json';
import {
  ELEVATION_STEPS_PER_METRE, footprintToAABB, projectAABBToScreenBounds, TILE_HEIGHT, TILE_WIDTH, tileToWorld,
  uniformSpriteLayout, worldToScreen,
} from './isoMath';
import { SUNLIT_LAYOUT } from './layout/definitions';
import { takenBy, tilesIn, type TileRect } from './layout/occupancy';
import { cutsOff, isReachable, nearestReachable } from './layout/reachability';
import { NO_EDITS, resolveLevel, type LayoutEdits } from './layout/resolve';
import {
  buildLoungeStepsSegments, LOUNGE_STEPS_HOME, MAX_LOUNGE_STEPS_SPAN,
} from './layout/structure';
import { edges, floorCellsOf, MATERIALS, surfaceLevelIn } from './layout/surfaces';
import { getElevationAt, type WalkGrid } from './pathfinding';
import { PET_ANCHOR_TAGS, type PetAnchorPoint } from './petAi';
import { logical } from './pixelBlock';
import { roomAnimationSchema } from './roomAnimation';
import type {
  MapObjectPlacement, ModularFloorSlab, ModularLevelDef, ModularPlatformFace, ModularStairLink,
  ModularWorldLayout, ScreenBounds, StairSlope, WalkTile,
} from './types';

/**
 * The Sunlit Hub as a tile-based room. `sunlitHubLevel.json` is the only source:
 * the floor, everything standing on it, where one can walk, the stations and the
 * favorite spots of the pets all follow from it.
 */

/** Every place that opens a module. The level says where they are. */
export const STATION_IDS = [
  'espresso_bar', 'living_nook', 'goals_desk', 'botanical_pet_corner', 'reading_bookshelf', 'world_portal',
] as const;

/** In a room with real stairs nobody climbs a platform edge. In elevation steps. */
export const MODULAR_MAX_STEP = 0.3;
/** How far below its surface a mezzanine is sorted, so that feet on its edge stay on top. */
const SLAB_SORT_DROP = 0.3;
const SLAB_SORT_THICKNESS = 0.3;

const finite = z.number();
const positive = finite.positive();
const fraction = finite.min(0).max(1);
const id = z.string().min(1);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const axis = z.enum(['x', 'y']);
const anchor = z.enum(['bottom_center', 'center', 'top_center']);

const assetSchema = z.strictObject({
  id, inventoryNo: z.int().positive(), name: id, zone: id,
  url: z.string().regex(/^\/assets\/hubs\/sunlit\/[a-z0-9_]+\.webp$/),
  cleanWidth: positive, cleanHeight: positive, exportedWidth: positive, exportedHeight: positive,
  anchor, category: z.enum(['floor_tile', 'structure', 'prop']),
  aspectRatioDiffPct: finite.min(0).max(2), needsCalibration: z.boolean(),
}).refine(a => a.exportedWidth <= a.cleanWidth, 'A sprite may not be scaled up');

export const sunlitHubAssetsSchema = z.strictObject({ version: z.literal(1), assets: z.array(assetSchema).min(1) });

const footprint = z.strictObject({ width: positive, depth: positive, height: positive });

const placementFields = {
  id, assetId: id, tileX: finite, tileY: finite, footprint,
  /** Elevation steps above the level, for whatever stands on a table or hangs on a wall. */
  zOffset: finite.default(0),
  anchor: anchor.default('bottom_center'),
  layer: z.enum(['floor_decal', 'world', 'overhead']).default('world'),
  flipX: z.boolean().default(false),
  parentId: id.nullable().default(null),
  solid: z.boolean().default(false),
  /** Uniform. There is deliberately no way to scale one axis. */
  scaleMultiplier: positive.default(1),
  /** Where the whole sprite belongs, if only a part of it is drawn or its box differs from the footprint. */
  art: z.strictObject({ tileX: finite, tileY: finite, width: positive, depth: positive }).optional(),
  clip: z.array(z.tuple([fraction, fraction])).min(3).optional(),
  pitch: finite.default(0),
  animation: roomAnimationSchema.optional(),
};
const placementSchema = z.strictObject({ ...placementFields, levelId: id });

const faceSchema = z.strictObject({
  id, kind: z.literal('face'), axis, tileX: finite, tileY: finite, length: positive, drop: positive, color,
});
const edgeSchema = z.discriminatedUnion('kind', [
  faceSchema, z.strictObject({ ...placementFields, kind: z.literal('asset') }),
]);

const levelSchema = z.strictObject({
  id, name: id, elevationM: finite, elevationSteps: finite,
  floorRenderLayer: z.enum(['base', 'mezzanine']),
  shadeBelow: fraction.default(0),
  tileRegions: z.array(z.strictObject({
    assetId: id, x: finite, y: finite, width: positive, depth: positive,
    span: z.int().positive().default(1),
  })).min(1),
  inlays: z.array(z.strictObject({ color, points: z.array(z.tuple([finite, finite])).min(3) })).default([]),
  platformEdges: z.array(edgeSchema),
});

const stairSchema = z.strictObject({
  id, fromLevel: id, toLevel: id, axis,
  segmentId: id.optional(),
  tiles: z.array(z.strictObject({ tileX: z.int(), tileY: z.int(), zStart: finite, zEnd: finite })).min(1),
});

const stationSchema = z.strictObject({ id: z.enum(STATION_IDS), label: id, x: finite, y: finite, z: finite });

const petAnchorFields = {
  id, label: id, x: finite, y: finite,
  facing: z.enum(['S', 'E', 'N', 'W', 'SE', 'NE', 'NW', 'SW']),
  tags: z.array(z.enum(PET_ANCHOR_TAGS)).min(1),
};
const petAnchorSchema = z.discriminatedUnion('kind', [
  /** On the highest floor there, or on the one closest to `z`. The walk grid knows the exact height. */
  z.strictObject({ ...petAnchorFields, kind: z.literal('walkable'), z: finite.optional() }),
  z.strictObject({ ...petAnchorFields, kind: z.literal('perch'), z: finite }),
]);

export const sunlitHubLevelSchema = z.strictObject({
  version: z.literal(1), hubId: id, units: z.record(z.string(), z.string()),
  grid: z.strictObject({
    cols: z.int().positive(), rows: z.int().positive(),
    tileWidth: z.literal(TILE_WIDTH), tileHeight: z.literal(TILE_HEIGHT), elevationPerMetre: z.literal(ELEVATION_STEPS_PER_METRE),
  }),
  backdropColor: color,
  levels: z.array(levelSchema).min(1),
  stairs: z.array(stairSchema),
  segments: z.array(placementSchema),
  props: z.array(placementSchema),
  stations: z.array(stationSchema),
  petAnchors: z.array(petAnchorSchema),
}).superRefine((level, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  const unique = (kind: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const value of ids) {
      if (seen.has(value)) fail(`Duplicate ${kind} id "${value}"`);
      seen.add(value);
    }
    return seen;
  };
  const levels = unique('level', level.levels.map(l => l.id));
  const edges = level.levels.flatMap(l => l.platformEdges);
  const objects = unique('object', [...level.segments, ...level.props, ...edges].map(o => o.id));
  unique('stair', level.stairs.map(s => s.id));
  unique('station', level.stations.map(s => s.id));
  unique('pet anchor', level.petAnchors.map(a => a.id));
  for (const l of level.levels) {
    if (Math.abs(l.elevationM * level.grid.elevationPerMetre - l.elevationSteps) > 1e-3) {
      fail(`Level "${l.id}": elevationSteps does not match elevationM`);
    }
  }
  for (const item of [...level.segments, ...level.props]) {
    if (!levels.has(item.levelId)) fail(`"${item.id}" is on unknown level "${item.levelId}"`);
    if (item.parentId !== null && !objects.has(item.parentId)) fail(`"${item.id}" has unknown parent "${item.parentId}"`);
  }
  for (const edge of edges) {
    if (edge.kind === 'asset' && edge.animation !== undefined) {
      fail(`Animation is not allowed on platform edge "${edge.id}"`);
    }
  }
  for (const segment of level.segments) {
    if (segment.animation !== undefined) {
      fail(`Animation is not allowed on segment "${segment.id}"`);
    }
  }
  for (const prop of level.props) {
    if (prop.animation === undefined) continue;
    if (prop.layer !== 'world' && prop.layer !== 'overhead') {
      fail(`Animation on "${prop.id}" requires world or overhead layer`);
    }
    if (prop.clip !== undefined) {
      fail(`Animation is not allowed on clipped prop "${prop.id}"`);
    }
  }
  const segments = new Set(level.segments.map(s => s.id));
  for (const stair of level.stairs) {
    for (const end of [stair.fromLevel, stair.toLevel]) {
      if (!levels.has(end)) fail(`Stair "${stair.id}" leads to unknown level "${end}"`);
    }
    if (stair.segmentId && !segments.has(stair.segmentId)) fail(`Stair "${stair.id}" has unknown segment`);
  }
});

export type SunlitHubAssets = z.infer<typeof sunlitHubAssetsSchema>;
type AuthoredLevel = z.infer<typeof sunlitHubLevelSchema>;
/** `taken` comes with moving an object. See `StandingObject`. */
type LevelObject = AuthoredLevel['props'][number] & { taken?: TileRect | null };
/** The authored level, or that of a space that has moved things around in it. */
export type SunlitHubLevel = Omit<AuthoredLevel, 'segments' | 'props'> & { segments: LevelObject[]; props: LevelObject[] };
export type HubStation = SunlitHubLevel['stations'][number];
export type StationId = HubStation['id'];
type Placement = z.infer<typeof placementSchema>;

export interface ModularHub {
  layout: ModularWorldLayout;
  grid: WalkGrid;
  /** Row-major [y][x] in elevation steps, the highest floor of each column. NaN where there is no floor. */
  floorHeightmap: number[][];
  stairs: StairSlope[];
  stations: HubStation[];
  /** Where pets like to go. */
  petAnchors: PetAnchorPoint[];
}

function union(all: readonly ScreenBounds[]): ScreenBounds {
  return {
    left: Math.min(...all.map(b => b.left)), right: Math.max(...all.map(b => b.right)),
    top: Math.min(...all.map(b => b.top)), bottom: Math.max(...all.map(b => b.bottom)),
  };
}

function flatBounds(x: number, y: number, width: number, depth: number, elevation: number): ScreenBounds {
  return projectAABBToScreenBounds(
    footprintToAABB(x, y, elevation, { width, depth, height: 0 }), logical);
}

/** The id of a level's own floor among the sorted objects. Its platform edges are drawn onto it. */
export const deckId = (levelId: string) => `slab/${levelId}`;

function placeObject(
  item: Placement, baseZ: number, sprite: { url: string; cleanWidth: number; cleanHeight: number }, shadow: MapObjectPlacement['shadow'],
): MapObjectPlacement {
  const elevation = baseZ + item.zOffset;
  const art = item.art ?? { ...item.footprint, tileX: item.tileX, tileY: item.tileY };
  const layout = uniformSpriteLayout(
    { width: art.width, depth: art.depth, height: item.footprint.height },
    { width: sprite.cleanWidth, height: sprite.cleanHeight }, item.anchor, item.scaleMultiplier);
  const origin = worldToScreen(tileToWorld(art.tileX, art.tileY, elevation), logical);
  const box = { left: origin.x + layout.left, top: origin.y + layout.top, width: layout.width, height: layout.height };

  const xs = item.clip?.map(([x]) => (item.flipX ? 1 - x : x)) ?? [0, 1];
  const ys = item.clip?.map(([, y]) => y) ?? [0, 1];
  const left = box.left + Math.min(...xs) * box.width;
  const right = box.left + Math.max(...xs) * box.width;
  const shift = (right - left) * item.pitch;
  // The slope is measured from the left edge, but a mirrored piece hangs from its right one.
  if (item.flipX) box.top -= shift;
  return {
    id: item.id, assetId: item.assetId, spriteUrl: sprite.url, levelId: item.levelId,
    layer: item.layer, anchor: item.anchor, flipX: item.flipX, parentId: item.parentId ?? undefined,
    solid: item.solid, shadow, clip: item.clip, pitch: item.pitch, sprite: box,
    ...(item.animation ? { animation: item.animation } : {}),
    aabb: footprintToAABB(item.tileX, item.tileY, elevation, item.footprint),
    screenBounds: {
      left, right,
      top: box.top + Math.min(...ys) * box.height + Math.min(0, shift),
      bottom: box.top + Math.max(...ys) * box.height + Math.max(0, shift),
    },
  };
}

/** The base floor of every tile, and the mezzanine above it where there is one. */
function deriveFloors(level: SunlitHubLevel) {
  const { cols, rows } = level.grid;
  const byElevation = [...level.levels].sort((a, b) => a.elevationSteps - b.elevationSteps);
  const covering = (x: number, y: number, layer: 'base' | 'mezzanine') => byElevation.findLast(l =>
    l.floorRenderLayer === layer && l.tileRegions.some(r =>
      x + 0.5 >= r.x && x + 0.5 < r.x + r.width && y + 0.5 >= r.y && y + 0.5 < r.y + r.depth));
  return Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) =>
    ({ base: covering(x, y, 'base'), deck: covering(x, y, 'mezzanine') })));
}

const slopesOf = (level: SunlitHubLevel) =>
  level.stairs.flatMap(link => link.tiles.map((tile): StairSlope => ({ ...tile, axis: link.axis, flight: link.id })));

function deriveWalkGrid(level: SunlitHubLevel, shell = level) {
  const { cols, rows } = level.grid;
  const floors = deriveFloors(level);
  const stairs = slopesOf(level);
  const makeTile = (x: number, y: number, floor: SunlitHubLevel['levels'][number] | undefined): WalkTile =>
    ({ x, y, elevation: floor?.elevationSteps ?? 0, walkable: floor !== undefined });
  const base = floors.map((row, y) => row.map((tile, x) => makeTile(x, y, tile.base)));
  const deck = floors.map((row, y) => row.map((tile, x) => (tile.deck ? makeTile(x, y, tile.deck) : undefined)));

  const isDeck = new Map(level.levels.map(l => [l.id, l.floorRenderLayer === 'mezzanine']));
  // The drop belongs to the building. Storing or permanently deleting the
  // sprite removes its perch but never opens the boundary to actors.
  const barriers = shell === level ? [] : shell.segments.filter(segment =>
    edges.some(edge => edge.id === segment.id) && !level.segments.includes(segment));
  for (const object of [...barriers, ...level.segments, ...level.props]) {
    if (!object.solid) continue;
    const tiles = isDeck.get(object.levelId) ? deck : base;
    const taken = takenBy(object);
    for (const { x, y } of taken ? tilesIn(taken) : []) {
      const tile = tiles[y]?.[x];
      if (tile) tile.walkable = false;
    }
  }
  for (const slope of stairs) {
    const tile = base[slope.tileY]?.[slope.tileX];
    if (!tile) throw new Error(`Stair tile (${slope.tileX}, ${slope.tileY}) is outside the grid`);
    tile.elevation = (slope.zStart + slope.zEnd) / 2;
    tile.walkable = true;
    tile.stairSlope = slope;
  }

  const under = deck.map((row, y) => row.map((tile, x) => (tile ? base[y]![x] : undefined)));
  const grid: WalkGrid = {
    width: cols, height: rows, maxStep: MODULAR_MAX_STEP, under,
    tiles: base.map((row, y) => row.map((tile, x) => deck[y]![x] ?? tile)),
  };
  const heightOf = (tile: WalkTile | undefined, hasFloor: boolean) => (tile && hasFloor ? tile.elevation : NaN);
  return {
    grid,
    floorHeightmap: grid.tiles.map((row, y) => row.map((tile, x) =>
      heightOf(tile, tile.stairSlope !== undefined || Boolean(floors[y]![x]!.deck ?? floors[y]![x]!.base)))),
    underHeightmap: under.map((row, y) => row.map((tile, x) => heightOf(tile, Boolean(floors[y]![x]!.base)))),
    floors,
  };
}

/**
 * Rows of raised base floor along edges that face away from the viewer. They are
 * drawn once more in depth order, or whoever stands behind a platform would have
 * their feet on it.
 */
function backEdgeSlabs(floors: ReturnType<typeof deriveFloors>): ModularFloorSlab[] {
  const slabs: ModularFloorSlab[] = [];
  for (const alongX of [true, false]) {
    const outer = alongX ? floors.length : floors[0]!.length;
    const inner = alongX ? floors[0]!.length : floors.length;
    for (let i = 0; i < outer; i++) {
      let start = 0;
      for (let j = 0; j <= inner; j++) {
        const at = (k: number, back = 0) => (alongX ? floors[i - back]?.[k] : floors[k]?.[i - back])?.base;
        const raised = (k: number) => {
          const here = at(k);
          const behind = at(k, 1);
          return here && behind && here.elevationSteps > behind.elevationSteps + 0.05 ? here : undefined;
        };
        const floor = j > start ? raised(start) : undefined;
        if (floor && raised(j) === floor) continue;
        if (floor) {
          const [x, y, width, depth] = alongX ? [start, i, j - start, 1] : [i, start, 1, j - start];
          slabs.push({
            id: `${deckId(floor.id)}/back-${alongX ? 'y' : 'x'}${i}-${start}`, levelId: floor.id, x, y, width, depth,
            aabb: footprintToAABB(x, y, floor.elevationSteps - 0.6, { width, depth, height: 0.3 }),
            screenBounds: flatBounds(x, y, width, depth, floor.elevationSteps),
          });
        }
        start = j;
      }
    }
  }
  return slabs;
}

const elevationIn = (level: SunlitHubLevel, levelId: string) =>
  level.levels.find(({ id }) => id === levelId)?.elevationSteps ?? 0;

/** A sprite narrower than its footprint is that of something round: a pot, a table, the planter. */
const shadowOf = ({ solid, layer, scaleMultiplier }: Placement): MapObjectPlacement['shadow'] =>
  (!solid || layer !== 'world' ? 'none' : scaleMultiplier < 1 ? 'round' : 'box');

type AssetCatalog = ReadonlyMap<string, SunlitHubAssets['assets'][number]>;

const parseAssets = (input: unknown): AssetCatalog =>
  new Map(sunlitHubAssetsSchema.parse(input).assets.map(a => [a.id, a]));

export function buildModularHub(levelInput: unknown, assetsInput: unknown): ModularHub {
  return compileHub(sunlitHubLevelSchema.parse(levelInput), parseAssets(assetsInput));
}

/** `room` is what the camera and the cached floors go by. It stays the same if something along the edge is gone. */
function compileHub(
  level: SunlitHubLevel, assets: AssetCatalog, room?: ScreenBounds, walk = deriveWalkGrid(level),
): ModularHub {
  const asset = (assetId: string, user: string) => {
    const found = assets.get(assetId);
    if (!found) throw new Error(`"${user}" uses unknown asset "${assetId}"`);
    return found;
  };

  const stairs = slopesOf(level);
  const { grid, floorHeightmap, underHeightmap, floors } = walk;

  const levels = level.levels.map((l): ModularLevelDef => ({
    id: l.id, name: l.name, elevationM: l.elevationM, elevationSteps: l.elevationSteps,
    floorRenderLayer: l.floorRenderLayer, shadeBelow: l.shadeBelow,
    tileRegions: l.tileRegions.map(r => ({ ...r, spriteUrl: asset(r.assetId, l.id).url })),
    inlays: l.inlays,
    platformFaces: l.platformEdges.flatMap((edge): ModularPlatformFace[] => {
      if (edge.kind !== 'face') return [];
      return [{
        id: edge.id, axis: edge.axis, tileX: edge.tileX, tileY: edge.tileY,
        length: edge.length, drop: edge.drop, color: edge.color,
      }];
    }),
  }));

  const place = (item: Placement, shadow: MapObjectPlacement['shadow']) =>
    placeObject(item, elevationIn(level, item.levelId), asset(item.assetId, item.id), shadow);
  const objects = [
    ...level.levels.flatMap(l => l.platformEdges.flatMap((edge) => {
      if (edge.kind !== 'asset') return [];
      const parentId = edge.parentId ?? (l.floorRenderLayer === 'mezzanine' ? deckId(l.id) : null);
      return [place({ ...edge, parentId, levelId: l.id }, 'none')];
    })),
    ...level.segments.map(item => place(item, 'none')),
    ...level.props.map(item => place(item, shadowOf(item))),
  ];

  const slabs = backEdgeSlabs(floors);
  for (const l of levels) {
    if (l.floorRenderLayer !== 'mezzanine') continue;
    const x = Math.min(...l.tileRegions.map(r => r.x));
    const y = Math.min(...l.tileRegions.map(r => r.y));
    const width = Math.max(...l.tileRegions.map(r => r.x + r.width)) - x;
    const depth = Math.max(...l.tileRegions.map(r => r.y + r.depth)) - y;
    slabs.push({
      id: deckId(l.id), levelId: l.id, x, y, width, depth,
      aabb: footprintToAABB(x, y, l.elevationSteps - SLAB_SORT_DROP - SLAB_SORT_THICKNESS,
        { width, depth, height: SLAB_SORT_THICKNESS }),
      screenBounds: flatBounds(x, y, width, depth, l.elevationSteps),
    });
  }

  const floorBounds = levels.flatMap(l => l.tileRegions.map(r => flatBounds(r.x, r.y, r.width, r.depth, l.elevationSteps)));
  const faceBounds = levels.flatMap(l => l.platformFaces.map(f =>
    flatBounds(f.tileX, f.tileY, f.axis === 'x' ? f.length : 0, f.axis === 'y' ? f.length : 0, l.elevationSteps - f.drop)));
  return {
    grid, floorHeightmap, stairs,
    // Something else may stand there now, or the platform below it may have changed height.
    stations: level.stations.map((station) => {
      if (!isReachable(grid, station)) return { ...station, ...nearestReachable(grid, station) };
      if (!room) return station;
      const surfaceZ = getElevationAt(grid, station.x, station.y, station.z);
      return Math.abs(surfaceZ - station.z) > 0.2 ? { ...station, z: surfaceZ } : station;
    }),
    petAnchors: level.petAnchors.map(a => ({ ...a, z: a.kind === 'perch' ? a.z : getElevationAt(grid, a.x, a.y, a.z) })),
    layout: {
      levels, objects, slabs, underHeightmap, backdropColor: level.backdropColor,
      stairs: level.stairs.map((link): ModularStairLink => ({ ...link })),
      bounds: union([...floorBounds, ...faceBounds, ...objects.map(o => o.screenBounds), ...(room ? [room] : [])]),
      requiredUrls: [...new Set([
        ...levels.flatMap(l => l.tileRegions.map(r => r.spriteUrl)), ...objects.map(o => o.spriteUrl),
      ])],
    },
  };
}

let source: { level: SunlitHubLevel; assets: AssetCatalog; hub: ModularHub } | undefined;

function defaultHub() {
  if (!source) {
    const level = sunlitHubLevelSchema.parse(levelJson);
    const assets = parseAssets(assetCatalogJson);
    source = { level, assets, hub: compileHub(level, assets) };
  }
  return source;
}

/** The default map, parsed and derived once. Throws if the level or the catalog is invalid. */
export function loadSunlitHub(): ModularHub {
  return defaultHub().hub;
}

/**
 * Moved objects that would cut off part of the room. The rules for a new spot refuse that,
 * but PostgreSQL does not know the floor plan, so a member who calls it directly can save
 * anything in their own space. Such an object is drawn and can be walked through. Going by
 * id gives both players the same result.
 */
function obstructions(level: SunlitHubLevel, edits: LayoutEdits, moved: readonly string[]): ReadonlySet<string> {
  const passable = new Set(moved);
  if (moved.length === 0) return passable;
  const gridOf = (open: ReadonlySet<string>) =>
    deriveWalkGrid(resolveLevel(level, SUNLIT_LAYOUT, edits, open).level, level).grid;
  let open = gridOf(passable);
  // Mostly nothing is in the way.
  if (!cutsOff(open, gridOf(new Set()))) return new Set();
  for (const id of moved) {
    passable.delete(id);
    const next = gridOf(passable);
    if (cutsOff(open, next)) passable.add(id);
    else open = next;
  }
  return passable;
}

/** What follows from one set of edits. The room, build mode and the rules for a new spot all ask for the same. */
interface Arrangement {
  /** With everything where the space has put it, whether or not that makes sense. */
  level: SunlitHubLevel;
  /** The same, made safe to walk in. */
  safe?: SunlitHubLevel;
  walk?: ReturnType<typeof deriveWalkGrid>;
  hub?: ModularHub;
  moved: readonly string[];
}

const arrangements = new WeakMap<LayoutEdits, Arrangement>();

function arrangementOf(edits: LayoutEdits): Arrangement {
  let known = arrangements.get(edits);
  if (!known) arrangements.set(edits, known = resolveLevel(defaultHub().level, SUNLIT_LAYOUT, edits));
  return known;
}

/** The default level with everything where a space has put it, whether or not that makes sense. */
export function arrangeLevel(edits: LayoutEdits): SunlitHubLevel {
  return arrangementOf(edits).level;
}

function safeLevel(edits: LayoutEdits): SunlitHubLevel {
  const arranged = arrangementOf(edits);
  if (!arranged.safe) {
    const { level } = defaultHub();
    const passable = obstructions(level, edits, arranged.moved);
    arranged.safe = passable.size > 0 ? resolveLevel(level, SUNLIT_LAYOUT, edits, passable).level : arranged.level;
  }
  return arranged.safe;
}

function walkOf(edits: LayoutEdits) {
  return arrangementOf(edits).walk ??= deriveWalkGrid(safeLevel(edits), defaultHub().level);
}

/** Only where one can walk, for checking a spot many times a second. */
export function resolveWalkGrid(edits: LayoutEdits = NO_EDITS): WalkGrid {
  const { level, hub } = defaultHub();
  return safeLevel(edits) === level ? hub.grid : walkOf(edits).grid;
}

/** The map of one space: the default one with everything where the space has put it. */
export function resolveSunlitHub(edits: LayoutEdits = NO_EDITS): ModularHub {
  const { level, assets, hub } = defaultHub();
  const arranged = safeLevel(edits);
  // Without edits it is the default map itself, and not only one that looks the same.
  const arrangement = arrangementOf(edits);
  if (arrangement.hub) return arrangement.hub;
  const base = arranged === level ? hub : compileHub(arranged, assets, hub.layout.bounds, walkOf(edits));
  if (!edits.surfaces) return arrangement.hub = base;

  // Paint is a finish, independent of the floor mesh and the deck silhouette.
  const paint: NonNullable<ModularWorldLayout['paint']> = {};
  const urls = new Set(base.layout.requiredUrls);
  const dynamicCells = floorCellsOf(arranged);
  for (const [key, { value }] of Object.entries(edits.surfaces)) {
    if (!value || !surfaceLevelIn(arranged, key, value)) continue;
    const { levelId, x, y } = dynamicCells.get(key)!;
    const [, assetId, span] = MATERIALS[value];
    const spriteUrl = assets.get(assetId)!.url;
    urls.add(spriteUrl);
    const bounds = flatBounds(x, y, 1, 1, elevationIn(level, levelId));
    paint[key] = { levelId, assetId, spriteUrl, x, y, span, width: 1, depth: 1, bounds };
  }
  return arrangement.hub = {
    ...base, layout: { ...base.layout, paint, requiredUrls: [...urls] },
  };
}

/** Only some of the sprites, for showing something in a place where it has not been put yet. */
export function drawObjects(edits: LayoutEdits, ids: ReadonlySet<string>): MapObjectPlacement[] {
  const { assets } = defaultHub();
  const level = arrangeLevel(edits);
  return [...level.segments, ...level.props].filter(({ id }) => ids.has(id)).map(item =>
    placeObject(item, elevationIn(level, item.levelId), assets.get(item.assetId)!, shadowOf(item)));
}

/**
 * Draws a movable staircase or lounge steps at tile `(0, 0)` on elevation `0` for the held ghost.
 */
export function drawStructureAtOrigin(
  objectId: 'main_staircase' | 'lounge_steps',
  rotation: 0 | 1,
  span = MAX_LOUNGE_STEPS_SPAN,
): MapObjectPlacement[] {
  const { level, assets } = defaultHub();
  if (objectId === 'lounge_steps') {
    const back = level.segments.find(({ id }) => id === 'lounge_steps_back');
    const front = level.segments.find(({ id }) => id === 'lounge_steps');
    if (!back || !front) return [];
    const pos = { ...LOUNGE_STEPS_HOME, pos_x: 0, pos_y: 0, rotation };
    return buildLoungeStepsSegments(back, front, pos, span).map((item) =>
      placeObject({ ...item, levelId: 'ground', zOffset: 0 }, 0, assets.get(item.assetId)!, 'none'));
  }
  const canonical = rotation === 0
    ? { level_id: 'ground', pos_x: 10, pos_y: 17, rotation: 0 as const, host_key: null }
    : { level_id: 'ground', pos_x: 16, pos_y: 4, rotation: 1 as const, host_key: null };
  const resolved = arrangeLevel({
    objects: [{ object_id: 'main_staircase', revision: 0, state: 'placed', ...canonical }],
    deletedObjectIds: [],
  });
  const members = new Set(SUNLIT_LAYOUT.assemblies.find(({ id }) => id === 'main_staircase')?.members ?? []);
  return resolved.segments.filter(({ id }) => members.has(id)).map((item) => {
    const baseZ = elevationIn(resolved, item.levelId);
    const shifted: Placement = {
      ...item,
      levelId: 'ground',
      tileX: item.tileX - canonical.pos_x,
      tileY: item.tileY - canonical.pos_y,
      zOffset: item.zOffset + baseZ,
      ...(item.art && { art: { ...item.art, tileX: item.art.tileX - canonical.pos_x, tileY: item.art.tileY - canonical.pos_y } }),
    };
    return placeObject(shifted, 0, assets.get(item.assetId)!, 'none');
  });
}

/**
 * The staircase that an actor with this box touches, if any. The actor is drawn
 * after it: standing on a flight of stairs means standing inside of its box.
 */
export function stairUnder(layout: ModularWorldLayout, x: number, y: number, elevation: number, radius: number) {
  return layout.stairs.find(link => link.segmentId && link.tiles.some((tile) => {
    if (x + radius <= tile.tileX || x - radius >= tile.tileX + 1 ||
        y + radius <= tile.tileY || y - radius >= tile.tileY + 1) return false;
    const along = Math.min(1, Math.max(0, link.axis === 'x' ? x - tile.tileX : y - tile.tileY));
    return Math.abs(tile.zStart + (tile.zEnd - tile.zStart) * along - elevation) < 0.75;
  }))?.segmentId;
}
