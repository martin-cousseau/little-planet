import 'server-only';

import type { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

export const ACCESS = 'lp-access';
export const REFRESH = 'lp-refresh';

const REFRESH_MAX_AGE = 60 * 60 * 24 * 90;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message = 'Supabase request failed',
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Vercel's Supabase integration sets the NEXT_PUBLIC names, .env.example the others. */
export function supabaseConfig(): { url: string; anonKey: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY;
  return url && anonKey ? { url: url.replace(/\/+$/, ''), anonKey } : null;
}

export function configured(): boolean {
  return supabaseConfig() !== null;
}

type RequestOptions = {
  /** Player access token. Omit it to call as anon. */
  token?: string;
  /** Replaces the publishable key. Only passkeyAdmin, the cron and the writer in worldLayoutServer pass this. */
  apiKey?: string;
  body?: unknown;
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  prefer?: string;
};

/**
 * Calls Supabase with a server-chosen path. Unless `apiKey` says otherwise, data requests
 * run as the player, under the same grants and RLS policies as a direct PostgREST client.
 */
export async function supabase(path: string, options: RequestOptions = {}): Promise<unknown> {
  const config = supabaseConfig();
  if (!config) throw new ApiError(503, 'Supabase is not configured');
  const { token, apiKey, body, prefer } = options;
  const response = await fetch(config.url + path, {
    method: options.method ?? (body === undefined ? 'GET' : 'POST'),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
    headers: {
      apikey: apiKey ?? config.anonKey,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    // PostgREST answers {code, message}, Auth answers {error_code, msg}.
    const error = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const text = (...values: unknown[]) =>
      values.find((value): value is string => typeof value === 'string');
    throw new ApiError(
      response.status,
      text(error?.message, error?.msg),
      text(error?.error_code, error?.code),
    );
  }
  const data = await response.text();
  return data ? JSON.parse(data) : null;
}

export const sessionSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});
export type Session = z.infer<typeof sessionSchema>;

/** Sets the session cookies, or expires both when session is null. */
export function writeSession(response: NextResponse, session: Session | null): void {
  const options = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
  };
  response.cookies.set(ACCESS, session?.access_token ?? '', {
    ...options,
    maxAge: session ? Math.max(1, session.expires_in - 60) : 0,
  });
  response.cookies.set(REFRESH, session?.refresh_token ?? '', {
    ...options,
    maxAge: session ? REFRESH_MAX_AGE : 0,
  });
}

/**
 * The `exp` claim in Unix seconds, or null if it cannot be read. The signature
 * is not checked, so use this for scheduling and never for authorization.
 */
export function tokenExpiry(token: string): number | null {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return typeof claims?.exp === 'number' ? claims.exp : null;
  } catch {
    return null;
  }
}

// Parallel requests from one page share a rotation instead of racing for it.
const refreshes = new Map<string, Promise<Session>>();

function refreshSession(refreshToken: string): Promise<Session> {
  const pending = refreshes.get(refreshToken);
  if (pending) return pending;
  const next = supabase('/auth/v1/token?grant_type=refresh_token', {
    body: { refresh_token: refreshToken },
  })
    .then((data) => sessionSchema.parse(data))
    .finally(() => refreshes.delete(refreshToken));
  refreshes.set(refreshToken, next);
  return next;
}

type AuthState = {
  token?: string;
  /** A rotated session that the response must carry. */
  session?: Session;
  /** The refresh token is dead, so the response must drop both cookies. */
  clear?: boolean;
};

async function resolveAuth(request: NextRequest, minTtl: number): Promise<AuthState> {
  const token = request.cookies.get(ACCESS)?.value;
  const refresh = request.cookies.get(REFRESH)?.value;
  if (!refresh) return { token };
  if (token) {
    const expiry = tokenExpiry(token) ?? Number.MAX_SAFE_INTEGER;
    if (expiry - Date.now() / 1000 > minTtl) return { token };
  }
  try {
    const session = await refreshSession(refresh);
    return { token: session.access_token, session };
  } catch (error) {
    // Only a definite rejection signs the player out. An outage must not.
    if (error instanceof ApiError && [400, 401, 403].includes(error.status)) return { clear: true };
    throw error;
  }
}

/**
 * Runs a handler with a fresh access token and writes any rotated cookies to
 * its response, including error responses, so that a rotation is never lost.
 * If Supabase rejects the token with 401, refreshes once and runs again.
 */
export async function withAuth(
  request: NextRequest,
  run: (token: string | undefined) => Promise<NextResponse>,
  onError: (error: unknown) => NextResponse,
  minTtl = 30,
): Promise<NextResponse> {
  let auth: AuthState = {};
  let response: NextResponse;
  try {
    auth = await resolveAuth(request, minTtl);
    try {
      response = await run(auth.token);
    } catch (error) {
      const rejected = error instanceof ApiError && error.status === 401 && auth.token;
      if (!rejected || auth.session) throw error;
      auth = request.cookies.has(REFRESH) ? await resolveAuth(request, Infinity) : { clear: true };
      if (!auth.token) throw error;
      response = await run(auth.token);
    }
  } catch (error) {
    response = onError(error);
  }
  if (auth.session) writeSession(response, auth.session);
  else if (auth.clear) writeSession(response, null);
  return response;
}

/** Revokes the session upstream if possible, then always clears the cookies. */
export async function endSession(request: NextRequest, response: NextResponse): Promise<void> {
  try {
    const { token } = await resolveAuth(request, 0);
    if (token) await supabase('/auth/v1/logout?scope=local', { token, body: {} });
  } catch {
    // Signing out on this device must work offline and with a dead session.
  }
  writeSession(response, null);
}

export type SessionUser = { id: string; email?: string };

const userSchema = z.object({
  id: z.uuid(),
  email: z.string().optional(),
  is_anonymous: z.boolean().optional(),
});

/** Reads an Auth user object. Throws ApiError(401) for anonymous or malformed ones. */
export function parseUser(data: unknown): SessionUser {
  const user = userSchema.safeParse(data);
  if (!user.success || user.data.is_anonymous) throw new ApiError(401, 'Sign in required');
  return { id: user.data.id, email: user.data.email };
}

/** Asks Supabase Auth who owns the token. Throws ApiError(401) if nobody does. */
export async function requireUser(token: string | undefined): Promise<SessionUser> {
  if (!token) throw new ApiError(401, 'Sign in required');
  try {
    return parseUser(await supabase('/auth/v1/user', { token }));
  } catch (error) {
    // Auth answers 403 for a revoked session.
    if (error instanceof ApiError && error.status === 403) throw new ApiError(401, 'Session expired');
    throw error;
  }
}

/** JSON is required because a cross-site form cannot send it without preflight. */
export function isJsonRequest(request: NextRequest): boolean {
  const type = request.headers.get('content-type')?.split(';')[0];
  return type?.trim().toLowerCase() === 'application/json';
}

export function isSameOrigin(request: NextRequest): boolean {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false;
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const host = request.headers.get('host') ?? request.nextUrl.host;
  if (origin === `https://${host}`) return true;
  return process.env.NODE_ENV !== 'production' && origin === `http://${host}`;
}
