'use client';

import { PinIcon } from '@/hud/icons';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { useFeatureUi } from '../shared/featureUi';
import { usePinStore } from './pinStore';

/** Same round glass pill as the Mood, Settings and Chat buttons stacked with it. */
const CORNER_BUTTON =
  'lp-glass-pill pointer-events-auto relative flex h-12 w-12 items-center justify-center rounded-full transition-colors hover:bg-[var(--lp-glass-bg-hover)] aria-pressed:border-[var(--lp-glass-border-focus)] aria-pressed:bg-[var(--lp-glass-bg-hover)]';

/**
 * Bottom-right corner Pin button, mounted directly above the Mood button.
 * Toggles placement mode for dropping a 24h pinned note anywhere on the map.
 */
export function PinHudButton() {
  const placementMode = usePinStore((state) => state.placementMode);

  function togglePinPlacement() {
    const store = usePinStore.getState();
    if (store.placementMode) {
      store.exitPlacementMode();
      return;
    }
    useFeatureUi.getState().close();
    useWorldStore.getState().setActiveSheet('none');
    useTasksStore.getState().setQuickAddOpen(false);
    store.enterPlacementMode();
  }

  return (
    <button
      type="button"
      data-testid="pin-note-button"
      onClick={togglePinPlacement}
      aria-pressed={placementMode}
      aria-label={placementMode ? 'Cancel pinning a 24h note' : 'Pin a 24h note'}
      title="Pin a 24h note"
      className={CORNER_BUTTON}
    >
      <PinIcon size={20} />
    </button>
  );
}
