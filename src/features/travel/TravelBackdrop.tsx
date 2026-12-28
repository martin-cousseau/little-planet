'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  computeEffectiveDpr,
  createStarfield,
  renderStarfield,
  type Star,
} from '@/engine/globe';

export interface TravelBackdropProps {
  reducedMotion?: boolean;
  /** Normalized parallax shift in [-1, 1] along x and y. */
  parallaxX?: number;
  parallaxY?: number;
}

const STARFIELD_SEED = 0x54524156;
/** Low-frequency subtle twinkle interval (~6 FPS) to keep background energy minimal. */
const TWINKLE_INTERVAL_MS = 160;

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

export function TravelBackdrop({
  reducedMotion = false,
  parallaxX = 0,
  parallaxY = 0,
}: TravelBackdropProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const starsRef = useRef<readonly Star[]>([]);
  const dprRef = useRef(1);

  const [nebulaError, setNebulaError] = useState(false);
  const [spiralError, setSpiralError] = useState(false);
  const [edgeError, setEdgeError] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const context = canvas.getContext('2d');
    if (!context) return;

    let rafId: number | null = null;
    let lastDrawMs = -Infinity;
    let disposed = false;

    const rebuildAndDraw = () => {
      if (disposed) return;
      const rect = container.getBoundingClientRect();
      const width = Math.max(0, Math.round(rect.width || window.innerWidth || 0));
      const height = Math.max(0, Math.round(rect.height || window.innerHeight || 0));
      if (width <= 0 || height <= 0) return;

      const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const effectiveDpr = Math.min(2, computeEffectiveDpr(width, height, rawDpr));
      dprRef.current = effectiveDpr;

      const pixelW = Math.round(width * effectiveDpr);
      const pixelH = Math.round(height * effectiveDpr);
      if (canvas.width !== pixelW) canvas.width = pixelW;
      if (canvas.height !== pixelH) canvas.height = pixelH;

      starsRef.current = createStarfield(width, height, STARFIELD_SEED);
      renderStarfield(context, starsRef.current, effectiveDpr, 0, false);
    };

    const stopTwinkle = () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (nowMs: number) => {
      rafId = null;
      if (disposed || reducedMotion || document.visibilityState === 'hidden') {
        return;
      }
      if (nowMs - lastDrawMs >= TWINKLE_INTERVAL_MS && starsRef.current.length > 0) {
        renderStarfield(context, starsRef.current, dprRef.current, nowMs, true);
        lastDrawMs = nowMs;
      }
      rafId = requestAnimationFrame(tick);
    };

    const startTwinkleIfAllowed = () => {
      if (
        disposed ||
        reducedMotion ||
        document.visibilityState === 'hidden' ||
        rafId !== null ||
        typeof requestAnimationFrame !== 'function'
      ) {
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopTwinkle();
      } else if (!reducedMotion) {
        lastDrawMs = -Infinity;
        startTwinkleIfAllowed();
      }
    };

    rebuildAndDraw();
    startTwinkleIfAllowed();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        rebuildAndDraw();
      });
      resizeObserver.observe(container);
    }

    window.addEventListener('resize', rebuildAndDraw);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      stopTwinkle();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', rebuildAndDraw);
      document.removeEventListener('visibilitychange', handleVisibility);
      starsRef.current = [];
    };
  }, [reducedMotion]);

  const px = reducedMotion ? 0 : clampUnit(parallaxX);
  const py = reducedMotion ? 0 : clampUnit(parallaxY);
  const backdropStyle = {
    '--travel-px': String(px),
    '--travel-py': String(py),
  } as CSSProperties;

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="travel-backdrop"
      style={backdropStyle}
    >
      <div className="travel-space-base" />

      {!nebulaError && (
        <picture className="travel-nebula-layer">
          <source
            media="(max-width: 767px)"
            srcSet="/assets/travel/space/deep-nebula-compact.webp"
            type="image/webp"
          />
          <img
            src="/assets/travel/space/deep-nebula.webp"
            alt=""
            decoding="async"
            fetchPriority="low"
            onError={() => setNebulaError(true)}
            className="h-full w-full object-cover"
          />
        </picture>
      )}

      {!spiralError && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src="/assets/travel/space/spiral-galaxy.webp"
          alt=""
          decoding="async"
          fetchPriority="low"
          onError={() => setSpiralError(true)}
          className="travel-galaxy-spiral"
        />
      )}

      {!edgeError && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src="/assets/travel/space/edge-galaxy.webp"
          alt=""
          decoding="async"
          fetchPriority="low"
          onError={() => setEdgeError(true)}
          className="travel-galaxy-edge"
        />
      )}

      <canvas ref={canvasRef} className="travel-starfield-canvas" />
    </div>
  );
}
