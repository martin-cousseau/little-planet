import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { adminRequest, passkeysAvailable } from '@/lib/supabase/passkeyAdmin';
import {
  ApiError,
  isJsonRequest,
  isSameOrigin,
  requireUser,
  supabase,
  withAuth,
  type SessionUser,
} from '@/lib/supabase/server';

export function reply(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

type RelyingParty = { origin: string; rpId: string };

/**
 * Checks the request origin against WEBAUTHN_ORIGIN and WEBAUTHN_RP_ID.
 * Localhost works on any port, but never in production.
 */
export function relyingParty(request: NextRequest): RelyingParty {
  const origin = request.headers.get('origin');
  if (!origin || !isSameOrigin(request)) throw new ApiError(403);
  const production = process.env.NODE_ENV === 'production';
  if (!production && /^https?:\/\/localhost(:\d+)?$/.test(origin)) return { origin, rpId: 'localhost' };

  const rpId = process.env.WEBAUTHN_RP_ID;
  if (!rpId || (production && rpId === 'localhost')) {
    throw new ApiError(503, 'WEBAUTHN_RP_ID is not configured');
  }
  const expected = (process.env.WEBAUTHN_ORIGIN || `https://${rpId}`).replace(/\/+$/, '');
  if (origin !== expected || !origin.startsWith('https://')) throw new ApiError(403);
  // WebAuthn lets a subdomain use its parent domain as the RP ID.
  const { hostname } = new URL(origin);
  if (hostname !== rpId && !hostname.endsWith(`.${rpId}`)) throw new ApiError(403);
  return { origin, rpId };
}

export type Context = RelyingParty & {
  /** Null during signed-out login, where the owner is not known yet. */
  member: { user: SessionUser; token: string } | null;
  body: unknown;
};
export type MemberContext = Context & { member: NonNullable<Context['member']> };

function onError(error: unknown): NextResponse {
  const status =
    error instanceof ApiError ? error.status : error instanceof z.ZodError ? 400 : 503;
  const message =
    status === 503
      ? 'Face ID is unavailable right now. Use an email code instead.'
      : 'Could not verify this passkey. Please try again.';
  return reply({ error: { message } }, status);
}

async function prepare(request: NextRequest): Promise<RelyingParty & { body: unknown }> {
  if (!isJsonRequest(request)) throw new ApiError(415);
  const rp = relyingParty(request);
  if (!passkeysAvailable()) throw new ApiError(503);
  return { ...rp, body: await request.json().catch(() => null) };
}

export function memberEndpoint(handle: (ctx: MemberContext) => Promise<NextResponse>) {
  return async (request: NextRequest): Promise<NextResponse> => {
    let base: Awaited<ReturnType<typeof prepare>>;
    try {
      base = await prepare(request);
    } catch (error) {
      return onError(error);
    }
    return withAuth(
      request,
      async (token) => {
        const user = await requireUser(token);
        return handle({ ...base, member: { user, token: token! } });
      },
      onError,
    );
  };
}

export function loginEndpoint(handle: (ctx: Context) => Promise<NextResponse>) {
  return async (request: NextRequest): Promise<NextResponse> => {
    try {
      return await handle({ ...(await prepare(request)), member: null });
    } catch (error) {
      return onError(error);
    }
  };
}

export type Purpose = 'register' | 'authenticate' | 'unlock';

export const credentialId = z.string().regex(/^[A-Za-z0-9_-]{1,1364}$/);
const encoded = z.string().regex(/^[A-Za-z0-9_-]+$/).max(8192);
const proofSchema = z.object({
  id: credentialId,
  clientDataJSON: encoded,
  authenticatorData: encoded,
});
const assertionSchema = z.object({ signature: encoded, userHandle: encoded.nullish() });
const credentialRows = z.array(
  z.object({
    user_id: z.uuid(),
    public_key: encoded,
    sign_count: z.number().int().nonnegative(),
  }),
);

/** Challenges belong to the signed-in player, or to nobody during login. */
function challengeRpc(ctx: Context, name: 'issue' | 'consume', body: object): Promise<unknown> {
  const path = `/rest/v1/rpc/${name}_webauthn_challenge` as const;
  return ctx.member ? supabase(path, { token: ctx.member.token, body }) : adminRequest(path, { body });
}

export async function options(ctx: Context, purpose: Purpose): Promise<NextResponse> {
  const ids = ctx.member
    ? z
        .array(z.object({ credential_id: credentialId }))
        .parse(
          await supabase('/rest/v1/passkey_credentials?select=credential_id', {
            token: ctx.member.token,
          }),
        )
        .map((row) => row.credential_id)
    : [];
  const challenge = await challengeRpc(ctx, 'issue', { p_purpose: purpose });
  return reply({
    challenge: z.uuid().parse(challenge),
    rpId: ctx.rpId,
    userId: ctx.member?.user.id,
    email: ctx.member?.user.email,
    ids,
  });
}

function sha256(data: string | Buffer): Buffer {
  return createHash('sha256').update(data).digest();
}

const clientDataSchema = z.object({
  type: z.string(),
  origin: z.string(),
  challenge: encoded,
  crossOrigin: z.boolean().optional(),
  topOrigin: z.unknown().optional(),
});

/** Checks clientDataJSON and returns the challenge UUID it signed. */
export function parseClientData(client: Buffer, origin: string, purpose: Purpose): string {
  let json: unknown;
  try {
    json = JSON.parse(client.toString('utf8'));
  } catch {
    throw new ApiError(400);
  }
  const data = clientDataSchema.parse(json);
  const type = purpose === 'register' ? 'webauthn.create' : 'webauthn.get';
  if (data.type !== type || data.origin !== origin || data.crossOrigin || data.topOrigin) {
    throw new ApiError(403);
  }
  const challenge = Buffer.from(data.challenge, 'base64url').toString('utf8');
  if (Buffer.from(challenge).toString('base64url') !== data.challenge) throw new ApiError(403);
  return z.uuid().parse(challenge);
}

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const BACKUP_ELIGIBLE = 0x08;
const BACKED_UP = 0x10;
const ATTESTED_DATA = 0x40;

/** Checks the RP ID hash and flags, and returns the signature counter. */
export function parseAuthenticatorData(auth: Buffer, rpId: string, purpose: Purpose): number {
  if (auth.length < 37 || !auth.subarray(0, 32).equals(sha256(rpId))) throw new ApiError(403);
  const flags = auth.readUInt8(32);
  const required = USER_PRESENT | USER_VERIFIED;
  if (
    (flags & required) !== required ||
    Boolean(flags & ATTESTED_DATA) !== (purpose === 'register') ||
    (flags & BACKED_UP && !(flags & BACKUP_ELIGIBLE))
  ) {
    throw new ApiError(403);
  }
  return auth.readUInt32BE(33);
}

/**
 * Reads the credential ID and ES256 key from attested credential data. We ask
 * for `attestation: none`, so the key must come from here and never from a
 * separate client field. CTAP2 fixes the byte layout of a P-256 COSE key.
 */
export function parseAttestedKey(auth: Buffer): { id: string; key: KeyObject } {
  if (auth.length < 55) throw new ApiError(400);
  const end = 55 + auth.readUInt16BE(53);
  const cose = auth.subarray(end);
  if (
    cose.length < 77 ||
    cose.subarray(0, 10).toString('hex') !== 'a5010203262001215820' ||
    cose.subarray(42, 45).toString('hex') !== '225820'
  ) {
    throw new ApiError(400);
  }
  try {
    const key = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: cose.subarray(10, 42).toString('base64url'),
        y: cose.subarray(45, 77).toString('base64url'),
      },
    });
    return { id: auth.subarray(55, end).toString('base64url'), key };
  } catch {
    throw new ApiError(400);
  }
}

