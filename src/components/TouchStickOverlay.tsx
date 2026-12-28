'use client';

import { useEffect, useState, type PointerEvent } from 'react';
import {
  STICK_DEADZONE_PX, STICK_MAX_RADIUS_PX, type StickVisual, type UnifiedMovementController,
} from '@/engine/input/stickController';

interface TouchStickOverlayProps {
  controller: UnifiedMovementController;
  /** Canvas-local CSS coordinates. Defaults to the controller's tap callback. */
  onTap?: (x: number, y: number) => void;
  allowMouse?: boolean;
  className?: string;
}

function localSample(event: PointerEvent<HTMLDivElement>) {
  const bounds = event.currentTarget.getBoundingClientRect();
  return {
    pointerId: event.pointerId, timeMs: event.timeStamp,
    clientX: event.clientX - bounds.left, clientY: event.clientY - bounds.top,
  };
}

function editable(target: EventTarget | null) {
  return target instanceof HTMLElement &&
    (target.isContentEditable || !!target.closest('input, textarea, select, [role="textbox"]'));
}

/** The upward chevron, turned clockwise into each screen direction. */
const CHEVRONS = [
  { x: 0, y: -1, turn: 0 },
  { x: 1, y: 0, turn: 90 },
  { x: 0, y: 1, turn: 180 },
  { x: -1, y: 0, turn: 270 },
];

/** cos 67.5°. A straight push lights one chevron, a diagonal push the two beside it. */
const LIT_COSINE = Math.cos((3 * Math.PI) / 8);

/**
 * The floating stick, drawn as clear glass so that the art under the thumb stays visible.
 * The ring must not blur what is behind it. Only the knob does.
 */
export function StickGhost({ stick }: { stick: Readonly<StickVisual> }) {
  const push = Math.hypot(stick.offsetX, stick.offsetY);
  return (
    <div style={{
      pointerEvents: 'none', position: 'absolute', borderRadius: '50%', boxSizing: 'border-box',
      left: stick.originX, top: stick.originY, transform: 'translate(-50%, -50%)',
      width: 2 * STICK_MAX_RADIUS_PX, height: 2 * STICK_MAX_RADIUS_PX,
      background: 'rgba(28, 21, 19, 0.10)', border: '1px solid rgba(255, 248, 238, 0.16)',
    }}>
      <div style={{
        position: 'absolute', left: '50%', top: '50%', width: 42, height: 42, borderRadius: '50%',
        boxSizing: 'border-box',
        transform: `translate(-50%, -50%) translate(${stick.offsetX}px, ${stick.offsetY}px)`,
        background: 'rgba(255, 248, 238, 0.18)', border: '1px solid rgba(255, 248, 238, 0.28)',
        WebkitBackdropFilter: 'blur(4px)', backdropFilter: 'blur(4px)',
      }} />
      {/* Just outside the ring, where a full push carries the knob up to them. Drawn after
          the knob, so that its blur never smears the one it covers. */}
      <svg
        viewBox="-56 -56 112 112"
        style={{
          position: 'absolute', inset: -1, overflow: 'visible',
          // A hairline of shade, or the arrows disappear against a cream wall.
          filter: 'drop-shadow(0 0 1px rgba(28, 21, 19, 0.35))',
        }}
        fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
      >
        {CHEVRONS.map(({ x, y, turn }) => {
          const lit = push > STICK_DEADZONE_PX &&
            (stick.offsetX * x + stick.offsetY * y) / push > LIT_COSINE;
          return (
            <path
              key={turn} d="m-6 -64 6 -6 6 6" transform={`rotate(${turn})`}
              stroke={`rgba(255, 248, 238, ${lit ? 0.45 : 0.22})`}
              style={{ transition: 'stroke 140ms ease-out' }}
            />
          );
        })}
      </svg>
    </div>
  );
}

/** Position over the canvas inside the renderer's gestureTarget, below interactive HUD controls. */
export function TouchStickOverlay({ controller, onTap, allowMouse = false, className }: TouchStickOverlayProps) {
  const [stick, setStick] = useState<Readonly<StickVisual> | null>(null);
  useEffect(() => {
    function keyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
      if (controller.onKeyDown(event.code || event.key, editable(event.target))) event.preventDefault();
    }
    function keyUp(event: KeyboardEvent) {
      if (controller.onKeyUp(event.code || event.key) && !editable(event.target)) event.preventDefault();
    }
    function reset() {
      controller.onBlur();
      setStick(null);
    }
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', reset);
      controller.onBlur();
    };
  }, [controller]);

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (controller.onPointerCancel(event.pointerId)) setStick(null);
  }

  return (
    <div
      aria-hidden="true"
      className={className}
      style={{ position: 'absolute', inset: 0, touchAction: 'none', userSelect: 'none' }}
      onPointerDown={event => {
        if (event.pointerType === 'mouse' && (!allowMouse || event.button !== 0)) return;
        if (!event.isPrimary) {
          // A second finger belongs to pinch zoom, never a delayed walk command.
          const active = controller.activePointerId;
          if (active !== undefined) controller.onPointerCancel(active);
          setStick(null);
          return;
        }
        if (controller.onPointerDown(localSample(event))) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (controller.onPointerMove(localSample(event))) setStick(controller.stick);
      }}
      onPointerUp={event => {
        if (controller.onPointerUp(localSample(event), onTap)) setStick(null);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
    >
      {stick && <StickGhost stick={stick} />}
    </div>
  );
}
