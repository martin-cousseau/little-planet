import { NextRequest, NextResponse } from 'next/server';
import { layoutRequestSchema, type LayoutErrorCode } from '@/features/build/layoutContracts';
import { ApiError, configured, isJsonRequest, isSameOrigin, requireUser, withAuth } from '@/lib/supabase/server';
import { commitWorldLayout, describeLayoutFailure, fetchWorldLayout } from '@/lib/supabase/worldLayoutServer';

export const dynamic = 'force-dynamic';

function reply(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

function fail(status: number, message: string, code?: LayoutErrorCode): NextResponse {
  return reply({ error: { message, code } }, status);
}

function onError(error: unknown): NextResponse {
  const { status, ...failure } = describeLayoutFailure(error);
  return reply({ error: failure }, status);
}

/**
 * Reads and changes the shared layout of a world, as the signed-in player and
 * under the same rules as any other client of the database. It takes furniture from
 * the catalog and the objects of the original map, except for what belongs to the building.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isJsonRequest(request)) return fail(415, 'Expected application/json.');
  if (!isSameOrigin(request)) return fail(403, 'Cross-origin requests are not allowed.');

  const parsed = layoutRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'Invalid layout request.', 'INVALID_LAYOUT_INPUT');
  if (!configured()) return fail(503, 'Supabase is not configured.', 'SUPABASE_NOT_CONFIGURED');
  const input = parsed.data;

  return withAuth(
    request,
    async (token) => {
      await requireUser(token);
      if (!token) throw new ApiError(401, 'Sign in required', 'AUTH_REQUIRED');
      return reply(input.action === 'snapshot'
        ? await fetchWorldLayout(token, input.worldId)
        : await commitWorldLayout(token, input));
    },
    onError,
  );
}
