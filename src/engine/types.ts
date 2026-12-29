import type { WorldPoint } from './isoMath';
import type { RoomAnimationConfig } from './roomAnimation';

export type CardinalDir = 'S' | 'E' | 'N' | 'W';
/** Compass directions as seen on screen. Positive world X points SE. */
export type Direction8 = CardinalDir | 'SE' | 'NE' | 'NW' | 'SW';
export type RenderLayer = 'floor_decal' | 'world' | 'overlay';

export interface AABB3D {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
}

export interface ScreenBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Unrotated dimensions in world tiles. */
export interface Footprint {
  width: number;
  depth: number;
  height: number;
}

export interface RenderableItem {
  /** Unique within a render pass, including across entity kinds. */
  id: string;
  kind: 'furniture' | 'player' | 'pet' | 'particle' | 'map_object';
  /** Drawn after the item with this id, whatever their boxes say (tree in planter, lamp on desk). */
  parentId?: string;
  aabb: AABB3D;
  screenBounds?: ScreenBounds;
  layerOrder?: number;
  /** Place in an order that was worked out earlier. Two items that both have one keep that order. */
  rank?: number;
  meta?: Record<string, unknown>;
}

/** Slots accept catalog keys, hex colors or PNG URLs. Null removes an accessory. */
export type AvatarPresentation = 'female' | 'male';

export interface OutfitConfig {
  presentation?: AvatarPresentation;
  skin: string;
  body: string;
  pants: string;
  shoes: string;
  top: string;
  hair: string | null;
  hat?: string | null;
  /** Procedural only: round-glasses, headset, scarf or coffee-cup. */
  accessory?: string | null;
  palette?: Record<string, string>;
}

export type CharacterAction = 'idle' | 'walk' | 'sit' | 'wave' | 'coffee' | 'sleep' | 'study' | 'custom';

interface Actor {
  id: string;
  /** Ground contact in continuous tile coordinates. */
  position: WorldPoint;
  facing: Direction8;
  action: CharacterAction;
  /** Seconds added to the shared animation clock. */
  animPhaseOffset: number;
}

export type DiagonalFacing = 'SE' | 'SW' | 'NW' | 'NE';

export interface PlayerKissVisual {
  /** Horizontal lean offset in world pixels (toward partner). */
  leanX: number;
  /** Vertical lean offset in world pixels (toward partner). */
  leanY: number;
  /** Upward bounce lift in world pixels on release. */
  bounceY: number;
  /** Rosy cheek glow opacity in [0, 1]. */
  blushAlpha: number;
  /** Warm golden halo opacity in [0, 1]. */
  haloAlpha: number;
}

export interface WorldKissEffect {
  id: string;
  /** World-space midpoint between the two kissing characters. */
  midPoint: WorldPoint;
  /** Normalized kiss animation progress in [0, 1]. */
  progress: number;
  fromFacing: DiagonalFacing;
  toFacing: DiagonalFacing;
}

export type EphemeralMoodVisualSource = 'manual' | 'kiss_streak' | 'kiss_locked' | 'pet_lift';

export interface PlayerEphemeralMoodVisual {
  emoji: string;
  source: EphemeralMoodVisualSource;
  kissStreak: number;
  /** True at kiss streak >= 10 (🔞 / spicy cycle). */
  isSpicy: boolean;
}

export interface PlayerEntity extends Actor {
  displayName: string;
  isLocal: boolean;
  /** World tiles per second. */
  velocity: { vx: number; vy: number };
  outfit: OutfitConfig;
  /** HUD expiry timestamps use Unix milliseconds. */
  speechBubble?: { text: string; expiresAt: number };
  emote?: { icon: string; expiresAt: number };
  /** True while a live DOM chat/emote bubble is floating above this player. */
  hasActiveSpeechBubble?: boolean;
  /** Daily Sims-style floating ephemeral mood above the avatar. */
  ephemeralMood?: PlayerEphemeralMoodVisual | null;
  /** Transient Canvas2D kiss animation deltas applied by IsoRenderer. */
  kissVisual?: PlayerKissVisual;
}

export type PetSpecies = 'cat' | 'dog' | 'bunny' | 'fox' | 'shiba' | 'owl';
export type PetMood = 'happy' | 'playful' | 'sleepy' | 'curious' | 'loved';
export type PetDeathStage = 'alive' | 'lightning' | 'reaper' | 'portal_descent' | 'gone';

export type PetRoutineState =
  | 'idle'
  | 'walk'
  | 'prowl'
  | 'trot'
  | 'nap'
  | 'groom'
  | 'hop'
  | 'twitch'
  | 'flutter'
  | 'perch'
  | 'greet'
  | 'dart'
  | 'loved'
  | 'dying';

