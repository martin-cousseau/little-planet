import { useEffect } from 'react';
import { useBuildStore } from './buildStore';

/** Along the axes of the floor: right and down lead towards the viewer. */
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1],
};

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]') !== null);

/** Whether Enter belongs to what has the focus. */
const isControl = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest('button, a[href], [role="button"], [role="tab"]') !== null;

/** What a key does in build mode. True if it did something, so that nobody else gets it. */
function handleKey(event: KeyboardEvent, onClose: () => void): boolean {
  const store = useBuildStore.getState();
  const typing = isTyping(event.target);
  if (event.key === 'Escape') {
    if (typing) (event.target as HTMLElement).blur();
    else if (!store.stepBack()) onClose();
    return true;
  }
  if (typing || event.altKey) return false;

  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) {
    if (key === 'z') (event.shiftKey ? store.redo : store.undo)();
    else if (key === 'y' && event.ctrlKey) store.redo();
    else return false;
    return true;
  }
  const arrow = ARROWS[event.key];
  if (arrow) return store.nudge(...arrow);
  if (key === 'r' && !event.repeat) return store.rotate();
  if (key === 'enter' && !event.repeat && !isControl(event.target)) {
    const holding = store.moving || store.selectedCatalogItemId !== null;
    if (holding) store.confirm();
    return holding;
  }
  if ((key === 'delete' || key === 'backspace') && !event.repeat) return store.removeSelected();
  return false;
}

/** The keyboard in build mode. It comes before the keys that walk. */
export function useBuildKeys(onClose: () => void): void {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      // A dialog on top, such as the daily check-in, keeps its keys.
      if (event.target instanceof HTMLElement && event.target.closest('dialog, [aria-modal="true"]')) return;
      // The focus can be lost for a moment. Nothing may change behind a confirmation dialog either way.
      const { deletion, resetPrompt } = useBuildStore.getState();
      if (deletion || resetPrompt) return;
      if (!handleKey(event, onClose)) return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [onClose]);
}
