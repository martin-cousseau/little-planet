import { NextRequest, NextResponse } from 'next/server';
import { analyticsRequestSchema } from '@/features/analytics/contracts';
import {
  fetchAnalyticsFeedPage,
  fetchJournalWordCounts,
  verifySpaceMembership,
} from '@/lib/supabase/analyticsServer';
import {
  ApiError,
  configured,
  isJsonRequest,
  isSameOrigin,
  requireUser,
  withAuth,
} from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function reply(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

function fail(status: number, message: string, code?: string): NextResponse {
  return reply({ error: { message, code } }, status);
}

/** Sanitizes errors so database messages and row contents never leave the server. */
function onError(error: unknown): NextResponse {
  if (!(error instanceof ApiError)) {
    return fail(503, 'Analytics could not be reached.');
  }
  if (error.status === 401) {
    return fail(401, 'Sign in required.');
  }
  if (error.status === 403) {
    return fail(403, 'Space access denied.', 'SPACE_FORBIDDEN');
  }
  if (error.code === 'PGRST205' || error.code === '42P01') {
    return fail(503, 'Required database tables are not migrated yet.', 'ANALYTICS_NOT_MIGRATED');
  }
  const code = error.code && /^[A-Za-z0-9_]{1,48}$/.test(error.code) ? error.code : undefined;
  if (error.status === 502) {
    return fail(502, 'Unexpected analytics data response.', code);
  }
  return fail(error.status, `Request failed (${error.status})`, code);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isJsonRequest(request)) return fail(415, 'Expected application/json.');
  if (!isSameOrigin(request)) return fail(403, 'Cross-origin requests are not allowed.');

  const parsed = analyticsRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'Invalid request.');

  if (!configured()) {
    return fail(503, 'Supabase is not configured.', 'SUPABASE_NOT_CONFIGURED');
  }

  const input = parsed.data;

  return withAuth(
    request,
    async (token) => {
      const user = await requireUser(token);
      if (!token) throw new ApiError(401, 'Sign in required.');

      await verifySpaceMembership(token, user.id, input.spaceId);

      if (input.action === 'page') {
        const page = await fetchAnalyticsFeedPage(
          token,
          user.id,
          input.spaceId,
          input.feed,
          input.afterId,
        );
        return reply(page);
      }

      const result = await fetchJournalWordCounts(token, user.id, input.spaceId, input.entryIds);
      return reply(result);
    },
    onError,
  );
}
