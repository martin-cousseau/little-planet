import { geoGraticule, geoPath, type GeoPath, type GeoProjection } from 'd3-geo';
import { GlobeCameraController } from './camera';
import { countryAtPoint } from './geography';
import { buildGreatCircle, projectVisibleArc } from './greatCircle';
import { clusterMarkers, hitTestMarkers, type MarkerCluster } from './markers';
import {
  computeGlobeViewport,
  createOrthographicProjection,
  invertPoint,
  syncOrthographicProjection,
  type ViewportLayoutOptions,
} from './projection';
import {
  GLOBE_PALETTE,
  type GeoPoint,
  type GlobeArc,
  type GlobeCallbacks,
  type GlobeCamera,
  type GlobeFocusOptions,
  type GlobeGeography,
  type GlobeRendererOptions,
  type GlobeScene,
  type GlobeViewport,
  type ScreenPoint,
} from './types';

const EMPTY_SCENE: GlobeScene = {
  visitedCountries: new Set<string>(),
  plannedCountries: new Set<string>(),
  markers: [],
  arcs: [],
  focusedCountryCode: null,
  selectedTripId: null,
};

const COMPACT_IDLE_FRAME_MS = 33;
const DOUBLE_TAP_WINDOW_MS = 300;
const DOUBLE_TAP_MAX_DIST_PX = 24;
const KEYBOARD_ROTATE_DEG = 10;
const KEYBOARD_ZOOM_FACTOR = 1.18;

interface CachedArc {
  arc: GlobeArc;
  samples: readonly GeoPoint[];
}

