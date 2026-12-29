'use client';

import type { RefObject } from 'react';
import { audioEngine } from '@/lib/audio';
import { WarningIcon } from '../shared/icons';
import type { WorldView } from '../shared/worldView';
import { framePoint } from './buildCamera';
import { stuckIn, useBuildStore, worldCenterOf } from './buildStore';

/**
 * Points out items standing in blocked spots while nothing is selected or in hand.
 * Floors are painted without anything to select on the map, so it waits until that is done.
 * Takes the action card's place in the dock so the two never compete for room on a phone.
 */
export function StuckStrip({ view }: { view?: RefObject<WorldView | null> }) {
  const stuck = useBuildStore(stuckIn);
  const selectedKey = useBuildStore((state) => state.selectedKey);
  const arranging = useBuildStore((state) => state.brush === 'arrange');
  const holding = useBuildStore((state) => state.moving || state.selectedCatalogItemId !== null);

  if (!arranging || stuck.length === 0 || selectedKey !== null || holding) return null;

  const count = stuck.length;
  const summary = count === 1 ? '1 thing is stuck' : `${count} things are stuck`;

  function showFirst() {
    const first = stuck[0];
    if (!first) return;
    audioEngine.play('ui.inspectorTap');
    useBuildStore.getState().select(first.key);
    framePoint(view?.current, worldCenterOf(useBuildStore.getState().layout, first.key));
  }

  return (
    <section
      aria-label="Stuck items"
      data-stuck-strip=""
      className="lp-build-card lp-glass-panel lp-arrive flex items-center gap-2.5 rounded-[22px] py-1.5 pl-3.5 pr-1.5"
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#c45328] text-[#fff6e8]">
        <WarningIcon size={15} />
      </span>
      <p className="min-w-0 flex-1 text-[13.5px] font-semibold leading-snug tracking-[-0.01em]">
        {summary}
      </p>
      <button
        type="button"
        onClick={showFirst}
        className="flex h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-[var(--lp-live)] px-4 text-[13px] font-semibold text-[var(--lp-espresso)] transition-colors hover:opacity-90"
      >
        Show
      </button>
    </section>
  );
}
