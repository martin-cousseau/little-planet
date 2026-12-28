import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { POST } from '../../../../app/api/feedback/route';
import { FeedbackModal, formatContextSummary } from '../FeedbackModal';
import { FEEDBACK_API_PATH, submitFeedback } from '../feedbackClient';
import {
  clearPriorityLabelCache,
  createLinearIssue,
  createRateLimiter,
  feedbackRateLimiter,
  formatLinearIssueMarkdown,
  formatLinearTitle,
  LINEAR_BUG_PRIORITY,
  LINEAR_GRAPHQL_ENDPOINT,
  readLinearConfig,
  sanitizePathname,
} from '../linearServer';
import {
  FEEDBACK_DESCRIPTION_MAX,
  FEEDBACK_TITLE_MAX,
  feedbackInputSchema,
  type FeedbackInput,
} from '../schema';

const TEST_USER_A = '11111111-1111-4111-8111-111111111111';
const TEST_USER_B = '22222222-2222-4222-8222-222222222222';
const TEST_SUPABASE_URL = 'https://mock-project.supabase.co';

const VALID_PAYLOAD: FeedbackInput = {
  category: 'bug',
  title: 'Avatar clips into conservatory table',
  description: 'When walking north-east near the center table, the character foot overlaps the rim.',
  context: {
    pathname: '/hub?token=secret-should-strip#frag',
    viewport: '390x844',
    hubId: 'sunlit-conservatory',
    appVersion: '0.2.0',
  },
};

