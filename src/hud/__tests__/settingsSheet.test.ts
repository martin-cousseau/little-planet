// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, byLabel, click, mount, press } from '@/features/shared/__tests__/dom';
import { onAuthChange } from '@/lib/supabase/client';
import { OPTIONS_MAX_AGE_MS } from '@/lib/supabase/passkeys';
import { useWorldStore } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';
import { SettingsSheet } from '../SettingsSheet';

const REGISTER = 'Register Face ID / Passkey';
const WAITING = 'Waiting for Face ID…';
const PHONE = { credential_id: 'cGhvbmU', created_at: '2030-01-02T09:30:00Z' };
const LAPTOP = { credential_id: 'bGFwdG9w', created_at: '2030-02-03T10:45:00Z' };

type Answer = object | number;

/** Stands in for the passkey and auth routes. A number answers with that status. */
function mockServer(overrides: Record<string, (body: Record<string, unknown>) => Answer> = {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  let challenge = 0;
  let credentials = [PHONE];
  const routes: Record<string, (body: Record<string, unknown>) => Answer> = {
    '/api/passkey/register/options': () => ({
      challenge: `challenge-${++challenge}`, rpId: 'planet.example.com', userId: 'me',
      ids: credentials.map((credential) => credential.credential_id),
    }),
    '/api/passkey/register/verify': () => {
      credentials = [...credentials, LAPTOP];
      return { userId: 'me' };
    },
    '/api/passkey/manage': ({ remove }) => {
      credentials = credentials.filter((credential) => credential.credential_id !== remove);
      return { credentials };
    },
    '/api/supabase': () => ({ ok: true }),
    ...overrides,
  };
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    calls.push({ path, body });
    const answer = routes[path]!(body);
    return typeof answer === 'number'
      ? new Response('{}', { status: answer })
      : new Response(JSON.stringify(answer));
  });
  return { calls, to: (path: string) => calls.filter((call) => call.path === path) };
}

function mockAuthenticator(available = true) {
  vi.stubGlobal('PublicKeyCredential', {
    isUserVerifyingPlatformAuthenticatorAvailable: async () => available,
  });
  const create = vi.fn<(options: CredentialCreationOptions) => Promise<unknown>>();
  vi.stubGlobal('navigator', { ...window.navigator, credentials: { create } });
  return create;
}

const CREDENTIAL = {
  id: LAPTOP.credential_id,
  response: { clientDataJSON: new ArrayBuffer(2), getAuthenticatorData: () => new ArrayBuffer(2) },
};

const signIn = () => useWorldStore.setState({ userId: 'me', spaceId: 'space', connectionStatus: 'connected' });
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const alertText = () => document.querySelector('[role="alert"]')?.textContent;
const statusText = () => document.querySelector('[role="status"]')?.textContent;
const listed = () => document.querySelectorAll('[aria-label="Registered passkeys"] li').length;

let mounted: Awaited<ReturnType<typeof mount>> | undefined;
const open = async (onClose = () => {}) => (mounted = await mount(createElement(SettingsSheet, { onClose })));

