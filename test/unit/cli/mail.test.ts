import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMailCommand, mailCommand, validMailArgs } from '../../../src/cli/commands/mail.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { configPath, loadConfig } from '../../../src/config/index.ts';
import { OutlookNotConnectedError, type OutlookAuth } from '../../../src/email/outlook/index.ts';

const CLIENT_ID = '00000000-0000-4000-8000-000000000067';
let home: string;
beforeEach(async () => { home = await mkdtemp(path.join(tmpdir(), 'ja-mail-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const context = (args: string[]) => {
  const output = { write: vi.fn() };
  return { output, context: { args, io: { output } } as unknown as CommandContext };
};

const fakeAuth = (overrides: Partial<OutlookAuth> = {}): OutlookAuth => ({
  connect: vi.fn(async (onCode: (message: string) => void) => {
    onCode('To sign in, open https://microsoft.com/devicelogin and enter FAKE-CODE.');
    return { account: 'candidate@example.test' };
  }),
  getAccessToken: vi.fn(async () => 'token'),
  status: vi.fn(async () => ({ connected: true, account: 'candidate@example.test' })),
  ...overrides,
});

const withOutlook = () => writeFile(configPath(home), JSON.stringify({ mail: { outlook: { clientId: CLIENT_ID } } }));

describe('apply mail', () => {
  it('accepts only status and connect gmail|outlook', () => {
    expect(validMailArgs(['status'])).toBe(true);
    expect(validMailArgs(['connect', 'gmail'])).toBe(true);
    expect(validMailArgs(['connect', 'outlook'])).toBe(true);
    for (const args of [[], ['connect'], ['connect', 'yahoo'], ['status', 'x'], ['other', 'gmail'], ['connect', 'outlook', 'x']]) {
      expect(validMailArgs(args)).toBe(false);
    }
    expect(mailCommand).toBeTypeOf('function');
  });

  it('connects Outlook with the device code, then makes it the provider', async () => {
    await withOutlook();
    const auth = fakeAuth();
    const outlookAuth = vi.fn(() => auth);
    const run = context(['connect', 'outlook']);
    const outcome = await createMailCommand({ home: async () => home, outlookAuth })(run.context);
    expect(outlookAuth).toHaveBeenCalledWith({ provider: 'gmail', outlook: { clientId: CLIENT_ID, tenant: 'common' } });
    expect(run.output.write).toHaveBeenCalledWith('To sign in, open https://microsoft.com/devicelogin and enter FAKE-CODE.\n');
    expect(outcome).toEqual({
      kind: 'review', step: 'mail', mail: { provider: 'outlook', connected: true },
      message: 'Outlook connected with read-only mail access. Verification codes are now read from Outlook.',
    });
    expect(JSON.stringify(outcome)).not.toContain('candidate@example.test');
    expect((await loadConfig(home)).mail.provider).toBe('outlook');
  });

  it('keeps the provider unchanged when the Outlook sign-in fails', async () => {
    await withOutlook();
    const auth = fakeAuth({ connect: vi.fn(async () => { throw new Error('Outlook sign-in failed'); }) });
    await expect(createMailCommand({ home: async () => home, outlookAuth: () => auth })(context(['connect', 'outlook']).context))
      .rejects.toThrow('Outlook sign-in failed');
    expect((await loadConfig(home)).mail.provider).toBe('gmail');
  });

  it('needs an app registration for Outlook', async () => {
    await expect(createMailCommand({ home: async () => home })(context(['connect', 'outlook']).context))
      .rejects.toThrow('Outlook needs an app registration: set mail.outlook.clientId in config.json');
  });

  it('switches back to Gmail', async () => {
    await writeFile(configPath(home), JSON.stringify({ mail: { provider: 'outlook', outlook: { clientId: CLIENT_ID } } }));
    const outcome = await createMailCommand({ home: async () => home })(context(['connect', 'gmail']).context);
    expect(outcome).toMatchObject({ mail: { provider: 'gmail' } });
    expect((await loadConfig(home)).mail).toEqual({ provider: 'gmail', outlook: { clientId: CLIENT_ID, tenant: 'common' } });
  });

  it('reports the status of each provider', async () => {
    const status = (outlookAuth?: () => OutlookAuth) =>
      createMailCommand({ home: async () => home, ...(outlookAuth ? { outlookAuth } : {}) })(context(['status']).context);
    expect(await status()).toEqual({
      kind: 'review', step: 'mail', mail: { provider: 'gmail' }, message: "Mail provider: Gmail, through Orca's Google connector.",
    });
    await writeFile(configPath(home), JSON.stringify({ mail: { provider: 'outlook' } }));
    expect(await status()).toMatchObject({ mail: { provider: 'outlook', connected: false }, message: expect.stringContaining('not set up') });
    await writeFile(configPath(home), JSON.stringify({ mail: { provider: 'outlook', outlook: { clientId: CLIENT_ID } } }));
    expect(await status(() => fakeAuth({ status: async () => ({ connected: false }) }))).toMatchObject({
      mail: { provider: 'outlook', connected: false }, message: 'Mail provider: Outlook, not connected. Run `apply mail connect outlook`.',
    });
    const connected = await status(() => fakeAuth());
    expect(connected).toMatchObject({ mail: { provider: 'outlook', connected: true }, message: 'Mail provider: Outlook, connected with read-only mail access.' });
    expect(JSON.stringify(connected)).not.toContain('candidate@example.test');
  });

  it('reports an expired or widened Outlook sign-in as not connected, even with a cached account', async () => {
    await writeFile(configPath(home), JSON.stringify({ mail: { provider: 'outlook', outlook: { clientId: CLIENT_ID } } }));
    const expired = new OutlookNotConnectedError('The Outlook sign-in has expired. Run `apply mail connect outlook`.');
    const result = await createMailCommand({
      home: async () => home, outlookAuth: () => fakeAuth({ getAccessToken: async () => { throw expired; } }),
    })(context(['status']).context);
    expect(result).toMatchObject({
      mail: { provider: 'outlook', connected: false },
      message: 'Mail provider: Outlook, not usable. The Outlook sign-in has expired. Run `apply mail connect outlook`.',
    });
    const offline = createMailCommand({
      home: async () => home, outlookAuth: () => fakeAuth({ getAccessToken: async () => { throw new Error('Could not get an Outlook access token'); } }),
    });
    await expect(offline(context(['status']).context)).rejects.toThrow('Could not get an Outlook access token');
  });

  it('uses the secure home by default', async () => {
    const previous = process.env['JOB_APPLIER_HOME'];
    process.env['JOB_APPLIER_HOME'] = path.join(home, 'home');
    try {
      expect(await createMailCommand()(context(['status']).context)).toMatchObject({ mail: { provider: 'gmail' } });
    } finally {
      if (previous === undefined) delete process.env['JOB_APPLIER_HOME'];
      else process.env['JOB_APPLIER_HOME'] = previous;
    }
  });
});
