'use client';

import { useCallback, useEffect, useState } from 'react';
import { TrashIcon } from '@/features/shared/icons';
import { DeleteButton, PRIMARY_BUTTON, QUIET, QUIET_BUTTON } from '@/features/shared/ui';
import { RequestError } from '@/lib/supabase/client';
import {
  listPasskeys,
  removePasskey,
  runPasskey,
  type PasskeyCredential,
} from '@/lib/supabase/passkeys';
import { FaceIcon } from './icons';
import { usePasskeyOptions } from './usePasskeyOptions';

type Task = 'idle' | 'registering' | 'removing';
type Feedback = { tone: 'success' | 'error'; text: string };
type PasskeyList = PasskeyCredential[] | 'loading' | 'failed';

const TEXT = `text-[13px] leading-relaxed ${QUIET}`;
const SESSION_ENDED = 'Your session has ended. Sign out, then sign in again.';

const addedAt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

function isSessionEnded(error: unknown): boolean {
  return error instanceof RequestError && error.status === 401;
}

function registrationError(error: unknown): string {
  if (isSessionEnded(error)) return SESSION_ENDED;
  // The names that WebAuthn gives to a passkey that already exists, and to a closed prompt.
  const name = error instanceof Error ? error.name : '';
  if (name === 'InvalidStateError') return 'This device already has a passkey for your account.';
  if (name === 'NotAllowedError') return 'Face ID was cancelled or timed out. Try again.';
  return 'The passkey wasn’t added. Check your connection and try again.';
}

function PasskeyRows({
  passkeys, onRemove, onRetry,
}: {
  passkeys: PasskeyList;
  onRemove: (id: string) => void;
  onRetry: () => void;
}) {
  if (passkeys === 'loading') return <p className={TEXT}>Loading your passkeys…</p>;
  if (passkeys === 'failed') {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className={TEXT}>Your passkeys couldn’t be loaded.</p>
        <button type="button" onClick={onRetry} className={QUIET_BUTTON}>
          Reload
        </button>
      </div>
    );
  }
  if (passkeys.length === 0) return <p className={TEXT}>No passkeys yet.</p>;
  return (
    <ul aria-label="Registered passkeys" className="divide-y divide-[var(--lp-glass-border)]">
      {passkeys.map(({ credential_id: id, created_at: createdAt }) => {
        const added = addedAt.format(new Date(createdAt));
        return (
          <li key={id} className="flex min-h-12 items-center gap-3">
            <FaceIcon size={18} />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-semibold">Passkey</span>
              <span className={`block truncate text-xs ${QUIET}`}>Added {added}</span>
            </span>
            <DeleteButton
              label={`Remove passkey added ${added}`}
              icon={<TrashIcon size={16} />}
              onDelete={() => onRemove(id)}
            />
          </li>
        );
      })}
    </ul>
  );
}

/** Adds, lists and removes the passkeys of whoever is signed in. */
function PasskeyManager() {
  const { readiness, takeFresh, renew } = usePasskeyOptions('register', true);
  const [passkeys, setPasskeys] = useState<PasskeyList>('loading');
  const [task, setTask] = useState<Task>('idle');
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const loadPasskeys = useCallback(
    () => listPasskeys().then(setPasskeys, () => setPasskeys('failed')),
    [],
  );
  useEffect(() => {
    void loadPasskeys();
  }, [loadPasskeys]);

  async function register() {
    if (task !== 'idle') return;
    const options = takeFresh();
    if (!options) {
      setFeedback({ tone: 'error', text: 'That took a while, so Face ID was refreshed. Tap once more.' });
      return;
    }
    setTask('registering');
    setFeedback(null);
    try {
      // Nothing may be awaited before this, or Safari no longer counts it as part of the tap.
      await runPasskey('register', options);
      setFeedback({ tone: 'success', text: 'Done. You can now sign in with Face ID on this device.' });
      await loadPasskeys();
    } catch (error) {
      setFeedback({ tone: 'error', text: registrationError(error) });
    } finally {
      setTask('idle');
      renew();
    }
  }

  async function remove(id: string) {
    if (task !== 'idle') return;
    setTask('removing');
    setFeedback(null);
    try {
      setPasskeys(await removePasskey(id));
      setFeedback({ tone: 'success', text: 'Passkey removed.' });
      // The prepared options still exclude the passkey that is now gone.
      renew();
    } catch (error) {
      setFeedback({
        tone: 'error',
        text: isSessionEnded(error) ? SESSION_ENDED : 'The passkey wasn’t removed. Try again.',
      });
    } finally {
      setTask('idle');
    }
  }

  return (
    <div className="space-y-3">
      <p className={TEXT}>Skip the email code next time. You can always go back to it.</p>
      {readiness === 'unsupported' ? (
        <p className={TEXT}>
          Face ID and passkeys aren’t available in this browser. Open Little Planet on a device with
          Face ID, Touch ID or a screen lock to add one.
        </p>
      ) : readiness === 'failed' ? (
        <div className="flex items-center justify-between gap-3">
          <p className={TEXT}>Face ID couldn’t be prepared.</p>
          <button type="button" onClick={renew} className={QUIET_BUTTON}>
            Try again
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void register()}
          disabled={readiness !== 'ready' || task !== 'idle'}
          aria-busy={task === 'registering'}
          className={`${PRIMARY_BUTTON} w-full`}
        >
          <FaceIcon size={18} />
          {task === 'registering' ? 'Waiting for Face ID…' : 'Register Face ID / Passkey'}
        </button>
      )}
      {feedback && (
        <p
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={`text-[13px] leading-relaxed ${
            feedback.tone === 'error' ? 'text-[#f3b99d]' : 'text-[var(--lp-live)]'
          }`}
        >
          {feedback.text}
        </p>
      )}
      <PasskeyRows
        passkeys={passkeys}
        onRemove={(id) => void remove(id)}
        onRetry={() => {
          setPasskeys('loading');
          void loadPasskeys();
        }}
      />
    </div>
  );
}

export function PasskeySettings({ signedIn }: { signedIn: boolean }) {
  if (signedIn) return <PasskeyManager />;
  return (
    <p className={TEXT}>
      Passkeys belong to an account, and this is a local preview. Sign in to add Face ID.
    </p>
  );
}
