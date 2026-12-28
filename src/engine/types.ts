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

export interface PlayerEntity extends Actor {
  displayName: string;
  isLocal: boolean;
  /** World tiles per second. */
  velocity: { vx: number; vy: number };
  outfit: OutfitConfig;
  /** HUD expiry timestamps use Unix milliseconds. */
  speechBubble?: { text: string; expiresAt: number };
  emote?: { icon: string; expiresAt: number };
}

export interface PetEntity extends Actor {
  name: string;
  species: 'cat' | 'dog' | 'bunny' | 'fox' | 'shiba';
  palette: Record<string, string>;
}

export interface FurniturePlacement extends WorldPoint, Footprint {
  id: string;
  catalogId: string;
  rotation: 0 | 90 | 180 | 270;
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
