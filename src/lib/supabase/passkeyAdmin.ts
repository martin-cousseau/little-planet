import 'server-only';

import { z } from 'zod';
import { ApiError, configured, sessionSchema, supabase, type Session } from './server';

export function passkeysAvailable(): boolean {
  return configured() && Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
}

/**
 * The only place that sends the service-role key for passkeys. It bypasses RLS,
 * so the path type keeps it to credentials, challenges and session issuance.
 */
export async function adminRequest(
  path:
    | '/rest/v1/passkey_credentials'
    | `/rest/v1/passkey_credentials?${string}`
    | '/rest/v1/rpc/issue_webauthn_challenge'
    | '/rest/v1/rpc/consume_webauthn_challenge'
    | `/auth/v1/admin/users/${string}`
    | '/auth/v1/admin/generate_link',
  options: { body?: object; method?: 'GET' | 'POST' | 'PATCH'; prefer?: string } = {},
): Promise<unknown> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new ApiError(503, 'Passkeys are not configured');
  return supabase(path, { ...options, apiKey: key, token: key });
}

const adminUserSchema = z.object({
  id: z.uuid(),
  email: z.string().min(1),
  email_confirmed_at: z.string().min(1),
  is_anonymous: z.literal(false).optional(),
});
const linkSchema = z.object({ id: z.uuid(), hashed_token: z.string().min(1) });
const issuedSchema = sessionSchema.extend({ user: z.object({ id: z.uuid() }) });

/**
 * Exchanges a verified passkey owner for a session. These are the REST forms of
 * auth.admin.generateLink and auth.verifyOtp, and no email is sent. Each answer
 * must name the same owner, in case an email address changes hands midway.
 */
export async function issuePlayerSession(owner: string): Promise<Session> {
  const user = adminUserSchema.safeParse(
    await adminRequest(`/auth/v1/admin/users/${z.uuid().parse(owner)}`),
  );
  if (!user.success || user.data.id !== owner) throw new ApiError(403);

  const link = linkSchema.safeParse(
    await adminRequest('/auth/v1/admin/generate_link', {
      body: { type: 'magiclink', email: user.data.email },
    }),
  );
  if (!link.success || link.data.id !== owner) throw new ApiError(403);

  const issued = issuedSchema.safeParse(
    await supabase('/auth/v1/verify', {
      body: { type: 'email', token_hash: link.data.hashed_token },
    }),
  );
  if (!issued.success || issued.data.user.id !== owner) throw new ApiError(403);
  return sessionSchema.parse(issued.data);
}
