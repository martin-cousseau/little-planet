import { describe, expect, it } from 'vitest';
import { clampZoom, GLOBE_CAMERA, GlobeCameraController } from '../camera';

describe('GlobeCameraController', () => {
  it('rotates in the natural drag direction, clamps latitude, and detects taps below threshold', () => {
    const ctrl = new GlobeCameraController({ centerLat: 0, centerLng: 0, zoom: 1 });

    // Tap below dragThresholdPx (6px) does not move camera and returns tap coordinates.
    ctrl.pointerDown(1, 200, 200, 100);
    const smallMove = ctrl.pointerMove(1, 203, 202, 116, 200);
    expect(smallMove.moved).toBe(false);
    expect(ctrl.getState()).toBe('pointer-candidate');
    const tapResult = ctrl.pointerUp(1, 203, 202, 130);
    expect(tapResult.tap).toEqual({ x: 203, y: 202 });
    expect(ctrl.getCamera().centerLng).toBe(0);

    // Drag right (+X) moves western longitudes into view (centerLng decreases).
    // Drag down (+Y) moves northern latitudes into view (centerLat increases).
    ctrl.pointerDown(2, 200, 200, 200);
    const dragMove = ctrl.pointerMove(2, 260, 240, 216, 200);
    expect(dragMove.moved).toBe(true);
    expect(ctrl.getState()).toBe('dragging');
    expect(ctrl.getCamera().centerLng).toBeLessThan(0);
    expect(ctrl.getCamera().centerLat).toBeGreaterThan(0);

    // Extreme downward drag clamps cleanly at +maxLatitude (85°).
    ctrl.pointerMove(2, 260, 2000, 232, 200);
    expect(ctrl.getCamera().centerLat).toBe(GLOBE_CAMERA.maxLatitude);

    // Extreme upward drag clamps cleanly at -maxLatitude (-85°).
    ctrl.pointerMove(2, 260, -2000, 248, 200);
    expect(ctrl.getCamera().centerLat).toBe(-GLOBE_CAMERA.maxLatitude);

    const endDrag = ctrl.pointerUp(2, 260, -2000, 260);
    expect(endDrag.tap).toBeNull();
  });

  it('clamps zoom across zoomBy, wheelZoom, and clampZoom', () => {
    expect(clampZoom(0.1)).toBe(GLOBE_CAMERA.minZoom);
    expect(clampZoom(99)).toBe(GLOBE_CAMERA.maxZoom);
    expect(clampZoom(Number.NaN)).toBe(GLOBE_CAMERA.defaultZoom);

    const ctrl = new GlobeCameraController({ zoom: 1 });
    ctrl.zoomBy(10, 100);
    expect(ctrl.getCamera().zoom).toBe(GLOBE_CAMERA.maxZoom);

    ctrl.zoomBy(0.01, 200);
    expect(ctrl.getCamera().zoom).toBe(GLOBE_CAMERA.minZoom);

    ctrl.wheelZoom(-180, 300);
    expect(ctrl.getCamera().zoom).toBeGreaterThan(GLOBE_CAMERA.minZoom);

    ctrl.wheelZoom(180, 400);
    expect(ctrl.getCamera().zoom).toBeCloseTo(GLOBE_CAMERA.minZoom, 4);
  });

  it('handles two-pointer pinch lifecycle without jumping or emitting phantom taps', () => {
    const ctrl = new GlobeCameraController({ centerLat: 10, centerLng: 20, zoom: 1 });

    ctrl.pointerDown(1, 100, 200, 100);
    ctrl.pointerDown(2, 200, 200, 110);
    expect(ctrl.getState()).toBe('pinching');
    expect(ctrl.isInteracting()).toBe(true);

    // Spread fingers from 100px apart to 200px apart -> zoom doubles to 2.
    ctrl.pointerMove(2, 300, 200, 130, 200);
    expect(ctrl.getCamera().zoom).toBeCloseTo(2, 5);

    // Lifting one finger transitions back to dragging without resetting zoom or jumping.
    const up1 = ctrl.pointerUp(2, 300, 200, 150);
    expect(up1.tap).toBeNull();
    expect(ctrl.getState()).toBe('dragging');
    expect(ctrl.getCamera().zoom).toBeCloseTo(2, 5);

    // Lifting the final finger after a pinch must NOT fire a tap.
    const up2 = ctrl.pointerUp(1, 100, 200, 170);
    expect(up2.tap).toBeNull();
    expect(ctrl.isInteracting()).toBe(false);
  });

  it('applies frame-rate-independent inertia decay and settles cleanly', () => {
    const ctrl = new GlobeCameraController({ centerLat: 0, centerLng: 0, zoom: 1 });

    ctrl.pointerDown(1, 200, 200, 0);
    ctrl.pointerMove(1, 240, 200, 16, 200);
    ctrl.pointerMove(1, 290, 200, 32, 200);
    ctrl.pointerUp(1, 290, 200, 40);

    expect(ctrl.getState()).toBe('inertia');
    const lngAtRelease = ctrl.getCamera().centerLng;

    // Step in 16ms increments; velocity decays and settles into settled-pause.
    let now = 40;
    let movedDuringInertia = false;
    for (let i = 0; i < 120; i += 1) {
      now += 16;
      const res = ctrl.step(now);
      if (ctrl.getCamera().centerLng !== lngAtRelease) {
        movedDuringInertia = true;
      }
      if (res.state === 'settled-pause') break;
    }

    expect(movedDuringInertia).toBe(true);
    expect(ctrl.getState()).toBe('settled-pause');
  });

  it('cancels gestures cleanly on pointerCancel and disableInteraction', () => {
    const ctrl = new GlobeCameraController({ centerLat: 0, centerLng: 0, zoom: 1 });
    ctrl.pointerDown(1, 100, 100, 0);
    ctrl.pointerMove(1, 150, 100, 16, 200);
    expect(ctrl.isInteracting()).toBe(true);

    ctrl.pointerCancel(1, 32);
    expect(ctrl.isInteracting()).toBe(false);
    expect(ctrl.getState()).toBe('settled-pause');

    // Re-start drag then disable interactions mid-gesture.
    ctrl.pointerDown(2, 100, 100, 100);
    ctrl.pointerMove(2, 140, 100, 116, 200);
    ctrl.setInteractionEnabled(false, 120);
    expect(ctrl.isInteracting()).toBe(false);
    expect(ctrl.getState()).toBe('settled-pause');
  });

  it('pauses auto-rotation after interaction, resumes after resumeDelayMs, and honors reduced motion', () => {
    const ctrl = new GlobeCameraController({ centerLat: 0, centerLng: 0, zoom: 1 });
    expect(ctrl.getState()).toBe('auto-rotate');

    // Initial tick initializes clock, subsequent tick advances auto-rotation.
    ctrl.step(1000);
    const step1 = ctrl.step(1050);
    expect(step1.changed).toBe(true);
    // 50ms at 2.2 deg/s = 0.11 deg westward.
    expect(ctrl.getCamera().centerLng).toBeCloseTo(-0.11, 5);

    // Frame delta > maxFrameDeltaMs (50ms) is capped to prevent post-background jump.
    const lngBeforeJump = ctrl.getCamera().centerLng;
    ctrl.step(6050);
    expect(Math.abs(ctrl.getCamera().centerLng - lngBeforeJump)).toBeCloseTo(0.11, 5);

    // Zoom pauses auto-rotation into settled-pause until resumeDelayMs elapses.
    ctrl.zoomBy(1.1, 7000);
    expect(ctrl.getState()).toBe('settled-pause');
    ctrl.step(7000 + GLOBE_CAMERA.resumeDelayMs - 100);
    expect(ctrl.getState()).toBe('settled-pause');

    ctrl.step(7000 + GLOBE_CAMERA.resumeDelayMs + 50);
    expect(ctrl.getState()).toBe('auto-rotate');

    // Reduced motion halts auto-rotation and stops inertia/animation immediately.
    ctrl.setReducedMotion(true);
    expect(ctrl.getState()).toBe('idle');
    const frozenLng = ctrl.getCamera().centerLng;
    ctrl.step(20_000);
    expect(ctrl.getCamera().centerLng).toBe(frozenLng);
    expect(ctrl.isActiveAnimation()).toBe(false);
  });

  it('accurately reports isSpinning() and isAtRest() across every motion state', () => {
    const ctrl = new GlobeCameraController({ centerLat: 0, centerLng: 0, zoom: 1 });

    // Default auto-rotate -> spinning, not animating, not at rest.
    expect(ctrl.getState()).toBe('auto-rotate');
    expect(ctrl.isSpinning()).toBe(true);
    expect(ctrl.isAnimating()).toBe(false);
    expect(ctrl.isAtRest()).toBe(false);

    // Pause auto-rotate -> idle (at rest).
    ctrl.setAutoRotate(false);
    expect(ctrl.getState()).toBe('idle');
    expect(ctrl.isSpinning()).toBe(false);
    expect(ctrl.isAnimating()).toBe(false);
    expect(ctrl.isAtRest()).toBe(true);

    // Re-enable auto-rotate -> spinning again.
    ctrl.setAutoRotate(true);
    expect(ctrl.getState()).toBe('auto-rotate');
    expect(ctrl.isSpinning()).toBe(true);
    expect(ctrl.isAnimating()).toBe(false);
    expect(ctrl.isAtRest()).toBe(false);

    // Pointer down -> pointer-candidate (neither spinning, animating, nor at rest).
    ctrl.pointerDown(1, 200, 200, 100);
    expect(ctrl.getState()).toBe('pointer-candidate');
    expect(ctrl.hasActivePointers()).toBe(true);
    expect(ctrl.isSpinning()).toBe(false);
    expect(ctrl.isAnimating()).toBe(false);
    expect(ctrl.isAtRest()).toBe(false);

    // Drag past threshold -> dragging (spinning).
    ctrl.pointerMove(1, 250, 200, 116, 200);
    ctrl.pointerMove(1, 310, 200, 132, 200);
    expect(ctrl.getState()).toBe('dragging');
    expect(ctrl.isSpinning()).toBe(true);
    expect(ctrl.isAnimating()).toBe(false);
    expect(ctrl.isAtRest()).toBe(false);

    // Release with velocity -> inertia (spinning).
    ctrl.pointerUp(1, 310, 200, 140);
    expect(ctrl.getState()).toBe('inertia');
    expect(ctrl.hasActivePointers()).toBe(false);
    expect(ctrl.isSpinning()).toBe(true);
    expect(ctrl.isAnimating()).toBe(false);
    expect(ctrl.isAtRest()).toBe(false);

    // Settle from inertia -> settled-pause (at rest).
    let now = 140;
    for (let i = 0; i < 120; i += 1) {
      now += 16;
      if (ctrl.step(now).state === 'settled-pause') break;
    }
    expect(ctrl.getState()).toBe('settled-pause');
    expect(ctrl.isSpinning()).toBe(false);
    expect(ctrl.isAnimating()).toBe(false);
    expect(ctrl.isAtRest()).toBe(true);

    // Programmatic focus animation -> animating (not spinning, not at rest).
    ctrl.focusOn({ lat: 20, lng: 30 }, { animate: true }, now);
    expect(ctrl.getState()).toBe('animating');
    expect(ctrl.isSpinning()).toBe(false);
    expect(ctrl.isAnimating()).toBe(true);
    expect(ctrl.isAtRest()).toBe(false);

    // Suspended (hidden tab) -> neither spinning, animating, nor at rest.
    ctrl.setSuspended(true, now + 100);
    expect(ctrl.getState()).toBe('suspended');
    expect(ctrl.isSpinning()).toBe(false);
    expect(ctrl.isAnimating()).toBe(false);
    expect(ctrl.isAtRest()).toBe(false);
  });
});
