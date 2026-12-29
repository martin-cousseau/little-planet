import type { SpriteImage } from '../paperDoll';

/**
 * A canvas in memory, for tests that look at finished pixels. It samples every pixel at
 * its center and never smooths, so equal drawing gives equal pixels. Text and gradients
 * leave no trace.
 */

type Rgba = readonly [red: number, green: number, blue: number, alpha: number];
type Point = readonly [x: number, y: number];
/** In the order of `setTransform`. */
type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

interface PixelSource {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

function multiply([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function parseColor(style: unknown): Rgba | null {
  if (typeof style !== 'string') return null;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(style)?.[1];
  if (hex) {
    const digits = hex.length < 6 ? [...hex].map(digit => digit + digit).join('') : hex;
    const [red, green, blue, alpha = 255] = digits.match(/../g)!.map(pair => parseInt(pair, 16));
    return [red!, green!, blue!, alpha];
  }
  const parts = /^rgba?\((.+)\)$/.exec(style)?.[1]?.split(',').map(Number);
  if (!parts) throw new Error(`Cannot read the color "${style}"`);
  return [parts[0]!, parts[1]!, parts[2]!, Math.round((parts[3] ?? 1) * 255)];
}

function insidePath(paths: readonly (readonly Point[])[], x: number, y: number): boolean {
  let winding = 0;
  for (const points of paths) {
    let previous = points.at(-1);
    for (const point of points) {
      const [x0, y0] = previous!;
      const [x1, y1] = point;
      previous = point;
      if ((y0 <= y) === (y1 <= y)) continue;
      if (x0 + (y - y0) / (y1 - y0) * (x1 - x0) > x) winding += y1 > y0 ? 1 : -1;
    }
  }
  return winding !== 0;
}

function distanceToLine([x0, y0]: Point, [x1, y1]: Point, x: number, y: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const along = Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - x0 - along * dx, y - y0 - along * dy);
}

function createContext(canvas: PixelSource) {
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  let mask: Uint8Array | null = null;
  /** In device pixels. */
  let paths: Point[][] = [];
  const stack: (() => void)[] = [];

  const device = (x: number, y: number): Point => {
    const [a, b, c, d, e, f] = matrix;
    return [a * x + c * y + e, b * x + d * y + f];
  };

  /** Runs for the center of every device pixel in the bounds of some points. */
  function eachPixel(points: readonly Point[], margin: number, visit: (x: number, y: number, index: number) => void) {
    const { width, height } = canvas;
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const left = Math.max(0, Math.floor(Math.min(...xs) - margin));
    const right = Math.min(width, Math.ceil(Math.max(...xs) + margin));
    const bottom = Math.min(height, Math.ceil(Math.max(...ys) + margin));
    for (let y = Math.max(0, Math.floor(Math.min(...ys) - margin)); y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const index = y * width + x;
        if (!mask || mask[index]) visit(x + 0.5, y + 0.5, index);
      }
    }
  }

  /** Draws one pixel of a color, which starts at `from` in a list of channels. */
  function blend(index: number, color: ArrayLike<number>, from = 0) {
    const { pixels } = canvas;
    const at = index * 4;
    const source = color[from + 3]! / 255 * ctx.globalAlpha;
    const over = ctx.globalCompositeOperation === 'source-over';
    if (over && source === 0) return;
    // Opaque source-over replaces all four channels regardless of the backdrop.
    if (over && source === 1) {
      pixels[at] = color[from]!;
      pixels[at + 1] = color[from + 1]!;
      pixels[at + 2] = color[from + 2]!;
      pixels[at + 3] = 255;
      return;
    }
    const below = pixels[at + 3]! / 255;
    let keepSource = 1;
    let keepBelow = 1 - source;
    if (ctx.globalCompositeOperation === 'source-atop') keepSource = below;
    else if (ctx.globalCompositeOperation === 'destination-in') [keepSource, keepBelow] = [0, source];
    else if (!over) throw new Error(`Cannot draw with "${ctx.globalCompositeOperation}"`);
    const result = source * keepSource + below * keepBelow;
    for (let i = 0; i < 3; i++) {
      pixels[at + i] = result
        && (color[from + i]! * source * keepSource + pixels[at + i]! * below * keepBelow) / result;
    }
    pixels[at + 3] = result * 255;
  }

  /** Calls `visit` with the point of the untransformed rectangle that each pixel shows, in fractions of it. */
  function eachPixelOf(
    left: number, top: number, width: number, height: number, visit: (u: number, v: number, index: number) => void,
  ) {
    const [a, b, c, d, e, f] = matrix;
    const determinant = a * d - b * c;
    const corners = [
      device(left, top), device(left + width, top), device(left, top + height), device(left + width, top + height),
    ];
    eachPixel(corners, 0, (x, y, index) => {
      const u = ((d * (x - e) - c * (y - f)) / determinant - left) / width;
      const v = ((a * (y - f) - b * (x - e)) / determinant - top) / height;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) visit(u, v, index);
    });
  }

  function addEllipse(x: number, y: number, radiusX: number, radiusY: number) {
    paths.push(Array.from({ length: 48 }, (_, i) => {
      const angle = i / 48 * Math.PI * 2;
      return device(x + Math.cos(angle) * radiusX, y + Math.sin(angle) * radiusY);
    }));
  }

  const ctx = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000000' as unknown,
    strokeStyle: '#000000' as unknown,
    lineWidth: 1,

