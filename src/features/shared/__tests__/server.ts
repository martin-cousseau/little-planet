import { vi } from 'vitest';

export const SCOPE = { spaceId: 'space', userId: 'me', worldId: 'world' };

export interface Call {
  action?: string;
  method: 'select' | 'insert' | 'update' | 'delete';
  table: string;
  name?: string;
  args?: Record<string, unknown>;
  values?: Record<string, unknown>;
  filters?: { column: string; op: string; value: unknown }[];
}

export interface MockProxyError {
  status: number;
  code?: string;
  message?: string;
}

/**
 * Stands in for the proxy. `answer` returns JSON data, or throws either a numeric
 * HTTP status or a `{ status, code, message }` object.
 */
export function mockProxy(answer: (call: Call) => unknown = () => undefined) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    const call = JSON.parse(init.body as string) as Call;
    calls.push(call);
    try {
      const rows =
        (await answer(call)) ??
        (call.method === 'insert' ? [call.values] : call.method === 'update' ? [{}] : []);
      return Response.json(rows);
    } catch (thrown) {
      if (typeof thrown === 'number') {
        return Response.json({ error: { message: 'no' } }, { status: thrown });
      }
      if (thrown && typeof thrown === 'object' && 'status' in thrown) {
        const err = thrown as MockProxyError;
        return Response.json(
          { error: { message: err.message ?? err.code ?? 'no', code: err.code } },
          { status: err.status },
        );
      }
      throw thrown;
    }
  });
  return calls;
}
