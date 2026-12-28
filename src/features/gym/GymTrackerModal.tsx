'use client';

import { useLayoutEffect, useRef } from 'react';
import { GymTrackerScreen, type GymTrackerScreenProps } from './GymTrackerScreen';

export interface GymTrackerModalProps extends Omit<GymTrackerScreenProps, 'onClose'> {
  isOpen: boolean;
  onClose: () => void;
}

function OpenModal({ onClose, ...props }: Omit<GymTrackerModalProps, 'isOpen'>) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  // Closes before React removes the dialog, or the focus would not go back.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-label="Gym"
      onCancel={(event) => {
        // Escape. The parent decides, by setting isOpen.
        event.preventDefault();
        onClose();
      }}
      // Typing in here must not walk the avatar around the room.
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-[#14100E] p-0"
    >
      <GymTrackerScreen {...props} onClose={onClose} />
    </dialog>
  );
}

/**
 * The gym on top of the room. A native modal dialog sits above every layer of the
 * HUD, traps focus and gives it back on close. A workout in progress survives
 * closing, and is back when the gym opens again.
 */
export function GymTrackerModal({ isOpen, ...props }: GymTrackerModalProps) {
  return isOpen ? <OpenModal {...props} /> : null;
}
