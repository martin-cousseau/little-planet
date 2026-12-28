'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildGeography,
  GlobeRenderer,
  type GeoPoint,
  type GlobeCamera,
  type GlobeGeography,
  type GlobeScene,
} from '@/engine/globe';

export type TravelGeoStatus = 'loading' | 'ready' | 'error';

export const GEO_ASSET_URLS: Readonly<Record<'110m' | '50m', string>> = {
  '110m': '/assets/travel/geo/countries-110m.json',
  '50m': '/assets/travel/geo/countries-50m.json',
};

const DETAIL_UPGRADE_DELAY_MS = 450;

const geographyCache: Partial<Record<'110m' | '50m', GlobeGeography>> = {};

export async function loadTravelGeography(
  resolution: '110m' | '50m',
  signal?: AbortSignal,
): Promise<GlobeGeography> {
  const cached = geographyCache[resolution];
  if (cached) {
    return cached;
  }

  const response = await fetch(GEO_ASSET_URLS[resolution], {
    signal,
    cache: 'force-cache',
  });
  if (!response.ok) {
    throw new Error(`Failed to load ${resolution} world geography (${response.status}).`);
  }
  const topology: unknown = await response.json();
  const built = buildGeography(topology, resolution);
  geographyCache[resolution] = built;
  return built;
}

export function clearTravelGeographyCache(): void {
  delete geographyCache['110m'];
  delete geographyCache['50m'];
}

export interface UseTravelGlobeOptions {
  scene: GlobeScene;
  initialCamera?: Partial<GlobeCamera>;
  onCountryFocus?: (code: string | null) => void;
  onMarkerSelect?: (ids: readonly string[]) => void;
  onInteractionChange?: (active: boolean) => void;
  enableDetailUpgrade?: boolean;
}

export interface UseTravelGlobeResult {
  containerRef: React.RefObject<HTMLDivElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  geoStatus: TravelGeoStatus;
  resolution: '110m' | '50m';
  reducedMotion: boolean;
  autoRotate: boolean;
  interacting: boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  setAutoRotate: (enabled: boolean) => void;
  toggleAutoRotate: () => void;
  focusOn: (point: GeoPoint, options?: { animate?: boolean; zoom?: number }) => void;
  retryGeography: () => void;
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useTravelGlobe({
  scene,
  initialCamera,
  onCountryFocus,
  onMarkerSelect,
  onInteractionChange,
  enableDetailUpgrade = true,
}: UseTravelGlobeOptions): UseTravelGlobeResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<GlobeRenderer | null>(null);

  const callbacksRef = useRef({
    onCountryFocus,
    onMarkerSelect,
    onInteractionChange,
  });
  useEffect(() => {
    callbacksRef.current = {
      onCountryFocus,
      onMarkerSelect,
      onInteractionChange,
    };
  }, [onCountryFocus, onMarkerSelect, onInteractionChange]);

  const initialCameraRef = useRef(initialCamera);

  const [reducedMotion, setReducedMotion] = useState<boolean>(() => readReducedMotion());
  const [autoRotate, setAutoRotateState] = useState<boolean>(() => !readReducedMotion());
  const [interacting, setInteracting] = useState(false);
  const [geoStatus, setGeoStatus] = useState<TravelGeoStatus>(() =>
    geographyCache['110m'] ? 'ready' : 'loading',
  );
  const [resolution, setResolution] = useState<'110m' | '50m'>(() =>
    geographyCache['50m'] ? '50m' : '110m',
  );
  const [retryToken, setRetryToken] = useState(0);

