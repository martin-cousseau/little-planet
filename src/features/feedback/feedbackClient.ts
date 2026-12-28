import {
  feedbackInputSchema,
  type FeedbackContext,
  type FeedbackErrorCode,
  type FeedbackErrorResponse,
  type FeedbackInput,
  type FeedbackSuccessResponse,
} from './schema';

export type FeedbackSubmitResult =
  | FeedbackSuccessResponse
  | {
      ok: false;
      status: number;
      code: FeedbackErrorCode;
      message: string;
      retryAfterSeconds?: number;
      fieldErrors?: Partial<Record<'category' | 'title' | 'description', string>>;
    };

export const FEEDBACK_API_PATH = '/api/feedback';

/**
 * Safely collects non-sensitive client context (route pathname without query/hash
 * and viewport dimensions) for issue triage.
 */
export function collectBrowserContext(overrides?: {
  hubId?: string;
  appVersion?: string;
}): FeedbackContext {
  const ctx: FeedbackContext = {};
  if (typeof window !== 'undefined') {
    try {
      if (window.location?.pathname) {
        ctx.pathname = window.location.pathname;
      }
      if (
        Number.isFinite(window.innerWidth) &&
        Number.isFinite(window.innerHeight) &&
        window.innerWidth > 0 &&
        window.innerHeight > 0
      ) {
        ctx.viewport = `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`;
      }
    } catch {
      // Ignore restricted browser environments where location/viewport reads fail.
    }
  }
  if (overrides?.hubId?.trim()) ctx.hubId = overrides.hubId.trim();
  if (overrides?.appVersion?.trim()) ctx.appVersion = overrides.appVersion.trim();
  return ctx;
}

function defaultMessageForStatus(status: number, code: FeedbackErrorCode): string {
  switch (code) {
    case 'FEEDBACK_NOT_CONFIGURED':
      return 'Issue tracker feedback is not configured on this deployment.';
    case 'UNAUTHORIZED':
      return 'Please sign in before sending feedback.';
    case 'RATE_LIMITED':
      return 'You have sent several reports recently. Please wait a few minutes and try again.';
    case 'INVALID_INPUT':
      return 'Please check your title and details before submitting.';
    case 'FORBIDDEN':
      return 'This request was blocked by the origin check.';
    case 'NETWORK_ERROR':
      return 'Could not reach the server. Check your connection and try again.';
    default:
      return status >= 500
        ? 'Feedback service is temporarily unavailable. Please try again shortly.'
        : 'Could not submit feedback. Please try again.';
  }
}

function inferCodeFromStatus(status: number): FeedbackErrorCode {
  if (status === 400) return 'INVALID_INPUT';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
  if (status === 429) return 'RATE_LIMITED';
  return 'UPSTREAM_ERROR';
}

export async function submitFeedback(
  input: FeedbackInput,
  fetchImpl: typeof fetch = fetch,
): Promise<FeedbackSubmitResult> {
  const validated = feedbackInputSchema.safeParse(input);
  if (!validated.success) {
    const fieldErrors: Partial<Record<'category' | 'title' | 'description', string>> = {};
    for (const issue of validated.error.issues) {
      const field = issue.path[0];
      if (
        (field === 'category' || field === 'title' || field === 'description') &&
        !fieldErrors[field]
      ) {
        fieldErrors[field] = issue.message;
      }
    }
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INPUT',
      message: validated.error.issues[0]?.message ?? defaultMessageForStatus(400, 'INVALID_INPUT'),
      fieldErrors,
    };
  }

  let response: Response;
  try {
    response = await fetchImpl(FEEDBACK_API_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validated.data),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      message: defaultMessageForStatus(0, 'NETWORK_ERROR'),
    };
  }

  const body = (await response.json().catch(() => null)) as
    | Partial<FeedbackSuccessResponse & FeedbackErrorResponse>
    | null;

  if (
    response.ok &&
    body?.ok === true &&
    typeof body.identifier === 'string' &&
    typeof body.url === 'string'
  ) {
    return {
      ok: true,
      identifier: body.identifier,
      url: body.url,
    };
  }

  const code = body?.error?.code ?? inferCodeFromStatus(response.status);
  const retryHeader = response.headers.get('Retry-After');
  const parsedRetry = retryHeader ? Number.parseInt(retryHeader, 10) : Number.NaN;
  const retryAfterSeconds =
    Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : undefined;

  return {
    ok: false,
    status: response.status,
    code,
    message: body?.error?.message || defaultMessageForStatus(response.status, code),
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
    ...(body?.error?.fieldErrors ? { fieldErrors: body.error.fieldErrors } : {}),
  };
}
