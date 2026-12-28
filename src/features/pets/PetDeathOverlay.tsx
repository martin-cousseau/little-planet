'use client';

import { forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react';
import type { PetAnchor, PetDeathStage } from '@/engine/types';
import { PetReaperSequence, ReaperStormVignette } from './PetReaperOverlay';

export interface PetDeathOverlayHandle {
  /** Called directly inside IsoRenderer's RAF frame — updates DOM transforms with zero React re-renders. */
  updateAnchors(anchors: readonly PetAnchor[]): void;
  /** Called only when a pet enters/advances/completes a death stage (empty 99.9% of the time). */
  setDeathStages(stages: Record<string, PetDeathStage>): void;
}

function pickVignetteStage(stages: Record<string, PetDeathStage>): PetDeathStage | null {
  const values = Object.values(stages);
  if (values.includes('lightning')) return 'lightning';
  if (values.includes('reaper')) return 'reaper';
  if (values.includes('portal_descent')) return 'portal_descent';
  return null;
}

function applyAnchorTransform(element: HTMLElement, anchor: PetAnchor): void {
  element.style.transform = `translate3d(${anchor.groundScreenX.toFixed(1)}px, ${anchor.groundScreenY.toFixed(1)}px, 0) scale(${anchor.zoom.toFixed(4)})`;
}

/**
 * Non-interactive (`pointer-events-none`) DOM overlay for the 3-stage Lightning + Grim Reaper
 * hell-portal death sequence. Pinned directly to `IsoRenderer`'s CSS-pixel `PetAnchor` coordinates
 * with zero per-frame React re-renders, and returns `null` when no pet is dying.
 */
export const PetDeathOverlay = forwardRef<PetDeathOverlayHandle>(function PetDeathOverlay(_props, ref) {
  const [stages, setStages] = useState<Record<string, PetDeathStage>>({});
  const elementsRef = useRef(new Map<string, HTMLElement>());
  const latestAnchorsRef = useRef(new Map<string, PetAnchor>());

  const register = useCallback((petId: string, element: HTMLElement | null) => {
    if (element) {
      elementsRef.current.set(petId, element);
      const cached = latestAnchorsRef.current.get(petId);
      if (cached) applyAnchorTransform(element, cached);
    } else {
      elementsRef.current.delete(petId);
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      updateAnchors(anchors) {
        const latest = latestAnchorsRef.current;
        latest.clear();
        for (const anchor of anchors) {
          latest.set(anchor.petId, anchor);
          const element = elementsRef.current.get(anchor.petId);
          if (element) applyAnchorTransform(element, anchor);
        }
      },
      setDeathStages(next) {
        setStages(next);
      },
    }),
    [],
  );

  const dyingEntries = Object.entries(stages).filter(
    ([, stage]) => stage !== 'alive' && stage !== 'gone',
  );
  if (dyingEntries.length === 0) return null;

  const vignetteStage = pickVignetteStage(stages);

  return (
    <>
      <ReaperStormVignette stage={vignetteStage} />
      <div
        data-testid="pet-death-overlay"
        className="pointer-events-none absolute inset-0 z-[2] overflow-hidden"
      >
        {dyingEntries.map(([petId, stage]) => (
          <div
            key={petId}
            ref={(element) => register(petId, element)}
            data-pet-id={petId}
            data-death-stage={stage}
            className="pointer-events-none absolute left-0 top-0"
            style={{ transformOrigin: '0 0' }}
          >
            <PetReaperSequence stage={stage} />
          </div>
        ))}
      </div>
    </>
  );
});
