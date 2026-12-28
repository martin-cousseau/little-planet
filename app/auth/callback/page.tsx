import type { Metadata } from 'next';
import { AuthCallback } from '@/components/AuthCallback';

export const metadata: Metadata = {
  title: 'Signing in · Little Planet',
  robots: { index: false, follow: false },
};

/** Landing spot for sign-in email links. The work happens in the browser. */
export default function AuthCallbackPage() {
  return <AuthCallback />;
}
