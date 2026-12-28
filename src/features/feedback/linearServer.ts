import { z } from 'zod';
import type { FeedbackCategory, FeedbackContext, FeedbackInput } from './schema';

export const LINEAR_GRAPHQL_ENDPOINT = 'https://api.linear.app/graphql';
export const DEFAULT_RATE_LIMIT_MAX = 5;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

export interface LinearFeedbackConfig {
  apiKey: string;
  teamId: string;
  projectId?: string;
  labelId?: string;
}

export interface CreatedLinearIssue {
  id: string;
  identifier: string;
  url: string;
}

export class LinearFeedbackError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string = 'UPSTREAM_ERROR',
  ) {
    super(message);
    this.name = 'LinearFeedbackError';
  }
}

function cleanEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Reads Linear triage settings strictly from server environment variables.
 * Returns null when required variables are missing so self-hosted deployments
 * degrade gracefully without any hardcoded team or project identifiers.
 */
export function readLinearConfig(
  env: Record<string, string | undefined> = process.env,
): LinearFeedbackConfig | null {
  const apiKey = cleanEnv(env.LINEAR_API_KEY);
  const teamId = cleanEnv(env.LINEAR_TEAM_ID);
  if (!apiKey || !teamId) return null;
  return {
    apiKey,
    teamId,
    projectId: cleanEnv(env.LINEAR_PROJECT_ID),
    labelId: cleanEnv(env.LINEAR_FEEDBACK_LABEL_ID),
  };
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check(key: string, now?: number): RateLimitResult;
  reset(): void;
}

/**
 * Sliding-window in-memory per-user rate limiter.
 * Prunes expired entries opportunistically to keep memory bounded.
 */
export function createRateLimiter(options?: {
  maxRequests?: number;
  windowMs?: number;
}): RateLimiter {
  const maxRequests = options?.maxRequests ?? DEFAULT_RATE_LIMIT_MAX;
  const windowMs = options?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const buckets = new Map<string, number[]>();

  function prune(now: number): void {
    if (buckets.size < 256) return;
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) buckets.delete(key);
      else buckets.set(key, fresh);
    }
  }

  return {
    check(key: string, now = Date.now()): RateLimitResult {
      prune(now);
      const cutoff = now - windowMs;
      const recent = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
      if (recent.length >= maxRequests) {
        const oldest = recent[0] ?? now;
        const retryAfterMs = Math.max(1000, oldest + windowMs - now);
        buckets.set(key, recent);
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        };
      }
      recent.push(now);
      buckets.set(key, recent);
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - recent.length),
        retryAfterSeconds: 0,
      };
    },
    reset(): void {
      buckets.clear();
    },
  };
}

const CATEGORY_META: Record<FeedbackCategory, { prefix: string; label: string }> = {
  bug: { prefix: '[Bug]', label: 'Bug Report' },
  feature: { prefix: '[Feature]', label: 'Feature Request' },
  polish: { prefix: '[Polish]', label: 'UI / UX Polish' },
};

function sanitizeSingleLine(value: string, maxLen: number): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, maxLen);
}

