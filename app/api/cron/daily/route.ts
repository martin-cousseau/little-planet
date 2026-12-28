import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ApiError, configured, supabase } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function reply(body: object, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

function authorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

/** Vercel Cron calls this daily so that a free Supabase project is not paused. */
export async function GET(request: Request): Promise<NextResponse> {
  if (!authorized(request.headers.get('authorization'), process.env.CRON_SECRET)) {
    return reply({ ok: false, error: 'Unauthorized' }, 401);
  }
  if (!configured()) return reply({ ok: false, error: 'Supabase is not configured' }, 503);

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || undefined;
  try {
    const heartbeat = await supabase('/rest/v1/rpc/keep_alive', { apiKey: key, token: key, body: {} });
    if (typeof heartbeat !== 'string' || Number.isNaN(Date.parse(heartbeat))) {
      return reply({ ok: false, error: 'keep_alive returned no timestamp' }, 502);
    }
    return reply({ ok: true, heartbeatAt: heartbeat });
  } catch (error) {
    const upstreamStatus = error instanceof ApiError ? error.status : undefined;
    return reply({ ok: false, error: 'keep_alive failed', upstreamStatus }, 502);
  }
}
