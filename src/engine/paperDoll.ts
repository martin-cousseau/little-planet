import type { CharacterAction, Direction8, OutfitConfig, PetEntity } from './types';

export const CELL_SIZE = 64;
export const SHEET_COLS = 8;
export const SHEET_ROWS = 7;
export const SHEET_WIDTH = SHEET_COLS * CELL_SIZE;
export const SHEET_HEIGHT = SHEET_ROWS * CELL_SIZE;
export const OUTLINE = '#2E1F33';
const directions: Direction8[] = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];
const poses: CharacterAction[] = ['sit', 'wave', 'coffee', 'sleep', 'study', 'custom'];

/** Idle and four walk rows in compass order, then front/back action poses. */
export function sheetCell(facing: Direction8, action: CharacterAction, walkFrame = 0) {
  const pose = poses.indexOf(action);
  const col = pose < 0 ? directions.indexOf(facing) : pose;
  const row = pose >= 0 ? (facing.includes('N') ? 6 : 5)
    : action === 'walk' ? 1 + ((Math.floor(walkFrame) % 4) + 4) % 4 : 0;
  return { x: col * CELL_SIZE, y: row * CELL_SIZE };
}

type Sheet = HTMLCanvasElement | OffscreenCanvas;
export type PixelContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type SpriteImage = HTMLImageElement | ImageBitmap | Sheet;
export type ImageLoader = (url: string) => Promise<SpriteImage>;

export const loadImage: ImageLoader = (url) => new Promise((resolve, reject) => {
  if (typeof Image === 'undefined') return reject(new Error('No image decoder'));
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('Image unavailable'));
  image.src = url;
});

