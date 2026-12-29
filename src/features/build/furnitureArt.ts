import { sortRenderables } from '@/engine/depthSort';
import { TILE_HEIGHT, TILE_WIDTH, worldToScreen, type CameraState } from '@/engine/isoMath';
import type { AABB3D } from '@/engine/types';
import type { CatalogItem, Rotation, Solid, VariantPalette } from './catalog';

/** World pixels: the projection before the camera scales and moves it. */
export const WORLD_PIXELS: CameraState = { originX: 0, originY: 0, zoom: 1 };

/** Half the width on screen of a circle with a radius of one tile. Its height is half of that. */
const CIRCLE_X = (TILE_WIDTH / 2) * Math.SQRT2;

export interface Shape {
  d: string;
  fill: string;
  opacity?: number;
}

export interface FurnitureArt {
  shapes: Shape[];
  /** In world pixels around the back corner of the footprint. */
  bounds: { left: number; top: number; width: number; height: number };
}

/** Moves a color towards white (positive) or towards warm black (negative). */
export function shade(hex: string, amount: number): string {
  const target = amount > 0 ? [255, 252, 244] : [38, 24, 20];
  const mix = Math.abs(amount);
  return `#${[1, 3, 5]
    .map((at, i) => {
      const value = parseInt(hex.slice(at, at + 2), 16);
      return Math.round(value + (target[i]! - value) * mix).toString(16).padStart(2, '0');
    })
    .join('')}`;
}

const round = (value: number) => Math.round(value * 10) / 10;

function polygon(points: [number, number, number][]): string {
  return `M${points
    .map(([x, y, z]) => {
      const p = worldToScreen({ x, y, z }, WORLD_PIXELS);
      return `${round(p.x)} ${round(p.y)}`;
    })
    .join('L')}Z`;
}

/** The outline of a box as it is seen. */
export function boxPath({ xMin, xMax, yMin, yMax, zMin, zMax }: AABB3D): string {
  return polygon([
    [xMin, yMin, zMax], [xMax, yMin, zMax], [xMax, yMin, zMin],
    [xMax, yMax, zMin], [xMin, yMax, zMin], [xMin, yMax, zMax],
  ]);
}

/** Turns a solid clockwise with its footprint, a quarter at a time. */
export function rotateSolid(solid: Solid, width: number, depth: number, rotation: Rotation): Solid {
  let turned = solid;
  let [w, d] = [width, depth];
  for (let i = 0; i < rotation; i++) {
    const { x, y } = turned;
    if (turned.kind === 'box') {
      turned = { ...turned, x: d - y - turned.d, y: x, w: turned.d, d: turned.w };
    } else if (turned.kind === 'leaf') {
      turned = { ...turned, x: d - y, y: x, dx: -turned.dy, dy: turned.dx };
    } else {
      turned = { ...turned, x: d - y, y: x };
    }
    [w, d] = [d, w];
  }
  return turned;
}

function boxOf(solid: Solid): AABB3D {
  if (solid.kind === 'box') {
    const { x, y, z, w, d, h } = solid;
    return { xMin: x, xMax: x + w, yMin: y, yMax: y + d, zMin: z, zMax: z + h };
  }
  if (solid.kind === 'leaf') {
    const { x, y, z, dx, dy, dz } = solid;
    return {
      xMin: Math.min(x, x + dx), xMax: Math.max(x, x + dx),
      yMin: Math.min(y, y + dy), yMax: Math.max(y, y + dy),
      zMin: z, zMax: z + dz,
    };
  }
  const r = solid.kind === 'cylinder' ? Math.max(solid.r, solid.top ?? 0) : solid.r;
  const { x, y, z } = solid;
  return {
    xMin: x - r, xMax: x + r, yMin: y - r, yMax: y + r,
    zMin: solid.kind === 'cylinder' ? z : z - r, zMax: solid.kind === 'cylinder' ? z + solid.h : z + r,
  };
}

