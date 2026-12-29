'use client';

import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { findAssembly } from '@/engine/layout/definitions';
import type { StationId } from '@/engine/sunlitHubLevel';
import { audioEngine } from '@/lib/audio';
import { QUIET, QUIET_BUTTON } from '../shared/ui';
import { STATION_ACTIONS } from '../stations';
import { isObjectKey, levelOf, rowOf } from './arrange';
import { useBuildStore, type DeletionQuestion } from './buildStore';
import { findCatalogItem } from './catalog';
import type { LayoutContents } from './layoutCommit';

const nameOf = (layout: LayoutContents, key: string): string =>
  (isObjectKey(key) ? findAssembly(key.slice(2))?.label : findCatalogItem(rowOf(layout, key)?.catalog_item_id)?.label) ??
  'Something else';

/** "Desk lamp, Desk papers and 2 × Table lamp" */
function listOf(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const parts = [...counts].map(([name, count]) => (count > 1 ? `${count} × ${name}` : name));
  return parts.length < 2 ? parts.join() : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** What else will be different, in words. */
export function consequencesOf(layout: LayoutContents, { objectId, told }: Pick<DeletionQuestion, 'objectId' | 'told'>): string[] {
  const onMap = levelOf(layout, `a:${objectId}`) !== null;
  const station = findAssembly(objectId)?.station as StationId | undefined;
  const { label, panel } = station ? STATION_ACTIONS[station] : { label: '', panel: null };
  return [
    ...(told.childKeys.length > 0
      ? [`${listOf(told.childKeys.map((key) => nameOf(layout, key)))} will ${onMap ? 'move to' : 'stay in'} Stored.`] : []),
    ...(station
      ? [`The ${label} shortcut on the map will ${onMap ? 'disappear' : 'never come back'}; ${label} stays in ${
        panel === 'life' ? 'Life Hub' : 'the dock'}.`] : []),
  ];
}

const HINTS: Partial<Record<DeletionQuestion['status'], string>> = {
  checking: 'Checking the room…',
  offline: 'You’re offline. Deleting forever needs a connection, and nothing is kept for later.',
  preview: 'This is a preview on this device only, so there is no planet to delete it from.',
};

function openModal(dialog: HTMLDialogElement) {
  if (!dialog.open) dialog.showModal();
}

/** Asks before an object of the original map is gone for good, and says what else that means. */
function Question({ question }: { question: DeletionQuestion }) {
  const { objectId, status, problem, round } = question;
  const layout = useBuildStore((state) => state.layout);
  const { cancelDeletion, confirmDeletion, recheckDeletion, storeInstead } = useBuildStore.getState();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  const hintId = useId();
  const busy = status === 'deleting';
  const onMap = levelOf(layout, `a:${objectId}`) !== null;

  // The keyboard goes back to where it came from, or to the map if that is gone as well.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current!;
    // A browser may close it all the same. Then it is only over if it can still be cancelled.
    const onClose = () => {
      // The event can come late, and be about the time before this opening.
      if (dialog.open) return;
      cancelDeletion();
      if (useBuildStore.getState().deletion) openModal(dialog);
    };
    openModal(dialog);
    dialog.addEventListener('close', onClose);
    return () => {
      // Closing it here is no answer to the question.
      dialog.removeEventListener('close', onClose);
      dialog.close();
      const back = opener instanceof HTMLElement && opener.isConnected && opener !== document.body
        ? opener : document.querySelector<HTMLElement>('[data-build-surface]');
      back?.focus({ preventScroll: true });
    };
  }, [cancelDeletion]);

  // Whenever the question is new, the answer that changes nothing comes first.
  useLayoutEffect(() => {
    cancelRef.current?.focus({ preventScroll: true });
  }, [round]);
  useLayoutEffect(() => {
    if (busy) dialogRef.current?.focus({ preventScroll: true });
  }, [busy]);

  useEffect(() => {
    const recheck = () => void recheckDeletion();
    window.addEventListener('online', recheck);
    window.addEventListener('offline', recheck);
    return () => {
      window.removeEventListener('online', recheck);
      window.removeEventListener('offline', recheck);
    };
  }, [recheckDeletion]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancelDeletion();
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
      data-delete-dialog=""
      className="lp-delete-dialog"
      onKeyDown={onKeyDown}
      // The back button of a phone.
      onCancel={(event) => {
        event.preventDefault();
        cancelDeletion();
      }}
    >
      <div className="lp-delete-card lp-glass-panel lp-arrive">
        <h2 id={titleId} className="text-[18px] font-semibold leading-snug tracking-[-0.015em]">
          Delete {findAssembly(objectId)?.label} forever?
        </h2>
        <div id={textId} className="flex flex-col gap-2 text-[14px] leading-relaxed">
          <p>
            This is permanent for everyone on this planet. It can’t be undone, and nobody will ever be able to add it
            back, even after a reset.
          </p>
          {consequencesOf(layout, question).map((text) => <p key={text}>{text}</p>)}
        </div>
        <p id={hintId} role="status" className={`text-[13px] leading-snug empty:hidden ${QUIET}`}>{hint}</p>
        <p role="alert" className="text-[13px] font-medium leading-snug text-[#ffa595] empty:hidden">{problem}</p>
        <div className="mt-1 flex flex-wrap justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            onClick={cancelDeletion}
            className={`${QUIET_BUTTON} min-h-11 flex-1`}
          >
            Cancel
          </button>
          {onMap && (
            <button type="button" disabled={busy} onClick={storeInstead} className={`${QUIET_BUTTON} min-h-11 flex-1 whitespace-nowrap`}>
              Store instead
            </button>
          )}
          <button
            type="button"
            disabled={status !== 'ready'}
            aria-describedby={hint && hintId}
            onClick={() => {
              audioEngine.play('ui.inspectorTap');
              void confirmDeletion();
            }}
            className="flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-full bg-[#d9705f] px-4 text-[13px] font-semibold text-[#2a1310] transition-opacity enabled:hover:opacity-90 disabled:cursor-default disabled:opacity-45 max-sm:basis-full"
          >
            {busy ? 'Deleting…' : 'Delete forever'}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function DeleteForeverDialog() {
  const question = useBuildStore((state) => state.deletion);
  return question && <Question key={question.objectId} question={question} />;
}