function makeRequest(
  body: unknown,
  options?: {
    accessToken?: string;
    contentType?: string;
    secFetchSite?: string;
    origin?: string;
  },
): NextRequest {
  const headers = new Headers();
  if (options?.contentType !== '') {
    headers.set('content-type', options?.contentType ?? 'application/json');
  }
  headers.set('host', 'little-planet.example.com');
  if (options?.origin) headers.set('origin', options.origin);
  if (options?.secFetchSite) headers.set('sec-fetch-site', options.secFetchSite);
  if (options?.accessToken) {
    headers.set('cookie', `lp-access=${options.accessToken}`);
  }
  return new NextRequest('https://little-planet.example.com/api/feedback', {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function mockSupabaseAndLinearFetch(options: {
  userId?: string;
  userEmail?: string;
  authStatus?: number;
  linearStatus?: number;
  linearBody?: unknown;
  labelsStatus?: number;
  labelsBody?: unknown;
  labelCreateStatus?: number;
  labelCreateBody?: unknown;
  onLinearCall?: (init: RequestInit | undefined) => void;
}) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url === `${TEST_SUPABASE_URL}/auth/v1/user`) {
      if (options.authStatus && options.authStatus !== 200) {
        return new Response(JSON.stringify({ msg: 'Invalid token' }), {
          status: options.authStatus,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          id: options.userId ?? TEST_USER_A,
          email: options.userEmail ?? 'player@example.com',
          is_anonymous: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url === LINEAR_GRAPHQL_ENDPOINT) {
      options.onLinearCall?.(init);
      const parsedBody =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as { query?: string })
          : undefined;
      const query = parsedBody?.query ?? '';

      if (query.includes('TeamLabels') || query.includes('issueLabels')) {
        return new Response(
          JSON.stringify(
            options.labelsBody ?? {
              data: {
                team: {
                  labels: {
                    nodes: [{ id: 'lbl-priority-mock', name: 'High Priority' }],
                  },
                },
                issueLabels: {
                  nodes: [],
                },
              },
            },
          ),
          {
            status: options.labelsStatus ?? 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (query.includes('IssueLabelCreate') || query.includes('issueLabelCreate')) {
        return new Response(
          JSON.stringify(
            options.labelCreateBody ?? {
              data: {
                issueLabelCreate: {
                  success: true,
                  issueLabel: {
                    id: 'lbl-priority-created',
                    name: 'High Priority',
                  },
                },
              },
            },
          ),
          {
            status: options.labelCreateStatus ?? 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      return new Response(
        JSON.stringify(
          options.linearBody ?? {
            data: {
              issueCreate: {
                success: true,
                issue: {
                  id: 'issue-uuid-123',
                  identifier: 'LIT-99',
                  url: 'https://linear.app/little-planet/issue/LIT-99',
                },
              },
            },
          },
        ),
        {
          status: options.linearStatus ?? 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }

    throw new Error(`Unexpected fetch URL in test: ${url}`);
  });
}

describe('feedbackInputSchema validation', () => {
  it('accepts valid payloads with and without context', () => {
    expect(feedbackInputSchema.safeParse(VALID_PAYLOAD).success).toBe(true);
    expect(
      feedbackInputSchema.safeParse({
        category: 'feature',
        title: '  Add dark mode toggle  ',
        description: '  Please add a manual theme toggle inside settings.  ',
      }).success,
    ).toBe(true);
  });

  it('rejects titles that are too short, whitespace-only, or too long', () => {
    expect(
      feedbackInputSchema.safeParse({
        category: 'bug',
        title: '   abc   ',
        description: 'Valid long description here.',
      }).success,
    ).toBe(false);

    expect(
      feedbackInputSchema.safeParse({
        category: 'bug',
        title: 'a'.repeat(FEEDBACK_TITLE_MAX + 1),
        description: 'Valid long description here.',
      }).success,
    ).toBe(false);
  });

  it('rejects descriptions that are too short or too long', () => {
    expect(
      feedbackInputSchema.safeParse({
        category: 'polish',
        title: 'Valid title',
        description: '  short  ',
      }).success,
    ).toBe(false);

    expect(
      feedbackInputSchema.safeParse({
        category: 'polish',
        title: 'Valid title',
        description: 'x'.repeat(FEEDBACK_DESCRIPTION_MAX + 1),
      }).success,
    ).toBe(false);
  });

  it('rejects invalid categories and unexpected extra fields', () => {
    expect(
      feedbackInputSchema.safeParse({
        category: 'question',
        title: 'Valid title',
        description: 'Valid description text.',
      }).success,
    ).toBe(false);

    expect(
      feedbackInputSchema.safeParse({
        ...VALID_PAYLOAD,
        extraSecretField: 'nope',
      }).success,
    ).toBe(false);
  });
});

describe('linearServer pure helpers', () => {
  beforeEach(() => {
    clearPriorityLabelCache();
  });

  it('reads config strictly from env and returns null when required vars are missing', () => {
    expect(readLinearConfig({})).toBeNull();
    expect(readLinearConfig({ LINEAR_API_KEY: 'lin_api_test' })).toBeNull();
    expect(readLinearConfig({ LINEAR_TEAM_ID: 'team-1' })).toBeNull();
    expect(
      readLinearConfig({
        LINEAR_API_KEY: '  lin_api_test  ',
        LINEAR_TEAM_ID: ' team-1 ',
        LINEAR_PROJECT_ID: ' proj-1 ',
        LINEAR_FEEDBACK_LABEL_ID: ' label-1 ',
      }),
    ).toEqual({
      apiKey: 'lin_api_test',
      teamId: 'team-1',
      projectId: 'proj-1',
      labelId: 'label-1',
    });
  });

  it('sanitizes pathname by stripping query params and hash fragments', () => {
    expect(sanitizePathname('/gym?session=secret#top')).toBe('/gym');
    expect(sanitizePathname('hub/main?email=private@example.com')).toBe('/hub/main');
    expect(sanitizePathname('   ')).toBeUndefined();
  });

  it('formats Linear title and Markdown body cleanly without leaking secrets', () => {
    expect(formatLinearTitle(VALID_PAYLOAD)).toBe('[Bug] Avatar clips into conservatory table');
    const md = formatLinearIssueMarkdown(VALID_PAYLOAD);
    expect(md).toContain('**Category:** Bug Report');
    expect(md).toContain('## Details');
    expect(md).toContain('## Client Context');
    expect(md).toContain('- **Route:** `/hub`');
    expect(md).toContain('- **Viewport:** `390x844`');
    expect(md).not.toContain('secret-should-strip');
    expect(md).not.toContain('frag');
  });

  it('enforces sliding-window per-user rate limits and resets after window expires', () => {
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000 });
    expect(limiter.check('u1', 1000).allowed).toBe(true);
    expect(limiter.check('u1', 2000).allowed).toBe(true);

    const blocked = limiter.check('u1', 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(58);

    // Other user unaffected
    expect(limiter.check('u2', 3000).allowed).toBe(true);

    // Window expires
    expect(limiter.check('u1', 62_000).allowed).toBe(true);
  });

  it('createLinearIssue sends GraphQL mutation with optional projectId and labelIds', async () => {
    let capturedHeaders: HeadersInit | undefined;
    let capturedBody: Record<string, unknown> | undefined;

    const fakeFetch: typeof fetch = async (url, init) => {
      expect(url).toBe(LINEAR_GRAPHQL_ENDPOINT);
      capturedHeaders = init?.headers;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          data: {
            issueCreate: {
              success: true,
              issue: {
                id: 'lin-id-1',
                identifier: 'LIT-101',
                url: 'https://linear.app/little-planet/issue/LIT-101',
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const result = await createLinearIssue(
      {
        apiKey: 'lin_api_mock',
        teamId: 'team-abc',
        projectId: 'proj-xyz',
        labelId: 'lbl-feedback',
      },
      VALID_PAYLOAD,
      fakeFetch,
    );

    expect(result).toEqual({
      id: 'lin-id-1',
      identifier: 'LIT-101',
      url: 'https://linear.app/little-planet/issue/LIT-101',
    });
    expect((capturedHeaders as Record<string, string>).Authorization).toBe('lin_api_mock');
    const vars = (capturedBody?.variables as { input: Record<string, unknown> }).input;
    expect(vars.teamId).toBe('team-abc');
    expect(vars.projectId).toBe('proj-xyz');
    expect(vars.labelIds).toEqual(['lbl-feedback']);
    expect(vars.title).toBe('[Bug] Avatar clips into conservatory table');
  });
});

describe('linearServer bug Priority label behavior', () => {
  const baseConfig = {
    apiKey: 'lin_api_mock',
    teamId: 'team-abc',
    projectId: 'proj-xyz',
    labelId: 'lbl-feedback',
  };

  function makeIssueCreateResponse(identifier = 'LIT-201') {
    return new Response(
      JSON.stringify({
        data: {
          issueCreate: {
            success: true,
            issue: {
              id: `issue-${identifier}`,
              identifier,
              url: `https://linear.app/little-planet/issue/${identifier}`,
            },
          },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  beforeEach(() => {
    clearPriorityLabelCache();
  });

  it('resolves team Priority label case-insensitively for bugs, merges with configured labelId, and sets priority 2', async () => {
    const calls: Array<{ query: string; variables: Record<string, unknown>; signal?: AbortSignal | null }> = [];

    const fakeFetch: typeof fetch = async (url, init) => {
      expect(url).toBe(LINEAR_GRAPHQL_ENDPOINT);
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };
      calls.push({ query: body.query, variables: body.variables, signal: init?.signal });

      if (body.query.includes('TeamLabels')) {
        return new Response(
          JSON.stringify({
            data: {
              team: {
                labels: {
                  nodes: [
                    { id: 'lbl-other', name: 'Feedback' },
                    { id: 'lbl-priority-mock', name: '  high priority  ' },
                  ],
                },
              },
              issueLabels: { nodes: [] },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return makeIssueCreateResponse('LIT-201');
    };

    const issue = await createLinearIssue(baseConfig, VALID_PAYLOAD, fakeFetch);
    expect(issue.identifier).toBe('LIT-201');
    expect(calls).toHaveLength(2);
    expect(calls[0]?.query).toContain('TeamLabels');
    expect(calls[0]?.variables).toEqual({ teamId: 'team-abc' });
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);

    const createInput = calls[1]?.variables.input as Record<string, unknown>;
    expect(createInput.labelIds).toEqual(['lbl-feedback', 'lbl-priority-mock']);
    expect(createInput.priority).toBe(LINEAR_BUG_PRIORITY);
    expect(createInput.priority).toBe(2);
  });

  it('dedupes labelIds when config.labelId already matches the resolved Priority label', async () => {
    const createInputs: Array<Record<string, unknown>> = [];

    const fakeFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };
      if (body.query.includes('TeamLabels')) {
        return new Response(
          JSON.stringify({
            data: {
              team: {
                labels: {
                  nodes: [{ id: 'lbl-priority-mock', name: 'High Priority' }],
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      createInputs.push(body.variables.input as Record<string, unknown>);
      return makeIssueCreateResponse('LIT-202');
    };

    await createLinearIssue(
      { apiKey: 'lin_api_mock', teamId: 'team-abc', labelId: 'lbl-priority-mock' },
      VALID_PAYLOAD,
      fakeFetch,
    );

    expect(createInputs).toHaveLength(1);
    expect(createInputs[0]?.labelIds).toEqual(['lbl-priority-mock']);
    expect(createInputs[0]?.priority).toBe(2);
  });

  it('accepts a workspace-level Priority label (team: null) and ignores another team label', async () => {
    const queries: string[] = [];
    let createInput: Record<string, unknown> | undefined;

    const fakeFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };
      queries.push(body.query);

      if (body.query.includes('TeamLabels')) {
        return new Response(
          JSON.stringify({
            data: {
              team: { labels: { nodes: [] } },
              issueLabels: {
                nodes: [
                  { id: 'lbl-other-team', name: 'High Priority', team: { id: 'team-other' } },
                  { id: 'lbl-priority-workspace', name: 'High Priority', team: null },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      createInput = body.variables.input as Record<string, unknown>;
      return makeIssueCreateResponse('LIT-203');
    };

    await createLinearIssue(
      { apiKey: 'lin_api_mock', teamId: 'team-abc' },
      VALID_PAYLOAD,
      fakeFetch,
    );

    expect(queries.some((q) => q.includes('IssueLabelCreate'))).toBe(false);
    expect(createInput?.labelIds).toEqual(['lbl-priority-workspace']);
    expect(createInput?.priority).toBe(2);
  });

  it('creates the Priority label when missing on the team and attaches the created label id', async () => {
    const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];

    const fakeFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };
      calls.push(body);

      if (body.query.includes('TeamLabels')) {
        return new Response(
          JSON.stringify({
            data: {
              team: { labels: { nodes: [{ id: 'lbl-bug', name: 'Bug' }] } },
              issueLabels: { nodes: [] },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (body.query.includes('IssueLabelCreate')) {
        return new Response(
          JSON.stringify({
            data: {
              issueLabelCreate: {
                success: true,
                issueLabel: { id: 'lbl-priority-created', name: 'High Priority' },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return makeIssueCreateResponse('LIT-204');
    };

    const issue = await createLinearIssue(baseConfig, VALID_PAYLOAD, fakeFetch);
    expect(issue.identifier).toBe('LIT-204');
    expect(calls).toHaveLength(3);
    expect(calls[0]?.query).toContain('TeamLabels');
    expect(calls[1]?.query).toContain('IssueLabelCreate');
    expect(calls[1]?.variables).toEqual({
      input: { name: 'High Priority', teamId: 'team-abc' },
    });

    const createInput = calls[2]?.variables.input as Record<string, unknown>;
    expect(createInput.labelIds).toEqual(['lbl-feedback', 'lbl-priority-created']);
    expect(createInput.priority).toBe(2);
  });

  it('re-runs label lookup once when IssueLabelCreate fails due to a concurrent creation race', async () => {
    let lookupCount = 0;
    let createInput: Record<string, unknown> | undefined;

    const fakeFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };

      if (body.query.includes('TeamLabels')) {
        lookupCount += 1;
        return new Response(
          JSON.stringify({
            data: {
              team: {
                labels: {
                  nodes:
                    lookupCount === 1
                      ? []
                      : [{ id: 'lbl-priority-raced', name: 'High Priority' }],
                },
              },
              issueLabels: { nodes: [] },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (body.query.includes('IssueLabelCreate')) {
        return new Response(
          JSON.stringify({
            errors: [{ message: 'Duplicate label name' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      createInput = body.variables.input as Record<string, unknown>;
      return makeIssueCreateResponse('LIT-205');
    };

    const issue = await createLinearIssue(baseConfig, VALID_PAYLOAD, fakeFetch);
    expect(issue.identifier).toBe('LIT-205');
    expect(lookupCount).toBe(2);
    expect(createInput?.labelIds).toEqual(['lbl-feedback', 'lbl-priority-raced']);
    expect(createInput?.priority).toBe(2);
  });

  it('does not look up labels, attach Priority, or elevate priority for feature and polish submissions', async () => {
    for (const category of ['feature', 'polish'] as const) {
      const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];
      const fakeFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          query: string;
          variables: Record<string, unknown>;
        };
        calls.push(body);
        return makeIssueCreateResponse(`LIT-${category}`);
      };

      const payload: FeedbackInput = {
        ...VALID_PAYLOAD,
        category,
        title: `Non-bug ${category} item`,
      };

      const issue = await createLinearIssue(baseConfig, payload, fakeFetch);
      expect(issue.identifier).toBe(`LIT-${category}`);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.query).toContain('IssueCreate');
      expect(calls[0]?.query).not.toContain('TeamLabels');
      expect(calls[0]?.query).not.toContain('IssueLabelCreate');

      const createInput = calls[0]?.variables.input as Record<string, unknown>;
      expect(createInput.labelIds).toEqual(['lbl-feedback']);
      expect(createInput).not.toHaveProperty('priority');
    }
  });

  it('still creates bug issues with priority 2 when label lookup throws, returns 500, or returns GraphQL errors', async () => {
    const failureModes: Array<{
      name: string;
      respond: () => Promise<Response>;
    }> = [
      {
        name: 'network throw',
        respond: async () => {
          throw new TypeError('Network failure');
        },
      },
      {
        name: 'HTTP 500',
        respond: async () => new Response('Internal Server Error', { status: 500 }),
      },
      {
        name: 'GraphQL errors',
        respond: async () =>
          new Response(
            JSON.stringify({ data: null, errors: [{ message: 'Rate limited' }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      },
      {
        name: 'malformed body',
        respond: async () =>
          new Response('not-json', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      },
    ];

    for (const mode of failureModes) {
      clearPriorityLabelCache();
      let createInput: Record<string, unknown> | undefined;

      const fakeFetch: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          query: string;
          variables: Record<string, unknown>;
        };
        if (body.query.includes('TeamLabels')) {
          return mode.respond();
        }
        createInput = body.variables.input as Record<string, unknown>;
        return makeIssueCreateResponse('LIT-206');
      };

      const issue = await createLinearIssue(baseConfig, VALID_PAYLOAD, fakeFetch);
      expect(issue.identifier, mode.name).toBe('LIT-206');
      expect(createInput?.labelIds, mode.name).toEqual(['lbl-feedback']);
      expect(createInput?.priority, mode.name).toBe(2);
    }
  });

  it('still creates bug issues with priority 2 when lookup returns empty and label creation fails', async () => {
    let createInput: Record<string, unknown> | undefined;
    let labelCreateAttempted = false;

    const fakeFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };

      if (body.query.includes('TeamLabels')) {
        return new Response(
          JSON.stringify({
            data: { team: { labels: { nodes: [] } }, issueLabels: { nodes: [] } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (body.query.includes('IssueLabelCreate')) {
        labelCreateAttempted = true;
        return new Response(
          JSON.stringify({
            data: { issueLabelCreate: { success: false, issueLabel: null } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      createInput = body.variables.input as Record<string, unknown>;
      return makeIssueCreateResponse('LIT-207');
    };

    const issue = await createLinearIssue(
      { apiKey: 'lin_api_mock', teamId: 'team-abc' },
      VALID_PAYLOAD,
      fakeFetch,
    );
    expect(labelCreateAttempted).toBe(true);
    expect(issue.identifier).toBe('LIT-207');
    expect(createInput).not.toHaveProperty('labelIds');
    expect(createInput?.priority).toBe(2);
  });

  it('caches resolved Priority label id per teamId across repeated bug submissions and does not cache failures', async () => {
    let lookupCalls = 0;
    let shouldFailLookup = true;

    const fakeFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };
      if (body.query.includes('TeamLabels')) {
        lookupCalls += 1;
        if (shouldFailLookup) {
          return new Response('boom', { status: 500 });
        }
        return new Response(
          JSON.stringify({
            data: {
              team: {
                labels: {
                  nodes: [{ id: 'lbl-priority-cached', name: 'High Priority' }],
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return makeIssueCreateResponse('LIT-208');
    };

    // First call fails lookup — must not be cached
    await createLinearIssue(baseConfig, VALID_PAYLOAD, fakeFetch);
    expect(lookupCalls).toBe(1);

    // Second call succeeds lookup and caches for team-abc
    shouldFailLookup = false;
    await createLinearIssue(baseConfig, VALID_PAYLOAD, fakeFetch);
    expect(lookupCalls).toBe(2);

    // Third call for the same teamId reuses cache (no new lookup)
    await createLinearIssue(baseConfig, VALID_PAYLOAD, fakeFetch);
    expect(lookupCalls).toBe(2);

    // Different teamId performs its own lookup
    await createLinearIssue({ ...baseConfig, teamId: 'team-other' }, VALID_PAYLOAD, fakeFetch);
    expect(lookupCalls).toBe(3);
  });
});

describe('POST /api/feedback route handler', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    feedbackRateLimiter.reset();
    clearPriorityLabelCache();
    process.env.SUPABASE_URL = TEST_SUPABASE_URL;
    process.env.SUPABASE_ANON_KEY = 'mock-anon-key';
    delete process.env.LINEAR_API_KEY;
    delete process.env.LINEAR_TEAM_ID;
    delete process.env.LINEAR_PROJECT_ID;
    delete process.env.LINEAR_FEEDBACK_LABEL_ID;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('rejects non-JSON requests with 415 and cross-site requests with 403', async () => {
    const nonJson = await POST(makeRequest(VALID_PAYLOAD, { contentType: 'text/plain' }));
    expect(nonJson.status).toBe(415);

    const crossSite = await POST(makeRequest(VALID_PAYLOAD, { secFetchSite: 'cross-site' }));
    expect(crossSite.status).toBe(403);
  });

  it('rejects invalid input with 400 and fieldErrors', async () => {
    const res = await POST(
      makeRequest({ category: 'bug', title: 'Hi', description: 'Short' }, { accessToken: 'tok' }),
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.code).toBe('INVALID_INPUT');
    expect(json.error.fieldErrors?.title).toBeTruthy();
    expect(json.error.fieldErrors?.description).toBeTruthy();
  });

  it('returns 401 for unauthenticated requests', async () => {
    const res = await POST(makeRequest(VALID_PAYLOAD));
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error.code).toBe('UNAUTHORIZED');
  });

  it('returns 503 FEEDBACK_NOT_CONFIGURED when Linear env vars are missing', async () => {
    mockSupabaseAndLinearFetch({ userId: TEST_USER_A });
    const res = await POST(makeRequest(VALID_PAYLOAD, { accessToken: 'valid-token' }));
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json).toEqual({
      error: {
        code: 'FEEDBACK_NOT_CONFIGURED',
        message: 'Issue tracker feedback is not configured on this deployment.',
      },
    });
  });

  it('creates a Linear issue when authenticated and configured, without leaking email or tokens', async () => {
    process.env.LINEAR_API_KEY = 'lin_api_secret_test';
    process.env.LINEAR_TEAM_ID = 'team-123';
    process.env.LINEAR_PROJECT_ID = 'project-456';
    process.env.LINEAR_FEEDBACK_LABEL_ID = 'label-789';

    let linearRequestBody = '';
    mockSupabaseAndLinearFetch({
      userId: TEST_USER_A,
      userEmail: 'private-user@example.com',
      onLinearCall: (init) => {
        linearRequestBody = String(init?.body ?? '');
      },
    });

    const res = await POST(
      makeRequest(VALID_PAYLOAD, { accessToken: 'super-secret-session-token' }),
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      identifier: 'LIT-99',
      url: 'https://linear.app/little-planet/issue/LIT-99',
    });

    expect(linearRequestBody).toContain('team-123');
    expect(linearRequestBody).toContain('project-456');
    expect(linearRequestBody).toContain('label-789');
    expect(linearRequestBody).toContain('lbl-priority-mock');
    expect(linearRequestBody).toContain('/hub');
    expect(linearRequestBody).not.toContain('private-user@example.com');
    expect(linearRequestBody).not.toContain('super-secret-session-token');
    expect(linearRequestBody).not.toContain('secret-should-strip');

    const issueCreatePayload = JSON.parse(linearRequestBody) as {
      variables: { input: { labelIds: string[]; priority: number } };
    };
    expect(issueCreatePayload.variables.input.labelIds).toEqual([
      'label-789',
      'lbl-priority-mock',
    ]);
    expect(issueCreatePayload.variables.input.priority).toBe(2);
  });

  it('does not attach Priority label or elevated priority on route POST for non-bug feedback', async () => {
    process.env.LINEAR_API_KEY = 'lin_api_secret_test';
    process.env.LINEAR_TEAM_ID = 'team-123';
    process.env.LINEAR_FEEDBACK_LABEL_ID = 'label-789';

    const linearBodies: string[] = [];
    mockSupabaseAndLinearFetch({
      userId: TEST_USER_A,
      onLinearCall: (init) => {
        linearBodies.push(String(init?.body ?? ''));
      },
    });

    const featurePayload: FeedbackInput = {
      category: 'feature',
      title: 'Add ambient rain slider',
      description: 'Let players tune ambient rain intensity separately from music.',
    };

    const res = await POST(makeRequest(featurePayload, { accessToken: 'valid-token' }));
    expect(res.status).toBe(201);
    expect(linearBodies).toHaveLength(1);

    const parsed = JSON.parse(linearBodies[0]!) as {
      query: string;
      variables: { input: Record<string, unknown> };
    };
    expect(parsed.query).toContain('IssueCreate');
    expect(parsed.variables.input.labelIds).toEqual(['label-789']);
    expect(parsed.variables.input).not.toHaveProperty('priority');
  });

  it('enforces per-user rate limit and returns 429 on the 6th submission', async () => {
    process.env.LINEAR_API_KEY = 'lin_api_secret_test';
    process.env.LINEAR_TEAM_ID = 'team-123';

    mockSupabaseAndLinearFetch({ userId: TEST_USER_A });

    for (let i = 0; i < 5; i += 1) {
      const okRes = await POST(makeRequest(VALID_PAYLOAD, { accessToken: 'valid-token' }));
      expect(okRes.status).toBe(201);
    }

    const limitedRes = await POST(makeRequest(VALID_PAYLOAD, { accessToken: 'valid-token' }));
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers.get('Retry-After')).toBeTruthy();
    const limitedJson = await limitedRes.json();
    expect(limitedJson.error.code).toBe('RATE_LIMITED');

    // A second authenticated user is not affected by user A's bucket
    vi.restoreAllMocks();
    mockSupabaseAndLinearFetch({ userId: TEST_USER_B });
    const userBRes = await POST(makeRequest(VALID_PAYLOAD, { accessToken: 'valid-token-b' }));
    expect(userBRes.status).toBe(201);
  });
});

describe('submitFeedback client helper', () => {
  it('short-circuits invalid input before calling fetch', async () => {
    const spyFetch = vi.fn<typeof fetch>();
    const res = await submitFeedback(
      { category: 'bug', title: 'No', description: 'Too short' },
      spyFetch,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('INVALID_INPUT');
      expect(res.status).toBe(400);
    }
    expect(spyFetch).not.toHaveBeenCalled();
  });

  it('returns created issue identifier and url on success', async () => {
    const mockFetch: typeof fetch = async (url, init) => {
      expect(url).toBe(FEEDBACK_API_PATH);
      expect(init?.method).toBe('POST');
      return new Response(
        JSON.stringify({
          ok: true,
          identifier: 'LIT-88',
          url: 'https://linear.app/little-planet/issue/LIT-88',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res = await submitFeedback(VALID_PAYLOAD, mockFetch);
    expect(res).toEqual({
      ok: true,
      identifier: 'LIT-88',
      url: 'https://linear.app/little-planet/issue/LIT-88',
    });
  });

  it('maps 503 FEEDBACK_NOT_CONFIGURED, 429 Retry-After, and network errors cleanly', async () => {
    const unconfigured = await submitFeedback(VALID_PAYLOAD, async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 'FEEDBACK_NOT_CONFIGURED',
            message: 'Issue tracker feedback is not configured on this deployment.',
          },
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    expect(unconfigured.ok).toBe(false);
    if (!unconfigured.ok) {
      expect(unconfigured.code).toBe('FEEDBACK_NOT_CONFIGURED');
      expect(unconfigured.status).toBe(503);
    }

    const rateLimited = await submitFeedback(VALID_PAYLOAD, async () =>
      new Response(
        JSON.stringify({
          error: { code: 'RATE_LIMITED', message: 'Slow down' },
        }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '120' },
        },
      ),
    );
    expect(rateLimited.ok).toBe(false);
    if (!rateLimited.ok) {
      expect(rateLimited.code).toBe('RATE_LIMITED');
      expect(rateLimited.retryAfterSeconds).toBe(120);
    }

    const offline = await submitFeedback(VALID_PAYLOAD, async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(offline.ok).toBe(false);
    if (!offline.ok) {
      expect(offline.code).toBe('NETWORK_ERROR');
      expect(offline.status).toBe(0);
    }
  });
});

describe('FeedbackModal UI rendering', () => {
  it('renders nothing when closed', () => {
    const html = renderToStaticMarkup(
      createElement(FeedbackModal, {
        open: false,
        onClose: () => {},
      }),
    );
    expect(html).toBe('');
  });

  it('renders frosted-glass dialog with segmented category controls, inputs, and context summary', () => {
    const html = renderToStaticMarkup(
      createElement(FeedbackModal, {
        open: true,
        onClose: () => {},
        hubId: 'sunlit-conservatory',
        appVersion: '0.2.0',
      }),
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('lp-glass-panel');
    expect(html).toContain('Send Feedback');
    expect(html).toContain('>Bug<');
    expect(html).toContain('>Feature<');
    expect(html).toContain('>Polish<');
    expect(html).toContain('sunlit-conservatory');
    expect(html).toContain('v0.2.0');
    expect(html).toContain('Submit');
  });

  it('enables pointer events on its root wrapper and bounds height for mobile viewports without full-screen backdrop blur', () => {
    const html = renderToStaticMarkup(
      createElement(FeedbackModal, {
        open: true,
        onClose: () => {},
        hubId: 'sunlit-conservatory',
      }),
    );

    // Must explicitly restore pointer-events when mounted inside pointer-events-none HUD layers.
    expect(html).toMatch(/class="[^"]*pointer-events-auto[^"]*"[^>]*role="presentation"/);
    // Avoid stacked full-screen backdrop-blur layers over Canvas2D/glass panels on iOS WebKit.
    expect(html).not.toContain('backdrop-blur-xs');
    // Keep dialog scrollable inside 100dvh on mobile viewports when the virtual keyboard opens.
    expect(html).toContain('max-h-[calc(100dvh-2rem)]');
    expect(html).toContain('overflow-y-auto');
  });

  it('formats context summary cleanly', () => {
    expect(
      formatContextSummary({
        pathname: '/gym',
        viewport: '390x844',
        hubId: 'sunlit-conservatory',
        appVersion: '0.2.0',
      }),
    ).toBe('/gym · 390×844 · sunlit-conservatory · v0.2.0');
  });
});