function shapesOf(solid: Solid): Shape[] {
  const { fill } = solid;
  if (solid.kind === 'box') {
    const { x, y, z, w, d, h } = solid;
    const [x1, y1, z1] = [x + w, y + d, z + h];
    return [
      { d: polygon([[x, y1, z], [x1, y1, z], [x1, y1, z1], [x, y1, z1]]), fill: shade(fill, -0.1) },
      { d: polygon([[x1, y, z], [x1, y1, z], [x1, y1, z1], [x1, y, z1]]), fill: shade(fill, -0.26) },
      { d: polygon([[x, y, z1], [x1, y, z1], [x1, y1, z1], [x, y1, z1]]), fill: shade(fill, 0.16) },
    ];
  }
  const p = worldToScreen(solid, WORLD_PIXELS);
  if (solid.kind === 'leaf') {
    const tip = worldToScreen(
      { x: solid.x + solid.dx, y: solid.y + solid.dy, z: solid.z + solid.dz }, WORLD_PIXELS);
    const length = Math.hypot(tip.x - p.x, tip.y - p.y) || 1;
    const nx = (-(tip.y - p.y) / length) * solid.wide * 0.5;
    const ny = ((tip.x - p.x) / length) * solid.wide * 0.5;
    // Widest past the middle, and lifted there, so that the blade arches over.
    const mx = p.x + (tip.x - p.x) * 0.58;
    const my = p.y + (tip.y - p.y) * 0.58 - length * 0.16;
    const side = (sign: number) =>
      `M${round(p.x)} ${round(p.y)}Q${round(mx + nx * sign * 2)} ${round(my + ny * sign * 2)} ` +
      `${round(tip.x)} ${round(tip.y)}Q${round(mx)} ${round(my)} ${round(p.x)} ${round(p.y)}Z`;
    return [
      { d: side(1), fill: shade(fill, nx > 0 ? -0.18 : 0.1) },
      { d: side(-1), fill: shade(fill, nx > 0 ? 0.1 : -0.18) },
    ];
  }
  if (solid.kind === 'cylinder') {
    const top = worldToScreen({ x: solid.x, y: solid.y, z: solid.z + solid.h }, WORLD_PIXELS);
    const low = solid.r * CIRCLE_X;
    const high = (solid.top ?? solid.r) * CIRCLE_X;
    const arc = (r: number, sweep: 0 | 1, x: number, y: number) =>
      `A${round(r)} ${round(r / 2)} 0 0 ${sweep} ${round(x)} ${round(y)}`;
    const wall = (from: number, to: number) =>
      `M${round(top.x + high * from)} ${round(top.y + (from === -1 ? 0 : high / 2))}` +
      `L${round(p.x + low * from)} ${round(p.y + (from === -1 ? 0 : low / 2))}` +
      arc(low, 0, p.x + low * to, p.y + (to === 1 ? 0 : low / 2)) +
      `L${round(top.x + high * to)} ${round(top.y + (to === 1 ? 0 : high / 2))}` +
      `${arc(high, 1, top.x + high * from, top.y + (from === -1 ? 0 : high / 2))}Z`;
    return [
      ...(solid.h > 0.03
        ? [{ d: wall(-1, 1), fill: shade(fill, -0.08) }, { d: wall(0, 1), fill: shade(fill, -0.22) }]
        : []),
      { d: ellipse(top.x, top.y, high, high / 2), fill: shade(fill, 0.14) },
    ];
  }
  const r = solid.r * CIRCLE_X;
  if (solid.kind === 'glow') {
    return [
      { d: ellipse(p.x, p.y, r, r), fill, opacity: 0.1 },
      { d: ellipse(p.x, p.y, r * 0.65, r * 0.65), fill, opacity: 0.14 },
    ];
  }
  return [
    { d: ellipse(p.x, p.y, r, r * 0.94), fill: shade(fill, -0.16) },
    { d: ellipse(p.x - r * 0.12, p.y - r * 0.16, r * 0.82, r * 0.74), fill },
    { d: ellipse(p.x - r * 0.26, p.y - r * 0.36, r * 0.42, r * 0.34), fill: shade(fill, 0.2) },
  ];
}

function ellipse(cx: number, cy: number, rx: number, ry: number): string {
  const a = `A${round(rx)} ${round(ry)} 0 1 0`;
  return `M${round(cx - rx)} ${round(cy)}${a} ${round(cx + rx)} ${round(cy)}${a} ${round(cx - rx)} ${round(cy)}Z`;
}

const cache = new Map<string, FurnitureArt>();

/** Flat shapes from back to front. Computed once for each item, color and rotation. */
export function furnitureArt(item: CatalogItem, palette: VariantPalette, rotation: Rotation): FurnitureArt {
  const key = `${item.id}/${palette.id}/${rotation}`;
  const known = cache.get(key);
  if (known) return known;

  const { width, depth, height } = item.footprint;
  const solids = item.solids(palette).map((solid) => rotateSolid(solid, width, depth, rotation));
  const sorted = sortRenderables(
    solids.map((solid, index) => ({
      id: String(index).padStart(3, '0'), kind: 'furniture' as const, aabb: boxOf(solid), solid,
    })),
  );
  const [w, d] = rotation % 2 ? [depth, width] : [width, depth];
  // Leaves, shades and light may reach a little past the footprint.
  const margin = 22;
  const left = (-d * TILE_WIDTH) / 2 - margin;
  const top = -height * 32 - margin;
  const art: FurnitureArt = {
    shapes: sorted.flatMap(({ solid }) => shapesOf(solid)),
    bounds: {
      left, top,
      width: ((w + d) * TILE_WIDTH) / 2 + margin * 2,
      height: ((w + d) * TILE_HEIGHT) / 2 - top + margin,
    },
  };
  cache.set(key, art);
  return art;
}

/** The outline of a footprint on the floor, around its back corner. */
export function footprintPath(w: number, d: number, inset = 0): string {
  return polygon([
    [inset, inset, 0], [w - inset, inset, 0], [w - inset, d - inset, 0], [inset, d - inset, 0],
  ]);
}