beforeEach(() => useWorldStore.getState().resetStore());
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('settings button', () => {
  it('sits directly above the chat button, in the same shape', async () => {
    mounted = await mount(createElement(EspressoHud));
    const gear = byLabel('Settings')!;
    const chat = byLabel('Open chat')!;
    expect(gear.nextElementSibling).toBe(chat);
    expect(gear.parentElement!.className).toContain('flex-col');
    expect(gear.className).toBe(chat.className);
    expect(gear.className).toContain('lp-glass-pill');
    const size = (node: HTMLElement) => node.querySelector('svg')!.getAttribute('width');
    expect(size(gear)).toBe(size(chat));
  });

  it('toggles the sheet, and gets the focus back', async () => {
    mounted = await mount(createElement(EspressoHud));
    const gear = byLabel('Settings') as HTMLButtonElement;
    expect(gear.getAttribute('aria-expanded')).toBe('false');
    expect(dialog()).toBeNull();
    gear.focus();
    await click(gear);
    expect(gear.getAttribute('aria-expanded')).toBe('true');
    expect(dialog()!.getAttribute('aria-modal')).toBe('true');
    expect(dialog()!.getAttribute('aria-label')).toBe('Settings');
    expect(document.activeElement).toBe(dialog());
    await click(gear);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(gear);
  });

  it.each([
    ['Escape', () => press('Escape')],
    ['the backdrop', () => click(byLabel('Close settings backdrop'))],
    ['the close button', () => click(byLabel('Close settings'))],
  ])('closes with %s', async (_, close) => {
    mounted = await mount(createElement(EspressoHud));
    await click(byLabel('Settings'));
    expect(dialog()).not.toBeNull();
    await close();
    expect(dialog()).toBeNull();
    expect(useWorldStore.getState().activeSheet).toBe('none');
  });

  it('stays open for any other key', async () => {
    const onClose = vi.fn();
    await open(onClose);
    await press('a');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Face ID and passkeys', () => {
  it('asks for an account in the local preview, without a request', async () => {
    mockAuthenticator();
    const { calls } = mockServer();
    await open();
    expect(dialog()!.textContent).toContain('Sign in to add Face ID');
    expect(dialog()!.textContent).toContain('Local preview');
    expect(button(REGISTER)).toBeNull();
    expect(button('Sign out')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('explains a browser without Face ID, and still lists other passkeys', async () => {
    mockAuthenticator(false);
    const server = mockServer();
    signIn();
    await open();
    expect(dialog()!.textContent).toContain('aren’t available in this browser');
    expect(button(REGISTER)).toBeNull();
    expect(listed()).toBe(1);
    expect(server.to('/api/passkey/register/options')).toEqual([]);
  });

  it('treats a browser without WebAuthn the same way', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    mockServer();
    signIn();
    await open();
    expect(dialog()!.textContent).toContain('aren’t available in this browser');
  });

  it('opens the prompt within the tap, then confirms and lists the new passkey', async () => {
    const create = mockAuthenticator();
    let approve!: (credential: unknown) => void;
    create.mockReturnValue(new Promise((resolve) => { approve = resolve; }));
    const server = mockServer();
    signIn();
    await open();
    const options = server.to('/api/passkey/register/options');
    expect(options).toHaveLength(1);
    expect(button(REGISTER)!.disabled).toBe(false);

    await act(async () => {
      button(REGISTER)!.click();
      // Still inside the tap: Safari would refuse a prompt that opens any later.
      expect(create).toHaveBeenCalledTimes(1);
    });
    const { publicKey } = create.mock.calls[0]![0];
    expect(new TextDecoder().decode(publicKey!.challenge as Uint8Array)).toBe('challenge-1');
    expect(button(WAITING)!.disabled).toBe(true);
    expect(listed()).toBe(1);

    await act(async () => approve(CREDENTIAL));
    expect(statusText()).toContain('You can now sign in with Face ID');
    expect(listed()).toBe(2);
    // A challenge works once.
    expect(server.to('/api/passkey/register/options')).toHaveLength(2);
    expect(button(REGISTER)!.disabled).toBe(false);
  });

  it.each([
    ['a cancelled prompt', new DOMException('', 'NotAllowedError'), 'cancelled or timed out'],
    ['a device that is already registered', new DOMException('', 'InvalidStateError'), 'already has a passkey'],
    ['anything else', new Error('boom'), 'wasn’t added'],
  ])('recovers from %s', async (_, error, message) => {
    const create = mockAuthenticator();
    create.mockRejectedValueOnce(error);
    const server = mockServer();
    signIn();
    await open();
    await click(button(REGISTER));
    expect(alertText()).toContain(message);
    expect(server.to('/api/passkey/register/options')).toHaveLength(2);

    create.mockResolvedValueOnce(CREDENTIAL);
    await click(button(REGISTER));
    expect(alertText()).toBeUndefined();
    expect(listed()).toBe(2);
  });

  it('says so when the session has ended', async () => {
    mockAuthenticator().mockResolvedValue(CREDENTIAL);
    mockServer({ '/api/passkey/register/verify': () => 401 });
    signIn();
    await open();
    await click(button(REGISTER));
    expect(alertText()).toContain('session has ended');
  });

  it('renews options before they expire', async () => {
    vi.useFakeTimers();
    mockAuthenticator();
    const server = mockServer();
    signIn();
    await open();
    expect(server.to('/api/passkey/register/options')).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(OPTIONS_MAX_AGE_MS); });
    expect(server.to('/api/passkey/register/options')).toHaveLength(2);
  });

  it('never prompts with options that expired while the timers slept', async () => {
    const create = mockAuthenticator();
    create.mockResolvedValue(CREDENTIAL);
    const server = mockServer();
    signIn();
    await open();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + OPTIONS_MAX_AGE_MS + 1 });
    await click(button(REGISTER));
    expect(create).not.toHaveBeenCalled();
    expect(alertText()).toContain('Tap once more');
    expect(server.to('/api/passkey/register/options')).toHaveLength(2);
    await click(button(REGISTER));
    expect(create).toHaveBeenCalledTimes(1);
    expect(listed()).toBe(2);
  });

  it('offers a retry when the server has no options or no list', async () => {
    mockAuthenticator();
    let down = true;
    const server = mockServer({
      '/api/passkey/register/options': () => (down ? 503 : { challenge: 'c', rpId: 'r', userId: 'me', ids: [] }),
      '/api/passkey/manage': () => (down ? 503 : { credentials: [] }),
    });
    signIn();
    await open();
    expect(dialog()!.textContent).toContain('couldn’t be prepared');
    expect(dialog()!.textContent).toContain('couldn’t be loaded');
    down = false;
    await click(button('Try again'));
    await click(button('Reload'));
    expect(button(REGISTER)!.disabled).toBe(false);
    expect(dialog()!.textContent).toContain('No passkeys yet.');
    expect(server.to('/api/passkey/manage')).toHaveLength(2);
  });

  it('removes a passkey only after a second tap', async () => {
    mockAuthenticator();
    const server = mockServer();
    signIn();
    await open();
    await click(document.querySelector<HTMLElement>('[aria-label^="Remove passkey added"]'));
    expect(server.to('/api/passkey/manage').map(({ body }) => body)).toEqual([{}]);
    await click(button('Delete?'));
    expect(server.to('/api/passkey/manage').at(-1)!.body).toEqual({ remove: PHONE.credential_id });
    expect(statusText()).toBe('Passkey removed.');
    expect(dialog()!.textContent).toContain('No passkeys yet.');
    // The old options would still exclude it.
    expect(server.to('/api/passkey/register/options')).toHaveLength(2);
  });

  it('keeps a passkey that could not be removed', async () => {
    mockAuthenticator();
    mockServer({ '/api/passkey/manage': ({ remove }) => (remove ? 500 : { credentials: [PHONE] }) });
    signIn();
    await open();
    await click(document.querySelector<HTMLElement>('[aria-label^="Remove passkey added"]'));
    await click(button('Delete?'));
    expect(alertText()).toContain('wasn’t removed');
    expect(listed()).toBe(1);
  });
});

