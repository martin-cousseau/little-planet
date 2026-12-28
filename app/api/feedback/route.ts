import { NextRequest, NextResponse } from 'next/server';
import {
  createLinearIssue,
  feedbackRateLimiter,
  LinearFeedbackError,
  readLinearConfig,
} from '@/features/feedback/linearServer';
import {
  feedbackInputSchema,
  type FeedbackErrorCode,
  type FeedbackErrorResponse,
  type FeedbackSuccessResponse,
} from '@/features/feedback/schema';
import {
  ApiError,
  configured,
  isJsonRequest,
  isSameOrigin,
  requireUser,
  withAuth,
} from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function reply(
  data: FeedbackSuccessResponse | FeedbackErrorResponse,
  status = 200,
  extraHeaders?: Record<string, string>,
): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      ...extraHeaders,
    },
  });
}

function fail(
  status: number,
  code: FeedbackErrorCode,
  message: string,
  extra?: {
    fieldErrors?: FeedbackErrorResponse['error']['fieldErrors'];
    headers?: Record<string, string>;
  },
): NextResponse {
  return reply(
    {
      error: {
        code,
        message,
        ...(extra?.fieldErrors ? { fieldErrors: extra.fieldErrors } : {}),
      },
    },
    status,
    extra?.headers,
  );
}

function onError(error: unknown): NextResponse {
  if (error instanceof LinearFeedbackError) {
    return fail(error.status, 'UPSTREAM_ERROR', error.message);
  }
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return fail(401, 'UNAUTHORIZED', 'Sign in required to send feedback.');
    }
    return fail(error.status, 'UPSTREAM_ERROR', 'Authentication check failed.');
  }
  return fail(503, 'UPSTREAM_ERROR', 'Feedback service is temporarily unavailable.');
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isJsonRequest(request)) {
    return fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.');
  }
  if (!isSameOrigin(request)) {
    return fail(403, 'FORBIDDEN', 'Cross-origin requests are not allowed.');
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = feedbackInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    const fieldErrors: NonNullable<FeedbackErrorResponse['error']['fieldErrors']> = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (
        (field === 'category' || field === 'title' || field === 'description') &&
        !fieldErrors[field]
      ) {
        fieldErrors[field] = issue.message;
      }
    }
    const firstMessage = parsed.error.issues[0]?.message ?? 'Invalid feedback submission.';
    return fail(400, 'INVALID_INPUT', firstMessage, {
      fieldErrors: Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined,
    });
  }

  if (!configured()) {
    return fail(503, 'SUPABASE_NOT_CONFIGURED', 'Authentication is not configured.');
  }

  return withAuth(
    request,
    async (token) => {
      const user = await requireUser(token);

      const linearConfig = readLinearConfig();
      if (!linearConfig) {
        return fail(
          503,
          'FEEDBACK_NOT_CONFIGURED',
          'Issue tracker feedback is not configured on this deployment.',
        );
      }

      const limit = feedbackRateLimiter.check(user.id);
      if (!limit.allowed) {
        return fail(
          429,
          'RATE_LIMITED',
          `Too many feedback submissions. Please try again in ${limit.retryAfterSeconds}s.`,
          {
            headers: { 'Retry-After': String(limit.retryAfterSeconds) },
          },
        );
      }

      const created = await createLinearIssue(linearConfig, parsed.data);
      return reply(
        {
          ok: true,
          identifier: created.identifier,
          url: created.url,
        },
        201,
      );
    },
    onError,
  );
}
