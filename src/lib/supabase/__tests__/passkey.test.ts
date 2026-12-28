import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseAttestedKey,
  parseAuthenticatorData,
  parseClientData,
} from '../../../../app/api/passkey/ceremony';
import { POST as loginOptions } from '../../../../app/api/passkey/login/options/route';
import { POST as loginVerify } from '../../../../app/api/passkey/login/verify/route';
import { POST as manage } from '../../../../app/api/passkey/manage/route';
import { POST as registerOptions } from '../../../../app/api/passkey/register/options/route';
import { POST as registerVerify } from '../../../../app/api/passkey/register/verify/route';
import { POST as unlock } from '../../../../app/api/passkey/unlock/route';
import { fromBase64Url, runPasskey, toBase64Url } from '../passkeys';

vi.mock('server-only', () => ({}));

const rpId = 'planet.example.com';
const origin = `https://${rpId}`;
const owner = '11111111-1111-4111-8111-111111111111';
const stranger = '22222222-2222-4222-8222-222222222222';
const challenge = '33333333-3333-4333-8333-333333333333';
const id = 'aWQ'; // "id"
const user = { id: owner, email: 'player@example.com', email_confirmed_at: '2030-01-01T00:00:00Z' };
const session = { access_token: 'access', refresh_token: 'refresh', expires_in: 3600, user };
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const row = {
  user_id: owner,
  sign_count: 0,
  public_key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
};
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

const encode = (value: string | Buffer) => Buffer.from(value).toString('base64url');
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest();

