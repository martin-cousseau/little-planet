import { NextRequest, NextResponse } from 'next/server';
import type { z } from 'zod';
import { layoutDeletionSchema, layoutRequestSchema, type LayoutErrorCode } from '@/features/build/layoutContracts';
import { ApiError, configured, isJsonRequest, isSameOrigin, requireUser, withAuth } from '@/lib/supabase/server';
import {
  commitWorldLayout, deleteWorldObject, describeLayoutFailure, fetchWorldLayout, resetWorldLayout, type LayoutActor,
} from '@/lib/supabase/worldLayoutServer';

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

/** Reads a request from this site, and answers it as the player who is signed in. */
async function handle<T>(
  request: NextRequest, schema: z.ZodType<T>, run: (actor: LayoutActor, input: T) => Promise<unknown>,
): Promise<NextResponse> {
  if (!isJsonRequest(request)) return fail(415, 'Expected application/json.');
  if (!isSameOrigin(request)) return fail(403, 'Cross-origin requests are not allowed.');

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'Invalid layout request.', 'INVALID_LAYOUT_INPUT');
  if (!configured()) return fail(503, 'Supabase is not configured.', 'SUPABASE_NOT_CONFIGURED');

  return withAuth(
    request,
    async (token) => {
      const user = await requireUser(token);
      if (!token) throw new ApiError(401, 'Sign in required', 'AUTH_REQUIRED');
      return reply(await run({ token, userId: user.id }, parsed.data));
    },
    onError,
  );
}

/**
 * Reads and changes the shared layout of a world, in the name of the signed-in player.
 * PostgreSQL checks who they are and what they may do, and the server what the room would
 * look like. It takes furniture from the catalog and the objects of the original map,
 * except for what belongs to the building.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return handle(request, layoutRequestSchema, (actor, input) => {
    if (input.action === 'snapshot') return fetchWorldLayout(actor.token, input.worldId, input.mutationId);
    if (input.action === 'reset') return resetWorldLayout(actor, input);
    return commitWorldLayout(actor, input);
  });
}

/**
 * Deletes one object of the original map forever, for everybody in the space. Nothing
 * brings it back, so the player has to have confirmed exactly what the request says.
 */
export async function DELETE(request: NextRequest): Promise<NextResponse> {
  return handle(request, layoutDeletionSchema, deleteWorldObject);
}
