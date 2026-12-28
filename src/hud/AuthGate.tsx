'use client';

import Image from 'next/image';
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
import { FaceIcon } from './icons';

type View = 'email' | 'code' | 'enroll';

const BUTTON =
  'flex h-12 w-full items-center justify-center gap-2.5 rounded-full text-[15px] font-semibold transition-[scale,background-color,color] enabled:active:scale-[0.98]';
// Lights up once it can be used, like the send button of the chat bar.
const PRIMARY = `${BUTTON} bg-[var(--lp-cream)] text-[var(--lp-espresso)] enabled:hover:bg-white disabled:bg-[var(--lp-glass-wash)] disabled:text-[var(--lp-glass-muted)]`;
const SECONDARY = `${BUTTON} border border-[var(--lp-glass-border)] enabled:hover:bg-[var(--lp-glass-wash)] disabled:opacity-45`;
const QUIET =
  'min-h-11 rounded-full text-sm font-medium text-[var(--lp-glass-muted)] transition-colors enabled:hover:text-[var(--lp-glass-ink)] disabled:opacity-45';
// The chat bar's shape. 16px keeps iOS from zooming in when the field takes focus.
const INPUT =
  'mt-2 h-12 w-full rounded-full border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-5 text-base text-[var(--lp-glass-ink)] caret-[var(--lp-accent-honey)] outline-none transition-colors placeholder:text-[rgba(250,245,238,0.42)] focus:border-[var(--lp-glass-border-focus)]';
const LABEL = 'block text-[13px] font-medium text-[var(--lp-glass-muted)]';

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

/** The atrium itself, so that signing in already feels like standing at its door. */
function Backdrop() {
  const [loaded, setLoaded] = useState(false);
  return (
    <Image
      src="/assets/hubs/university-coffee-atrium.webp"
      alt=""
      fill
      // The original file, so that the browser can reuse it for the world.
      unoptimized
      loading="eager"
      onLoad={() => setLoaded(true)}
      className={`pointer-events-none select-none object-cover object-[60%_50%] transition-opacity duration-700 ease-out motion-reduce:transition-none [@media(min-resolution:2dppx)]:[image-rendering:pixelated] ${
        loaded ? '' : 'opacity-0'
      }`}
    />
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
      <div className="space-y-1.5">
        <button
          type="button"
          className={PRIMARY}
          disabled={busy || !enrollment.options}
          onClick={enrollFace}
        >
          <FaceIcon size={20} />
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
        <span className="font-semibold break-words text-[var(--lp-glass-ink)]">{email}</span> if it
        has an invitation.
      </>
    );
    body = (
      <form className="space-y-4" onSubmit={submit}>
        <label className={LABEL}>
          6-digit code
          <input
            key="code"
            // The indent balances the space after the last digit.
            className={`${INPUT} lp-tabular text-center indent-[0.4em] text-xl font-medium tracking-[0.4em]`}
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
              <FaceIcon size={20} />
              Sign in with Face ID
            </button>
            <p className="mb-5 mt-4 text-center text-[13px] text-[var(--lp-glass-muted)]">
              or use an email code
            </p>
          </>
        )}
        <form className="space-y-4" onSubmit={submit}>
          <label className={LABEL}>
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
      className="fixed inset-0 z-50 bg-[var(--lp-void)] font-sans text-[var(--lp-glass-ink)]"
    >
      <Backdrop />
      <div className="absolute inset-0 overflow-y-auto">
        <div className="flex min-h-full flex-col items-center justify-end pt-[max(16px,var(--safe-top))] pr-[max(14px,var(--safe-right))] pb-[max(14px,var(--safe-bottom))] pl-[max(14px,var(--safe-left))] landscape:items-end landscape:justify-center landscape:pr-[max(6vw,var(--safe-right))]">
          <div className="lp-glass-panel w-full max-w-[380px] rounded-[26px] p-6 sm:p-7">
            <h1
              id="auth-gate-title"
              className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-balance"
            >
              {title}
            </h1>
            <p className="mb-6 mt-2 text-sm leading-relaxed text-[var(--lp-glass-muted)] text-pretty">
              {intro}
            </p>
            {body}
            {error && (
              <p role="alert" className="mt-4 text-sm leading-relaxed text-[#f3b99d]">
                {error}
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