export interface PetPalette {
  fur: string;
  shade: string;
  bib: string;
  accent: string;
}

export interface PetEntity extends Actor {
  name: string;
  species: PetSpecies;
  /** Coat variant key from species catalog (e.g. 'classic', 'tuxedo', 'snowy'). */
  variant: string;
  palette: PetPalette;
  mood: PetMood;
  routineState: PetRoutineState;
  /**
   * Supporting ground or perch-top elevation (in elevation steps) where the
   * contact shadow rests. `position.z === groundZ + arcOffsetZ`.
   */
  groundZ: number;
  /**
   * Transient vertical jump/hop/flight height above `groundZ` in elevation steps.
   * Always >= 0. Drives shadow shrinkage and parabolic hop/flight projection.
   */
  arcOffsetZ: number;
  /** True while perched on an elevated architectural anchor (tree, rail, shelf, sill). */
  isPerched: boolean;
  /** Normalized species micro-animation phase [0, 1) (tail wag, ear twitch, wing beat, groom). */
  subAnimPhase: number;
  /** Timestamp (performance.now ms) of the last pat heart burst, or undefined. */
  heartBurstAtMs?: number;
  /** Active death sequence stage; undefined or 'alive' during normal life. */
  deathStage?: PetDeathStage;
  /** Milliseconds elapsed inside the current death stage (for canvas collapse/fade). */
  deathElapsedMs?: number;
}

/** Canvas-local CSS-pixel anchor emitted each frame for active pet overlays (e.g., Reaper). */
export interface PetAnchor {
  petId: string;
  name: string;
  /** Feet contact point in canvas-local CSS pixels (DPR-independent). */
  screenX: number;
  screenY: number;
  /** Ground shadow point in canvas-local CSS pixels. */
  groundScreenX: number;
  groundScreenY: number;
  /** Current camera zoom so DOM overlays can match world scale. */
  zoom: number;
  deathStage: PetDeathStage;
}

export interface FurniturePlacement extends WorldPoint, Footprint {
  id: string;
  /** The sprite of the table that it stands on. */
  parentId?: string;
  catalogId: string;
  rotation: 0 | 90 | 180 | 270;
  /** Optional catalog variant id (e.g. 'oat', 'sage', 'walnut') for canvas tinting. */
  variant?: string | null;
  /** True for small props stacked on top of a surface (uses a subtle tabletop shadow). */
  stackable?: boolean;
  walkable?: boolean;
  /** Absolute placement height for items stacked on this surface. */
  stackableSurfaceZ?: number;
  stationId?: string;
  spriteUrl?: string;
  color?: string;
  layer?: RenderLayer;
}

/** Start is at the tile's low coordinate along axis, even for descending stairs. */
export interface StairSlope {
  axis: 'x' | 'y';
  zStart: number;
  zEnd: number;
  tileX: number;
  tileY: number;
  /** The staircase that this is a part of. Without one it is a lone ramp with closed sides. */
  flight?: string;
}

export interface WalkTile {
  x: number;
  y: number;
  elevation: number;
  walkable: boolean;
  stairSlope?: StairSlope;
  surfaceZ?: number;
}

/** The point of a sprite that is pinned to its footprint. */
export type MapObjectAnchor = 'bottom_center' | 'center' | 'top_center';
/** `overhead` is sorted like `world`. It never blocks the floor or casts a contact shadow. */
export type MapObjectLayer = 'floor_decal' | 'world' | 'overhead';

/** A rectangle of floor, tiled with one seamless asset. */
export interface ModularTileRegion {
  assetId: string;
  spriteUrl: string;
  x: number;
  y: number;
  width: number;
  depth: number;
  /** Grid tiles that one copy of the asset covers along each axis. */
  span: number;
}

export interface ModularInlay {
  color: string;
  /** Corners of a closed line, in tiles. */
  points: [number, number][];
}

/** The visible side of a platform, painted straight into the floor. */
export interface ModularPlatformFace {
  id: string;
  axis: 'x' | 'y';
  tileX: number;
  tileY: number;
  length: number;
  /** Height of the face in elevation steps, measured down from the level. */
  drop: number;
  color: string;
}

export interface ModularLevelDef {
  id: string;
  name: string;
  elevationM: number;
  /** elevationM in engine elevation steps. */
  elevationSteps: number;
  /** A `mezzanine` floor is depth-sorted, so that actors can walk below it. */
  floorRenderLayer: 'base' | 'mezzanine';
  tileRegions: ModularTileRegion[];
  /** Lines inlaid into the floor. Regions that touch share one, so none runs between them. */
  inlays: ModularInlay[];
  platformFaces: ModularPlatformFace[];
  /** Darkness of the shade this level casts on the floor below, 0..1. */
  shadeBelow: number;
}

