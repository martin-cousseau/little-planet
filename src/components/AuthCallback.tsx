'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { consumeMagicLinkHash } from '@/lib/supabase/client';

/** Stores the session from a sign-in link, then opens the world. */
export function AuthCallback() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    consumeMagicLinkHash()
      .then((signedIn) => {
        if (!active) return;
        if (signedIn) window.location.replace('/');
        else setFailed(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-[radial-gradient(circle_at_50%_18%,#4a352a_0%,#2a1f1a_45%,#1d1613_100%)] px-6 text-center font-sans">
      {failed ? (
        <>
          <p role="alert" className="max-w-xs text-sm">
            That sign-in link didn’t work. It may have expired or been used already. Ask for a new
            one from the sign-in screen.
          </p>
          <Link
            href="/"
            className="flex min-h-11 items-center rounded-full bg-[var(--lp-accent-sage)] px-5 text-sm font-semibold text-[var(--lp-outline-plum)]"
          >
            Back to sign in
          </Link>
        </>
      ) : (
        <p role="status" className="lp-glass-pill rounded-full px-4 py-2 text-sm font-medium">
          Signing you in…
        </p>
      )}
    </main>
  );
}
