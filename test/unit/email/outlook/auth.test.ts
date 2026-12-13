import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicClientApplication } from '@azure/msal-node';
import { createOutlookAuth, OUTLOOK_SCOPES, OutlookNotConnectedError } from '../../../../src/email/outlook/index.ts';
import { createLogger, memorySink, REDACTED } from '../../../../src/log/index.ts';
import { createKeychainSecret, type KeychainSecret } from '../../../../src/secrets/index.ts';
import { FAKE_ACCOUNT, FAKE_CLIENT_ID, startFakeMicrosoft, type FakeMicrosoft } from '../../../support/fake-microsoft.ts';

/** The Keychain fake: an in-memory entry behind the real adapter. */
function fakeKeychain() {
  const saved = new Map<string, string>();
  const createEntry = vi.fn((service: string) => ({
    getPassword: () => saved.get(service) ?? null,
    setPassword: (value: string) => { saved.set(service, value); }, deletePassword: () => saved.delete(service),
  }));
  return { saved, createEntry, secret: createKeychainSecret('job-applier:mail:outlook', { createEntry }) };
}

let ms: FakeMicrosoft;
beforeEach(async () => { ms = await startFakeMicrosoft(); });
afterEach(async () => { await ms.stop(); });

const authWith = (secret: KeychainSecret, extra: { logger?: ReturnType<typeof createLogger>; tenant?: string } = {}) =>
  createOutlookAuth({ clientId: FAKE_CLIENT_ID, secret, fetch: ms.fetch, ...extra });

