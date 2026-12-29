import { NextRequest } from 'next/server';
import { vi } from 'vitest';
import { DELETE, POST } from '../../../../app/api/world-layout/route';
import { FakeDatabase, ME, type RpcBody } from './fakeDatabase';

export * from './fakeDatabase';

/** Test files that use this need `vi.mock('server-only', () => ({}))`. */

const SITE = 'https://planet.example.com';
export const UPSTREAM = 'https://project.example.test';
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: ME, exp: 4_102_444_800 })).toString('base64url')}.s`;

export function layoutRequest(
  body: unknown, headers: HeadersInit = {}, cookies = { 'lp-access': TOKEN }, method: 'POST' | 'DELETE' = 'POST',
) {
  const request = new NextRequest(`${SITE}/api/world-layout`, {
    method,
    headers: { 'content-type': 'application/json', origin: SITE, host: 'planet.example.com', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
  return method === 'DELETE' ? DELETE(request) : POST(request);
}

/**
 * Connects the browser code to the real route, and the route to a database in
 * memory. `intercept` stands between browser and route: it may answer by itself,
 * or lose the answer.
 */
export function mockLayoutBackend(database = new FakeDatabase()) {
  for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']) vi.stubEnv(name, '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', UPSTREAM);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable-test-key');
  const backend: {
    database: FakeDatabase;
    intercept: (route: () => Promise<Response>, body: RpcBody, method: string) => Promise<Response>;
  } = { database, intercept: (route) => route() };
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const path = String(input);
    if (path === '/api/world-layout') {
      const method = init.method as 'POST' | 'DELETE';
      return backend.intercept(
        () => layoutRequest(init.body, undefined, undefined, method), JSON.parse(init.body as string), method);
    }
    if (path === `${UPSTREAM}/auth/v1/user`) return Response.json({ id: ME });
    const rpc = /\/rest\/v1\/rpc\/(\w+)$/.exec(path)?.[1];
    if (!rpc) throw new Error(`Unexpected request to ${path}`);
    try {
      return Response.json(database.call(rpc, JSON.parse(init.body as string)));
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'P0001';
      return Response.json({ code, message: (error as Error).message }, { status: code === '42501' ? 403 : 400 });
    }
  });
  return backend;
}