function request(body: unknown, { signedIn = false, site = origin } = {}) {
  const req = new NextRequest(`${site}/api/passkey`, {
    method: 'POST',
    headers: { origin: site, host: new URL(site).host, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (signedIn) req.cookies.set('lp-access', 'player-token');
  return req;
}

function clientData(type: string, overrides: object = {}) {
  return JSON.stringify({ type, origin, challenge: encode(challenge), ...overrides });
}

function authData({ flags = 0x05, count = 0, rp = rpId, tail = Buffer.alloc(0) } = {}) {
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(count);
  return Buffer.concat([hash(rp), Buffer.from([flags]), counter, tail]);
}

function assertion({ client = clientData('webauthn.get'), auth = authData(), handle = owner } = {}) {
  return {
    id,
    clientDataJSON: encode(client),
    authenticatorData: encode(auth),
    signature: encode(sign('sha256', Buffer.concat([auth, hash(client)]), privateKey)),
    userHandle: encode(handle),
  };
}

function attestedTail() {
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.alloc(16),
    Buffer.from([0, 2]),
    Buffer.from('id'),
    Buffer.from('a5010203262001215820', 'hex'),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from('225820', 'hex'),
    Buffer.from(jwk.y!, 'base64url'),
  ]);
}

const attestation = (tail = attestedTail()) => ({
  id,
  clientDataJSON: encode(clientData('webauthn.create')),
  authenticatorData: encode(authData({ flags: 0x45, tail })),
});

function answer(...values: unknown[]) {
  for (const value of values) network.mockResolvedValueOnce(Response.json(value));
}
const sent = (index: number) => {
  const [url, init] = network.mock.calls[index]!;
  return {
    path: url.replace('https://project.example.test', ''),
    method: init.method,
    auth: (init.headers as Record<string, string>).Authorization,
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
};

beforeEach(() => {
  vi.stubGlobal('fetch', network);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.example.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-placeholder');
  vi.stubEnv('WEBAUTHN_RP_ID', rpId);
  vi.stubEnv('WEBAUTHN_ORIGIN', origin);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  network.mockReset();
});

describe('ceremony helpers', () => {
  const parse = (json: string, purpose: 'register' | 'authenticate' = 'authenticate') =>
    parseClientData(Buffer.from(json), origin, purpose);

  it('returns the signed challenge', () => {
    expect(parse(clientData('webauthn.get'))).toBe(challenge);
    expect(parse(clientData('webauthn.create'), 'register')).toBe(challenge);
  });

  it.each([
    ['the wrong ceremony type', clientData('webauthn.create')],
    ['another origin', clientData('webauthn.get', { origin: 'https://evil.example' })],
    ['a cross-origin frame', clientData('webauthn.get', { crossOrigin: true })],
    ['a top origin', clientData('webauthn.get', { topOrigin: 'https://evil.example' })],
    ['a challenge that is not a UUID', clientData('webauthn.get', { challenge: encode('nope') })],
    ['malformed JSON', '{'],
  ])('rejects client data with %s', (_name, json) => {
    expect(() => parse(json)).toThrow();
  });

  it('reads the counter and checks the RP ID and flags', () => {
    const read = (auth: Buffer) => parseAuthenticatorData(auth, rpId, 'authenticate');
    expect(read(authData({ count: 7 }))).toBe(7);
    expect(read(authData({ flags: 0x1d }))).toBe(0); // synced passkey
    expect(() => read(authData({ rp: 'evil.example' }))).toThrow();
    expect(() => read(authData({ flags: 0x01 }))).toThrow(); // user not verified
    expect(() => read(authData({ flags: 0x04 }))).toThrow(); // user not present
    expect(() => read(authData({ flags: 0x15 }))).toThrow(); // backed up but not eligible
    expect(() => read(authData({ flags: 0x45 }))).toThrow(); // attested data on login
    expect(() => read(Buffer.alloc(36))).toThrow();
  });

  it('extracts the attested ES256 key and rejects other layouts', () => {
    const { id: attestedId, key } = parseAttestedKey(authData({ flags: 0x45, tail: attestedTail() }));
    expect(attestedId).toBe(id);
    expect(key.export({ type: 'spki', format: 'der' }).toString('base64url')).toBe(row.public_key);
    const offCurve = attestedTail();
    offCurve[offCurve.length - 1]! ^= 1;
    for (const tail of [offCurve, attestedTail().subarray(0, 60), Buffer.alloc(0)]) {
      expect(() => parseAttestedKey(authData({ flags: 0x45, tail }))).toThrow();
    }
  });

  it('round-trips base64url in the browser helpers', () => {
    const bytes = Uint8Array.from([0, 250, 251, 252, 253, 254, 255]);
    const text = toBase64Url(bytes.buffer);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(fromBase64Url(text)).toEqual(bytes);
  });
});

describe('relying party', () => {
  it('pins the configured origin', async () => {
    expect((await loginOptions(request({}, { site: 'https://evil.example' }))).status).toBe(403);
    expect(network).not.toHaveBeenCalled();
    answer(challenge);
    const response = await loginOptions(request({}));
    expect(await response.json()).toEqual({ challenge, rpId, ids: [] });
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('allows localhost in development only', async () => {
    const site = 'http://localhost:3000';
    vi.stubEnv('NODE_ENV', 'development');
    answer(challenge);
    expect(await (await loginOptions(request({}, { site }))).json()).toMatchObject({ rpId: 'localhost' });
    vi.stubEnv('NODE_ENV', 'production');
    expect((await loginOptions(request({}, { site }))).status).toBe(403);
  });

  it('accepts a parent domain as the RP ID but not an unrelated one', async () => {
    vi.stubEnv('WEBAUTHN_RP_ID', 'example.com');
    answer(challenge);
    expect((await loginOptions(request({}))).status).toBe(200);
    vi.stubEnv('WEBAUTHN_RP_ID', 'other.example');
    expect((await loginOptions(request({}))).status).toBe(403);
  });

  it('is unavailable without an RP ID or a service-role key', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    const response = await loginOptions(request({}));
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('email code');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-placeholder');
    vi.stubEnv('WEBAUTHN_RP_ID', '');
    expect((await loginOptions(request({}))).status).toBe(503);
    expect(network).not.toHaveBeenCalled();
  });
});

describe('registration', () => {
  it('requires a session', async () => {
    for (const route of [registerOptions, registerVerify, manage, unlock]) {
      expect((await route(request({ step: 'options' }))).status).toBe(401);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it('issues a player-bound challenge and lists existing passkeys', async () => {
    answer(user, [{ credential_id: id }], challenge);
    const response = await registerOptions(request({}, { signedIn: true }));
    expect(await response.json()).toEqual({
      challenge,
      rpId,
      userId: owner,
      email: 'player@example.com',
      ids: [id],
    });
    expect(sent(2)).toMatchObject({ auth: 'Bearer player-token', body: { p_purpose: 'register' } });
  });

  it('stores the attested key for the signed-in player', async () => {
    answer(user, true, null);
    const response = await registerVerify(request(attestation(), { signedIn: true }));
    expect(await response.json()).toEqual({ userId: owner, id });
    expect(sent(1)).toMatchObject({
      auth: 'Bearer player-token',
      body: { p_challenge: challenge, p_purpose: 'register' },
    });
    expect(sent(2)).toMatchObject({
      path: '/rest/v1/passkey_credentials',
      auth: 'Bearer service-placeholder',
      body: { ...row, credential_id: id },
    });
  });

  it('rejects a spent challenge or a mismatched credential ID without storing', async () => {
    answer(user, false);
    expect((await registerVerify(request(attestation(), { signedIn: true }))).status).toBe(403);
    answer(user, true);
    const mismatched = { ...attestation(), id: 'b3RoZXI' };
    expect((await registerVerify(request(mismatched, { signedIn: true }))).status).toBe(400);
    expect(network).toHaveBeenCalledTimes(4);
  });
});

describe('login', () => {
  it('verifies the assertion, advances the counter and sets HttpOnly cookies', async () => {
    answer(true, [row], [row], user, { ...user, hashed_token: 'hashed' }, session);
    const response = await loginVerify(request(assertion({ auth: authData({ count: 1 }) })));
    expect(await response.json()).toEqual({ userId: owner });
    expect(sent(0).body).toEqual({ p_challenge: challenge, p_purpose: 'authenticate' });
    expect(sent(2)).toMatchObject({ method: 'PATCH', body: { sign_count: 1 } });
    expect(sent(2).path).toContain('sign_count=eq.0');
    expect(sent(5).body).toEqual({ type: 'email', token_hash: 'hashed' });
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    for (const cookie of cookies) expect(cookie).toMatch(/HttpOnly/i);
  });

  const forged = { ...assertion(), signature: encode(sign('sha256', Buffer.from('x'), privateKey)) };
  it.each([
    ['a spent challenge', assertion(), [false]],
    ['an unknown credential', assertion(), [true, []]],
    ['a forged signature', forged, [true, [row]]],
    ['another user handle', assertion({ handle: stranger }), [true, [row]]],
    ['a missing user handle', { ...assertion(), userHandle: undefined }, [true, [row]]],
    ['a stale counter', assertion({ auth: authData({ count: 5 }) }), [true, [{ ...row, sign_count: 5 }]]],
    ['a passkey removed midway', assertion(), [true, [row], []]],
  ])('rejects %s without issuing a session', async (_name, body, answers) => {
    answer(...answers);
    const response = await loginVerify(request(body));
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toHaveLength(0);
    expect(network).toHaveBeenCalledTimes(answers.length);
  });

  it('rejects malformed proofs before spending a challenge', async () => {
    expect((await loginVerify(request({ id: '../users' }))).status).toBe(400);
    expect((await loginVerify(request(null))).status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('refuses a session that belongs to someone else', async () => {
    answer(true, [row], [row], user, { ...user, id: stranger, hashed_token: 'hashed' });
    const response = await loginVerify(request(assertion()));
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toHaveLength(0);
  });
});

describe('unlock and manage', () => {
  it('unlocks with a purpose-bound challenge and issues no session', async () => {
    answer(user, [{ credential_id: id }], challenge);
    const prepared = await unlock(request({ step: 'options' }, { signedIn: true }));
    expect((await prepared.json()).ids).toEqual([id]);
    expect(sent(2).body).toEqual({ p_purpose: 'unlock' });
    network.mockReset();

    answer(user, true, [row], [row]);
    const opened = await unlock(request({ step: 'verify', ...assertion() }, { signedIn: true }));
    expect(await opened.json()).toEqual({ userId: owner });
    expect(sent(1).body.p_purpose).toBe('unlock');
    expect(opened.headers.getSetCookie()).toHaveLength(0);
  });

  it("rejects another player's passkey", async () => {
    answer(user, true, [{ ...row, user_id: stranger }]);
    const body = { step: 'verify', ...assertion({ handle: stranger }) };
    expect((await unlock(request(body, { signedIn: true }))).status).toBe(403);
  });

  it('lists and removes passkeys under the player token', async () => {
    const listed = [{ credential_id: 'b3RoZXI', created_at: '2030-01-01T00:00:00Z' }];
    answer(user, [{ credential_id: id }], listed);
    const response = await manage(request({ remove: id }, { signedIn: true }));
    expect(await response.json()).toEqual({ credentials: listed });
    expect(sent(1)).toMatchObject({ method: 'DELETE', auth: 'Bearer player-token' });
    answer(user, []);
    expect((await manage(request({ remove: id }, { signedIn: true }))).status).toBe(404);
  });
});

describe('browser helper', () => {
  it('sends only the fields the server verifies', async () => {
    const buffer = (text: string) => Uint8Array.from(Buffer.from(text)).buffer;
    const get = vi.fn().mockResolvedValue({
      id,
      response: {
        clientDataJSON: buffer('client'),
        authenticatorData: buffer('auth'),
        signature: buffer('sig'),
        userHandle: buffer(owner),
      },
      getClientExtensionResults: () => ({ secret: true }),
    });
    vi.stubGlobal('navigator', { credentials: { get } });
    answer({ userId: owner });
    await expect(runPasskey('login', { challenge, rpId, ids: [] })).resolves.toEqual({ userId: owner });
    expect(get.mock.calls[0]![0].publicKey).toMatchObject({ rpId, userVerification: 'required' });
    const [url, init] = network.mock.calls[0]!;
    expect(url).toBe('/api/passkey/login/verify');
    expect(JSON.parse(init.body as string)).toEqual({
      id,
      clientDataJSON: encode('client'),
      authenticatorData: encode('auth'),
      signature: encode('sig'),
      userHandle: encode(owner),
    });
  });
});