describe('Outlook device-code sign-in', () => {
  it('asks for Mail.Read only, uses no client secret and stores the tokens in the Keychain', async () => {
    const keychain = fakeKeychain();
    const auth = authWith(keychain.secret);
    expect(await auth.status()).toEqual({ connected: false });
    const shown: string[] = [];
    expect(await auth.connect((message) => shown.push(message))).toEqual({ account: FAKE_ACCOUNT });
    expect(shown).toEqual(['To sign in, open https://microsoft.com/devicelogin and enter FAKE-CODE.']);

    const deviceCode = ms.requests.find((request) => request.path.endsWith('/oauth2/v2.0/devicecode'))!;
    const scopes = deviceCode.form!.get('scope')!.split(' ');
    expect(scopes).toContain('Mail.Read');
    expect(scopes.filter((scope) => !['openid', 'profile', 'offline_access'].includes(scope))).toEqual(['Mail.Read']);
    expect(OUTLOOK_SCOPES).toEqual(['Mail.Read']);
    for (const request of ms.requests.filter((item) => item.form)) {
      expect(request.form!.has('client_secret')).toBe(false);
      expect(request.form!.has('client_assertion')).toBe(false);
    }

    expect(keychain.createEntry).toHaveBeenCalledWith('job-applier:mail:outlook', 'job-applier');
    const stored = keychain.saved.get('job-applier:mail:outlook')!;
    expect(stored).toContain('fake-refresh-token-1');
    expect(await auth.status()).toEqual({ connected: true, account: FAKE_ACCOUNT });

    // A second process reads the same Keychain entry and gets a token without signing in again.
    const later = authWith(keychain.secret);
    expect(await later.getAccessToken()).toBe('fake-access-token-1');
    expect(ms.grants('refresh_token')).toHaveLength(0);
  });

  it('waits through authorization_pending polls', async () => {
    ms.options.pendingPolls = 2;
    const keychain = fakeKeychain();
    expect(await authWith(keychain.secret).connect(() => undefined)).toEqual({ account: FAKE_ACCOUNT });
    expect(ms.requests.filter((request) => request.path.endsWith('/oauth2/v2.0/token'))).toHaveLength(3);
  });

  it('refreshes an expired access token with the refresh token and saves the new one', async () => {
    ms.options.expiresIn = 60; // MSAL treats a token this close to expiry as expired.
    const keychain = fakeKeychain();
    const auth = authWith(keychain.secret);
    await auth.connect(() => undefined);
    expect(await auth.getAccessToken()).toBe('fake-access-token-2');
    expect(ms.grants('refresh_token')).toHaveLength(1);
    expect(ms.grants('refresh_token')[0]!.form!.get('refresh_token')).toBe('fake-refresh-token-1');
    expect(keychain.saved.get('job-applier:mail:outlook')).toContain('fake-refresh-token-2');
  });

  it('forces a refresh when asked even if the access token is still valid', async () => {
    const keychain = fakeKeychain();
    const auth = authWith(keychain.secret);
    await auth.connect(() => undefined);
    expect(await auth.getAccessToken()).toBe('fake-access-token-1');
    expect(await auth.getAccessToken(true)).toBe('fake-access-token-2');
  });

  it('reports a revoked refresh token as not connected', async () => {
    ms.options.expiresIn = 60;
    const keychain = fakeKeychain();
    const auth = authWith(keychain.secret);
    await auth.connect(() => undefined);
    ms.options.refreshRevoked = true;
    const error = await auth.getAccessToken().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OutlookNotConnectedError);
    expect((error as Error).message).toBe('The Outlook sign-in has expired. Run `apply mail connect outlook`.');
  });

  it('defaults to the global fetch and reads status from the Keychain only', async () => {
    const auth = createOutlookAuth({ clientId: FAKE_CLIENT_ID, secret: fakeKeychain().secret });
    expect(await auth.status()).toEqual({ connected: false });
  });

  it('is not connected without a stored sign-in', async () => {
    const auth = authWith(fakeKeychain().secret);
    await expect(auth.getAccessToken()).rejects.toThrow('Outlook is not connected. Run `apply mail connect outlook`.');
  });

  it('replaces the stored sign-in when a different account connects', async () => {
    const keychain = fakeKeychain();
    await authWith(keychain.secret).connect(() => undefined);
    ms.options.signInAs = { username: 'other@example.test', oid: '00000000-0000-4000-8000-0000000000cc' };
    const auth = authWith(keychain.secret);
    expect(await auth.connect(() => undefined)).toEqual({ account: 'other@example.test' });
    expect(await auth.status()).toEqual({ connected: true, account: 'other@example.test' });
    const stored = keychain.saved.get('job-applier:mail:outlook')!;
    expect(stored).not.toContain(FAKE_ACCOUNT);
    expect(await authWith(keychain.secret).status()).toEqual({ connected: true, account: 'other@example.test' });
  });

  it('keeps one account when the same account connects again', async () => {
    const keychain = fakeKeychain();
    await authWith(keychain.secret).connect(() => undefined);
    const auth = authWith(keychain.secret);
    expect(await auth.connect(() => undefined)).toEqual({ account: FAKE_ACCOUNT });
    expect(await auth.getAccessToken()).toBe('fake-access-token-2');
  });

  it('stops using tokens once a refresh carries permissions beyond read-only mail', async () => {
    const keychain = fakeKeychain();
    const auth = authWith(keychain.secret);
    await auth.connect(() => undefined);
    ms.options.grantedScope = 'Mail.Read Mail.Send openid profile offline_access';
    const error = await auth.getAccessToken(true).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OutlookNotConnectedError);
    expect((error as Error).message).toBe(
      'Outlook granted permissions beyond read-only mail; Outlook mail is not read until that is removed',
    );
  });

  it('does not save a refresh that carries permissions beyond read-only mail', async () => {
    const keychain = fakeKeychain();
    const auth = authWith(keychain.secret);
    await auth.connect(() => undefined);
    const before = keychain.saved.get('job-applier:mail:outlook');
    ms.options.grantedScope = 'Mail.Read Mail.Send openid profile offline_access';
    await expect(auth.getAccessToken(true)).rejects.toBeInstanceOf(OutlookNotConnectedError);
    expect(keychain.saved.get('job-applier:mail:outlook')).toBe(before);
    // A good refresh is saved again, and overlapping calls do not trip over each other.
    ms.options.grantedScope = undefined;
    const [first, second] = await Promise.all([auth.getAccessToken(true), auth.getAccessToken()]);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(keychain.saved.get('job-applier:mail:outlook')).not.toBe(before);
    // A failed call does not block the queue.
    ms.options.refreshRevoked = true;
    ms.options.expiresIn = 60;
    await auth.getAccessToken(true).catch(() => undefined);
    ms.options.refreshRevoked = false;
    await expect(auth.getAccessToken(true)).resolves.toBeTruthy();
  });

  it('refuses and does not store a grant broader than read-only mail', async () => {
    ms.options.grantedScope = 'Mail.Read Mail.Send openid profile offline_access';
    const keychain = fakeKeychain();
    const auth = authWith(keychain.secret);
    await expect(auth.connect(() => undefined)).rejects.toThrow(
      'Outlook granted permissions beyond read-only mail; the sign-in was not saved',
    );
    expect(keychain.saved.size).toBe(0);
    // Nothing held over from the refused sign-in either.
    expect(await auth.status()).toEqual({ connected: false });
  });

  it('refuses a grant without Mail.Read', async () => {
    ms.options.grantedScope = 'openid profile offline_access User.Read';
    const keychain = fakeKeychain();
    await expect(authWith(keychain.secret).connect(() => undefined)).rejects.toThrow('beyond read-only mail');
    expect(keychain.saved.size).toBe(0);
  });

  it('treats a sign-in that returns no account as incomplete', async () => {
    const keychain = fakeKeychain();
    const spy = vi.spyOn(PublicClientApplication.prototype, 'acquireTokenByDeviceCode').mockResolvedValue(null);
    try {
      await expect(authWith(keychain.secret).connect(() => undefined)).rejects.toThrow('Outlook sign-in did not complete');
    } finally {
      spy.mockRestore();
    }
    expect(keychain.saved.size).toBe(0);
  });

  it('turns a declined sign-in into a fixed message', async () => {
    ms.options.denyDeviceCode = true;
    const keychain = fakeKeychain();
    await expect(authWith(keychain.secret, { tenant: 'consumers' }).connect(() => undefined)).rejects.toThrow(/^Outlook sign-in failed$/);
    expect(keychain.saved.size).toBe(0);
    expect(ms.requests.some((request) => request.path.startsWith('/login/consumers/'))).toBe(true);
  });

  it('reports Keychain failures with fixed messages', async () => {
    const broken: KeychainSecret = {
      get: async () => { throw new Error('Could not read the secret from Keychain'); },
      set: async () => { throw new Error('Could not write the secret to Keychain'); },
    };
    const auth = authWith(broken);
    expect(await auth.status()).toEqual({ connected: false });
    await expect(auth.getAccessToken()).rejects.toThrow('Could not read the Outlook sign-in');
    await expect(auth.connect(() => undefined)).rejects.toThrow('Outlook sign-in failed');
  });

  it('reports other token failures generically', async () => {
    const keychain = fakeKeychain();
    const auth = authWith(keychain.secret);
    await auth.connect(() => undefined);
    await ms.stop();
    await expect(auth.getAccessToken(true)).rejects.toThrow(/^Could not get an Outlook access token$/);
    ms = await startFakeMicrosoft();
  });

  it('registers access tokens with the logger so they are redacted', async () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    const auth = authWith(fakeKeychain().secret, { logger });
    await auth.connect(() => undefined);
    const token = await auth.getAccessToken();
    logger.info({ step: 'mail', msg: `token ${token}` });
    expect(sink.lines.join('\n')).not.toContain(token);
    expect(sink.lines.join('\n')).toContain(REDACTED);
  });
});