export interface ModularStairLink {
  id: string;
  fromLevel: string;
  toLevel: string;
  axis: 'x' | 'y';
  tiles: { tileX: number; tileY: number; zStart: number; zEnd: number }[];
  /** The placed staircase that an actor on these tiles stands on. */
  segmentId?: string;
}

/** One static piece of the hub. Never part of the user-editable `scene.furniture`. */
export interface MapObjectPlacement {
  id: string;
  assetId: string;
  spriteUrl: string;
  levelId: string;
  layer: MapObjectLayer;
  anchor: MapObjectAnchor;
  flipX: boolean;
  parentId?: string;
  solid: boolean;
  /** The contact shadow, painted into the floor. */
  shadow: 'box' | 'round' | 'none';
  aabb: AABB3D;
  /** Where the whole, uniformly scaled sprite goes, in world pixels around tile (0, 0). */
  sprite: { left: number; top: number; width: number; height: number };
  /** The part of the sprite that is drawn, as fractions of the unflipped image. */
  clip?: readonly (readonly [number, number])[];
  /** Vertical shift per world pixel to the right. Fits a handrail to the pitch of its stairs. */
  pitch: number;
  /** What is really drawn, after clip and pitch. */
  screenBounds: ScreenBounds;
  /** Optional ambient live animation authored in the level definition. */
  animation?: RoomAnimationConfig;
}

/** A piece of raised floor that is depth-sorted instead of being part of the cached base. */
export interface ModularFloorSlab {
  id: string;
  levelId: string;
  x: number;
  y: number;
  width: number;
  depth: number;
  aabb: AABB3D;
  screenBounds: ScreenBounds;
}

export interface ModularWorldLayout {
  paint?: Record<string, ModularTileRegion & { levelId: string; bounds: ScreenBounds }>;
  levels: ModularLevelDef[];
  stairs: ModularStairLink[];
  slabs: ModularFloorSlab[];
  objects: MapObjectPlacement[];
  backdropColor: string;
  /** Everything drawn, in world pixels around tile (0, 0). */
  bounds: ScreenBounds;
  /** Images that must all load before any of the room is shown. */
  requiredUrls: string[];
  /** Row-major [y][x] floor below a mezzanine tile, NaN where there is none. */
  underHeightmap: number[][];
}

/** What build mode holds above the map, with everything that stands on it. */
export interface HeldItem {
  /** Where the back corner of its footprint would be. */
  at: WorldPoint;
  /** Whether it can be put down there. */
  ok: boolean;
  footprint: { width: number; depth: number };
  /** The tiles that it would take, or its outline on a table. */
  cells: readonly { x: number; y: number; width: number; depth: number; ok: boolean }[];
  /** The sprites, as they would be drawn with that corner on tile (0, 0) at height 0. */
  objects: readonly MapObjectPlacement[];
  furniture: readonly FurniturePlacement[];
  /** How far it is held above the floor, in world pixels. */
  lift: number;
}

export interface WorldSceneState {
  hubId: string;
  gridWidth: number;
  gridHeight: number;
  /** Row-major [y][x] in elevation steps. */
  floorHeightmap: number[][];
  stairs: StairSlope[];
  /** The room, shown once all of its images are there. A plain grid of tiles is drawn without it. */
  modularLayout?: ModularWorldLayout;
  furniture: FurniturePlacement[];
  /** Sprites that one can see through, because they hide what is being arranged. Compared by identity. */
  faded?: ReadonlySet<string>;
  players: PlayerEntity[];
  pets: PetEntity[];
  /** Active shared kiss visual effect (halo + rising hearts/sparkles), when kissing. */
  kissEffect?: WorldKissEffect | null;
  timeOfDayTint?: string;
}

/** How to look for the tile below a point of the screen. */
export interface PickTileOptions {
  /** Looks through a floor that lies above another one, wherever there is one behind it. */
  throughDeck?: boolean;
}

/** Canvas-local CSS pixels, independent of backing-store DPR. */
export interface SpeechAnchor {
  entityId: string;
  screenX: number;
  screenY: number;
  text?: string;
  emote?: string;
  displayName?: string;
  isLocal?: boolean;
}

/** World velocity as a fraction of walk speed. Analog magnitude is already applied. */
export interface MovementInputState {
  vx: number;
  vy: number;
  magnitude: number;
  source: 'none' | 'keyboard' | 'touch' | 'path';
}
