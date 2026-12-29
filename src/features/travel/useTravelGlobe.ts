'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildGeography,
  getCountryFocusPoint,
  GlobeRenderer,
  type GeoPoint,
  type GlobeCamera,
  type GlobeFocusOptions,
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
  initialAutoRotate?: boolean;
  desktopStatsVisible?: boolean;
  interactionEnabled?: boolean;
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
  focusOn: (point: GeoPoint, options?: GlobeFocusOptions) => void;
  focusCountry: (countryCode: string, options?: { animate?: boolean; zoom?: number }) => boolean;
  getCameraCenter: () => GeoPoint | null;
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
  initialAutoRotate = true,
  desktopStatsVisible = false,
  interactionEnabled = true,
  onCountryFocus,
  onMarkerSelect,
  onInteractionChange,
  enableDetailUpgrade = true,
}: UseTravelGlobeOptions): UseTravelGlobeResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<GlobeRenderer | null>(null);
  const geographyRef = useRef<GlobeGeography | null>(
    geographyCache['50m'] ?? geographyCache['110m'] ?? null,
  );
  const desktopStatsVisibleRef = useRef(desktopStatsVisible);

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
  const [autoRotate, setAutoRotateState] = useState<boolean>(
    () => !readReducedMotion() && initialAutoRotate,
  );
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

  const syncLayoutReserves = useCallback((width: number, statsVisible: boolean) => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (statsVisible && width >= 1024) {
      renderer.setLayoutReserves({
        sideReservePx: Math.min(244, width * 0.22) + 20,
      });
    } else {
      renderer.setLayoutReserves({});
    }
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

    if (!initialReduced) {
      renderer.setAutoRotate(autoRotate);
    }
    renderer.setInteractionEnabled(interactionEnabled);

    const syncSize = () => {
      const rect = container.getBoundingClientRect();
      const width = rect.width || window.innerWidth || 0;
      const height = rect.height || window.innerHeight || 0;
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      syncLayoutReserves(width, desktopStatsVisibleRef.current);
      renderer.resize(width, height, dpr);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncSize();
      }
    };

    syncSize();
    renderer.setScene(scene);

    const cached = geographyCache['50m'] ?? geographyCache['110m'];
    if (cached) {
      geographyRef.current = cached;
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
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncSize);
      document.removeEventListener('visibilitychange', handleVisibility);
      renderer.destroy();
      if (rendererRef.current === renderer) {
        rendererRef.current = null;
      }
    };
    // Scene, reserves, and interactionEnabled synchronize in dedicated effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push scene updates into the mounted renderer without remounting.
  useEffect(() => {
    rendererRef.current?.setScene(scene);
  }, [scene]);

  // Synchronize symmetrical desktop side reserves when HUD visibility changes.
  useEffect(() => {
    desktopStatsVisibleRef.current = desktopStatsVisible;
    const container = containerRef.current;
    const width = container?.getBoundingClientRect().width || window.innerWidth || 0;
    syncLayoutReserves(width, desktopStatsVisible);
  }, [desktopStatsVisible, syncLayoutReserves]);

  // Disable globe input gestures whenever a modal management surface is open.
  useEffect(() => {
    rendererRef.current?.setInteractionEnabled(interactionEnabled);
  }, [interactionEnabled]);

  // Load vendored 110m geography immediately (with retry support).
  useEffect(() => {
    const existing = geographyCache['50m'] ?? geographyCache['110m'];
    if (existing) {
      geographyRef.current = existing;
      rendererRef.current?.setGeography(existing);
      return;
    }

    const controller = new AbortController();
    let active = true;

    loadTravelGeography('110m', controller.signal)
      .then((geo) => {
        if (!active) return;
        geographyRef.current = geo;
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
          geographyRef.current = geo50m;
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
    (point: GeoPoint, options?: GlobeFocusOptions) => {
      rendererRef.current?.focusOn(point, options);
    },
    [],
  );

  const focusCountry = useCallback(
    (countryCode: string, options?: { animate?: boolean; zoom?: number }): boolean => {
      const normalized = countryCode.trim().toUpperCase();
      const geo = geographyRef.current ?? geographyCache['50m'] ?? geographyCache['110m'];
      if (!geo) return false;
      const point = getCountryFocusPoint(normalized, geo);
      if (!point) return false;
      rendererRef.current?.focusOn(point, {
        ...options,
        countryCode: normalized,
      });
      return true;
    },
    [],
  );

  const getCameraCenter = useCallback((): GeoPoint | null => {
    const cam = rendererRef.current?.getCamera();
    if (!cam) return null;
    return { lat: cam.centerLat, lng: cam.centerLng };
  }, []);

  const retryGeography = useCallback(() => {
    const existing = geographyCache['50m'] ?? geographyCache['110m'];
    if (existing) {
      geographyRef.current = existing;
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
    focusCountry,
    getCameraCenter,
    retryGeography,
  };
}