export function createCanvas(width: number, height: number): Sheet | null {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** Genuine Gemini Nano Banana 3 4x3 animated walk-cycle character sprite sheets. */
export const NB3_MALE_SHEET_URL = '/assets/characters/male_nb3_4x3.png';
export const NB3_FEMALE_SHEET_URL = '/assets/characters/female_nb3_4x3.png';
export const NB3_CELL_WIDTH = 96;
export const NB3_CELL_HEIGHT = 144;
export const NB3_SHEET_COLS = 3;
export const NB3_SHEET_ROWS = 4;
export const NB3_FOOT_X = 48;
export const NB3_FOOT_Y = 138;
/** World pixels per NB3 sprite pixel (~128px char height × 1.22 ≈ 156 world px, matching Sunlit Conservatory scale). */
export const NB3_RENDER_SCALE = 1.22;

const NB3_WALK_COLS = [0, 1, 0, 2] as const;

export function resolveNb3Presentation(
  outfit: Pick<Partial<OutfitConfig>, 'presentation' | 'pants' | 'hair'> & { bottom?: string },
): 'female' | 'male' {
  if (outfit.presentation === 'female') return 'female';
  if (outfit.presentation === 'male') return 'male';
  const lower = outfit.pants ?? outfit.bottom;
  if (lower === 'pleated-skirt' || outfit.hair === 'wavy-long') return 'female';
  return 'male';
}

export function nb3SheetUrl(outfit: OutfitConfig): string {
  return resolveNb3Presentation(outfit) === 'female' ? NB3_FEMALE_SHEET_URL : NB3_MALE_SHEET_URL;
}

/**
 * Row orientations verified on male_nb3_4x3.png and female_nb3_4x3.png:
 *   Row 0: Front-right (SE / E / S)
 *   Row 1: Front-left  (SW / W)
 *   Row 2: Back-left   (NW / N)
 *   Row 3: Back-right  (NE)
 * Columns: 0 = Idle, 1 = Walk A, 2 = Walk B. Walk cycles 0 -> 1 -> 0 -> 2.
 */
export function nb3SheetCell(facing: Direction8, action: CharacterAction, walkFrame = 0) {
  let row = 0;
  if (facing === 'SW' || facing === 'W') row = 1;
  else if (facing === 'NW' || facing === 'N') row = 2;
  else if (facing === 'NE') row = 3;
  const col = action === 'walk'
    ? NB3_WALK_COLS[((Math.floor(walkFrame) % 4) + 4) % 4]!
    : 0;
  return {
    row,
    col,
    x: col * NB3_CELL_WIDTH,
    y: row * NB3_CELL_HEIGHT,
  };
}

export function isValidNb3Sheet(image: SpriteImage | null | undefined): image is SpriteImage {
  return !!image
    && image.width >= NB3_CELL_WIDTH * NB3_SHEET_COLS
    && image.height >= NB3_CELL_HEIGHT * NB3_SHEET_ROWS;
}

/** The painted avatars. A sheet holds one standing frame per diagonal view, feet at SPRITE_FOOT. */
export const STUDENT_SHEET_URL = '/assets/characters/student_4dir.png';
export const PARTNER_SHEET_URL = '/assets/characters/partner_4dir.png';
export const SPRITE_WIDTH = 64;
export const SPRITE_HEIGHT = 80;
export const SPRITE_FOOT = { x: 32, y: 74 };
/** World pixels per sprite pixel. Matches 57 logical px (1.78 m) @ 2·√2 world px/logical px (~154 world px for ~1.70 m). */
export const AVATAR_SCALE = 2.75;
/** First sprite row below the sweater. */
const HEM_ROW = 54;
const VIEWS = ['SE', 'SW', 'NE', 'NW'] as const;
export type AvatarView = typeof VIEWS[number];

/**
 * The painted view for a direction. Straight up, down and sideways lie between
 * two views, so whatever they leave open stays as it was. That also keeps a
 * thumb resting near a boundary from flipping the avatar back and forth.
 */
export function avatarView(facing: Direction8, previous: AvatarView = 'SE'): AvatarView {
  const depth = facing.includes('N') ? 'N' : facing.includes('S') ? 'S' : previous[0];
  const side = facing.includes('E') ? 'E' : facing.includes('W') ? 'W' : previous[1];
  return `${depth}${side}` as AvatarView;
}

/** Draws a frame with its feet at x, y. `breath` moves the upper body while the shoes stay planted. */
export function drawAvatar(
  ctx: PixelContext, sheet: SpriteImage, view: AvatarView, x: number, y: number, breath = 0,
) {
  const rows = (from: number, to: number, dy: number) => ctx.drawImage(
    sheet, VIEWS.indexOf(view) * SPRITE_WIDTH, from, SPRITE_WIDTH, to - from,
    x - SPRITE_FOOT.x * AVATAR_SCALE, y + (from - SPRITE_FOOT.y) * AVATAR_SCALE + dy,
    SPRITE_WIDTH * AVATAR_SCALE, (to - from) * AVATAR_SCALE);
  rows(HEM_ROW, SPRITE_HEIGHT, 0);
  // Two spare rows, so that breathing in opens no gap at the hem.
  rows(0, HEM_ROW + 2, breath);
}

const layers = ['body', 'pants', 'shoes', 'top', 'hair', 'hat'] as const;
function outfitKey(outfit: OutfitConfig) {
  return JSON.stringify([outfit.skin, ...layers.map(k => outfit[k]), Object.entries(outfit.palette ?? {}).sort()]);
}

function isImage(value?: string | null): value is string {
  return !!value && /(?:\.png(?:[?#].*)?$|^data:image\/png|^blob:)/i.test(value);
}

interface CacheOptions {
  canvasFactory?: typeof createCanvas;
  imageLoader?: ImageLoader;
}

/** Missing or pending sheets return null so the live procedural pose stays visible. */
export class PaperDollCache {
  private entries = new Map<string, { sheet: Sheet | null; pending: Promise<Sheet | null> }>();

  constructor(private readonly options: CacheOptions = {}) {}

  private entry(outfit: OutfitConfig) {
    const key = outfitKey(outfit);
    const cached = this.entries.get(key);
    if (cached) return cached;
    const pending = this.compose(outfit).catch(() => null);
    const entry = { sheet: null as Sheet | null, pending };
    this.entries.set(key, entry);
    pending.then(sheet => { entry.sheet = sheet; });
    return entry;
  }

  getSheet(outfit: OutfitConfig) {
    return this.entry(outfit).sheet;
  }

  load(outfit: OutfitConfig) {
    return this.entry(outfit).pending;
  }

  invalidate(outfit: OutfitConfig) {
    this.entries.delete(outfitKey(outfit));
  }

  clear() {
    this.entries.clear();
  }

  private async compose(outfit: OutfitConfig) {
    const base = isImage(outfit.body) ? outfit.body : outfit.skin;
    if (!isImage(base)) return null;
    const sheet = (this.options.canvasFactory ?? createCanvas)(SHEET_WIDTH, SHEET_HEIGHT);
    const ctx = sheet?.getContext('2d');
    if (!sheet || !ctx) return null;
    const urls = [base, ...layers.slice(1).map(k => outfit[k]).filter(isImage)];
    const images = await Promise.all(urls.map(this.options.imageLoader ?? loadImage));
    ctx.imageSmoothingEnabled = false;
    for (const image of images) ctx.drawImage(image, 0, 0, SHEET_WIDTH, SHEET_HEIGHT);
    return sheet;
  }
}

/** Draw in native sprite pixels, snapping both edges for fractional preview sizes.
 * Coordinates are relative to the center of the sprite's feet.
 */
function pixelBrush(ctx: PixelContext, x: number, y: number, size: number) {
  const scale = size / CELL_SIZE;
  const px = (value: number) => Math.round(value * scale);
  const ox = Math.round(x);
  const oy = Math.round(y);
  function rect(left: number, top: number, w: number, h: number, color: string) {
    ctx.fillStyle = color;
    ctx.fillRect(ox + px(left), oy + px(top), px(left + w) - px(left), px(top + h) - px(top));
  }
  function round(left: number, top: number, w: number, h: number, color: string, cut: number) {
    rect(left, top + cut, w, h - 2 * cut, color);
    for (let i = 0; i < cut; i++) {
      const inset = cut - i;
      rect(left + inset, top + i, w - inset * 2, 1, color);
      rect(left + inset, top + h - i - 1, w - inset * 2, 1, color);
    }
  }
  function shape(left: number, top: number, w: number, h: number, color: string, cut = 1) {
    round(left, top, w, h, OUTLINE, cut);
    round(left + 1, top + 1, w - 2, h - 2, color, Math.max(0, cut - 1));
  }
  function eye(left: number, top: number, blink: boolean) {
    if (blink) return rect(left, top + 2, 2, 1, OUTLINE);
    rect(left, top, 2, 3, OUTLINE);
    rect(left, top, 1, 1, '#fff8ec');
    rect(left + 1, top + 2, 1, 1, '#966083');
  }
  return { rect, shape, eye };
}

interface Pose {
  outfit: OutfitConfig;
  facing: Direction8;
  walkFrame: number;
  breathOffsetPx: number;
  isBlinking: boolean;
  action: CharacterAction;
}

export function drawProceduralStudio64(
  ctx: PixelContext, x: number, y: number, cellSize: number,
  { outfit, facing, walkFrame, breathOffsetPx, isBlinking, action }: Pose,
) {
  const { rect, shape, eye } = pixelBrush(ctx, x, y, cellSize);
  const color = (key: 'skin' | typeof layers[number], fallback: string) => {
    const slot = outfit[key];
    return outfit.palette?.[key] ?? (slot?.startsWith('#') ? slot : fallback);
  };
  const skin = color('skin', '#f6bc92');
  const pants = color('pants', '#53607c');
  const top = color('top', '#91bca5');
  const hair = color('hair', '#774653');
  const shoes = color('shoes', '#a65344');
  const accessory = outfit.accessory;
  const accent = outfit.palette?.accessory ?? '#d89b62';
  const skirt = outfit.pants === 'pleated-skirt';
  const back = facing.includes('N');
  const side = facing.includes('E') ? 1 : facing.includes('W') ? -1 : 0;
  const sitting = action === 'sit' || action === 'study' || action === 'sleep';
  const phase = ((Math.floor(walkFrame) % 4) + 4) % 4;
  const swing = action === 'walk' ? [0, 1, 0, -1][phase] ?? 0 : 0;
  const walking = action === 'walk';
  const lift = Math.round(breathOffsetPx) + (sitting ? 6 : 0) - (walking ? Math.abs(swing) * 2 : 0);
  const head = lift - 48;

  if (outfit.hair === 'wavy-long' && !back) shape(-14, head + 6, 28, 27, hair, 5);

  // Ankles, turned-out shoes, and a single pixel of light along each sole.
  // Clear alternating stride in all 8 directions (including straight N/S where side === 0).
  const legOrder = side < 0 ? [1, -1] : [-1, 1];
  for (const leg of legOrder) {
    const stride = leg * swing;
    const stepUp = walking && stride > 0 ? 4 : 0;
    const trailDrop = walking && stride < 0 ? 1 : 0;
    const horizStride = side !== 0 ? side * stride * 4 : leg * Math.abs(swing);
    const left = leg * 4 - 4 + horizStride;
    const legTop = -16 + (sitting ? 6 : 0) - (stepUp > 0 ? 1 : 0);
    const legHeight = sitting ? 7 : Math.max(9, 14 - stepUp + trailDrop);
    const foot = (sitting ? -2 : 0) - stepUp + trailDrop;
    shape(left, legTop, 8, legHeight, skirt ? skin : pants);
    shape(left + side - 1, foot - 6, 10, 6, shoes, 2);
    rect(left + side + 1, foot - 2, 6, 1, '#ffe7c0');
  }
  for (const arm of [-1, 1]) {
    const wave = action === 'wave' && arm === 1;
    const armSwing = -arm * swing;
    const left = arm * 10 - 3 + (side !== 0 ? side * armSwing * 3 : 0);
    const shoulder = lift - 26 + (wave ? -5 : armSwing * 2);
    shape(left, shoulder, 7, 12, top, 2);
    shape(left + 1, shoulder + (wave ? -3 : 9), 5, 6, skin, 2);
  }
  if (skirt) {
    shape(-10, lift - 14, 20, 9, pants, 2);
    for (const pleat of [-5, 0, 5]) rect(pleat, lift - 11, 1, 5, '#00000030');
  }
  shape(-9, lift - 28, 18, 17, top, 3);
  rect(-7, lift - 15, 14, 2, '#00000024');
  rect(-5, lift - 25, 10, 2, '#fff3d4');
  if (!back) {
    rect(side * 3 - 1, lift - 21, 2, 4, '#fff3d4');
    rect(side * 3 - 2, lift - 20, 4, 2, '#fff3d4');
    if (action === 'coffee') shape(2, lift - 19, 7, 7, '#fff3d4');
    else if (accessory === 'coffee-cup') {
      shape(8, lift - 19, 7, 8, accent);
      rect(9, lift - 16, 5, 2, '#6f4e37');
    }
  }

  if (accessory === 'scarf') {
    shape(-10, lift - 29, 20, 7, accent, 2);
    if (!back) shape(3, lift - 24, 5, 10, accent);
  }

  shape(-12, head, 24, 23, skin, 5);
  rect(-7, head + 20, 14, 2, '#00000019');
  if (!back) {
    const gaze = 2 * side;
    const blink = isBlinking || action === 'sleep';
    for (const sign of [-1, 1]) {
      if ((facing === 'E' || facing === 'W') && sign !== side) continue;
      eye(gaze + sign * 5 - 1, head + 12, blink);
      rect(gaze + sign * 5 - 2, head + 16, 3, 1, '#df827e');
      if (accessory === 'round-glasses') {
        const left = gaze + sign * 5 - 3;
        rect(left + 1, head + 10, 4, 1, accent);
        rect(left + 1, head + 16, 4, 1, accent);
        rect(left, head + 11, 1, 5, accent);
        rect(left + 5, head + 11, 1, 5, accent);
      }
    }
    if (accessory === 'round-glasses') rect(gaze - 2, head + 13, 4, 1, accent);
    rect(gaze - 1, head + 18, 3, 1, OUTLINE);
    rect(gaze + 2, head + 17, 1, 1, OUTLINE);
  }
  if (outfit.hair) {
    const short = outfit.hair === 'messy-crop' || outfit.hair === 'side-part';
    if (outfit.hair === 'curly-puff') shape(-16, head - 7, 32, 20, hair, 7);
    if (outfit.hair === 'high-bun') shape(-5, head - 11, 10, 10, hair, 3);
    const length = outfit.hair === 'wavy-long' ? 36 : short ? 18 : 25;
    shape(-13, head - 3, 26, back ? length : 13, hair, 5);
    rect(-7, head, 10, 2, '#ffffff35');
    if (outfit.hair === 'messy-crop') {
      for (const tuft of [-8, -1, 5]) shape(tuft, head - 6, 5, 6, hair, 2);
    }
    if (!short) for (const sign of [-1, 1]) {
      shape(sign * 11 - 2, head + 5, 5, 9, hair, 2);
    }
    if (!back) {
      rect(-6 + side, head + 7, 5, 4, hair);
      rect(-6 + side, head + 11, 5, 1, OUTLINE);
    }
  }
  if (accessory === 'headset') {
    rect(-12, head - 5, 24, 1, OUTLINE);
    rect(-12, head - 4, 24, 2, accent);
    for (const sign of [-1, 1]) shape(sign * 13 - 3, head + 6, 6, 9, accent, 2);
  }
  if (outfit.hat) {
    const hat = color('hat', '#d97556');
    shape(-11, head - 8, 22, 10, hat, 4);
    shape(-14, head - 2, 28, 6, hat, 2);
    rect(-11, head - 1, 22, 1, '#ffffff55');
    shape(-3, head - 12, 6, 6, '#ffdea4', 2);
  }
}

const furColors = { cat: '#b7a1ab', dog: '#bd805e', fox: '#df7140', bunny: '#f5e1d1', shiba: '#e5a159' };

export function drawProceduralPet(
  ctx: PixelContext, x: number, y: number, size: number, pet: PetEntity,
  anim: { walkFrameIndex: number; breathOffsetPx: number; isBlinking: boolean },
) {
  const { rect, shape, eye } = pixelBrush(ctx, x, y, size);
  const { species, facing } = pet;
  const fur = pet.palette.fur ?? furColors[species];
  const bib = pet.palette.bib ?? '#fff2d6';
  const side = facing.includes('W') ? -1 : facing.includes('E') ? 1 : 0;
  const head = side * 6;
  const top = -27 + anim.breathOffsetPx;
  const tail = side > 0 ? -16 : 10;
  const step = anim.walkFrameIndex % 2;
  if (species === 'bunny') shape(tail, -12, 7, 7, bib, 3);
  else {
    shape(tail, -18 + step, species === 'fox' ? 9 : 6, 14, fur, 3);
    shape(tail - 1, -20 + step, 8, 7, species === 'cat' ? fur : bib, 3);
  }
  shape(-12, -16, 24, 14, fur, 5);
  for (const i of [-10, -5, 1, 6]) {
    const rear = i === -10 || i === 6;
    shape(i, -6 - (rear ? 1 : 0) - (i % 2 ? step : 0), 5, 6, rear ? fur : bib, 1);
  }
  for (const sign of [-1, 1]) {
    const ear = head + sign * 7 - 3;
    const long = species === 'bunny';
    const drop = species === 'dog';
    shape(ear, top + (long ? -12 : -5), 6, long ? 18 : 10, fur, 2);
    rect(ear + 2, top + (long ? -9 : -3), 2, long ? 10 : 4, '#ec9388');
    if (drop) shape(ear + sign * 4, top, 6, 13, fur, 3);
  }
  shape(head - 11, top, 22, 18, fur, 5);
  if (facing.includes('N')) return;
  const gaze = head + side * 2;
  rect(gaze - 5, top + 11, 10, 5, bib);
  rect(gaze - 3, top + 10, 6, 1, bib);
  if (species === 'cat') {
    for (const dx of [-3, 0, 3]) rect(head + dx, top + 1, 1, 3, '#40283766');
    for (const dx of [-12, 8]) rect(head + dx, top + 12, 4, 1, OUTLINE);
  }
  for (const sign of [-1, 1]) {
    eye(gaze + sign * 5 - 1, top + 7, anim.isBlinking || pet.action === 'sleep');
    if (species === 'shiba') rect(gaze + sign * 5 - 1, top + 4, 3, 2, bib);
  }
  rect(gaze - 1, top + 11, 3, 2, OUTLINE);
  rect(gaze, top + 13, 1, 1, OUTLINE);
}
