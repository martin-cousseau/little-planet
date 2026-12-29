import { clampLatitude, wrapLongitude } from './projection';
import type { GeoPoint, GlobeCamera, ScreenPoint } from './types';

export const GLOBE_CAMERA = {
  minZoom: 0.85,
  maxZoom: 3.5,
  defaultZoom: 1,
  maxLatitude: 85,
  autoRotationDegPerSecond: 2.2,
  resumeDelayMs: 6500,
  inertiaDecayPerSecond: 5.5,
  dragThresholdPx: 6,
  maxFrameDeltaMs: 50,
} as const;

/** Neutral deterministic starting orientation (no personal location defaults). */
export const DEFAULT_GLOBE_CAMERA: Readonly<GlobeCamera> = {
  centerLat: 18,
  centerLng: 12,
  zoom: GLOBE_CAMERA.defaultZoom,
};

export type GlobeInteractionState =
  | 'suspended'
  | 'auto-rotate'
  | 'idle'
  | 'pointer-candidate'
  | 'dragging'
  | 'pinching'
  | 'inertia'
  | 'settled-pause'
  | 'animating';

export interface ActivePointer {
  x: number;
  y: number;
  time: number;
}

interface VelocitySample {
  dLat: number;
  dLng: number;
  dtMs: number;
  time: number;
}

interface CameraAnimation {
  fromLat: number;
  fromLng: number;
  fromZoom: number;
  deltaLat: number;
  deltaLng: number;
  deltaZoom: number;
  startMs: number;
  durationMs: number;
}

const MAX_INERTIA_DEG_PER_SEC = 180;
const MIN_INERTIA_DEG_PER_SEC = 0.8;
const VELOCITY_WINDOW_MS = 90;
const FOCUS_ANIMATION_MS = 650;
const WHEEL_SENSITIVITY = 0.0014;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return GLOBE_CAMERA.defaultZoom;
  return Math.max(GLOBE_CAMERA.minZoom, Math.min(GLOBE_CAMERA.maxZoom, zoom));
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

export interface GlobeCameraControllerOptions {
  reducedMotion?: boolean;
  autoRotate?: boolean;
}

export interface CameraStepResult {
  changed: boolean;
  settled: boolean;
  state: GlobeInteractionState;
}

/**
 * Pure TypeScript globe camera and gesture state machine.
 * Handles auto-rotation, pointer drag with inertia, two-finger pinch zoom,
 * wheel zoom, smooth focus transitions, visibility suspension, and reduced motion.
 */
export class GlobeCameraController {
  private readonly defaultCamera: GlobeCamera;
  private camera: GlobeCamera;
  private state: GlobeInteractionState;

  private autoRotateEnabled: boolean;
  private reducedMotion: boolean;
  private suspended = false;
  private interactionEnabled = true;
  private pausedByOverlay = false;

  private readonly pointers = new Map<number, ActivePointer>();
  private dragStartPointer: { id: number; x: number; y: number } | null = null;
  private dragInitialCamera: { lat: number; lng: number } | null = null;
  private hadMultiTouch = false;

  private pinchInitialDistance = 0;
  private pinchInitialZoom = 1;

  private velLatDegPerSec = 0;
  private velLngDegPerSec = 0;
  private velocitySamples: VelocitySample[] = [];

  private animation: CameraAnimation | null = null;
  private settledAtMs = 0;
  private lastStepMs: number | null = null;

  constructor(initial?: Partial<GlobeCamera>, options: GlobeCameraControllerOptions = {}) {
    this.defaultCamera = {
      centerLat: clampLatitude(
        initial?.centerLat ?? DEFAULT_GLOBE_CAMERA.centerLat,
        GLOBE_CAMERA.maxLatitude,
      ),
      centerLng: wrapLongitude(initial?.centerLng ?? DEFAULT_GLOBE_CAMERA.centerLng),
      zoom: clampZoom(initial?.zoom ?? DEFAULT_GLOBE_CAMERA.zoom),
    };
    this.camera = { ...this.defaultCamera };
    this.reducedMotion = options.reducedMotion ?? false;
    this.autoRotateEnabled = options.autoRotate ?? !this.reducedMotion;
    this.state = this.canAutoRotate() ? 'auto-rotate' : 'idle';
  }

