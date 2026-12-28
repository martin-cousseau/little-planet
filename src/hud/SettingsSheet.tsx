'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { FeedbackModal } from '@/features/feedback';
import { ICON_BUTTON, QUIET, QUIET_BUTTON, SectionTitle } from '@/features/shared/ui';
import { audioEngine } from '@/lib/audio';
import type { ConnectionStatus } from '@/lib/realtime/presence';
import { signOut } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { AudioSettings } from './AudioSettings';
import { CloseIcon } from './icons';
import { PasskeySettings } from './PasskeySettings';

const LIVE_LABELS: Record<ConnectionStatus, string> = {
  connected: 'Live with your shared space.',
  connecting: 'Connecting to your shared space…',
  'offline-demo': 'Not connected to your shared space.',
  error: 'Your shared space can’t be reached right now.',
};

function AccountSettings({ signedIn }: { signedIn: boolean }) {
  const connectionStatus = useWorldStore((state) => state.connectionStatus);
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function leave() {
    setLeaving(true);
    setFailed(false);
    try {
      // Announces the change, and the app goes back to the sign-in screen.
      await signOut();
      useWorldStore.getState().clearBubbles();
    } catch {
      setFailed(true);
    } finally {
      setLeaving(false);
    }
  }

  return (
    <>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold">{signedIn ? 'Connected account' : 'Local preview'}</p>
          <p className={`mt-0.5 text-xs leading-relaxed ${QUIET}`}>
            {signedIn ? LIVE_LABELS[connectionStatus] : 'Nobody is signed in. Changes stay on this device.'}
          </p>
        </div>
        {signedIn && (
          <button type="button" onClick={() => void leave()} disabled={leaving} className={QUIET_BUTTON}>
            {leaving ? 'Signing out…' : 'Sign out'}
          </button>
        )}
      </div>
      {failed && (
        <p role="alert" className="mt-3 text-[13px] leading-relaxed text-[#f3b99d]">
          You’re still signed in. Check your connection and try again.
        </p>
      )}
    </>
  );
}

export function SettingsSheet({ onClose }: { onClose: () => void }) {
  const signedIn = useWorldStore((state) => state.userId !== null);
  const currentHubId = useWorldStore((state) => state.currentHubId);
  const dialogRef = useRef<HTMLElement>(null);
  const feedbackButtonRef = useRef<HTMLButtonElement>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  // The keyboard goes in with the player, and back to the button they came from.
  // That one loses the focus as soon as the HUD goes inert, so it is noted before.
  const [opener] = useState(() =>
    typeof document === 'undefined' ? null : document.activeElement,
  );
  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  // A soft drawer whisper as the sheet opens and closes.
  useEffect(() => {
    audioEngine.play('ui.drawerOpen');
    return () => void audioEngine.play('ui.drawerClose');
  }, []);

  useEffect(() => {
    if (feedbackOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [feedbackOpen, onClose]);

  const wasFeedbackOpenRef = useRef(false);
  useEffect(() => {
    if (wasFeedbackOpenRef.current && !feedbackOpen) {
      feedbackButtonRef.current?.focus({ preventScroll: true });
    }
    wasFeedbackOpenRef.current = feedbackOpen;
  }, [feedbackOpen]);

  const handleCloseFeedback = useCallback(() => {
    setFeedbackOpen(false);
  }, []);

  return (
    <>
      <div
        className="pointer-events-auto fixed inset-0 z-40 flex items-end justify-center md:justify-end"
        aria-hidden={feedbackOpen || undefined}
        inert={feedbackOpen || undefined}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label="Close settings backdrop"
          onClick={() => {
            if (!feedbackOpen) onClose();
          }}
          className="fixed inset-0 cursor-default bg-[#1a1310]/25"
        />
        <section
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Settings"
          className="lp-glass-panel lp-arrive relative flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-[26px] outline-none md:m-3.5 md:w-[380px] md:rounded-[26px]"
        >
          <div className="flex shrink-0 items-center gap-1 pb-1 pl-5 pr-3 pt-3">
            <h2 className="min-w-0 flex-1 text-[17px] font-semibold tracking-[-0.015em]">Settings</h2>
            <button type="button" onClick={onClose} aria-label="Close settings" className={ICON_BUTTON}>
              <CloseIcon />
            </button>
          </div>
          <div
            className="min-h-0 overflow-y-auto overscroll-contain px-5 [&>section:first-child>h3]:mt-3"
            style={{ paddingBottom: 'calc(var(--safe-bottom) + 20px)' }}
          >
            <section>
              <SectionTitle>Face ID and passkeys</SectionTitle>
              <PasskeySettings signedIn={signedIn} />
            </section>
            <section>
              <SectionTitle>Sound</SectionTitle>
              <AudioSettings />
            </section>
            <section>
              <SectionTitle>Feedback &amp; Bug Report</SectionTitle>
              <p className={`text-xs leading-relaxed ${QUIET}`}>
                Spot something off or have an idea? Send it straight to the Little Planet triage board.
              </p>
              <button
                ref={feedbackButtonRef}
                type="button"
                aria-haspopup="dialog"
                onClick={() => setFeedbackOpen(true)}
                className="lp-glass-pill mt-3 flex min-h-11 w-full items-center justify-center rounded-full px-4 py-2 text-[13px] font-semibold text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-bg-hover)]"
              >
                Report a bug or suggest a feature
              </button>
            </section>
            <section>
              <SectionTitle>Account</SectionTitle>
              <AccountSettings signedIn={signedIn} />
            </section>
          </div>
        </section>
      </div>
      <FeedbackModal open={feedbackOpen} onClose={handleCloseFeedback} hubId={currentHubId} />
    </>
  );
}
