/** Record clipped repaints without allocating a room-sized pixel buffer. */
export function createMockCanvas() {
  const clips = new Map<HTMLCanvasElement, number>();
  const noop = () => undefined;
  const gradient = () => ({ addColorStop: noop });
  function factory(width: number, height: number): HTMLCanvasElement {
    const context = {
      setTransform: noop, transform: noop, translate: noop, scale: noop, drawImage: noop, clearRect: noop,
      fillRect: noop, save: noop, restore: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
      rect: noop, ellipse: noop, arc: noop, fill: noop, stroke: noop, putImageData: noop,
      createRadialGradient: gradient, createLinearGradient: gradient,
      getImageData: () => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      clip: () => clips.set(canvas, clips.get(canvas)! + 1),
    };
    const canvas = { width, height, getContext: () => context } as unknown as HTMLCanvasElement;
    clips.set(canvas, 0);
    return canvas;
  }
  return { factory, clips };
}