describe('account', () => {
  it('shows the connection and signs out through the app', async () => {
    mockAuthenticator();
    const server = mockServer();
    const onChange = vi.fn();
    const unsubscribe = onAuthChange(onChange);
    signIn();
    await open();
    expect(dialog()!.textContent).toContain('Connected account');
    expect(dialog()!.textContent).toContain('Live with your shared space.');
    await click(button('Sign out'));
    expect(server.to('/api/supabase').map(({ body }) => body)).toEqual([{ action: 'sign_out' }]);
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('says so when signing out fails', async () => {
    mockAuthenticator();
    mockServer({ '/api/supabase': () => 503 });
    signIn();
    await open();
    await click(button('Sign out'));
    expect(alertText()).toContain('still signed in');
    expect(button('Sign out')!.disabled).toBe(false);
  });
});

describe('feedback & bug report', () => {
  const FEEDBACK_BUTTON = 'Report a bug or suggest a feature';

  it('opens FeedbackModal with the current hubId and closes cleanly on Escape without closing Settings', async () => {
    useWorldStore.setState({ currentHubId: 'sunlit-conservatory' });
    const onClose = vi.fn();
    await open(onClose);

    const trigger = button(FEEDBACK_BUTTON)!;
    expect(trigger).not.toBeNull();
    await click(trigger);

    const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
    const feedbackDialog = dialogs.find((el) => el.textContent?.includes('Send Feedback'));
    expect(feedbackDialog).toBeDefined();
    expect(feedbackDialog!.textContent).toContain('sunlit-conservatory');

    await press('Escape');
    expect(onClose).not.toHaveBeenCalled();
    expect(
      Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).some((el) =>
        el.textContent?.includes('Send Feedback'),
      ),
    ).toBe(false);
    expect(document.activeElement).toBe(trigger);

    await press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes only FeedbackModal when its backdrop is clicked and restores focus', async () => {
    const onClose = vi.fn();
    await open(onClose);

    const trigger = button(FEEDBACK_BUTTON)!;
    await click(trigger);

    const modalRoot = document.querySelector<HTMLElement>('[role="presentation"]');
    expect(modalRoot).not.toBeNull();
    const backdrop = modalRoot!.firstElementChild as HTMLElement;
    await click(backdrop);

    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[role="presentation"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps FeedbackModal interactive inside pointer-events-none HUD ancestors and marks Settings inert while open', async () => {
    const onClose = vi.fn();
    await open(onClose);

    const settingsWrapper = document.querySelector<HTMLElement>('[aria-label="Settings"]')?.parentElement;
    expect(settingsWrapper).not.toBeNull();
    expect(settingsWrapper!.hasAttribute('inert')).toBe(false);

    const trigger = button(FEEDBACK_BUTTON)!;
    await click(trigger);

    const modalRoot = document.querySelector<HTMLElement>('[role="presentation"]');
    expect(modalRoot).not.toBeNull();
    expect(modalRoot!.className).toContain('pointer-events-auto');
    expect(settingsWrapper!.hasAttribute('inert')).toBe(true);
    expect(settingsWrapper!.getAttribute('aria-hidden')).toBe('true');

    const cancelBtn = Array.from(modalRoot!.querySelectorAll<HTMLButtonElement>('button')).find(
      (el) => el.textContent?.trim() === 'Cancel',
    );
    expect(cancelBtn).toBeDefined();
    await click(cancelBtn!);

    expect(document.querySelector('[role="presentation"]')).toBeNull();
    expect(settingsWrapper!.hasAttribute('inert')).toBe(false);
    expect(settingsWrapper!.getAttribute('aria-hidden')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
