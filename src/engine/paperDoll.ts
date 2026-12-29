import { PET_DEFAULT_PALETTES } from './petSprites';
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

export type Sheet = HTMLCanvasElement | OffscreenCanvas;
export type PixelContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type SpriteImage = HTMLImageElement | ImageBitmap | Sheet;
export interface ImageLoadInit {
  fetchPriority?: 'high' | 'low' | 'auto';
}
export type ImageLoader = (url: string, init?: ImageLoadInit) => Promise<SpriteImage>;

/**
 * Resolves once the image is decoded, not merely loaded: sprites are copied to a canvas
 * once and cached, so a copy taken before the pixels are ready would stay empty.
 */
export const loadImage: ImageLoader = (url, init) => new Promise((resolve, reject) => {
  if (typeof Image === 'undefined') return reject(new Error('No image decoder'));
  const image = new Image();
  if (init?.fetchPriority) {
    image.fetchPriority = init.fetchPriority;
  }
  const settle = () => resolve(image);
  // The bytes did arrive, so a failed decode is left to whoever reads the pixels.
  image.onload = () => { image.decode().then(settle, settle); };
  image.onerror = () => reject(new Error('Image unavailable'));
  image.src = url;
});

/**
 * Returns the 2D pixel context of a canvas, narrowed to `PixelContext`.
 *
 * `getContext('2d')` on the `HTMLCanvasElement | OffscreenCanvas` union can be typed as
 * `OffscreenCanvasRenderingContext2D | RenderingContext` by some TypeScript program
 * configurations (the production build on Vercel), which includes `ImageBitmapRenderingContext`.
 * Narrowing on the presence of `drawImage` keeps the 2D-only API available without casts to `any`.
 */