    save() {
      const { globalAlpha, globalCompositeOperation, fillStyle, strokeStyle, lineWidth } = ctx;
      const [savedMatrix, savedMask] = [matrix, mask];
      stack.push(() => {
        Object.assign(ctx, { globalAlpha, globalCompositeOperation, fillStyle, strokeStyle, lineWidth });
        matrix = savedMatrix;
        mask = savedMask;
      });
    },
    restore() { stack.pop()?.(); },

    setTransform(...next: [number, number, number, number, number, number]) { matrix = next; },
    transform(...next: [number, number, number, number, number, number]) { matrix = multiply(matrix, next); },
    translate(x: number, y: number) { matrix = multiply(matrix, [1, 0, 0, 1, x, y]); },
    scale(x: number, y: number) { matrix = multiply(matrix, [x, 0, 0, y, 0, 0]); },
    rotate(angle: number) {
      const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
      matrix = multiply(matrix, [cos, sin, -sin, cos, 0, 0]);
    },

    beginPath() { paths = []; },
    moveTo(x: number, y: number) { paths.push([device(x, y)]); },
    lineTo(x: number, y: number) { paths.at(-1)?.push(device(x, y)); },
    closePath() {
      const current = paths.at(-1);
      if (current?.[0]) current.push(current[0]);
    },
    rect(x: number, y: number, width: number, height: number) {
      paths.push([
        device(x, y), device(x + width, y), device(x + width, y + height), device(x, y + height), device(x, y),
      ]);
    },
    ellipse: addEllipse,
    arc: (x: number, y: number, radius: number) => addEllipse(x, y, radius, radius),
    clip() {
      const next = new Uint8Array(canvas.width * canvas.height);
      eachPixel(paths.flat(), 0, (x, y, index) => { if (insidePath(paths, x, y)) next[index] = 1; });
      mask = next;
    },
    fill() {
      const color = parseColor(ctx.fillStyle);
      if (color) eachPixel(paths.flat(), 0, (x, y, index) => { if (insidePath(paths, x, y)) blend(index, color); });
    },
    stroke() {
      const color = parseColor(ctx.strokeStyle);
      const reach = ctx.lineWidth * Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])) / 2;
      if (!color) return;
      eachPixel(paths.flat(), reach, (x, y, index) => {
        if (paths.some(points => points.some((point, i) => i > 0 && distanceToLine(points[i - 1]!, point, x, y) < reach))) {
          blend(index, color);
        }
      });
    },

    fillRect(x: number, y: number, width: number, height: number) {
      const color = parseColor(ctx.fillStyle);
      if (color) eachPixelOf(x, y, width, height, (_u, _v, index) => blend(index, color));
    },
    clearRect(x: number, y: number, width: number, height: number) {
      eachPixelOf(x, y, width, height, (_u, _v, index) => canvas.pixels.fill(0, index * 4, index * 4 + 4));
    },
    drawImage(image: PixelSource, ...box: number[]) {
      const whole = [0, 0, image.width, image.height];
      const [sx, sy, sw, sh, x, y, width = image.width, height = image.height] =
        box.length === 8 ? box : [...whole, ...box];
      const { pixels } = image;
      eachPixelOf(x!, y!, width, height, (u, v, index) => {
        const column = Math.floor(sx! + u * sw!);
        const row = Math.floor(sy! + v * sh!);
        if (column < 0 || row < 0 || column >= image.width || row >= image.height) return;
        blend(index, pixels, (row * image.width + column) * 4);
      });
    },

    getImageData(left: number, top: number, width: number, height: number) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        const from = ((top + y) * canvas.width + left) * 4;
        data.set(canvas.pixels.subarray(from, from + width * 4), y * width * 4);
      }
      return { width, height, data };
    },
    createImageData: (width: number, height: number) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    putImageData({ data, width, height }: { data: Uint8ClampedArray; width: number; height: number }) {
      for (let y = 0; y < height; y++) canvas.pixels.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * canvas.width * 4);
    },

    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 0 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  return ctx;
}

export class PixelCanvas implements PixelSource {
  pixels: Uint8ClampedArray;
  private readonly context: ReturnType<typeof createContext>;

  constructor(private columns: number, private rows: number) {
    this.pixels = new Uint8ClampedArray(columns * rows * 4);
    this.context = createContext(this);
  }

  get width() { return this.columns; }
  set width(value) { this.columns = value; this.pixels = new Uint8ClampedArray(this.columns * this.rows * 4); }
  get height() { return this.rows; }
  set height(value) { this.rows = value; this.pixels = new Uint8ClampedArray(this.columns * this.rows * 4); }
  get clientWidth() { return this.columns; }
  get clientHeight() { return this.rows; }

  getContext() { return this.context; }
  getBoundingClientRect() { return { left: 0, top: 0 }; }
  addEventListener() {}
  removeEventListener() {}

  /** The color of one pixel, transparent black outside of the canvas. */
  at(x: number, y: number): number[] {
    const { data } = this.context.getImageData(Math.floor(x), Math.floor(y), 1, 1);
    return [...data];
  }

  /** For the parts of the engine that expect the real thing. */
  asCanvas(): HTMLCanvasElement {
    return this as unknown as HTMLCanvasElement;
  }
}

export const createPixelCanvas = (width: number, height: number) => new PixelCanvas(width, height).asCanvas();

/** A loaded image. `colorAt` gets a pixel and returns its color, or null where the image is transparent. */
export function pixelImage(
  src: string, width: number, height: number, colorAt: (x: number, y: number) => Rgba | null,
): SpriteImage {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = colorAt(x, y);
      if (color) pixels.set(color, (y * width + x) * 4);
    }
  }
  return { src, width, height, pixels } as unknown as SpriteImage;
}
