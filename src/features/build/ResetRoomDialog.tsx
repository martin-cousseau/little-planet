'use client';

import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { audioEngine } from '@/lib/audio';
import { QUIET, QUIET_BUTTON } from '../shared/ui';
import { useBuildStore, type ResetQuestion } from './buildStore';

const HINTS: Partial<Record<ResetQuestion['status'], string>> = {
  offline: 'You’re offline. Resetting the room needs a connection, and nothing is kept for later.',
  preview: 'This is a preview on this device only, so there is no saved room to reset.',
};

function openModal(dialog: HTMLDialogElement) {
  if (!dialog.open) dialog.showModal();
}

function Prompt({ prompt }: { prompt: ResetQuestion }) {
  const { status, problem, round } = prompt;
  const { cancelReset, confirmReset, recheckReset } = useBuildStore.getState();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  const hintId = useId();
  const busy = status === 'resetting';

  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current!;
    const onClose = () => {
      if (dialog.open) return;
      cancelReset();
      if (useBuildStore.getState().resetPrompt) openModal(dialog);
    };
    openModal(dialog);
    dialog.addEventListener('close', onClose);
    return () => {
      dialog.removeEventListener('close', onClose);
      dialog.close();
      const back = opener instanceof HTMLElement && opener.isConnected && opener !== document.body
        ? opener : document.querySelector<HTMLElement>('[data-build-surface]');
      back?.focus({ preventScroll: true });
    };
  }, [cancelReset]);

  // Initial focus stays on the safe Cancel option.
  useLayoutEffect(() => {
    cancelRef.current?.focus({ preventScroll: true });
  }, [round]);
  useLayoutEffect(() => {
    if (busy) dialogRef.current?.focus({ preventScroll: true });
  }, [busy]);

  useEffect(() => {
    const recheck = () => recheckReset();
    window.addEventListener('online', recheck);
    window.addEventListener('offline', recheck);
    return () => {
      window.removeEventListener('online', recheck);
      window.removeEventListener('offline', recheck);
    };
  }, [recheckReset]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancelReset();
  }

  const hint = HINTS[status];
  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={textId}
      aria-busy={busy}
      tabIndex={-1}
      data-reset-dialog=""
      className="lp-delete-dialog"
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        cancelReset();
      }}
    >
      <div className="lp-delete-card lp-glass-panel lp-arrive">
        <h2 id={titleId} className="text-[18px] font-semibold leading-snug tracking-[-0.015em]">
          Reset room to default?
        </h2>
        <div id={textId} className="flex flex-col gap-2 text-[14px] leading-relaxed">
          <p>
            Original objects return to their default positions. If their default host was deleted forever,
            they stay in Stored. Placed catalog furniture will move to Stored.
            Floors, railings, half walls, stairs and the lounge platform return to their original layout.
          </p>
          <p>
            Objects you deleted forever will never come back.
          </p>
        </div>
        <p id={hintId} role="status" className={`text-[13px] leading-snug empty:hidden ${QUIET}`}>{hint}</p>
        <p role="alert" className="text-[13px] font-medium leading-snug text-[#ffa595] empty:hidden">{problem}</p>
        <div className="mt-1 flex flex-wrap justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            onClick={cancelReset}
            className={`${QUIET_BUTTON} min-h-11 flex-1`}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={status !== 'ready'}
            aria-describedby={hint && hintId}
            onClick={() => {
              audioEngine.play('ui.inspectorTap');
              void confirmReset();
            }}
            className="flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-full bg-[#d9705f] px-4 text-[13px] font-semibold text-[#2a1310] transition-opacity enabled:hover:opacity-90 disabled:cursor-default disabled:opacity-45"
          >
            {busy ? 'Resetting…' : 'Reset room'}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function ResetRoomDialog() {
  const prompt = useBuildStore((state) => state.resetPrompt);
  return prompt && <Prompt prompt={prompt} />;
}