  getCamera(): Readonly<GlobeCamera> {
    return this.camera;
  }

  getState(): GlobeInteractionState {
    return this.state;
  }

  isAutoRotateEnabled(): boolean {
    return this.autoRotateEnabled;
  }

  isInteracting(): boolean {
    return this.state === 'dragging' || this.state === 'pinching';
  }

  /** Returns true while the globe is actively rotating via auto-spin, drag, or inertia. */
  isSpinning(): boolean {
    return (
      this.state === 'auto-rotate' ||
      this.state === 'dragging' ||
      this.state === 'inertia'
    );
  }

  /** Returns true while a programmatic camera focus/reset animation is in flight. */
  isAnimating(): boolean {
    return this.state === 'animating';
  }

  /** Returns true only when the globe is stationary and ready for deliberate targeting. */
  isAtRest(): boolean {
    return this.state === 'idle' || this.state === 'settled-pause';
  }

  isInteractionEnabled(): boolean {
    return this.interactionEnabled;
  }

  hasActivePointers(): boolean {
    return this.pointers.size > 0;
  }

  isActiveAnimation(): boolean {
    if (this.suspended) return false;
    return (
      this.state === 'auto-rotate' ||
      this.state === 'inertia' ||
      this.state === 'animating' ||
      (this.state === 'settled-pause' && this.canAutoRotate())
    );
  }

  private canAutoRotate(): boolean {
    return (
      this.autoRotateEnabled &&
      !this.reducedMotion &&
      !this.suspended &&
      !this.pausedByOverlay
    );
  }

  setAutoRotate(enabled: boolean): void {
    this.autoRotateEnabled = enabled;
    if (this.suspended) return;

    if (!enabled) {
      if (this.state === 'auto-rotate') {
        this.state = 'idle';
      }
      return;
    }

    if (
      this.canAutoRotate() &&
      (this.state === 'idle' || this.state === 'settled-pause')
    ) {
      this.state = 'auto-rotate';
      this.lastStepMs = null;
    }
  }

  setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    if (enabled) {
      this.velLatDegPerSec = 0;
      this.velLngDegPerSec = 0;
      this.velocitySamples = [];
      if (this.animation) {
        this.camera.centerLat = clampLatitude(
          this.animation.fromLat + this.animation.deltaLat,
          GLOBE_CAMERA.maxLatitude,
        );
        this.camera.centerLng = wrapLongitude(this.animation.fromLng + this.animation.deltaLng);
        this.camera.zoom = clampZoom(this.animation.fromZoom + this.animation.deltaZoom);
        this.animation = null;
      }
      if (!this.suspended && !this.isInteracting() && this.state !== 'pointer-candidate') {
        this.state = 'idle';
      }
    } else if (!this.suspended && this.canAutoRotate() && this.state === 'idle') {
      this.state = 'auto-rotate';
      this.lastStepMs = null;
    }
  }

  setPausedByOverlay(paused: boolean, nowMs = 0): void {
    this.pausedByOverlay = paused;
    if (this.suspended) return;
    if (paused) {
      if (this.state === 'auto-rotate') {
        this.state = 'idle';
      }
    } else if (this.canAutoRotate() && this.state === 'idle') {
      this.settledAtMs = nowMs;
      this.state = 'settled-pause';
    }
  }

  setInteractionEnabled(enabled: boolean, nowMs = 0): void {
    this.interactionEnabled = enabled;
    if (!enabled) {
      this.cancelAllPointers(nowMs);
    }
  }

  setSuspended(suspended: boolean, nowMs = 0): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    if (suspended) {
      this.pointers.clear();
      this.dragStartPointer = null;
      this.dragInitialCamera = null;
      this.velLatDegPerSec = 0;
      this.velLngDegPerSec = 0;
      this.velocitySamples = [];
      this.lastStepMs = null;
      this.state = 'suspended';
    } else {
      this.lastStepMs = nowMs > 0 ? nowMs : null;
      if (this.animation) {
        this.state = 'animating';
      } else if (this.canAutoRotate()) {
        this.state = 'auto-rotate';
      } else {
        this.state = 'idle';
      }
    }
  }

  zoomBy(factor: number, nowMs = 0): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.animation = null;
    this.camera.zoom = clampZoom(this.camera.zoom * factor);
    this.enterSettledPause(nowMs);
  }

  wheelZoom(deltaY: number, nowMs = 0): void {
    if (!this.interactionEnabled || !Number.isFinite(deltaY) || deltaY === 0) return;
    const clampedDelta = Math.max(-240, Math.min(240, deltaY));
    const factor = Math.exp(-clampedDelta * WHEEL_SENSITIVITY);
    this.zoomBy(factor, nowMs);
  }

  nudge(deltaLatDeg: number, deltaLngDeg: number, nowMs = 0): void {
    if (!this.interactionEnabled) return;
    this.animation = null;
    this.velLatDegPerSec = 0;
    this.velLngDegPerSec = 0;
    this.camera.centerLat = clampLatitude(
      this.camera.centerLat + deltaLatDeg,
      GLOBE_CAMERA.maxLatitude,
    );
    this.camera.centerLng = wrapLongitude(this.camera.centerLng + deltaLngDeg);
    this.enterSettledPause(nowMs);
  }

  focusOn(
    point: GeoPoint,
    options: { animate?: boolean; zoom?: number } = {},
    nowMs = 0,
  ): void {
    const targetLat = clampLatitude(point.lat, GLOBE_CAMERA.maxLatitude);
    const targetLng = wrapLongitude(point.lng);
    const targetZoom =
      options.zoom !== undefined ? clampZoom(options.zoom) : this.camera.zoom;

    this.velLatDegPerSec = 0;
    this.velLngDegPerSec = 0;
    this.velocitySamples = [];

    const shouldAnimate = (options.animate ?? true) && !this.reducedMotion && !this.suspended;
    if (!shouldAnimate) {
      this.animation = null;
      this.camera.centerLat = targetLat;
      this.camera.centerLng = targetLng;
      this.camera.zoom = targetZoom;
      this.enterSettledPause(nowMs);
      return;
    }

    this.animation = {
      fromLat: this.camera.centerLat,
      fromLng: this.camera.centerLng,
      fromZoom: this.camera.zoom,
      deltaLat: targetLat - this.camera.centerLat,
      deltaLng: wrapLongitude(targetLng - this.camera.centerLng),
      deltaZoom: targetZoom - this.camera.zoom,
      startMs: nowMs,
      durationMs: FOCUS_ANIMATION_MS,
    };
    this.state = 'animating';
    this.lastStepMs = nowMs;
  }

  resetView(options: { animate?: boolean } = {}, nowMs = 0): void {
    this.focusOn(
      { lat: this.defaultCamera.centerLat, lng: this.defaultCamera.centerLng },
      { animate: options.animate ?? true, zoom: this.defaultCamera.zoom },
      nowMs,
    );
  }

  pointerDown(pointerId: number, x: number, y: number, timeMs: number): void {
    if (!this.interactionEnabled || this.suspended) return;

    this.animation = null;
    this.velLatDegPerSec = 0;
    this.velLngDegPerSec = 0;
    this.velocitySamples = [];

    this.pointers.set(pointerId, { x, y, time: timeMs });

    if (this.pointers.size === 1) {
      this.hadMultiTouch = false;
      this.dragStartPointer = { id: pointerId, x, y };
      this.dragInitialCamera = {
        lat: this.camera.centerLat,
        lng: this.camera.centerLng,
      };
      this.state = 'pointer-candidate';
      return;
    }

    if (this.pointers.size === 2) {
      this.hadMultiTouch = true;
      this.dragStartPointer = null;
      this.dragInitialCamera = null;
      const [first, second] = [...this.pointers.values()];
      if (first && second) {
        this.pinchInitialDistance = Math.hypot(second.x - first.x, second.y - first.y);
        this.pinchInitialZoom = this.camera.zoom;
      }
      this.state = 'pinching';
    }
  }

  pointerMove(
    pointerId: number,
    x: number,
    y: number,
    timeMs: number,
    radius: number,
  ): { moved: boolean } {
    if (!this.interactionEnabled || this.suspended) return { moved: false };
    const existing = this.pointers.get(pointerId);
    if (!existing) return { moved: false };

    const prevTime = existing.time;
    this.pointers.set(pointerId, { x, y, time: timeMs });

    if (this.pointers.size >= 2 && this.state === 'pinching') {
      const [first, second] = [...this.pointers.values()];
      if (!first || !second) return { moved: false };
      const dist = Math.hypot(second.x - first.x, second.y - first.y);
      if (this.pinchInitialDistance > 1 && dist > 0) {
        const nextZoom = clampZoom(this.pinchInitialZoom * (dist / this.pinchInitialDistance));
        const moved = Math.abs(nextZoom - this.camera.zoom) > 1e-6;
        this.camera.zoom = nextZoom;
        return { moved };
      }
      return { moved: false };
    }

    if (this.pointers.size !== 1 || !this.dragStartPointer || !this.dragInitialCamera) {
      return { moved: false };
    }
    if (this.dragStartPointer.id !== pointerId) {
      return { moved: false };
    }

    const totalDx = x - this.dragStartPointer.x;
    const totalDy = y - this.dragStartPointer.y;

    if (this.state === 'pointer-candidate') {
      if (Math.hypot(totalDx, totalDy) < GLOBE_CAMERA.dragThresholdPx) {
        return { moved: false };
      }
      this.state = 'dragging';
    }

    if (this.state !== 'dragging') {
      return { moved: false };
    }

    const safeRadius = Math.max(1, radius);
    const sensitivity = 180 / (Math.PI * safeRadius);

    const prevLat = this.camera.centerLat;
    const prevLng = this.camera.centerLng;

    const nextLng = wrapLongitude(this.dragInitialCamera.lng - totalDx * sensitivity);
    const nextLat = clampLatitude(
      this.dragInitialCamera.lat + totalDy * sensitivity,
      GLOBE_CAMERA.maxLatitude,
    );

    this.camera.centerLng = nextLng;
    this.camera.centerLat = nextLat;

    const dtMs = timeMs - prevTime;
    if (dtMs > 0 && dtMs <= 120) {
      const dLat = nextLat - prevLat;
      const dLng = wrapLongitude(nextLng - prevLng);
      this.velocitySamples.push({ dLat, dLng, dtMs, time: timeMs });
      const cutoff = timeMs - VELOCITY_WINDOW_MS;
      while (this.velocitySamples.length > 0 && this.velocitySamples[0]!.time < cutoff) {
        this.velocitySamples.shift();
      }
    }

    return { moved: true };
  }

  pointerUp(
    pointerId: number,
    x: number,
    y: number,
    timeMs: number,
  ): { tap: ScreenPoint | null } {
    if (!this.pointers.has(pointerId)) {
      return { tap: null };
    }

    this.pointers.delete(pointerId);

    // Transitioning from 2+ pointers down to 1 pointer: re-anchor remaining pointer cleanly.
    if (this.pointers.size === 1) {
      const [remainingId, remaining] = [...this.pointers.entries()][0]!;
      this.dragStartPointer = { id: remainingId, x: remaining.x, y: remaining.y };
      this.dragInitialCamera = {
        lat: this.camera.centerLat,
        lng: this.camera.centerLng,
      };
      this.velocitySamples = [];
      this.state = 'dragging';
      return { tap: null };
    }

    if (this.pointers.size > 1) {
      const [first, second] = [...this.pointers.values()];
      if (first && second) {
        this.pinchInitialDistance = Math.hypot(second.x - first.x, second.y - first.y);
        this.pinchInitialZoom = this.camera.zoom;
      }
      return { tap: null };
    }

    // All pointers lifted.
    const wasTapCandidate = this.state === 'pointer-candidate' && !this.hadMultiTouch;
    const wasDragging = this.state === 'dragging' && !this.hadMultiTouch;

    this.dragStartPointer = null;
    this.dragInitialCamera = null;
    this.hadMultiTouch = false;

    if (wasTapCandidate) {
      this.enterSettledPause(timeMs);
      return { tap: { x, y } };
    }

    if (wasDragging && !this.reducedMotion) {
      const releaseVelocity = this.computeReleaseVelocity(timeMs);
      if (releaseVelocity !== null) {
        this.velLatDegPerSec = releaseVelocity.velLat;
        this.velLngDegPerSec = releaseVelocity.velLng;
        this.velocitySamples = [];
        this.state = 'inertia';
        this.lastStepMs = timeMs;
        return { tap: null };
      }
    }

    this.velocitySamples = [];
    this.enterSettledPause(timeMs);
    return { tap: null };
  }

  pointerCancel(pointerId: number, timeMs: number): void {
    if (!this.pointers.has(pointerId)) return;
    this.pointers.delete(pointerId);

    if (this.pointers.size === 0) {
      this.dragStartPointer = null;
      this.dragInitialCamera = null;
      this.hadMultiTouch = false;
      this.velLatDegPerSec = 0;
      this.velLngDegPerSec = 0;
      this.velocitySamples = [];
      if (!this.suspended) {
        this.enterSettledPause(timeMs);
      }
    } else if (this.pointers.size === 1) {
      const [remainingId, remaining] = [...this.pointers.entries()][0]!;
      this.dragStartPointer = { id: remainingId, x: remaining.x, y: remaining.y };
      this.dragInitialCamera = {
        lat: this.camera.centerLat,
        lng: this.camera.centerLng,
      };
      this.velocitySamples = [];
      this.state = 'dragging';
    }
  }

  cancelAllPointers(timeMs: number): void {
    if (
      this.pointers.size === 0 &&
      this.state !== 'dragging' &&
      this.state !== 'pinching' &&
      this.state !== 'pointer-candidate'
    ) {
      return;
    }
    this.pointers.clear();
    this.dragStartPointer = null;
    this.dragInitialCamera = null;
    this.hadMultiTouch = false;
    this.velLatDegPerSec = 0;
    this.velLngDegPerSec = 0;
    this.velocitySamples = [];
    if (!this.suspended) {
      this.enterSettledPause(timeMs);
    }
  }

  private computeReleaseVelocity(nowMs: number): { velLat: number; velLng: number } | null {
    const cutoff = nowMs - VELOCITY_WINDOW_MS;
    let sumLat = 0;
    let sumLng = 0;
    let sumDtMs = 0;

    for (const sample of this.velocitySamples) {
      if (sample.time >= cutoff) {
        sumLat += sample.dLat;
        sumLng += sample.dLng;
        sumDtMs += sample.dtMs;
      }
    }

    if (sumDtMs < 4) return null;

    let velLat = (sumLat / sumDtMs) * 1000;
    let velLng = (sumLng / sumDtMs) * 1000;
    const speed = Math.hypot(velLat, velLng);

    if (speed < MIN_INERTIA_DEG_PER_SEC * 4) {
      return null;
    }

    if (speed > MAX_INERTIA_DEG_PER_SEC) {
      const scale = MAX_INERTIA_DEG_PER_SEC / speed;
      velLat *= scale;
      velLng *= scale;
    }

    return { velLat, velLng };
  }

  private enterSettledPause(nowMs: number): void {
    if (this.suspended) {
      this.state = 'suspended';
      return;
    }
    this.settledAtMs = nowMs;
    this.lastStepMs = nowMs;
    this.state = this.canAutoRotate() ? 'settled-pause' : 'idle';
  }

  /**
   * Advances time-based camera motion (focus animation, inertia, resume delay, auto-rotation).
   * Frame delta is capped to `GLOBE_CAMERA.maxFrameDeltaMs` to prevent post-background jumps.
   */
  step(nowMs: number): CameraStepResult {
    if (this.suspended) {
      return { changed: false, settled: true, state: this.state };
    }

    if (this.lastStepMs === null) {
      this.lastStepMs = nowMs;
      return {
        changed: false,
        settled: this.state === 'idle' || this.state === 'settled-pause',
        state: this.state,
      };
    }

    const rawDelta = Math.max(0, nowMs - this.lastStepMs);
    const dtMs = Math.min(GLOBE_CAMERA.maxFrameDeltaMs, rawDelta);
    const dtSec = dtMs / 1000;
    this.lastStepMs = nowMs;

    if (this.state === 'animating' && this.animation) {
      const elapsed = Math.max(0, nowMs - this.animation.startMs);
      const t = Math.min(1, elapsed / this.animation.durationMs);
      const eased = easeOutCubic(t);

      this.camera.centerLat = clampLatitude(
        this.animation.fromLat + this.animation.deltaLat * eased,
        GLOBE_CAMERA.maxLatitude,
      );
      this.camera.centerLng = wrapLongitude(
        this.animation.fromLng + this.animation.deltaLng * eased,
      );
      this.camera.zoom = clampZoom(
        this.animation.fromZoom + this.animation.deltaZoom * eased,
      );

      if (t >= 1) {
        this.animation = null;
        this.enterSettledPause(nowMs);
        return { changed: true, settled: true, state: this.state };
      }
      return { changed: true, settled: false, state: this.state };
    }

    if (this.state === 'inertia') {
      if (dtSec <= 0) {
        return { changed: false, settled: false, state: this.state };
      }

      this.camera.centerLng = wrapLongitude(
        this.camera.centerLng + this.velLngDegPerSec * dtSec,
      );
      this.camera.centerLat = clampLatitude(
        this.camera.centerLat + this.velLatDegPerSec * dtSec,
        GLOBE_CAMERA.maxLatitude,
      );

      const decay = Math.exp(-GLOBE_CAMERA.inertiaDecayPerSecond * dtSec);
      this.velLatDegPerSec *= decay;
      this.velLngDegPerSec *= decay;

      if (Math.hypot(this.velLatDegPerSec, this.velLngDegPerSec) < MIN_INERTIA_DEG_PER_SEC) {
        this.velLatDegPerSec = 0;
        this.velLngDegPerSec = 0;
        this.enterSettledPause(nowMs);
        return { changed: true, settled: true, state: this.state };
      }

      return { changed: true, settled: false, state: this.state };
    }

    if (this.state === 'settled-pause') {
      if (!this.canAutoRotate()) {
        this.state = 'idle';
        return { changed: false, settled: true, state: this.state };
      }
      if (nowMs - this.settledAtMs >= GLOBE_CAMERA.resumeDelayMs) {
        this.state = 'auto-rotate';
        return { changed: false, settled: false, state: this.state };
      }
      return { changed: false, settled: true, state: this.state };
    }

    if (this.state === 'auto-rotate') {
      if (!this.canAutoRotate()) {
        this.state = 'idle';
        return { changed: false, settled: true, state: this.state };
      }
      if (dtSec <= 0) {
        return { changed: false, settled: false, state: this.state };
      }
      // Natural west-to-east spin of Earth as seen from space: sub-observer longitude moves westward.
      this.camera.centerLng = wrapLongitude(
        this.camera.centerLng - GLOBE_CAMERA.autoRotationDegPerSecond * dtSec,
      );
      return { changed: true, settled: false, state: this.state };
    }

    return {
      changed: false,
      settled: !this.isInteracting() && this.state !== 'pointer-candidate',
      state: this.state,
    };
  }
}
