'use client';

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  notifyAuthChange,
  RequestError,
  sendEmailOtp,
  verifyEmailOtp,
} from '@/lib/supabase/client';
import {
  listPasskeys,
  OPTIONS_MAX_AGE_MS,
  platformAvailable,
  preparePasskey,
  runPasskey,
  type PasskeyOptions,
} from '@/lib/supabase/passkeys';

type View = 'email' | 'code' | 'enroll';

const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lp-accent-honey)]';
const PRIMARY = `flex min-h-12 w-full items-center justify-center gap-2.5 rounded-2xl bg-[var(--lp-accent-sage)] px-5 text-[15px] font-semibold text-[var(--lp-outline-plum)] transition-transform active:scale-[0.98] disabled:opacity-50 ${FOCUS}`;
const SECONDARY = `lp-sheet-card flex min-h-12 w-full items-center justify-center rounded-2xl px-5 text-[15px] font-semibold transition-transform active:scale-[0.98] disabled:opacity-50 ${FOCUS}`;
const QUIET = `min-h-11 rounded-xl px-3 text-sm font-medium text-[var(--lp-sheet-muted)] disabled:opacity-50 ${FOCUS}`;
// 16px keeps iOS from zooming in when the field takes focus.
const INPUT =
  'lp-sheet-card mt-2 min-h-12 w-full rounded-2xl px-4 text-base outline-none focus:border-[var(--lp-accent-sage)] focus:ring-2 focus:ring-[var(--lp-accent-sage)]/40';

/**
 * Keeps unexpired ceremony options ready, because Safari needs the Face ID
 * prompt to open straight from the tap. Null means no Face ID here.
 */
function usePasskeyOptions(mode: 'login' | 'register', enabled: boolean) {
  const [options, setOptions] = useState<PasskeyOptions | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      const next = (await platformAvailable()) ? await preparePasskey(mode).catch(() => null) : null;
      if (!active) return;
      setOptions(next);
      if (next) timer = setTimeout(() => void load(), OPTIONS_MAX_AGE_MS);
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mode, enabled, attempt]);

  // A challenge works once, so every attempt needs new options.
  const renew = useCallback(() => {
    setOptions(null);
    setAttempt((value) => value + 1);
  }, []);
  return { options, renew };
}

function FaceIdIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 8V6a3 3 0 0 1 3-3h2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2" />
      <path d="M8.5 9v1.5M15.5 9v1.5M12 9v4h-1M9 16c1.8 1.3 4.2 1.3 6 0" />
    </svg>
  );
}

function otpError(error: unknown, view: View): string {
  if (error instanceof RequestError) {
    if (error.status === 429) return 'Too many tries. Wait a minute, then try again.';
    if (error.status < 500) {
      return view === 'code'
        ? 'That code didn’t work. Check it, or send a new one.'
        : 'We couldn’t send a code. Check the address and try again.';
    }
  }
  return 'We couldn’t reach Little Planet. Check your connection and try again.';
}

