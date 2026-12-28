import { z } from 'zod';

export const FEEDBACK_CATEGORIES = ['bug', 'feature', 'polish'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_TITLE_MIN = 4;
export const FEEDBACK_TITLE_MAX = 120;
export const FEEDBACK_DESCRIPTION_MIN = 8;
export const FEEDBACK_DESCRIPTION_MAX = 4000;

export const feedbackCategorySchema = z.enum(FEEDBACK_CATEGORIES);

export const feedbackContextSchema = z
  .strictObject({
    pathname: z.string().trim().max(200).optional(),
    viewport: z.string().trim().max(40).optional(),
    hubId: z.string().trim().max(80).optional(),
    appVersion: z.string().trim().max(40).optional(),
  })
  .optional();

export const feedbackInputSchema = z.strictObject({
  category: feedbackCategorySchema,
  title: z
    .string()
    .trim()
    .min(FEEDBACK_TITLE_MIN, `Title must be at least ${FEEDBACK_TITLE_MIN} characters.`)
    .max(FEEDBACK_TITLE_MAX, `Title must be at most ${FEEDBACK_TITLE_MAX} characters.`),
  description: z
    .string()
    .trim()
    .min(
      FEEDBACK_DESCRIPTION_MIN,
      `Details must be at least ${FEEDBACK_DESCRIPTION_MIN} characters.`,
    )
    .max(
      FEEDBACK_DESCRIPTION_MAX,
      `Details must be at most ${FEEDBACK_DESCRIPTION_MAX} characters.`,
    ),
  context: feedbackContextSchema,
});

export type FeedbackContext = NonNullable<z.infer<typeof feedbackContextSchema>>;
export type FeedbackInput = z.infer<typeof feedbackInputSchema>;

export type FeedbackErrorCode =
  | 'INVALID_INPUT'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'RATE_LIMITED'
  | 'FEEDBACK_NOT_CONFIGURED'
  | 'SUPABASE_NOT_CONFIGURED'
  | 'UPSTREAM_ERROR'
  | 'NETWORK_ERROR';

export interface FeedbackSuccessResponse {
  ok: true;
  identifier: string;
  url: string;
}

export interface FeedbackErrorResponse {
  error: {
    code: FeedbackErrorCode;
    message: string;
    fieldErrors?: Partial<Record<'category' | 'title' | 'description', string>>;
  };
}
