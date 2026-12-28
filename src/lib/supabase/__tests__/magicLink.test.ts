import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../../../../app/api/supabase/route';

vi.mock('server-only', () => ({}));

const site = 'https://planet.example.com';
const upstream = 'https://project.example.test';
const userId = '11111111-1111-4111-8111-111111111111';
const user = { id: userId, email: 'player@example.com' };
const accessToken = 'a'.repeat(24) + '.payload.signature';
const refreshToken = 'refresh-token-1';
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function post(body: unknown) {
  return POST(
    new NextRequest(site + '/api/supabase', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: site, host: 'planet.example.com' },
      body: JSON.stringify(body),
    }),
  );
}

function answer(status: number, body: unknown) {
  network.mockResolvedValueOnce(Response.json(body, { status }));
}

beforeEach(() => {
  vi.stubGlobal('fetch', network);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', upstream);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  network.mockReset();
  vi.resetModules();
});

describe('exchange_session', () => {
  it('verifies the access token with Supabase before setting HttpOnly cookies', async () => {
    answer(200, user);
    const response = await post({
      action: 'exchange_session',
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: 3600,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, user });
    expect(network).toHaveBeenCalledTimes(1);
    const [url, init] = network.mock.calls[0]!;
    expect(url).toBe(upstream + '/auth/v1/user');
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer ' + accessToken);

    const cookies = response.headers.getSetCookie().join('\n');
    expect(cookies).toContain('lp-access=' + accessToken);
    expect(cookies).toContain('lp-refresh=' + refreshToken);
    expect(cookies.toLowerCase()).toContain('httponly');
  });

  it('defaults expires_in to one hour', async () => {
    answer(200, user);
    const response = await post({
      action: 'exchange_session',
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    expect(response.status).toBe(200);
    const access = response.headers.getSetCookie().find((cookie) => cookie.startsWith('lp-access='));
    expect(access).toMatch(/Max-Age=3540/);
  });

  it('returns 401 and sets no cookies when Supabase rejects the access token', async () => {
    answer(401, { code: 401, msg: 'invalid JWT' });
    const response = await post({
      action: 'exchange_session',
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('returns 401 for an anonymous user', async () => {
    answer(200, { id: userId, is_anonymous: true });
    const response = await post({
      action: 'exchange_session',
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('rejects malformed or oversized input before calling Supabase', async () => {
    for (const body of [
      { action: 'exchange_session', access_token: 'short', refresh_token: refreshToken },
      { action: 'exchange_session', access_token: accessToken, refresh_token: 'short' },
      { action: 'exchange_session', access_token: accessToken },
      {
        action: 'exchange_session',
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: 86401,
      },
    ]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(network).not.toHaveBeenCalled();
  });
});

describe('verify_token_hash', () => {
  it('stores the session Supabase returns for a valid token hash', async () => {
    answer(200, { access_token: accessToken, refresh_token: refreshToken, expires_in: 3600, user });
    const response = await post({ action: 'verify_token_hash', token_hash: '0123456789abcdef' });
    expect(response.status).toBe(200);
    const [, init] = network.mock.calls[0]!;
    expect(JSON.parse(init.body as string)).toEqual({
      type: 'magiclink',
      token_hash: '0123456789abcdef',
    });
    expect(response.headers.getSetCookie().join('\n')).toContain('lp-refresh=' + refreshToken);
  });

  it('returns 401 for an expired token hash', async () => {
    answer(403, { error_code: 'otp_expired', msg: 'Email link is invalid or has expired' });
    const response = await post({ action: 'verify_token_hash', token_hash: '0123456789abcdef' });
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

type FakeWindow = {
  location: { pathname: string; search: string; hash: string };
  history: { replaceState: ReturnType<typeof vi.fn> };
  dispatched: string[];
};

function fakeWindow(pathname: string, search: string, hash: string): FakeWindow {
  const win: FakeWindow = {
    location: { pathname, search, hash },
    history: {
      replaceState: vi.fn((_state: unknown, _title: string, url: string) => {
        const hashAt = url.indexOf('#');
        const pathAndSearch = hashAt === -1 ? url : url.slice(0, hashAt);
        const queryAt = pathAndSearch.indexOf('?');
        win.location.pathname = queryAt === -1 ? pathAndSearch : pathAndSearch.slice(0, queryAt);
        win.location.search = queryAt === -1 ? '' : pathAndSearch.slice(queryAt);
        win.location.hash = hashAt === -1 ? '' : url.slice(hashAt);
      }),
    },
    dispatched: [],
  };
  const target = win as unknown as Record<string, unknown>;
  target.dispatchEvent = (event: { type: string }) => {
    win.dispatched.push(event.type);
    return true;
  };
  vi.stubGlobal('window', win);
  return win;
}

async function freshClient() {
  vi.resetModules();
  return import('../client');
}

const linkHash =
  '#access_token=' + accessToken + '&expires_in=3600&refresh_token=' + refreshToken +
  '&token_type=bearer&type=magiclink';

describe('consumeMagicLinkHash', () => {
  it('extracts the tokens, clears the fragment first, and announces the sign-in', async () => {
    const win = fakeWindow('/', '', linkHash);
    const fetchMock = vi.fn(async () => {
      expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/');
      return Response.json({ ok: true, user });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { consumeMagicLinkHash } = await freshClient();

    expect(await consumeMagicLinkHash()).toBe(true);
    expect(win.location.hash).toBe('');
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/supabase');
    expect(JSON.parse(init.body as string)).toEqual({
      action: 'exchange_session',
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: 3600,
    });
    expect(win.dispatched).toContain('lp-auth-change');
  });

  it('keeps the query string when clearing the fragment', async () => {
    const win = fakeWindow(
      '/play',
      '?hub=atrium',
      '#access_token=' + accessToken + '&refresh_token=' + refreshToken,
    );
    const fetchMock = vi.fn(async () => Response.json({ ok: true, user }));
    vi.stubGlobal('fetch', fetchMock);
    const { consumeMagicLinkHash } = await freshClient();
    expect(await consumeMagicLinkHash()).toBe(true);
    expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/play?hub=atrium');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).not.toHaveProperty('expires_in');
  });

  it('ignores fragments that are not sign-in links', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    for (const hash of ['', '#wardrobe', '#access_token=only-one-token', '#section=2']) {
      const win = fakeWindow('/', '', hash);
      const { consumeMagicLinkHash } = await freshClient();
      expect(await consumeMagicLinkHash()).toBe(false);
      expect(win.history.replaceState).not.toHaveBeenCalled();
      expect(win.location.hash).toBe(hash);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clears an error fragment from an expired link without signing in', async () => {
    const win = fakeWindow('/', '', '#error=access_denied&error_code=otp_expired');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { consumeMagicLinkHash } = await freshClient();
    expect(await consumeMagicLinkHash()).toBe(false);
    expect(win.location.hash).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns false and announces nothing when the proxy rejects the tokens', async () => {
    const win = fakeWindow('/', '', '#access_token=' + accessToken + '&refresh_token=' + refreshToken);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: { message: 'nope' } }, { status: 401 })),
    );
    const { consumeMagicLinkHash } = await freshClient();
    expect(await consumeMagicLinkHash()).toBe(false);
    expect(win.location.hash).toBe('');
    expect(win.dispatched).not.toContain('lp-auth-change');
  });

  it('supports ?token_hash= links and removes the hash from the query', async () => {
    const win = fakeWindow('/auth/callback', '?token_hash=0123456789abcdef&type=magiclink', '');
    const fetchMock = vi.fn(async () => Response.json({ ok: true, user }));
    vi.stubGlobal('fetch', fetchMock);
    const { consumeMagicLinkHash } = await freshClient();
    expect(await consumeMagicLinkHash()).toBe(true);
    expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/auth/callback');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      action: 'verify_token_hash',
      token_hash: '0123456789abcdef',
      type: 'magiclink',
    });
  });

  it('gives concurrent callers the same answer after the URL was cleared', async () => {
    fakeWindow('/', '', linkHash);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, user })));
    const { consumeMagicLinkHash } = await freshClient();
    const [first, second] = await Promise.all([consumeMagicLinkHash(), consumeMagicLinkHash()]);
    expect([first, second]).toEqual([true, true]);
    expect(await consumeMagicLinkHash()).toBe(true);
  });
});