/** Strips query strings, fragments, and control characters from a route path. */
export function sanitizePathname(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = sanitizeSingleLine(raw, 200).split(/[?#]/, 1)[0]?.trim();
  if (!cleaned) return undefined;
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

export function sanitizeContext(context: FeedbackContext | undefined): FeedbackContext {
  if (!context) return {};
  const pathname = sanitizePathname(context.pathname);
  const viewportRaw = context.viewport ? sanitizeSingleLine(context.viewport, 40) : undefined;
  const viewport = viewportRaw && /^\d{2,5}x\d{2,5}$/i.test(viewportRaw) ? viewportRaw : undefined;
  const hubId = context.hubId ? sanitizeSingleLine(context.hubId, 80) : undefined;
  const appVersion = context.appVersion ? sanitizeSingleLine(context.appVersion, 40) : undefined;
  return {
    ...(pathname ? { pathname } : {}),
    ...(viewport ? { viewport } : {}),
    ...(hubId ? { hubId } : {}),
    ...(appVersion ? { appVersion } : {}),
  };
}

export function formatLinearTitle(input: Pick<FeedbackInput, 'category' | 'title'>): string {
  const { prefix } = CATEGORY_META[input.category];
  return `${prefix} ${sanitizeSingleLine(input.title, 120)}`;
}

/**
 * Formats a clean Markdown issue body for Linear.
 * Never embeds user emails, session tokens, cookies, or raw headers.
 */
export function formatLinearIssueMarkdown(input: FeedbackInput): string {
  const { label } = CATEGORY_META[input.category];
  const ctx = sanitizeContext(input.context);

  const lines: string[] = [
    `**Category:** ${label}`,
    `**Source:** In-App Feedback`,
    '',
    '## Details',
    '',
    input.description.trim(),
  ];

  const metaRows: string[] = [];
  if (ctx.pathname) metaRows.push(`- **Route:** \`${ctx.pathname}\``);
  if (ctx.viewport) metaRows.push(`- **Viewport:** \`${ctx.viewport}\``);
  if (ctx.hubId) metaRows.push(`- **Hub:** \`${ctx.hubId}\``);
  if (ctx.appVersion) metaRows.push(`- **App Version:** \`${ctx.appVersion}\``);

  if (metaRows.length > 0) {
    lines.push('', '## Client Context', '', ...metaRows);
  }

  return lines.join('\n');
}

export const LINEAR_BUG_PRIORITY = 2; // Linear High priority
export const PRIORITY_LABEL_NAME = 'High Priority';
const LABEL_REQUEST_TIMEOUT_MS = 6_000;
const PRIORITY_LABEL_CACHE_MAX = 256;

const TEAM_LABELS_QUERY = `
query TeamLabels($teamId: String!) {
  team(id: $teamId) {
    labels(first: 250) {
      nodes {
        id
        name
      }
    }
  }
  issueLabels(filter: { name: { eqIgnoreCase: "High Priority" } }) {
    nodes {
      id
      name
      team {
        id
      }
    }
  }
}
`.trim();

const ISSUE_LABEL_CREATE_MUTATION = `
mutation IssueLabelCreate($input: IssueLabelCreateInput!) {
  issueLabelCreate(input: $input) {
    success
    issueLabel {
      id
      name
    }
  }
}
`.trim();

const ISSUE_CREATE_MUTATION = `
mutation IssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
    issue {
      id
      identifier
      url
    }
  }
}
`.trim();

const graphqlErrorsSchema = z
  .array(
    z.object({
      message: z.string().optional(),
    }),
  )
  .optional();

const labelNodeSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string(),
});

const workspaceLabelNodeSchema = labelNodeSchema.extend({
  team: z
    .object({
      id: z.string().trim().min(1),
    })
    .nullable()
    .optional(),
});

const teamLabelsResponseSchema = z.object({
  data: z
    .object({
      team: z
        .object({
          labels: z
            .object({
              nodes: z.array(labelNodeSchema),
            })
            .nullable()
            .optional(),
        })
        .nullable()
        .optional(),
      issueLabels: z
        .object({
          nodes: z.array(workspaceLabelNodeSchema),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  errors: graphqlErrorsSchema,
});

const issueLabelCreateResponseSchema = z.object({
  data: z
    .object({
      issueLabelCreate: z
        .object({
          success: z.boolean(),
          issueLabel: z
            .object({
              id: z.string().trim().min(1),
              name: z.string(),
            })
            .nullable()
            .optional(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  errors: graphqlErrorsSchema,
});

const linearResponseSchema = z.object({
  data: z
    .object({
      issueCreate: z
        .object({
          success: z.boolean(),
          issue: z
            .object({
              id: z.string().min(1),
              identifier: z.string().min(1),
              url: z.string().url(),
            })
            .nullable()
            .optional(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  errors: graphqlErrorsSchema,
});

const priorityLabelCache = new Map<string, string>();

/** Clears the in-memory Priority label cache (intended for tests). */
export function clearPriorityLabelCache(): void {
  priorityLabelCache.clear();
}

function cachePriorityLabel(teamId: string, labelId: string): void {
  if (priorityLabelCache.size >= PRIORITY_LABEL_CACHE_MAX && !priorityLabelCache.has(teamId)) {
    priorityLabelCache.clear();
  }
  priorityLabelCache.set(teamId, labelId);
}

function isPriorityLabelName(name: string): boolean {
  return name.trim().toLowerCase() === PRIORITY_LABEL_NAME.toLowerCase();
}

type LabelLookupResult =
  | { status: 'found'; id: string }
  | { status: 'not_found' }
  | { status: 'error' };

async function lookupPriorityLabel(
  config: LinearFeedbackConfig,
  fetchImpl: typeof fetch,
): Promise<LabelLookupResult> {
  let response: Response;
  try {
    response = await fetchImpl(LINEAR_GRAPHQL_ENDPOINT, {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(LABEL_REQUEST_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        Authorization: config.apiKey,
      },
      body: JSON.stringify({
        query: TEAM_LABELS_QUERY,
        variables: { teamId: config.teamId },
      }),
    });
  } catch {
    return { status: 'error' };
  }

  if (!response?.ok) {
    return { status: 'error' };
  }

  const raw = await response.json().catch(() => null);
  const parsed = teamLabelsResponseSchema.safeParse(raw);
  if (!parsed.success || (parsed.data.errors && parsed.data.errors.length > 0)) {
    return { status: 'error' };
  }

  const teamNodes = parsed.data.data?.team?.labels?.nodes;
  const workspaceNodes = parsed.data.data?.issueLabels?.nodes;
  if (!teamNodes && !workspaceNodes) {
    return { status: 'error' };
  }

  const teamMatch = teamNodes?.find((node) => isPriorityLabelName(node.name));
  if (teamMatch) {
    return { status: 'found', id: teamMatch.id };
  }

  if (workspaceNodes) {
    const scopedMatch = workspaceNodes.find(
      (node) => isPriorityLabelName(node.name) && node.team?.id === config.teamId,
    );
    if (scopedMatch) {
      return { status: 'found', id: scopedMatch.id };
    }

    const workspaceMatch = workspaceNodes.find(
      (node) => isPriorityLabelName(node.name) && !node.team,
    );
    if (workspaceMatch) {
      return { status: 'found', id: workspaceMatch.id };
    }
  }

  return { status: 'not_found' };
}

async function createPriorityLabel(
  config: LinearFeedbackConfig,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  let response: Response;
  try {
    response = await fetchImpl(LINEAR_GRAPHQL_ENDPOINT, {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(LABEL_REQUEST_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        Authorization: config.apiKey,
      },
      body: JSON.stringify({
        query: ISSUE_LABEL_CREATE_MUTATION,
        variables: {
          input: {
            name: PRIORITY_LABEL_NAME,
            teamId: config.teamId,
          },
        },
      }),
    });
  } catch {
    return undefined;
  }

  if (!response?.ok) {
    return undefined;
  }

  const raw = await response.json().catch(() => null);
  const parsed = issueLabelCreateResponseSchema.safeParse(raw);
  if (!parsed.success || (parsed.data.errors && parsed.data.errors.length > 0)) {
    return undefined;
  }

  const created = parsed.data.data?.issueLabelCreate;
  if (!created?.success || !created.issueLabel) {
    return undefined;
  }

  return created.issueLabel.id;
}

/**
 * Resolves (or lazily creates) the Linear "Priority" label for the configured team.
 * Never throws: any network, HTTP, schema, or GraphQL failure degrades gracefully
 * to undefined so bug issue creation still succeeds.
 */
export async function resolvePriorityLabelId(
  config: LinearFeedbackConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  const cached = priorityLabelCache.get(config.teamId);
  if (cached) return cached;

  try {
    const initial = await lookupPriorityLabel(config, fetchImpl);
    if (initial.status === 'found') {
      cachePriorityLabel(config.teamId, initial.id);
      return initial.id;
    }
    if (initial.status === 'error') {
      return undefined;
    }

    const createdId = await createPriorityLabel(config, fetchImpl);
    if (createdId) {
      cachePriorityLabel(config.teamId, createdId);
      return createdId;
    }

    // Creation may fail when another request creates the label concurrently; re-check once.
    const retry = await lookupPriorityLabel(config, fetchImpl);
    if (retry.status === 'found') {
      cachePriorityLabel(config.teamId, retry.id);
      return retry.id;
    }

    return undefined;
  } catch {
    return undefined;
  }
}

export async function createLinearIssue(
  config: LinearFeedbackConfig,
  input: FeedbackInput,
  fetchImpl: typeof fetch = fetch,
): Promise<CreatedLinearIssue> {
  const isBug = input.category === 'bug';
  const priorityLabelId = isBug
    ? await resolvePriorityLabelId(config, fetchImpl)
    : undefined;

  const labelIds: string[] = [];
  if (config.labelId) labelIds.push(config.labelId);
  if (priorityLabelId && !labelIds.includes(priorityLabelId)) {
    labelIds.push(priorityLabelId);
  }

  const variables: { input: Record<string, unknown> } = {
    input: {
      teamId: config.teamId,
      title: formatLinearTitle(input),
      description: formatLinearIssueMarkdown(input),
      ...(config.projectId ? { projectId: config.projectId } : {}),
      ...(labelIds.length > 0 ? { labelIds } : {}),
      ...(isBug ? { priority: LINEAR_BUG_PRIORITY } : {}),
    },
  };

  let response: Response;
  try {
    response = await fetchImpl(LINEAR_GRAPHQL_ENDPOINT, {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: config.apiKey,
      },
      body: JSON.stringify({
        query: ISSUE_CREATE_MUTATION,
        variables,
      }),
    });
  } catch {
    throw new LinearFeedbackError(502, 'Could not reach the issue tracker.');
  }

  if (!response.ok) {
    throw new LinearFeedbackError(
      502,
      'Issue tracker rejected the submission.',
    );
  }

  const raw = await response.json().catch(() => null);
  const parsed = linearResponseSchema.safeParse(raw);
  if (!parsed.success || (parsed.data.errors && parsed.data.errors.length > 0)) {
    throw new LinearFeedbackError(502, 'Issue tracker returned an unexpected response.');
  }

  const created = parsed.data.data?.issueCreate;
  if (!created?.success || !created.issue) {
    throw new LinearFeedbackError(502, 'Issue tracker could not create the issue.');
  }

  return created.issue;
}

/** Shared per-process rate limiter (max 5 submissions per 10 minutes per user). */
export const feedbackRateLimiter = createRateLimiter();