  // Watch system prefers-reduced-motion changes.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      const next = query.matches;
      setReducedMotion(next);
      if (next) {
        setAutoRotateState(false);
      }
      rendererRef.current?.setReducedMotion(next);
    };
    query.addEventListener?.('change', sync);
    return () => {
      query.removeEventListener?.('change', sync);
    };
  }, []);

  // Mount and cleanly destroy the Canvas2D GlobeRenderer (Strict Mode safe).
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const initialReduced = readReducedMotion();
    const renderer = new GlobeRenderer(canvas, {
      camera: initialCameraRef.current,
      reducedMotion: initialReduced,
      callbacks: {
        onCountryFocus: (code) => callbacksRef.current.onCountryFocus?.(code),
        onMarkerSelect: (ids) => callbacksRef.current.onMarkerSelect?.(ids),
        onInteractionChange: (active) => {
          setInteracting(active);
          callbacksRef.current.onInteractionChange?.(active);
        },
      },
    });
    rendererRef.current = renderer;

    const syncSize = () => {
      const rect = container.getBoundingClientRect();
      const width = rect.width || window.innerWidth || 0;
      const height = rect.height || window.innerHeight || 0;
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      renderer.resize(width, height, dpr);
    };

    syncSize();
    renderer.setScene(scene);

    const cached = geographyCache['50m'] ?? geographyCache['110m'];
    if (cached) {
      renderer.setGeography(cached);
    }

    renderer.start();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        syncSize();
      });
      observer.observe(container);
    }
    window.addEventListener('resize', syncSize);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncSize);
      renderer.destroy();
      if (rendererRef.current === renderer) {
        rendererRef.current = null;
      }
    };
    // Scene is synchronized in a dedicated effect below so updates never recreate the renderer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push scene updates into the mounted renderer without remounting.
  useEffect(() => {
    rendererRef.current?.setScene(scene);
  }, [scene]);

  // Load vendored 110m geography immediately (with retry support).
  useEffect(() => {
    const existing = geographyCache['50m'] ?? geographyCache['110m'];
    if (existing) {
      rendererRef.current?.setGeography(existing);
      return;
    }

    const controller = new AbortController();
    let active = true;

    loadTravelGeography('110m', controller.signal)
      .then((geo) => {
        if (!active) return;
        rendererRef.current?.setGeography(geo);
        setGeoStatus('ready');
        setResolution('110m');
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setGeoStatus('error');
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [retryToken]);

  // Progressively upgrade to 50m detail geography once 110m is ready and user is not dragging.
  useEffect(() => {
    if (!enableDetailUpgrade || geoStatus !== 'ready' || resolution === '50m' || interacting) {
      return;
    }

    const controller = new AbortController();
    let active = true;

    const timer = window.setTimeout(() => {
      loadTravelGeography('50m', controller.signal)
        .then((geo50m) => {
          if (!active) return;
          rendererRef.current?.setGeography(geo50m);
          setResolution('50m');
        })
        .catch(() => {
          // Retain 110m geography silently if 50m fails (spec Section 6.3).
        });
    }, DETAIL_UPGRADE_DELAY_MS);

    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enableDetailUpgrade, geoStatus, resolution, interacting]);

  const zoomIn = useCallback(() => {
    rendererRef.current?.zoomBy(1.22);
  }, []);

  const zoomOut = useCallback(() => {
    rendererRef.current?.zoomBy(1 / 1.22);
  }, []);

  const resetView = useCallback(() => {
    rendererRef.current?.resetView();
  }, []);

  const setAutoRotate = useCallback(
    (enabled: boolean) => {
      if (reducedMotion && enabled) return;
      setAutoRotateState(enabled);
      rendererRef.current?.setAutoRotate(enabled);
    },
    [reducedMotion],
  );

  const toggleAutoRotate = useCallback(() => {
    setAutoRotateState((prev) => {
      if (reducedMotion) {
        rendererRef.current?.setAutoRotate(false);
        return false;
      }
      const next = !prev;
      rendererRef.current?.setAutoRotate(next);
      return next;
    });
  }, [reducedMotion]);

  const focusOn = useCallback(
    (point: GeoPoint, options?: { animate?: boolean; zoom?: number }) => {
      rendererRef.current?.focusOn(point, options);
    },
    [],
  );

  const retryGeography = useCallback(() => {
    const existing = geographyCache['50m'] ?? geographyCache['110m'];
    if (existing) {
      rendererRef.current?.setGeography(existing);
      setGeoStatus('ready');
      setResolution(existing.resolution);
      return;
    }
    setGeoStatus('loading');
    setRetryToken((token) => token + 1);
  }, []);

  return {
    containerRef,
    canvasRef,
    geoStatus,
    resolution,
    reducedMotion,
    autoRotate,
    interacting,
    zoomIn,
    zoomOut,
    resetView,
    setAutoRotate,
    toggleAutoRotate,
    focusOn,
    retryGeography,
  };
}