async function parseProof(ctx: Context, purpose: Purpose) {
  const input = proofSchema.parse(ctx.body);
  const client = Buffer.from(input.clientDataJSON, 'base64url');
  const auth = Buffer.from(input.authenticatorData, 'base64url');
  const challenge = parseClientData(client, ctx.origin, purpose);
  // Spend the challenge before anything else, so a failed attempt burns it too.
  const consumed = await challengeRpc(ctx, 'consume', {
    p_challenge: challenge,
    p_purpose: purpose,
  });
  if (consumed !== true) throw new ApiError(403);
  return { id: input.id, client, auth, count: parseAuthenticatorData(auth, ctx.rpId, purpose) };
}

/** Verifies a registration and stores the credential for the signed-in player. */
export async function register(ctx: MemberContext): Promise<string> {
  const { id, auth, count } = await parseProof(ctx, 'register');
  const attested = parseAttestedKey(auth);
  if (attested.id !== id) throw new ApiError(400);
  await adminRequest('/rest/v1/passkey_credentials', {
    body: {
      user_id: ctx.member.user.id,
      credential_id: id,
      sign_count: count,
      public_key: attested.key.export({ format: 'der', type: 'spki' }).toString('base64url'),
    },
  });
  return id;
}

/** Verifies an assertion and returns the ID of the player who owns the passkey. */
export async function authenticate(
  ctx: Context,
  purpose: 'authenticate' | 'unlock',
): Promise<string> {
  const { id, auth, client, count } = await parseProof(ctx, purpose);
  const { signature, userHandle } = assertionSchema.parse(ctx.body);
  const path = `/rest/v1/passkey_credentials?credential_id=eq.${id}` as const;
  const [row] = credentialRows.parse(
    await adminRequest(`${path}&select=user_id,public_key,sign_count`),
  );
  // The service role skips RLS, so ownership has to be checked here.
  if (!row || (ctx.member && row.user_id !== ctx.member.user.id)) throw new ApiError(403);
  if (!ctx.member && !userHandle) throw new ApiError(403);
  if (userHandle && userHandle !== Buffer.from(row.user_id).toString('base64url')) {
    throw new ApiError(403);
  }

  const key = createPublicKey({
    key: Buffer.from(row.public_key, 'base64url'),
    type: 'spki',
    format: 'der',
  });
  const signed = Buffer.concat([auth, sha256(client)]);
  if (
    key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
    !verify('sha256', signed, key, Buffer.from(signature, 'base64url'))
  ) {
    throw new ApiError(403);
  }

  // Synced passkeys always report 0. Otherwise the counter must move forward,
  // or the authenticator may have been cloned.
  if ((row.sign_count || count) && count <= row.sign_count) throw new ApiError(403);
  // Compare-and-set. It also fails if the passkey was removed in the meantime.
  const changed = await adminRequest(
    `${path}&user_id=eq.${row.user_id}&sign_count=eq.${row.sign_count}`,
    { method: 'PATCH', body: { sign_count: count }, prefer: 'return=representation' },
  );
  if (!Array.isArray(changed) || changed.length !== 1) throw new ApiError(403);
  return row.user_id;
}
