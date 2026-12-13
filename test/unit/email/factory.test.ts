import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configPath } from '../../../src/config/index.ts';
import { configuredMailProvider, createMailProvider, outlookAuthFor, type OrcaGmailClient } from '../../../src/email/index.ts';
import { createLogger, memorySink } from '../../../src/log/index.ts';
import { createKeychainSecret } from '../../../src/secrets/index.ts';
import { FAKE_CLIENT_ID, startFakeMicrosoft, type FakeMicrosoft } from '../../support/fake-microsoft.ts';

let ms: FakeMicrosoft;
let home: string;
beforeEach(async () => {
  ms = await startFakeMicrosoft();
  home = await mkdtemp(path.join(tmpdir(), 'ja-mail-factory-'));
});
afterEach(async () => {
  await ms.stop();
  await rm(home, { recursive: true, force: true });
});

const memorySecret = () => {
  const saved = new Map<string, string>();
  return createKeychainSecret('job-applier:mail:outlook', {
    createEntry: (service) => ({ getPassword: () => saved.get(service) ?? null, setPassword: (value) => { saved.set(service, value); }, deletePassword: () => saved.delete(service) }),
  });
};

describe('mail provider selection', () => {
  it('uses Gmail through Orca by default', async () => {
    const orca: OrcaGmailClient = { search: vi.fn(async () => ['r']), read: vi.fn(async () => []) };
    const gmail = createMailProvider({ provider: 'gmail' }, { orca, wallNow: () => 0 });
    expect(gmail.id).toBe('gmail');
    expect(await gmail.search({ senders: ['verify@ats.example'] })).toEqual(['r']);
    expect(createMailProvider({ provider: 'gmail' }).id).toBe('gmail');
    expect((await configuredMailProvider(home)).id).toBe('gmail');
  });

  it('uses Outlook through Graph with the Keychain-backed sign-in', async () => {
    const secret = memorySecret();
    const mail = { provider: 'outlook' as const, outlook: { clientId: FAKE_CLIENT_ID, tenant: 'common' } };
    const logger = createLogger({ sink: memorySink() });
    await outlookAuthFor(mail, { secret, fetch: ms.fetch, logger }).connect(() => undefined);
    ms.messages = [{ id: 'm1', from: 'verify@ats.example', subject: 'Code', receivedDateTime: '2026-12-09T12:00:00Z', body: 'x' }];
    await writeFile(configPath(home), JSON.stringify({ mail }));
    const outlook = await configuredMailProvider(home, { secret, fetch: ms.fetch });
    expect(outlook.id).toBe('outlook');
    expect(await outlook.search({ senders: ['verify@ats.example'] })).toEqual(['outlook:msg:m1']);
  });

  it('refuses Outlook without a stored sign-in, so the candidate is asked at once', async () => {
    const mail = { provider: 'outlook' as const, outlook: { clientId: FAKE_CLIENT_ID, tenant: 'common' } };
    await writeFile(configPath(home), JSON.stringify({ mail }));
    await expect(configuredMailProvider(home, { secret: memorySecret(), fetch: ms.fetch }))
      .rejects.toThrow('Outlook is not connected. Run `apply mail connect outlook`.');
    expect(ms.requests.some((request) => request.path.includes('/me/messages'))).toBe(false);
  });

  it('refuses Outlook whose stored sign-in was revoked, so the candidate is asked at once', async () => {
    const secret = memorySecret();
    const mail = { provider: 'outlook' as const, outlook: { clientId: FAKE_CLIENT_ID, tenant: 'common' } };
    ms.options.expiresIn = 60; // Every silent call must refresh.
    await outlookAuthFor(mail, { secret, fetch: ms.fetch }).connect(() => undefined);
    await writeFile(configPath(home), JSON.stringify({ mail }));
    ms.options.refreshRevoked = true;
    await expect(configuredMailProvider(home, { secret, fetch: ms.fetch }))
      .rejects.toThrow('The Outlook sign-in has expired. Run `apply mail connect outlook`.');
    expect(ms.requests.some((request) => request.path.includes('/me/messages'))).toBe(false);
  });

  it('builds Outlook with production defaults (Keychain, global fetch)', () => {
    const mail = { provider: 'outlook' as const, outlook: { clientId: FAKE_CLIENT_ID, tenant: 'common' } };
    if (process.platform === 'darwin') {
      expect(createMailProvider(mail).id).toBe('outlook');
    } else {
      expect(() => createMailProvider(mail)).toThrow('only available on macOS');
    }
  });

  it('builds Outlook on any platform with an injected secret and the global fetch', () => {
    const mail = { provider: 'outlook' as const, outlook: { clientId: FAKE_CLIENT_ID, tenant: 'common' } };
    expect(createMailProvider(mail, { secret: memorySecret() }).id).toBe('outlook');
  });

  it('needs an app registration for Outlook', () => {
    expect(() => createMailProvider({ provider: 'outlook' })).toThrow('set mail.outlook.clientId in config.json');
  });
});
