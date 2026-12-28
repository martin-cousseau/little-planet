'use client';

import { useEffect, useState, type PointerEvent } from 'react';
import {
  STICK_MAX_RADIUS_PX, type StickVisual, type UnifiedMovementController,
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
      {stick && (
        <div style={{
          pointerEvents: 'none', position: 'absolute', borderRadius: '50%',
          left: stick.originX, top: stick.originY, transform: 'translate(-50%, -50%)',
          width: 2 * STICK_MAX_RADIUS_PX, height: 2 * STICK_MAX_RADIUS_PX,
          background: 'rgba(29,22,19,0.28)', backdropFilter: 'blur(6px)',
          boxShadow: 'inset 0 0 0 1px #fff3dc66, 0 4px 18px #24161322',
        }}>
          <div style={{
            position: 'absolute', left: '50%', top: '50%', width: 42, height: 42, borderRadius: '50%',
            transform: `translate(-50%, -50%) translate(${stick.offsetX}px, ${stick.offsetY}px)`,
            background: 'rgba(29,22,19,0.78)', boxShadow: 'inset 0 0 0 2px #fff3dc99, 0 3px 8px #23181244',
          }} />
        </div>
      )}
    </div>
  );
}
