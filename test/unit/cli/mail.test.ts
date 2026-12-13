import { PASS_LIMIT } from '../../../src/monitor/index.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMailCommand, mailCommand, validMailArgs } from '../../../src/cli/commands/mail.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { configPath, loadConfig } from '../../../src/config/index.ts';
import { OutlookNotConnectedError, type OutlookAuth } from '../../../src/email/outlook/index.ts';
import { homePaths } from '../../../src/home/layout.ts';
import { inboxId, MAX_INBOX, MonitorStore } from '../../../src/monitor/store.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { fakeMailbox, mail } from '../../support/fake-mailbox.ts';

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
  it('accepts only the known forms', () => {
    for (const args of [['sync'], ['watch'], ['inbox'], ['confirm', 'x'], ['dismiss', 'x'], ['assign', 'x', 'y'], ['assign', 'x', 'y', 'offer']]) {
      expect(validMailArgs(args)).toBe(true);
    }
    for (const args of [['sync', 'x'], ['confirm'], ['assign', 'x'], ['assign', 'x', 'y', 'hired'], ['assign', 'x', 'y', 'offer', 'z']]) {
      expect(validMailArgs(args)).toBe(false);
    }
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

describe('apply mail sync, watch and the inbox', () => {
  const now = () => new Date('2026-12-13T10:00:00.000Z');
  const GH = 'no-reply@greenhouse-mail.io';
  let appId: string;

  beforeEach(async () => {
    process.env['HOME_BEFORE_MAIL_TEST'] = process.env['HOME'];
    process.env['HOME'] = home;
    const paths = homePaths(home);
    const { mkdir } = await import('node:fs/promises');
    for (const dir of [paths.applications, paths.browser, paths.captures, paths.debug]) await mkdir(dir, { recursive: true, mode: 0o700 });
    const applications = new ApplicationStore(paths, { now: () => new Date('2026-12-13T07:00:00.000Z') });
    const state = await applications.create({
      target: { ats: 'greenhouse', jobId: '4012345', boardToken: 'acme', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/4012345' },
      mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
    });
    await new Tracker(paths).upsert(await applications.update(state.appId, { lastResult: { status: 'submitted', step: 'submit' }, finished: true }));
    appId = state.appId;
  });
  afterEach(() => {
    process.env['HOME'] = process.env['HOME_BEFORE_MAIL_TEST'];
    delete process.env['HOME_BEFORE_MAIL_TEST'];
  });

  it('says when a pass found more mail than it reads', async () => {
    const box = fakeMailbox(Array.from({ length: PASS_LIMIT }, (_, index) =>
      mail(GH, 'Acme newsletter', '', new Date(Date.parse('2026-12-13T08:00:00.000Z') + index * 1000).toISOString())));
    const outcome = await createMailCommand({ home: async () => home, provider: async () => box, now })(context(['sync']).context);
    expect(outcome.message).toBe(`Mail: ${PASS_LIMIT} new message(s), 0 applied, 0 waiting in \`apply mail inbox\`.\n  More matching mail than one pass reads (${PASS_LIMIT}); older messages are read on the next passes.`);
  });

  it('says when the inbox is full', async () => {
    const paths = homePaths(home);
    await new MonitorStore(paths).record([], Array.from({ length: MAX_INBOX }, (_, n) => ({
      id: inboxId('gmail', `f${n}`), provider: 'gmail' as const, ref: `f${n}`, receivedAt: '2026-12-02T00:00:00.000Z', senderDomain: 'x.example', subject: 's',
      class: 'interview' as const, reason: 'unmatched' as const, candidates: [],
    })));
    const box = fakeMailbox([mail(GH, 'Interview invitation', '', '2026-12-13T09:00:00.000Z')]);
    const outcome = await createMailCommand({ home: async () => home, provider: async () => box, now })(context(['sync']).context);
    expect(outcome.message).toContain('The inbox is full: clear some with `apply mail confirm|assign|dismiss`');
  });

  it('syncs once, applying clear mail and listing the rest', async () => {
    const box = fakeMailbox([
      mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T08:00:00.000Z'),
      mail(GH, 'Interview invitation', '<a href="https://x.example">book</a>', '2026-12-13T09:00:00.000Z'),
    ]);
    const command = createMailCommand({ home: async () => home, provider: async () => box, now });
    const outcome = await command(context(['sync']).context);
    expect(outcome).toMatchObject({
      kind: 'review', step: 'mail',
      mailSync: { scanned: 2, applied: [{ appId, class: 'confirmed', status: 'confirmed', outcome: 'moved' }], inboxed: 1, failed: 0 },
    });
    expect(outcome.message).toBe(`Mail: 2 new message(s), 1 applied, 1 waiting in \`apply mail inbox\`.\n  ${appId.slice(0, 12)}  confirmed  -> confirmed`);

    const inbox = await command(context(['inbox']).context);
    expect(inbox.inbox).toHaveLength(1);
    const [item] = inbox.inbox!;
    expect(inbox.message).toBe(`Messages waiting for you (confirm, assign or dismiss):\n${item!.id.slice(0, 8)}  2026-12-13  interview   unmatched          greenhouse-mail.io  "Interview invitation"`);

    const assigned = await command(context(['assign', item!.id.slice(0, 8), appId.slice(0, 12), 'interview']).context);
    expect(assigned).toMatchObject({ appId, trackedApplication: { status: 'interview' }, message: `${appId.slice(0, 12)} is now interview.` });
    expect(await command(context(['inbox']).context)).toMatchObject({ inbox: [], message: 'No messages are waiting.' });
  });

  it('reports refused, duplicate and unreadable messages', async () => {
    const box = fakeMailbox([mail(GH, 'Interview with Acme', '', '2026-12-13T08:00:00.000Z')]);
    const command = createMailCommand({ home: async () => home, provider: async () => box, now });
    await command(context(['sync']).context);
    box.deliver(mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T09:00:00.000Z'), mail(GH, 'Acme', '', '2026-12-13T09:10:00.000Z', { ref: 'bad' }));
    box.failing.add('bad');
    const outcome = await command(context(['sync']).context);
    expect(outcome.message).toBe([
      'Mail: 1 new message(s), 1 applied, 0 waiting in `apply mail inbox`, 1 could not be read (retried next pass).',
      `  ${appId.slice(0, 12)}  confirmed  -> interview (not applied: the status cannot move back)`,
    ].join('\n'));
    const tracker = new Tracker(homePaths(home));
    const ref = (await tracker.get(appId)).events.at(-1)!.ref!;
    // The same message again (say, after mail-monitor.json was lost) is not recorded twice.
    await import('node:fs/promises').then(({ rm: remove }) => remove(path.join(home, 'mail-monitor.json')));
    box.failing.clear();
    const again = await command(context(['sync']).context);
    expect(again.message).toContain(`${appId.slice(0, 12)}  confirmed  -> interview (already recorded)`);
    expect((await tracker.get(appId)).events.filter((event) => event.ref === ref)).toHaveLength(1);
  });

  it('confirms and dismisses inbox items, with candidate rows listing applications', async () => {
    const box = fakeMailbox([
      mail(GH, 'Acme update', 'We are pleased to offer you the position.', '2026-12-13T08:00:00.000Z'),
      mail(GH, 'Interview invitation', '', '2026-12-13T09:00:00.000Z'),
    ]);
    const command = createMailCommand({ home: async () => home, provider: async () => box, now });
    await command(context(['sync']).context);
    const { inbox, message } = await command(context(['inbox']).context);
    expect(message).toContain(`apps: ${appId.slice(0, 12)}`);
    const offer = inbox!.find((item) => item.class === 'offer')!;
    const interview = inbox!.find((item) => item.class === 'interview')!;
    expect(await command(context(['confirm', offer.id]).context)).toMatchObject({ trackedApplication: { status: 'offer' } });
    expect(await command(context(['dismiss', interview.id]).context)).toEqual({
      kind: 'review', step: 'mail', inbox: [interview], message: `Dismissed ${interview.id.slice(0, 8)}.`,
    });
  });

  it('watches until stopped, printing each pass and failures', async () => {
    const box = fakeMailbox([mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T08:00:00.000Z')]);
    const controller = new AbortController();
    let passes = 0;
    const provider = vi.fn(async () => {
      passes += 1;
      if (passes === 2) throw new Error('Gmail is offline');
      return box;
    });
    const release = vi.fn();
    const sleep = vi.fn(async () => { if (passes === 3) controller.abort(); });
    const run = context(['watch']);
    const outcome = await createMailCommand({
      home: async () => home, provider, now, sleep, stop: () => ({ signal: controller.signal, release }),
    })(run.context);
    expect(outcome).toMatchObject({
      mailSync: { scanned: 1, applied: [{ appId, status: 'confirmed' }], inboxed: 0, failed: 0 },
      message: 'Stopped watching mail after 2 pass(es).',
    });
    const printed = run.output.write.mock.calls.map(([line]) => line as string);
    expect(printed[0]).toBe('Watching mail every 10 minute(s); press Ctrl-C to stop.\n');
    expect(printed).toContain('Mail pass failed: Gmail is offline\n');
    expect(sleep).toHaveBeenCalledWith(600_000, controller.signal);
    expect(release).toHaveBeenCalled();
  });

  it('prints a generic line for an odd failure and uses the configured provider by default', async () => {
    const controller = new AbortController();
    const run = context(['watch']);
    await createMailCommand({
      home: async () => home, provider: async () => { throw 'odd'; }, sleep: async () => controller.abort(),
      stop: () => ({ signal: controller.signal, release: () => undefined }),
    })(run.context);
    expect(run.output.write).toHaveBeenCalledWith('Mail pass failed: unknown error\n');
    // The real wait: a pass that ends with the watch stopped does not wait at all.
    const stopping = new AbortController();
    const box = fakeMailbox();
    const quick = await createMailCommand({
      home: async () => home, provider: async () => { stopping.abort(); return box; },
      stop: () => ({ signal: stopping.signal, release: () => undefined }),
    })(context(['watch']).context);
    expect(quick.message).toBe('Stopped watching mail after 1 pass(es).');
    // An application whose stored state cannot be read gives no job ID, and the pass carries on.
    const broken = path.join(home, 'applications', 'f'.repeat(64));
    const { mkdir: makeDir } = await import('node:fs/promises');
    await makeDir(broken, { mode: 0o700 });
    await writeFile(path.join(broken, 'state.json'), 'not json', { mode: 0o600 });
    expect((await createMailCommand({ home: async () => home, provider: async () => box })(context(['sync']).context)).mailSync)
      .toEqual({ scanned: 0, applied: [], inboxed: 0, failed: 0, truncated: false, inboxFull: false });
    // With nothing waiting on an employer, the default Gmail provider is built but never searched.
    const tracker = new Tracker(homePaths(home));
    await tracker.mark(appId, 'withdrawn');
    expect(await createMailCommand({ home: async () => home })(context(['sync']).context))
      .toMatchObject({ mailSync: { scanned: 0, applied: [], inboxed: 0, failed: 0 } });
  });
});