export interface AuthGateProps {
  /** Runs once sign-in is complete, including the optional Face ID step. */
  onAuthenticated?: (userId: string) => void;
}

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const [view, setView] = useState<View>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [userId, setUserId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const login = usePasskeyOptions('login', view === 'email');
  const enrollment = usePasskeyOptions('register', view === 'enroll');

  function finish(id: string) {
    notifyAuthChange();
    onAuthenticated?.(id);
  }

  async function attempt(work: () => Promise<void>, describe: (error: unknown) => string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
    }
  }

  function signInWithFace() {
    const { options } = login;
    if (!options) return;
    void attempt(
      async () => {
        try {
          finish((await runPasskey('login', options)).userId);
        } catch (cause) {
          login.renew();
          throw cause;
        }
      },
      () => 'Face ID didn’t finish. Try again, or use an email code.',
    );
  }

  function enrollFace() {
    const { options } = enrollment;
    if (!options) return;
    void attempt(
      async () => {
        try {
          finish((await runPasskey('register', options)).userId);
        } catch (cause) {
          enrollment.renew();
          throw cause;
        }
      },
      () => 'Face ID wasn’t added. Try again, or skip it for now.',
    );
  }

  function sendCode() {
    void attempt(
      async () => {
        await sendEmailOtp(email);
        setCode('');
        setView('code');
      },
      (cause) => otpError(cause, 'email'),
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (view === 'email') {
      sendCode();
      return;
    }
    void attempt(
      async () => {
        const user = await verifyEmailOtp(email, code);
        // Offer Face ID only on a capable device, to a player without a passkey.
        const offer =
          (await platformAvailable()) &&
          (await listPasskeys().then(
            (passkeys) => passkeys.length === 0,
            () => false,
          ));
        if (!offer) {
          finish(user.id);
          return;
        }
        setUserId(user.id);
        setView('enroll');
      },
      (cause) => otpError(cause, 'code'),
    );
  }

  let title: string;
  let intro: ReactNode;
  let body: ReactNode;

  if (view === 'enroll') {
    title = 'Sign in faster next time';
    intro = 'Add Face ID on this device and skip the email code.';
    body = (
      <div className="space-y-2">
        <button
          type="button"
          className={PRIMARY}
          disabled={busy || !enrollment.options}
          onClick={enrollFace}
        >
          <FaceIdIcon />
          {busy ? 'Waiting for Face ID…' : 'Add Face ID'}
        </button>
        <button
          type="button"
          className={`${QUIET} w-full`}
          disabled={busy}
          onClick={() => userId && finish(userId)}
        >
          Not now
        </button>
      </div>
    );
  } else if (view === 'code') {
    title = 'Check your email';
    intro = (
      <>
        Check your email — click the sign-in link, or enter the 6-digit code below. We sent it to{' '}
        <span className="font-semibold break-words text-[var(--lp-sheet-ink)]">{email}</span> if it
        has an invitation.
      </>
    );
    body = (
      <form className="space-y-4" onSubmit={submit}>
        <label className="block text-sm font-semibold">
          6-digit code
          <input
            key="code"
            className={`${INPUT} lp-tabular text-center font-mono text-xl tracking-[0.35em]`}
            autoFocus
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
          />
        </label>
        <button className={PRIMARY} disabled={busy || code.length !== 6}>
          {busy ? 'One moment…' : 'Sign in'}
        </button>
        <div className="flex justify-between">
          <button
            type="button"
            className={QUIET}
            disabled={busy}
            onClick={() => {
              setError('');
              setView('email');
            }}
          >
            Change email
          </button>
          <button type="button" className={QUIET} disabled={busy} onClick={sendCode}>
            Send a new code
          </button>
        </div>
      </form>
    );
  } else {
    title = 'Welcome to Little Planet';
    intro = 'Sign in to step into your shared world.';
    body = (
      <>
        {login.options && (
          <>
            <button type="button" className={PRIMARY} disabled={busy} onClick={signInWithFace}>
              <FaceIdIcon />
              Sign in with Face ID
            </button>
            <div className="my-5 flex items-center gap-3 text-xs text-[var(--lp-sheet-muted)]">
              <span className="h-px flex-1 bg-[var(--lp-sheet-border)]" />
              or use an email code
              <span className="h-px flex-1 bg-[var(--lp-sheet-border)]" />
            </div>
          </>
        )}
        <form className="space-y-4" onSubmit={submit}>
          <label className="block text-sm font-semibold">
            Email
            <input
              key="email"
              className={INPUT}
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              placeholder="player@example.com"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <button className={login.options ? SECONDARY : PRIMARY} disabled={busy}>
            {busy ? 'One moment…' : 'Send sign-in email'}
          </button>
        </form>
      </>
    );
  }

  return (
    <section
      aria-labelledby="auth-gate-title"
      className="fixed inset-0 z-50 overflow-y-auto bg-[radial-gradient(circle_at_50%_18%,#4a352a_0%,#2a1f1a_45%,#1d1613_100%)] font-sans"
    >
      <div className="flex min-h-full flex-col items-center justify-center gap-6 pt-[max(24px,var(--safe-top))] pr-[max(20px,var(--safe-right))] pb-[max(24px,var(--safe-bottom))] pl-[max(20px,var(--safe-left))]">
        <div className="lp-glass-pill flex items-center gap-2.5 rounded-full px-4 py-2 text-sm font-semibold">
          <span className="size-2 rounded-full bg-[var(--lp-accent-honey)]" aria-hidden />
          Little Planet
        </div>
        <div className="lp-sheet w-full max-w-sm rounded-[28px] p-6 shadow-[0_24px_60px_rgba(0,0,0,0.35)]">
          <h1 id="auth-gate-title" className="text-2xl font-bold tracking-tight text-balance">
            {title}
          </h1>
          <p className="mt-2 mb-6 text-[15px] leading-relaxed text-[var(--lp-sheet-muted)]">
            {intro}
          </p>
          {body}
          {error && (
            <p role="alert" className="lp-sheet-card mt-4 rounded-2xl px-4 py-3 text-sm">
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
