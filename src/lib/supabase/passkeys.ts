import { postJson } from './client';

/** Zero-dependency WebAuthn helpers for Face ID and other platform passkeys. */

export type PasskeyOptions = {
  challenge: string;
  rpId: string;
  userId?: string;
  email?: string;
  ids: string[];
};
export type PasskeyCredential = { credential_id: string; created_at: string };
export type PasskeyMode = 'register' | 'login' | 'unlock';

/** Refetch options before the server's three-minute challenge expires. */
export const OPTIONS_MAX_AGE_MS = 150_000;

export async function platformAvailable(): Promise<boolean> {
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export function toBase64Url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const decoded = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function descriptor(id: string): PublicKeyCredentialDescriptor {
  return { type: 'public-key', id: fromBase64Url(id) };
}

export function preparePasskey(mode: PasskeyMode): Promise<PasskeyOptions> {
  return mode === 'unlock'
    ? postJson('/api/passkey/unlock', { step: 'options' })
    : postJson(`/api/passkey/${mode}/options`, {});
}

export async function listPasskeys(): Promise<PasskeyCredential[]> {
  const data = await postJson<{ credentials: PasskeyCredential[] }>('/api/passkey/manage', {});
  return data.credentials;
}

export async function removePasskey(id: string): Promise<PasskeyCredential[]> {
  const data = await postJson<{ credentials: PasskeyCredential[] }>('/api/passkey/manage', {
    remove: id,
  });
  return data.credentials;
}

/**
 * Runs the Face ID prompt and verifies the result on the server. Call it
 * directly from a tap with options fetched beforehand: Safari only shows the
 * prompt while the tap's user activation lasts.
 */
export async function runPasskey(
  mode: PasskeyMode,
  options: PasskeyOptions,
): Promise<{ userId: string }> {
  const encoder = new TextEncoder();
  const challenge = encoder.encode(options.challenge);

  if (mode === 'register') {
    if (!options.userId) throw new Error('Sign in before adding a passkey');
    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: { id: options.rpId, name: 'Little Planet' },
        user: {
          id: encoder.encode(options.userId),
          name: options.email ?? options.userId,
          displayName: options.email ?? 'Little Planet player',
        },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        attestation: 'none',
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          residentKey: 'required',
          userVerification: 'required',
        },
        excludeCredentials: options.ids.map(descriptor),
      },
    })) as PublicKeyCredential | null;
    if (!credential) throw new Error('Passkey prompt was cancelled');
    const response = credential.response as AuthenticatorAttestationResponse;
    return postJson('/api/passkey/register/verify', {
      id: credential.id,
      clientDataJSON: toBase64Url(response.clientDataJSON),
      authenticatorData: toBase64Url(response.getAuthenticatorData()),
    });
  }

  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: options.rpId,
      userVerification: 'required',
      allowCredentials: options.ids.map(descriptor),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('Passkey prompt was cancelled');
  const response = credential.response as AuthenticatorAssertionResponse;
  // Pick fields by name. Never serialize the credential or its extensions.
  const proof = {
    id: credential.id,
    clientDataJSON: toBase64Url(response.clientDataJSON),
    authenticatorData: toBase64Url(response.authenticatorData),
    signature: toBase64Url(response.signature),
    userHandle: response.userHandle ? toBase64Url(response.userHandle) : undefined,
  };
  return mode === 'unlock'
    ? postJson('/api/passkey/unlock', { step: 'verify', ...proof })
    : postJson('/api/passkey/login/verify', proof);
}