export function getPixelContext(canvas: Sheet | null | undefined): PixelContext | null {
  if (!canvas) return null;
  const ctx: PixelContext | RenderingContext | null = canvas.getContext('2d');
  if (!ctx || !('drawImage' in ctx)) return null;
  return ctx;
}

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
  outfit: Pick<Partial<OutfitConfig>, 'presentation' | 'pants' | 'hair'> & {
    bottom?: string;
    hairStyle?: string;
  },
): 'female' | 'male' {
  if (outfit.presentation === 'female') return 'female';
  if (outfit.presentation === 'male') return 'male';
  const lower = outfit.pants ?? outfit.bottom;
  if (lower === 'pleated-skirt') return 'female';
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
    const ctx = getPixelContext(sheet);
    if (!sheet || !ctx) return null;
    const urls = [base, ...layers.slice(1).map(k => outfit[k]).filter(isImage)];
    const loader = this.options.imageLoader ?? loadImage;
    const images = await Promise.all(urls.map((url) => loader(url)));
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
    if (outfit.hair === 'short-curly') {
      for (const sign of [-1, 1]) shape(sign * 12 - 3, head + 2, 7, 13, hair, 3);
    }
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

function resolvePetColors(pet: PetEntity) {
  const defaults = PET_DEFAULT_PALETTES[pet.species];
  return {
    fur: pet.palette?.fur || defaults.fur,
    shade: pet.palette?.shade || defaults.shade,
    bib: pet.palette?.bib || defaults.bib,
    accent: pet.palette?.accent || defaults.accent,
  };
}

/**
 * Draws crisp, integer-snapped Canvas2D procedural pixel art for all 6 pet species
 * aligned to the `quad_pet_64` 64x64 cell grid with foot baseline at `(x, y)` (default `(32, 58)`).
 * Supports 4-direction silhouettes (including clean back views), coat palettes, and
 * species-specific routine micro-animations (nap, groom, greet/loved, twitch, dart, flutter).
 */
export function drawProceduralPet(
  ctx: PixelContext, x: number, y: number, size: number, pet: PetEntity,
  anim: { walkFrameIndex: number; breathOffsetPx: number; isBlinking: boolean },
) {
  const { rect, shape, eye } = pixelBrush(ctx, x, y, size);
  const { species, facing } = pet;
  const { fur, shade, bib, accent } = resolvePetColors(pet);
  const routine = pet.routineState ?? (pet.action === 'sleep' ? 'nap' : pet.action === 'walk' ? 'walk' : 'idle');
  const subPhase = ((pet.subAnimPhase ?? 0) % 1 + 1) % 1;
  const back = facing.includes('N');
  const side = facing.includes('W') ? -1 : facing.includes('E') ? 1 : 0;
  const isNap = routine === 'nap' || pet.action === 'sleep' || routine === 'dying';
  const isGreet = routine === 'greet' || routine === 'loved';
  const breath = Math.round(anim.breathOffsetPx);

  const drawHappyOrNormalEye = (ex: number, ey: number) => {
    if (anim.isBlinking || isNap) {
      eye(ex, ey, true);
      return;
    }
    if (isGreet) {
      // Cheerful curved squint (^ ^)
      rect(ex, ey + 1, 2, 1, OUTLINE);
      rect(ex - 1, ey + 2, 1, 1, OUTLINE);
      rect(ex + 2, ey + 2, 1, 1, OUTLINE);
      return;
    }
    eye(ex, ey, false);
  };

  if (species === 'owl') {
    const isFlutter = routine === 'flutter';
    const isHop = routine === 'hop' || routine === 'walk';
    const wingUp = isFlutter && subPhase < 0.5;
    const drop = isNap ? 4 : 0;
    const bodyTop = -25 + drop + breath;
    const headX = side * 2;
    const headTop = -42 + drop + breath;
    const step = isHop ? (anim.walkFrameIndex % 2) : 0;

    // Spread flapping wings while fluttering between perches
    if (isFlutter) {
      const wingY = wingUp ? -35 + breath : -22 + breath;
      const wingH = wingUp ? 14 : 13;
      for (const dir of [-1, 1]) {
        const wx = dir < 0 ? -29 : 11;
        shape(wx, wingY, 18, wingH, shade, 3);
        rect(wx + (dir < 0 ? 2 : 3), wingY + 2, 13, 4, fur);
        rect(wx + (dir < 0 ? 3 : 4), wingY + 7, 11, 2, accent);
      }
    }

    // Talons gripping perch or hopping on ground
    if (!isNap) {
      const talonY = isFlutter ? -6 : -5;
      for (const dir of [-1, 1]) {
        const lift = dir < 0 ? step : (isHop ? 1 - step : 0);
        const tx = dir * 5 - 3;
        shape(tx, talonY - lift, 6, 5, '#e2a24a', 1);
      }
    }

    // Tail feathers peek behind when facing front; drawn over back when facing away
    const drawOwlTail = () => {
      shape(-6 - side * 2, -10 + drop + breath, 12, 7, shade, 2);
      rect(-4 - side * 2, -8 + drop + breath, 8, 2, accent);
    };
    if (!back) drawOwlTail();

    // Plump feathered torso
    shape(-12, bodyTop, 24, isNap ? 18 : 21, fur, 5);
    if (!isFlutter) {
      // Neatly folded side wings
      shape(-15, bodyTop + 3, 6, isNap ? 12 : 14, shade, 2);
      shape(9, bodyTop + 3, 6, isNap ? 12 : 14, shade, 2);
      rect(-13, bodyTop + 6, 2, 7, accent);
      rect(11, bodyTop + 6, 2, 7, accent);
    }

    if (!back) {
      // Speckled cream belly chest
      rect(-7 + side, bodyTop + 4, 14, isNap ? 11 : 13, bib);
      rect(-5 + side, bodyTop + 6, 3, 2, accent);
      rect(2 + side, bodyTop + 6, 3, 2, accent);
      rect(-2 + side, bodyTop + 10, 4, 2, accent);
      if (!isNap) {
        rect(-5 + side, bodyTop + 13, 3, 2, accent);
        rect(2 + side, bodyTop + 13, 3, 2, accent);
      }
    } else {
      // Back plumage chevrons + foreground tail
      rect(-7, bodyTop + 5, 14, 3, shade);
      rect(-6, bodyTop + 10, 12, 3, accent);
      drawOwlTail();
    }

    // Ear tufts
    for (const dir of [-1, 1]) {
      shape(headX + dir * 9 - 3, headTop - 5, 6, 8, accent, 2);
      rect(headX + dir * 9 - 1, headTop - 3, 2, 4, fur);
    }

    // Round owl head
    shape(headX - 12, headTop, 24, 19, fur, 5);
    if (back) {
      rect(headX - 8, headTop + 4, 16, 4, shade);
      rect(headX - 6, headTop + 10, 12, 3, accent);
      return;
    }

    // Facial disc rings
    const gaze = headX + side * 2;
    rect(gaze - 9, headTop + 4, 7, 9, bib);
    rect(gaze + 2, headTop + 4, 7, 9, bib);
    drawHappyOrNormalEye(gaze - 6, headTop + 6);
    drawHappyOrNormalEye(gaze + 4, headTop + 6);
    // Amber beak
    shape(gaze - 2, headTop + 10, 5, 6, '#e2a24a', 1);
    rect(gaze - 1, headTop + 11, 3, 2, '#f8d27d');
    return;
  }

  // Quadruped species: cat, dog, shiba, fox, bunny
  const isMoving =
    routine === 'walk' ||
    routine === 'prowl' ||
    routine === 'trot' ||
    routine === 'hop' ||
    routine === 'dart' ||
    pet.action === 'walk';
  const isDart = routine === 'dart';
  const isGroom = routine === 'groom';
  const isTwitch = routine === 'twitch';

  const phase = ((Math.floor(anim.walkFrameIndex) % 4) + 4) % 4;
  const stride = isMoving ? ([0, 1, 0, -1][phase] ?? 0) : 0;
  const wagFreq = isGreet ? 3 : 1;
  const wag = Math.round(Math.sin(subPhase * Math.PI * 2 * wagFreq) * (isGreet ? 3 : 1.3));
  const drop = isNap ? 6 : isDart ? 2 : 0;
  const bodyW = isDart ? 30 : isNap ? 28 : species === 'bunny' ? 24 : 26;
  const bodyH = isNap ? 14 : isDart ? 13 : 16;
  const bodyLeft = -Math.round(bodyW / 2);
  const bodyTop = -21 + drop + breath;
  const headX = side * (isDart ? 9 : isNap ? 6 : 7);
  const headTop = -36 + drop + (isDart ? 4 : 0) + breath;
  const tailDir = side !== 0 ? -side : 1;

  const drawTail = () => {
    if (species === 'bunny') {
      const tx = tailDir > 0 ? bodyLeft + bodyW - 4 : bodyLeft - 4;
      shape(tx, bodyTop + 4, 8, 8, bib, 3);
      return;
    }
    if (species === 'shiba') {
      // Iconic curled cinnamon-roll tail perched high on rump
      const tx = tailDir > 0 ? bodyLeft + bodyW - 7 : bodyLeft - 4;
      const ty = bodyTop - 7 + (isGreet ? Math.min(0, wag) : 0);
      shape(tx, ty, 11, 11, fur, 4);
      rect(tx + 3, ty + 3, 5, 5, bib);
      rect(tx + 5, ty + 5, 2, 2, fur);
      return;
    }
    if (species === 'fox') {
      // Lush brush tail with bright white tip; trails sleekly horizontally during dart
      if (isDart) {
        const tx = tailDir > 0 ? bodyLeft + bodyW - 3 : bodyLeft - 14;
        shape(tx, bodyTop + 2, 17, 9, fur, 3);
        rect(tailDir > 0 ? tx + 10 : tx + 2, bodyTop + 4, 5, 5, bib);
      } else {
        const tx = tailDir > 0 ? bodyLeft + bodyW - 6 : bodyLeft - 7;
        const ty = bodyTop - 10 + Math.round(wag * 0.5);
        shape(tx, ty, 13, 18, fur, 4);
        rect(tx + 2, ty + 2, 9, 6, bib);
      }
      return;
    }
    if (species === 'dog') {
      const tx = tailDir > 0 ? bodyLeft + bodyW - 5 : bodyLeft - 4;
      const ty = bodyTop - 7 + wag;
      shape(tx, ty, 9, 13, fur, 3);
      rect(tx + 2, ty + 2, 5, 4, bib);
      return;
    }
    // Cat: slender upright S-curve tail with gentle sway
    const sway = Math.round(Math.sin(subPhase * Math.PI * 2) * 2);
    const tx = tailDir > 0 ? bodyLeft + bodyW - 4 : bodyLeft - 3;
    const ty = bodyTop - 12;
    shape(tx, ty + 3, 7, 13, fur, 3);
    shape(tx + sway, ty - 2, 7, 8, accent, 3);
  };

  const drawLegs = () => {
    if (isNap) {
      // Tucked paws visible slightly under curled loaf
      shape(bodyLeft + 3, -5, 7, 5, bib, 2);
      shape(bodyLeft + bodyW - 10, -5, 7, 5, bib, 2);
      return;
    }
    const pawColor = species === 'fox' ? accent : bib;
    const legSpecs = [
      { lx: bodyLeft + 3, near: false, s: -stride },
      { lx: bodyLeft + bodyW - 9, near: false, s: stride },
      { lx: bodyLeft + 6, near: true, s: stride },
      { lx: bodyLeft + bodyW - 12, near: true, s: -stride },
    ];
    for (const leg of legSpecs) {
      const lift = leg.s > 0 ? 3 : 0;
      const shiftX = side !== 0 ? leg.s * 2 : 0;
      shape(leg.lx + shiftX, -8 - lift, 6, 8, leg.near ? fur : shade, 1);
      rect(leg.lx + shiftX + 1, -3 - lift, 4, 2, leg.near ? pawColor : shade);
    }
  };

  const drawEars = () => {
    const isBunny = species === 'bunny';
    const isDog = species === 'dog';
    const isFox = species === 'fox';
    const twitchOffset = isBunny && isTwitch && subPhase < 0.35 ? -2 : 0;

    for (const dir of [-1, 1]) {
      const ex = headX + dir * 8 - 3;
      if (isBunny) {
        const earLift = dir > 0 ? twitchOffset : 0;
        shape(ex, headTop - 14 + earLift, 6, 17, fur, 2);
        rect(ex + 2, headTop - 11 + earLift, 2, 10, '#ec9388');
      } else if (isDog) {
        // Floppy drop ears flanking cheeks
        shape(ex + dir * 2, headTop + 1, 7, 14, accent, 3);
        rect(ex + dir * 2 + 2, headTop + 4, 3, 8, shade);
      } else {
        const earH = isFox ? 12 : 10;
        shape(ex, headTop - (earH - 4), 7, earH, fur, 2);
        if (isFox) {
          rect(ex + 1, headTop - (earH - 5), 5, 3, accent);
        }
        if (!back) {
          rect(ex + 2, headTop - (earH - 7), 3, 4, species === 'shiba' ? bib : '#ec9388');
        }
      }
    }
  };

  const drawBody = () => {
    shape(bodyLeft, bodyTop, bodyW, bodyH, fur, 5);
    // Subtle belly highlight / chest bib
    if (!back) {
      const bibW = Math.max(8, Math.round(bodyW * 0.42));
      rect(headX - Math.round(bibW / 2), bodyTop + bodyH - 7, bibW, 5, bib);
    }
    if (species === 'cat') {
      // Tabby saddle stripes
      for (const dx of [-6, -1, 4]) {
        rect(dx, bodyTop + 2, 2, 5, accent);
      }
    }
    if (species === 'shiba' || species === 'fox') {
      rect(bodyLeft + 3, bodyTop + bodyH - 4, bodyW - 6, 2, bib);
    }
  };

  if (back) {
    // Back view: legs -> back of head + ears -> torso -> foreground tail (no face!)
    drawLegs();
    drawEars();
    shape(headX - 11, headTop, 22, 18, fur, 5);
    if (species === 'cat') {
      for (const dx of [-4, 0, 4]) rect(headX + dx, headTop + 3, 2, 4, accent);
    }
    drawBody();
    drawTail();
    return;
  }

  // Front / diagonal view: tail -> legs -> body -> ears -> head -> face -> groom paw
  drawTail();
  drawLegs();
  drawBody();
  drawEars();

  shape(headX - 11, headTop, 22, 18, fur, 5);
  const gaze = headX + side * 2;

  // Muzzle & cheek markings
  if (species === 'shiba' || species === 'fox') {
    rect(gaze - 8, headTop + 10, 16, 6, bib);
    rect(gaze - 5, headTop + 9, 10, 2, bib);
  } else {
    rect(gaze - 5, headTop + 11, 10, 5, bib);
    rect(gaze - 3, headTop + 10, 6, 1, bib);
  }

  if (species === 'cat') {
    for (const dx of [-3, 0, 3]) rect(headX + dx, headTop + 2, 1, 3, accent);
    for (const dx of [-12, 8]) {
      rect(headX + dx, headTop + 11, 4, 1, OUTLINE);
      rect(headX + dx, headTop + 13, 4, 1, OUTLINE);
    }
  }

  for (const dir of [-1, 1]) {
    drawHappyOrNormalEye(gaze + dir * 5 - 1, headTop + 7);
    if (species === 'shiba') {
      rect(gaze + dir * 5 - 1, headTop + 4, 3, 2, bib);
    }
  }

  // Nose & mouth
  rect(gaze - 1, headTop + 11, 3, 2, species === 'bunny' ? '#ec9388' : OUTLINE);
  rect(gaze, headTop + 13, 1, 1, OUTLINE);
  if (species === 'dog' && isGreet && !isNap) {
    rect(gaze - 1, headTop + 14, 3, 2, '#ec9388');
  }

  // Cat grooming micro-animation: raised paw bobbing toward cheek
  if (isGroom && !isNap) {
    const pawBob = Math.round(Math.sin(subPhase * Math.PI * 2) * 2);
    shape(gaze + (side < 0 ? -7 : 2), headTop + 12 + pawBob, 6, 6, bib, 2);
  }
}

export const drawProceduralPet64 = drawProceduralPet;
