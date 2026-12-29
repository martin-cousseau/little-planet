'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { CheckIcon } from '@/hud/icons';
import { audioEngine } from '@/lib/audio';
import { RedoIcon, UndoIcon } from '../shared/icons';
import type { WorldView } from '../shared/worldView';
import { BUILD_ZOOM, frameWorld, freeCenter } from './buildCamera';
import { BUILD_LEVELS, levelCenter } from './buildGrid';
import { settingOf, useBuildStore } from './buildStore';

const TOOL =
  'flex h-11 w-10 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-ink)] transition-colors enabled:hover:bg-[var(--lp-glass-wash)] disabled:cursor-default disabled:opacity-35 md:w-auto md:gap-1.5 md:px-3';

/** Written out next to the button, where there is a keyboard to press it on. */
function Keys({ children }: { children: string }) {
  return (
    <kbd className="hidden rounded-md bg-[var(--lp-glass-wash)] px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-[var(--lp-glass-muted)] md:inline pointer-coarse:hidden">
      {children}
    </kbd>
  );
}

export interface BuildToolbarProps {
  /** For bringing a floor into view. */
  view?: RefObject<WorldView | null>;
  /** The button that opens build mode. It is hidden meanwhile, and gets the focus back. */
  openerRef?: RefObject<HTMLElement | null>;
  /** Leaves build mode. What has been changed stays. */
  onClose: () => void;
}

/** Undo, redo, the four floors and the way out. */
export function BuildToolbar({ view, openerRef, onClose }: BuildToolbarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const canUndo = useBuildStore((state) => state.undoStack.length > 0);
  const canRedo = useBuildStore((state) => state.redoStack.length > 0);
  const level = useBuildStore((state) => state.level);
  const { undo, redo, setLevel } = useBuildStore.getState();

  // The keyboard goes in with the player, and back to the button they came from.
  useEffect(() => {
    const opener = openerRef?.current;
    ref.current?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if (!active || active === document.body) opener?.focus({ preventScroll: true });
    };
  }, [openerRef]);

  function show(id: string) {
    audioEngine.play('ui.inspectorTap');
    setLevel(id);
    const state = useBuildStore.getState();
    // The item in hand has gone there too, and the overlay keeps it in view.
    if (!view?.current || state.aim) return;
    const { grid } = settingOf(state).room;
    const width = window.innerWidth;
    const height = window.innerHeight;
    frameWorld(view.current, levelCenter(grid, id), freeCenter(width, height), BUILD_ZOOM);
  }

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label="Build"
      tabIndex={-1}
      className="lp-build-toolbar lp-glass-panel lp-arrive flex items-center rounded-full p-1 outline-none"
    >
      <button type="button" onClick={undo} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl/⌘ Z)" className={TOOL}>
        <UndoIcon size={17} />
        <Keys>⌘/Ctrl Z</Keys>
      </button>
      <button type="button" onClick={redo} disabled={!canRedo} aria-label="Redo" title="Redo (Shift Ctrl/⌘ Z)" className={TOOL}>
        <RedoIcon size={17} />
        <Keys>⇧ ⌘/Ctrl Z</Keys>
      </button>
      <div role="group" aria-label="Level" className="mx-0.5 flex min-w-0 flex-1 justify-center md:gap-1">
        {BUILD_LEVELS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === level}
            onClick={() => show(id)}
            className={`h-11 min-w-0 flex-1 rounded-full px-0.5 text-[12px] font-semibold tracking-[-0.02em] transition-colors max-[359px]:text-[11px] max-[359px]:tracking-[-0.04em] md:flex-none md:px-3.5 md:text-[13px] ${
              id === level
                ? 'bg-[var(--lp-glass-ink)]/16 text-[var(--lp-glass-ink)]'
                : 'text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={onClose}
        className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-[var(--lp-cream)] px-3 text-[13px] font-semibold text-[var(--lp-espresso)] hover:opacity-90 max-[359px]:w-11 max-[359px]:justify-center max-[359px]:px-0 sm:min-h-10 sm:px-4 pointer-coarse:min-h-11"
      >
        <CheckIcon size={15} />
        <span className="max-[359px]:sr-only">Done</span>
      </button>
    </div>
  );
}
