import type { WorldPoint } from './isoMath';

export type CardinalDir = 'S' | 'E' | 'N' | 'W';
/** Compass directions as seen on screen. Positive world X points SE. */
export type Direction8 = CardinalDir | 'SE' | 'NE' | 'NW' | 'SW';
export type RenderMode = 'shell_hybrid' | 'modular_grid';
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
  kind: 'furniture' | 'player' | 'pet' | 'particle';
  aabb: AABB3D;
  screenBounds?: ScreenBounds;
  layerOrder?: number;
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
  /**
   * Floor-band elevation (in elevation steps) of the architectural surface that
   * supports this pet (e.g. 0.0 ground, 0.686 lounge, 4.899 mezzanine).
   * Used by 16-bit depth-map occlusion so perched owls never self-clip on their perch.
   */
  depthBaseZ: number;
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
  visible: boolean;
}

export interface FurniturePlacement extends WorldPoint, Footprint {
  id: string;
  catalogId: string;
  rotation: 0 | 90 | 180 | 270;
  /** Optional catalog variant id (e.g. 'oat', 'sage', 'walnut') for canvas tinting. */
  variant?: string | null;
  /** True for small props stacked on top of a surface (uses subtle tabletop shadow and floor depth base). */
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
}

export interface WalkTile {
  x: number;
  y: number;
  elevation: number;
  walkable: boolean;
  stairSlope?: StairSlope;
  surfaceZ?: number;
}

/** Where a painted room sits in the world, measured in pixels of the painting. */
export interface PlatePlacement {
  width: number;
  height: number;
  /** The pixel under the back corner of tile (0, 0). */
  originX: number;
  originY: number;
  /** World pixels per pixel of the painting. */
  scale: number;
  /** The building without the flat backdrop around it. The opening view shows all of it. */
  building: ScreenBounds;
}

export interface WorldSceneState {
  hubId: string;
  renderMode: RenderMode;
  gridWidth: number;
  gridHeight: number;
  /** Row-major [y][x] in elevation steps. */
  floorHeightmap: number[][];
  stairs: StairSlope[];
  cleanPlateUrl?: string;
  topOverlayUrl?: string;
  /** 16-bit foot-row depth + overhead map (1280×720 lossless RGBA PNG). */
  depthMapUrl?: string;
  /** Where both images go. Required for shell_hybrid. */
  plate?: PlatePlacement;
  /** Actors and props at or above this elevation appear in front of the overlay. */
  topOverlayElevationBand?: number;
  furniture: FurniturePlacement[];
  players: PlayerEntity[];
  pets: PetEntity[];
  /** Active shared kiss visual effect (halo + rising hearts/sparkles), when kissing. */
  kissEffect?: WorldKissEffect | null;
  timeOfDayTint?: string;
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