function nowTimestamp(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * Dedicated Canvas2D orthographic globe renderer.
 * Pure TypeScript with zero React, Zustand, Supabase, or app HTTP dependencies.
 * Safe under React Strict Mode remounts with idempotent `destroy()`.
 */
export class GlobeRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D | null;
  private readonly callbacks: GlobeCallbacks;
  private readonly cameraController: GlobeCameraController;
  private readonly projection: GeoProjection;
  private readonly pathGenerator: GeoPath | null;
  private readonly graticuleGeometry = geoGraticule().step([30, 30])();

  private geography: GlobeGeography | null = null;
  private scene: GlobeScene = EMPTY_SCENE;
  private cachedArcs: CachedArc[] = [];
  private lastClusters: MarkerCluster[] = [];
  private selectedCountryCode: string | null = null;
  private hoveredCountryCode: string | null = null;
  private lastExternalFocusedCode: string | null = null;
  private lastNotifiedFocusCode: string | null = null;

  private cssWidth = 0;
  private cssHeight = 0;
  private rawDpr = 1;
  private layoutReserves: ViewportLayoutOptions;
  private viewport: GlobeViewport;

  private rafId: number | null = null;
  private hoverRafId: number | null = null;
  private hasPendingHover = false;
  private readonly pendingHoverPoint: ScreenPoint = { x: 0, y: 0 };
  private running = false;
  private destroyed = false;
  private interactionActive = false;
  private lastRenderMs = -Infinity;
  private lastTap: { x: number; y: number; timeMs: number } | null = null;

  constructor(canvas: HTMLCanvasElement, options: GlobeRendererOptions) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.callbacks = options.callbacks;
    this.layoutReserves = {
      sideReservePx: options.sideReservePx,
      verticalReservePx: options.verticalReservePx,
    };

    const reducedMotion = options.reducedMotion ?? false;
    this.cameraController = new GlobeCameraController(options.camera, {
      reducedMotion,
      autoRotate: !reducedMotion,
    });

    const initialW = canvas.clientWidth || canvas.width || 0;
    const initialH = canvas.clientHeight || canvas.height || 0;
    const initialDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

    this.cssWidth = initialW;
    this.cssHeight = initialH;
    this.rawDpr = initialDpr;
    this.viewport = computeGlobeViewport(
      initialW,
      initialH,
      initialDpr,
      this.cameraController.getCamera().zoom,
      this.layoutReserves,
    );

    this.projection = createOrthographicProjection(
      this.cameraController.getCamera(),
      this.viewport,
    );
    this.pathGenerator = this.context ? geoPath(this.projection, this.context) : null;

    if (initialW > 0 && initialH > 0) {
      this.syncCanvasBackingStore();
    }

    if (isDocumentHidden()) {
      this.cameraController.setSuspended(true, nowTimestamp());
    }

    this.bindEvents();
  }

  resize(width: number, height: number, dpr?: number): void {
    if (this.destroyed) return;
    this.cssWidth = Math.max(0, Number.isFinite(width) ? width : 0);
    this.cssHeight = Math.max(0, Number.isFinite(height) ? height : 0);
    if (dpr !== undefined && Number.isFinite(dpr) && dpr > 0) {
      this.rawDpr = dpr;
    } else if (typeof window !== 'undefined' && window.devicePixelRatio > 0) {
      this.rawDpr = window.devicePixelRatio;
    }

    this.updateViewport();
    this.syncCanvasBackingStore();
    this.requestImmediatePaint();
  }

  setLayoutReserves(options: ViewportLayoutOptions): void {
    if (this.destroyed) return;
    this.layoutReserves = { ...options };
    this.updateViewport();
    this.requestImmediatePaint();
  }

  setGeography(geography: GlobeGeography): void {
    if (this.destroyed) return;
    this.geography = geography;
    this.requestImmediatePaint();
  }

  setScene(scene: GlobeScene): void {
    if (this.destroyed) return;
    const arcsChanged = scene.arcs !== this.scene.arcs;
    this.scene = scene;

    if (arcsChanged) {
      this.cachedArcs = scene.arcs
        .map((arc) => ({
          arc,
          samples: buildGreatCircle(arc.from, arc.to, 2),
        }))
        .filter((entry) => entry.samples.length >= 2);
    }

    // Pause automatic rotation while a specific trip marker is actively selected.
    this.cameraController.setPausedByOverlay(scene.selectedTripId !== null, nowTimestamp());

    // Synchronize external country selections (e.g. from stats breakdown, trip focus,
    // or auth reset) without promoting the renderer's own hover echoes into locked
    // selections, and keep renderer + HUD consistent during spin/animation.
    const nextExternal = scene.focusedCountryCode;
    if (nextExternal !== this.lastExternalFocusedCode) {
      this.lastExternalFocusedCode = nextExternal;
      if (nextExternal !== this.lastNotifiedFocusCode) {
        this.cancelPendingHover();
        this.hoveredCountryCode = null;
        this.selectedCountryCode = nextExternal;
        this.lastNotifiedFocusCode = nextExternal;
      }
    }

    this.reconcileCountryHighlight();
    this.requestImmediatePaint();
  }

  getCamera(): Readonly<GlobeCamera> {
    return this.cameraController.getCamera();
  }

  getViewport(): Readonly<GlobeViewport> {
    return this.viewport;
  }

  isAutoRotating(): boolean {
    return this.cameraController.isAutoRotateEnabled();
  }

  getHighlightedCountryCode(): string | null {
    if (this.cameraController.isSpinning() || this.cameraController.isAnimating()) {
      return null;
    }
    return this.selectedCountryCode ?? this.hoveredCountryCode;
  }

  focusOn(point: GeoPoint, options?: GlobeFocusOptions): void {
    if (this.destroyed) return;
    const now = nowTimestamp();
    this.cancelPendingHover();
    this.hoveredCountryCode = null;
    if (options?.countryCode !== undefined) {
      this.selectedCountryCode = options.countryCode;
    }
    this.cameraController.focusOn(point, options, now);
    this.reconcileCountryHighlight();
    this.updateViewport();
    this.requestImmediatePaint();
    this.ensureLoopRunning();
  }

  setAutoRotate(enabled: boolean): void {
    if (this.destroyed) return;
    this.cameraController.setAutoRotate(enabled);
    if (this.reconcileCountryHighlight()) {
      this.requestImmediatePaint();
    }
    if (enabled) {
      this.ensureLoopRunning();
    } else if (!this.needsContinuousLoop()) {
      this.cancelScheduledFrame();
    }
  }

  setReducedMotion(enabled: boolean): void {
    if (this.destroyed) return;
    this.cameraController.setReducedMotion(enabled);
    const focusChanged = this.reconcileCountryHighlight();
    if (enabled) {
      this.updateViewport();
      this.drawFrame();
      if (!this.needsContinuousLoop()) {
        this.cancelScheduledFrame();
      }
    } else {
      if (focusChanged) {
        this.requestImmediatePaint();
      }
      this.ensureLoopRunning();
    }
  }

  setInteractionEnabled(enabled: boolean): void {
    if (this.destroyed) return;
    this.cameraController.setInteractionEnabled(enabled, nowTimestamp());
    if (!enabled) {
      this.setInteractionActive(false);
      this.cancelPendingHover();
      if (this.clearHoverHighlight()) {
        this.requestImmediatePaint();
      }
    }
  }

  zoomBy(factor: number): void {
    if (this.destroyed) return;
    this.cancelPendingHover();
    this.clearHoverHighlight();
    this.cameraController.zoomBy(factor, nowTimestamp());
    this.updateViewport();
    this.requestImmediatePaint();
    this.ensureLoopRunning();
  }

  resetView(): void {
    if (this.destroyed) return;
    const now = nowTimestamp();
    this.cancelPendingHover();
    this.selectedCountryCode = null;
    this.hoveredCountryCode = null;
    this.cameraController.resetView({ animate: true }, now);
    this.reconcileCountryHighlight();
    this.updateViewport();
    this.requestImmediatePaint();
    this.ensureLoopRunning();
  }

  renderFrame(nowMs: number): void {
    if (this.destroyed) return;

    const stepResult = this.cameraController.step(nowMs);
    if (stepResult.changed) {
      this.updateViewport();
    }

    this.reconcileCountryHighlight();
    this.drawFrame();
    this.lastRenderMs = nowMs;
  }

  start(): void {
    if (this.destroyed || this.running) return;
    this.running = true;

    if (isDocumentHidden()) {
      this.cameraController.setSuspended(true, nowTimestamp());
      return;
    }

    this.renderFrame(nowTimestamp());
    this.ensureLoopRunning();
  }

  stop(): void {
    this.running = false;
    this.cancelScheduledFrame();
    this.cancelPendingHover();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.running = false;
    this.cancelScheduledFrame();
    this.cancelPendingHover();
    this.unbindEvents();
    this.cameraController.cancelAllPointers(nowTimestamp());
    this.setInteractionActive(false);
    this.geography = null;
    this.scene = EMPTY_SCENE;
    this.cachedArcs = [];
    this.lastClusters = [];
    this.selectedCountryCode = null;
    this.hoveredCountryCode = null;
    this.lastExternalFocusedCode = null;
    this.lastNotifiedFocusCode = null;
  }

  /**
   * Keeps internal highlight state and HUD notifications consistent with camera motion:
   * - Spinning (`auto-rotate`, `dragging`, `inertia`) permanently clears any active highlight.
   * - Programmatic animations (`animating`) hide both canvas and HUD highlight in flight
   *   while retaining `selectedCountryCode` to reveal once the animation lands.
   * - At rest (`idle`, `settled-pause`), notifies the active selected or hovered country.
   */
  private reconcileCountryHighlight(): boolean {
    if (this.cameraController.isSpinning()) {
      this.cancelPendingHover();
      this.selectedCountryCode = null;
      this.hoveredCountryCode = null;
    } else if (this.cameraController.isAnimating()) {
      this.cancelPendingHover();
      this.hoveredCountryCode = null;
    }

    const nextVisible = this.getHighlightedCountryCode();
    const changed = nextVisible !== this.lastNotifiedFocusCode;
    if (changed) {
      this.lastNotifiedFocusCode = nextVisible;
      this.callbacks.onCountryFocus(nextVisible);
    }
    return changed;
  }

  private clearCountryHighlight(): void {
    this.cancelPendingHover();
    this.selectedCountryCode = null;
    this.hoveredCountryCode = null;
    this.reconcileCountryHighlight();
  }

  private clearHoverHighlight(): boolean {
    if (this.hoveredCountryCode === null) {
      return false;
    }
    this.hoveredCountryCode = null;
    return this.reconcileCountryHighlight();
  }

  private updateViewport(): void {
    this.viewport = computeGlobeViewport(
      this.cssWidth,
      this.cssHeight,
      this.rawDpr,
      this.cameraController.getCamera().zoom,
      this.layoutReserves,
    );
  }

  private syncCanvasBackingStore(): void {
    const pixelWidth = Math.round(this.viewport.width * this.viewport.dpr);
    const pixelHeight = Math.round(this.viewport.height * this.viewport.dpr);

    if (this.canvas.width !== pixelWidth) {
      this.canvas.width = pixelWidth;
    }
    if (this.canvas.height !== pixelHeight) {
      this.canvas.height = pixelHeight;
    }

    if (this.context) {
      this.context.setTransform(this.viewport.dpr, 0, 0, this.viewport.dpr, 0, 0);
      this.context.imageSmoothingEnabled = true;
    }
  }

  private needsContinuousLoop(): boolean {
    if (this.destroyed || !this.running || isDocumentHidden()) {
      return false;
    }
    return this.cameraController.isActiveAnimation();
  }

  private ensureLoopRunning(): void {
    if (this.rafId !== null || !this.needsContinuousLoop()) {
      return;
    }
    if (typeof requestAnimationFrame !== 'function') {
      return;
    }
    this.rafId = requestAnimationFrame(this.onAnimationFrame);
  }

  private cancelScheduledFrame(): void {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = null;
    }
  }

  private requestImmediatePaint(): void {
    if (this.destroyed || isDocumentHidden()) return;
    if (this.cssWidth > 0 && this.cssHeight > 0) {
      this.drawFrame();
    }
  }

  private setInteractionActive(active: boolean): void {
    if (this.interactionActive === active) return;
    this.interactionActive = active;
    this.callbacks.onInteractionChange?.(active);
  }

  private readonly onAnimationFrame = (nowMs: number): void => {
    this.rafId = null;
    if (this.destroyed || !this.running || isDocumentHidden()) {
      return;
    }

    // On compact viewports, idle auto-rotation can safely pace at ~30 FPS.
    const isCompactIdleSpin =
      this.viewport.width < 768 && this.cameraController.getState() === 'auto-rotate';

    if (!isCompactIdleSpin || nowMs - this.lastRenderMs >= COMPACT_IDLE_FRAME_MS) {
      this.renderFrame(nowMs);
    }

    if (this.needsContinuousLoop()) {
      this.rafId = requestAnimationFrame(this.onAnimationFrame);
    }
  };

  private localPointFromEvent(event: { clientX: number; clientY: number }): ScreenPoint {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.destroyed) return;
    if (event.button !== undefined && event.button !== 0 && event.pointerType === 'mouse') {
      return;
    }
    const pt = this.localPointFromEvent(event);
    const now = nowTimestamp();
    this.cancelPendingHover();
    if (this.cameraController.isAnimating()) {
      this.selectedCountryCode = null;
    }
    this.cameraController.pointerDown(event.pointerId, pt.x, pt.y, now);
    try {
      this.canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic PointerEvents in test environments may not register active pointer IDs.
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.destroyed) return;
    const pt = this.localPointFromEvent(event);
    const now = nowTimestamp();
    const { moved } = this.cameraController.pointerMove(
      event.pointerId,
      pt.x,
      pt.y,
      now,
      this.viewport.radius,
    );

    if (this.cameraController.isInteracting()) {
      this.setInteractionActive(true);
    }

    if (this.cameraController.isSpinning()) {
      this.reconcileCountryHighlight();
    }

    if (moved) {
      this.updateViewport();
      this.renderFrame(now);
      return;
    }

    // Deliberate desktop hover highlighting is enabled only when the globe is at rest
    // and no pointer drag/touch gesture is active, coalesced to at most once per frame.
    if (
      event.pointerType !== 'touch' &&
      (event.buttons === undefined || event.buttons === 0) &&
      !this.cameraController.hasActivePointers() &&
      this.cameraController.isInteractionEnabled() &&
      this.cameraController.isAtRest()
    ) {
      this.scheduleHoverCheck(pt.x, pt.y);
    }
  };

  private scheduleHoverCheck(x: number, y: number): void {
    if (!this.geography || this.selectedCountryCode !== null) {
      return;
    }

    this.pendingHoverPoint.x = x;
    this.pendingHoverPoint.y = y;
    this.hasPendingHover = true;

    if (this.hoverRafId !== null) {
      return;
    }

    if (typeof requestAnimationFrame === 'function') {
      this.hoverRafId = requestAnimationFrame(this.onHoverFrame);
    } else {
      this.flushPendingHover();
    }
  }

  private cancelPendingHover(): void {
    this.hasPendingHover = false;
    if (this.hoverRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.hoverRafId);
      }
      this.hoverRafId = null;
    }
  }

  private readonly onHoverFrame = (): void => {
    this.hoverRafId = null;
    if (this.destroyed || !this.hasPendingHover) {
      return;
    }
    this.flushPendingHover();
  };

  private flushPendingHover(): void {
    this.hasPendingHover = false;
    if (
      !this.geography ||
      this.selectedCountryCode !== null ||
      !this.cameraController.isAtRest() ||
      !this.cameraController.isInteractionEnabled() ||
      this.cameraController.hasActivePointers()
    ) {
      return;
    }

    const geo = invertPoint(
      this.pendingHoverPoint,
      this.cameraController.getCamera(),
      this.viewport,
    );
    const hoveredCode = geo ? countryAtPoint(geo, this.geography) : null;

    if (hoveredCode === this.hoveredCountryCode) {
      return;
    }

    this.hoveredCountryCode = hoveredCode;
    this.reconcileCountryHighlight();
    this.requestImmediatePaint();
  }

  private readonly handlePointerLeave = (): void => {
    if (this.destroyed) return;
    this.cancelPendingHover();
    if (this.clearHoverHighlight()) {
      this.requestImmediatePaint();
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.destroyed) return;
    const pt = this.localPointFromEvent(event);
    const now = nowTimestamp();
    try {
      this.canvas.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore if capture was already released.
    }

    const { tap } = this.cameraController.pointerUp(event.pointerId, pt.x, pt.y, now);

    if (!this.cameraController.isInteracting()) {
      this.setInteractionActive(false);
    }

    if (tap) {
      this.handleTap(tap, now);
    } else if (this.reconcileCountryHighlight()) {
      this.requestImmediatePaint();
    }

    this.ensureLoopRunning();
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    if (this.destroyed) return;
    const now = nowTimestamp();
    this.cancelPendingHover();
    this.cameraController.pointerCancel(event.pointerId, now);
    if (!this.cameraController.isInteracting()) {
      this.setInteractionActive(false);
    }
    if (this.reconcileCountryHighlight()) {
      this.requestImmediatePaint();
    }
    this.ensureLoopRunning();
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    if (this.destroyed) return;
    event.preventDefault();
    const now = nowTimestamp();
    this.cancelPendingHover();
    this.clearHoverHighlight();
    this.cameraController.wheelZoom(event.deltaY, now);
    this.updateViewport();
    this.renderFrame(now);
    this.ensureLoopRunning();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.destroyed) return;
    const now = nowTimestamp();

    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        this.clearCountryHighlight();
        this.cameraController.nudge(0, -KEYBOARD_ROTATE_DEG, now);
        this.renderFrame(now);
        this.ensureLoopRunning();
        break;
      case 'ArrowRight':
        event.preventDefault();
        this.clearCountryHighlight();
        this.cameraController.nudge(0, KEYBOARD_ROTATE_DEG, now);
        this.renderFrame(now);
        this.ensureLoopRunning();
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.clearCountryHighlight();
        this.cameraController.nudge(KEYBOARD_ROTATE_DEG, 0, now);
        this.renderFrame(now);
        this.ensureLoopRunning();
        break;
      case 'ArrowDown':
        event.preventDefault();
        this.clearCountryHighlight();
        this.cameraController.nudge(-KEYBOARD_ROTATE_DEG, 0, now);
        this.renderFrame(now);
        this.ensureLoopRunning();
        break;
      case '+':
      case '=':
        event.preventDefault();
        this.zoomBy(KEYBOARD_ZOOM_FACTOR);
        break;
      case '-':
      case '_':
        event.preventDefault();
        this.zoomBy(1 / KEYBOARD_ZOOM_FACTOR);
        break;
      case ' ':
        event.preventDefault();
        this.setAutoRotate(!this.isAutoRotating());
        break;
      case 'Home':
        event.preventDefault();
        this.resetView();
        break;
      default:
        break;
    }
  };

  private readonly handleVisibilityChange = (): void => {
    if (this.destroyed) return;
    const now = nowTimestamp();
    if (isDocumentHidden()) {
      this.cameraController.setSuspended(true, now);
      this.setInteractionActive(false);
      this.cancelScheduledFrame();
      this.cancelPendingHover();
    } else {
      this.cameraController.setSuspended(false, now);
      if (this.running) {
        this.renderFrame(now);
        this.ensureLoopRunning();
      } else {
        this.reconcileCountryHighlight();
      }
    }
  };

  private handleTap(tap: ScreenPoint, nowMs: number): void {
    const camera = this.cameraController.getCamera();
    this.cancelPendingHover();

    // 1. Prioritize marker/cluster selection using the exact rendered positions.
    const hitCluster = hitTestMarkers(tap, this.lastClusters);
    if (hitCluster) {
      this.lastTap = null;
      this.callbacks.onMarkerSelect(hitCluster.ids);
      return;
    }

    // 2. Inverse-project tap onto Earth surface.
    const geo = invertPoint(tap, camera, this.viewport);
    if (!geo) {
      this.lastTap = null;
      this.clearCountryHighlight();
      this.drawFrame();
      return;
    }

    // 3. Double-tap zooms smoothly toward the tapped surface coordinate, keeping
    //    the deliberately tapped country to highlight once the animation lands.
    if (
      this.lastTap &&
      nowMs - this.lastTap.timeMs <= DOUBLE_TAP_WINDOW_MS &&
      Math.hypot(tap.x - this.lastTap.x, tap.y - this.lastTap.y) <= DOUBLE_TAP_MAX_DIST_PX
    ) {
      this.lastTap = null;
      const tappedCode = this.geography ? countryAtPoint(geo, this.geography) : null;
      this.focusOn(geo, {
        animate: true,
        zoom: camera.zoom * 1.45,
        countryCode: tappedCode,
      });
      return;
    }
    this.lastTap = { x: tap.x, y: tap.y, timeMs: nowMs };

    // 4. Tap country to explicitly select it (or clear selection on ocean tap).
    if (!this.geography) return;
    const tappedCode = countryAtPoint(geo, this.geography);
    if (tappedCode !== null) {
      this.selectedCountryCode = tappedCode;
      this.hoveredCountryCode = null;
      this.reconcileCountryHighlight();
    } else {
      this.clearCountryHighlight();
    }
    this.drawFrame();
  }

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.addEventListener('lostpointercapture', this.handlePointerCancel);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.canvas.addEventListener('keydown', this.handleKeyDown);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  private unbindEvents(): void {
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.removeEventListener('lostpointercapture', this.handlePointerCancel);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.canvas.removeEventListener('keydown', this.handleKeyDown);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  private drawFrame(): void {
    const ctx = this.context;
    if (!ctx || this.viewport.width <= 0 || this.viewport.height <= 0) {
      return;
    }

    const { width, height, dpr, cx, cy, radius } = this.viewport;
    const camera = this.cameraController.getCamera();

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (radius <= 1) {
      ctx.restore();
      return;
    }

    syncOrthographicProjection(this.projection, camera, this.viewport);

    // 1. Atmospheric halo behind the globe.
    const haloGradient = ctx.createRadialGradient(
      cx - radius * 0.14,
      cy - radius * 0.16,
      radius * 0.86,
      cx,
      cy,
      radius * 1.24,
    );
    haloGradient.addColorStop(0, 'rgba(131, 202, 236, 0.28)');
    haloGradient.addColorStop(0.45, 'rgba(92, 168, 212, 0.12)');
    haloGradient.addColorStop(1, 'rgba(5, 7, 17, 0)');
    ctx.fillStyle = haloGradient;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.24, 0, Math.PI * 2);
    ctx.fill();

    // 2. Ocean sphere with upper-left directional illumination.
    const oceanGradient = ctx.createRadialGradient(
      cx - radius * 0.32,
      cy - radius * 0.34,
      radius * 0.08,
      cx + radius * 0.08,
      cy + radius * 0.08,
      radius * 1.12,
    );
    oceanGradient.addColorStop(0, GLOBE_PALETTE.oceanIlluminated);
    oceanGradient.addColorStop(0.55, GLOBE_PALETTE.oceanMid);
    oceanGradient.addColorStop(1, GLOBE_PALETTE.oceanShadow);

    ctx.fillStyle = oceanGradient;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();

    // 3. Clipped Earth surface: graticule, geography, lighting, arcs, rim.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();

    const path = this.pathGenerator;
    const focusedCode = this.getHighlightedCountryCode();

    if (path) {
      // Subtle spherical graticule.
      ctx.beginPath();
      path(this.graticuleGeometry);
      ctx.strokeStyle = GLOBE_PALETTE.graticule;
      ctx.lineWidth = 0.75;
      ctx.stroke();

      // Land polygons, visited/focused fills, and restrained borders.
      if (this.geography) {
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        for (const entry of this.geography.countries) {
          const code = entry.code;
          const isVisited = code !== null && this.scene.visitedCountries.has(code);
          const isFocused = code !== null && code === focusedCode;

          if (isFocused) {
            ctx.fillStyle = isVisited
              ? GLOBE_PALETTE.focusedCountry
              : GLOBE_PALETTE.focusedUnvisitedCountry;
          } else if (isVisited) {
            ctx.fillStyle = GLOBE_PALETTE.visitedLand;
          } else {
            ctx.fillStyle = GLOBE_PALETTE.unvisitedLand;
          }

          ctx.beginPath();
          path(entry.geometry);
          ctx.fill();
          ctx.strokeStyle = GLOBE_PALETTE.countryBorder;
          ctx.lineWidth = 0.65;
          ctx.stroke();
        }

        // Planned country outlines.
        if (this.scene.plannedCountries.size > 0) {
          ctx.strokeStyle = GLOBE_PALETTE.plannedOutline;
          ctx.lineWidth = 1.25;
          for (const code of this.scene.plannedCountries) {
            const entries = this.geography.byCode.get(code);
            if (!entries) continue;
            for (const entry of entries) {
              ctx.beginPath();
              path(entry.geometry);
              ctx.stroke();
            }
          }
        }

        // Focused country crisp highlight border.
        if (focusedCode !== null) {
          const focusedEntries = this.geography.byCode.get(focusedCode);
          if (focusedEntries) {
            ctx.strokeStyle = GLOBE_PALETTE.focusedBorder;
            ctx.lineWidth = 1.35;
            for (const entry of focusedEntries) {
              ctx.beginPath();
              path(entry.geometry);
              ctx.stroke();
            }
          }
        }
      }
    }

    // Soft spherical lighting & limb depth shading (decorative upper-left light).
    const limbShade = ctx.createRadialGradient(
      cx - radius * 0.28,
      cy - radius * 0.3,
      radius * 0.35,
      cx,
      cy,
      radius * 1.04,
    );
    limbShade.addColorStop(0, 'rgba(255, 246, 232, 0.05)');
    limbShade.addColorStop(0.62, 'rgba(8, 22, 42, 0.04)');
    limbShade.addColorStop(1, 'rgba(4, 10, 24, 0.42)');
    ctx.fillStyle = limbShade;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

    // Great-circle travel arcs (visible hemisphere only, clipped at horizon).
    if (this.cachedArcs.length > 0) {
      const dense = this.cachedArcs.length > 20;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const cached of this.cachedArcs) {
        const isAdjacentToSelected =
          this.scene.selectedTripId !== null &&
          (cached.arc.fromId === this.scene.selectedTripId ||
            cached.arc.toId === this.scene.selectedTripId);

        const polylines = projectVisibleArc(cached.samples, camera, this.viewport);
        if (polylines.length === 0) continue;

        ctx.save();
        if (cached.arc.planned) {
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = GLOBE_PALETTE.arcPlanned;
          ctx.lineWidth = isAdjacentToSelected ? 1.9 : 1.15;
          ctx.globalAlpha = isAdjacentToSelected ? 0.95 : 0.6;
        } else {
          ctx.strokeStyle = GLOBE_PALETTE.arcHighlight;
          ctx.lineWidth = isAdjacentToSelected ? 2.1 : 1.3;
          ctx.globalAlpha = isAdjacentToSelected ? 0.96 : dense ? 0.42 : 0.65;
        }

        for (const polyline of polylines) {
          ctx.beginPath();
          const first = polyline[0]!;
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < polyline.length; i += 1) {
            const pt = polyline[i]!;
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Thin atmospheric inner rim.
    ctx.strokeStyle = 'rgba(131, 202, 236, 0.34)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 0.7, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore(); // End Earth disc clip.

    // 4. Visible trip markers and clusters (hidden hemisphere strictly excluded).
    this.lastClusters = clusterMarkers(
      this.scene.markers,
      camera,
      this.viewport,
      this.scene.selectedTripId,
    );

    for (const cluster of this.lastClusters) {
      this.drawCluster(ctx, cluster);
    }

    ctx.restore();
  }

  private drawCluster(ctx: CanvasRenderingContext2D, cluster: MarkerCluster): void {
    const { x, y, count, hasSelected, hasActive, allPlanned } = cluster;

    if (hasSelected) {
      ctx.save();
      ctx.strokeStyle = GLOBE_PALETTE.selectedHalo;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(x, y, count > 1 ? 13.5 : 8.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (count > 1) {
      const badgeRadius = count >= 10 ? 10.5 : 9.5;
      ctx.save();
      ctx.fillStyle = 'rgba(11, 16, 32, 0.88)';
      ctx.strokeStyle = hasActive
        ? GLOBE_PALETTE.currentMarkerRing
        : allPlanned
          ? GLOBE_PALETTE.plannedMarker
          : GLOBE_PALETTE.historicalMarker;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, y, badgeRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#F7F4ED';
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(count), x, y + 0.5);
      ctx.restore();
      return;
    }

    const marker = cluster.markers[0]!;
    ctx.save();

    if (marker.status === 'active') {
      // Current stay: cream center with restrained sage ring.
      ctx.fillStyle = GLOBE_PALETTE.currentMarkerCore;
      ctx.strokeStyle = GLOBE_PALETTE.currentMarkerRing;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (marker.status === 'planned') {
      // Planned stay: hollow amber dot.
      ctx.fillStyle = 'rgba(8, 34, 61, 0.85)';
      ctx.strokeStyle = GLOBE_PALETTE.plannedMarker;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      // Historical stay: warm amber filled dot.
      ctx.fillStyle = GLOBE_PALETTE.historicalMarker;
      ctx.strokeStyle = 'rgba(11, 16, 32, 0.82)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }
}
