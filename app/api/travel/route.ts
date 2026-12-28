import { NextRequest, NextResponse } from 'next/server';
import { travelRequestSchema } from '@/features/travel/contracts';
import {
  ApiError,
  configured,
  isJsonRequest,
  isSameOrigin,
  requireUser,
  withAuth,
} from '@/lib/supabase/server';
import {
  archiveCompletedTravelTrips,
  createTravelTrip,
  deleteTravelTrip,
  fetchTravelDetail,
  fetchTravelPage,
  fetchTravelVersion,
  resolveTravelScope,
  sanitizeTravelError,
  unarchiveTravelTrip,
  updateTravelTrip,
  verifyTravelScope,
} from '@/lib/supabase/travelServer';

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

function onError(error: unknown): NextResponse {
  const sanitized = sanitizeTravelError(error);
  return fail(sanitized.status, sanitized.message, sanitized.code);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isJsonRequest(request)) return fail(415, 'Expected application/json.');
  if (!isSameOrigin(request)) return fail(403, 'Cross-origin requests are not allowed.');

  const parsed = travelRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(400, 'Invalid request.', 'INVALID_TRAVEL_INPUT');
  }

  if (!configured()) {
    return fail(503, 'Supabase is not configured.', 'SUPABASE_NOT_CONFIGURED');
  }

  const input = parsed.data;

  return withAuth(
    request,
    async (token) => {
      const user = await requireUser(token);
      if (!token) throw new ApiError(401, 'Sign in required.', 'AUTH_REQUIRED');

      if (input.action === 'scope') {
        const scope = await resolveTravelScope(token, user.id);
        return reply({ scope });
      }

      const scope = await verifyTravelScope(token, user.id, input.scope);

      switch (input.action) {
        case 'version':
          return reply(await fetchTravelVersion(token, scope));

        case 'page':
          return reply(await fetchTravelPage(token, scope, input.afterId));

        case 'detail':
          return reply(await fetchTravelDetail(token, scope, input.id));

        case 'create':
          return reply(
            await createTravelTrip(token, scope, input.id, input.input, input.timeZone),
          );

        case 'update':
          return reply(
            await updateTravelTrip(token, scope, input.target, input.input, input.timeZone),
          );

        case 'delete':
          return reply(await deleteTravelTrip(token, scope, input.target));

        case 'archiveCompleted':
          return reply(await archiveCompletedTravelTrips(token, scope, input.targets));

        case 'unarchive':
          return reply(await unarchiveTravelTrip(token, scope, input.target));
      }
    },
    onError,
  );
}
