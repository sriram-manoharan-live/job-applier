import { describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main } from '../../../src/cli/main.ts';
import { startHome } from '../../../src/home/startup.ts';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { parseProfile } from '../../../src/profile/load.ts';
import type { ProfileSource } from '../../../src/profile/index.ts';
import type { CommandHandler, CommandOutcome } from '../../../src/cli/commands/types.ts';

const profile = parseProfile(syntheticProfile({ dummy: true }), 'test profile');
function setup(handler: CommandHandler = () => ({ kind: 'review', step: 'review' })) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const start = vi.fn(async () => undefined);
  const load = vi.fn(async () => profile);
  // The onboarding commands (portal, import, setup) read the profile as stored, complete or not.
  const inspect = vi.fn(async () => ({ complete: true as const, profile }));
  const invoke = vi.fn(handler);
  // Never the real home: without --profile the CLI would look for role profiles there.
  const source = vi.fn(async (): Promise<ProfileSource> => ({ kind: 'file', path: '/tmp/default-profile.json' }));
  return { out, err, start, load, inspect, invoke, source, deps: { start, load, inspect, source, registry: { apply: invoke } } };
}

describe('CLI command registry', () => {
  it('registers every command', () => {
    const names = Object.keys(commandRegistry) as (keyof typeof commandRegistry)[];
    expect(names).toEqual(['apply', 'resolve', 'detect', 'fill', 'review', 'submit', 'status', 'cancel', 'resume', 'capture', 'prune', 'mail', 'list', 'mark', 'show', 'portal', 'import', 'draft', 'setup', 'answers', 'report', 'owned']);
  });
});

describe('main', () => {
  it('starts before parsing and prints help/version', async () => {
    const help = setup();
    expect(await main(['--help'], help.out, help.err, help.deps)).toBe(0);
    expect(help.start).toHaveBeenCalledOnce();
    expect(help.out.write).toHaveBeenCalledWith(expect.stringContaining('Usage: apply'));
    expect(help.load).not.toHaveBeenCalled();

    const version = setup();
    const versionDeps = { ...version.deps, version: () => 'v-test' };
    expect(await main(['--version'], version.out, version.err, versionDeps)).toBe(0);
    expect(version.out.write).toHaveBeenCalledWith('v-test\n');

    const defaultVersion = setup();
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(await main(['--version'], undefined, undefined, { start: defaultVersion.start })).toBe(0);
      expect(stdout).toHaveBeenCalledWith('apply 0.1.0\n');
      expect(await main([], undefined, undefined, { start: defaultVersion.start })).toBe(1);
      expect(stderr).toHaveBeenCalled();
      const temp = await mkdtemp(path.join(tmpdir(), 'ja-cli-default-start-'));
      const previous = process.env['JOB_APPLIER_HOME'];
      const oldUmask = process.umask();
      process.env['JOB_APPLIER_HOME'] = path.join(temp, 'home');
      try {
        expect(await main(['--help'], help.out, help.err)).toBe(0);
      } finally {
        process.umask(oldUmask);
        if (previous === undefined) delete process.env['JOB_APPLIER_HOME'];
        else process.env['JOB_APPLIER_HOME'] = previous;
        await rm(temp, { recursive: true, force: true });
      }
    } finally { stdout.mockRestore(); stderr.mockRestore(); }
  });

  it('prints a usage error for invalid arguments and missing commands', async () => {
    const unknown = setup();
    expect(await main(['--nope'], unknown.out, unknown.err, unknown.deps)).toBe(1);
    expect(unknown.err.write).toHaveBeenCalledWith(expect.stringContaining('--nope'));

    const missing = setup();
    expect(await main([], missing.out, missing.err, missing.deps)).toBe(1);
    expect(missing.err.write).toHaveBeenCalledWith(expect.stringContaining('command or URL'));
  });

  it('dispatches URL shorthand and nested commands with global options', async () => {
    const direct = setup();
    expect(await main(['https://jobs.example/1', '--json'], direct.out, direct.err, direct.deps)).toBe(0);
    expect(direct.invoke).toHaveBeenCalledWith(expect.objectContaining({ command: 'apply', args: ['https://jobs.example/1'], mode: 'dry-run' }));

    const nested = setup();
    const deps = { ...nested.deps, registry: { ...commandRegistry, resolve: nested.invoke } };
    expect(await main(['resolve', 'app-1', '--profile', '/tmp/p', '--live'], nested.out, nested.err, deps)).toBe(0);
    expect(nested.invoke).toHaveBeenCalledWith(expect.objectContaining({ command: 'resolve', args: ['app-1'], profileSource: { kind: 'file', path: '/tmp/p' }, role: null, mode: 'dry-run' }));
  });

  it('loads the default profile and uses the default registry and result fields', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'ja-cli-profile-'));
    const previous = process.env['JOB_APPLIER_HOME'];
    process.env['JOB_APPLIER_HOME'] = temp;
    try {
      await writeFile(path.join(temp, 'profile.json'), JSON.stringify(syntheticProfile()), { mode: 0o600 });
      const out = { write: vi.fn() };
      const err = { write: vi.fn() };
      expect(await main(['capture', 'https://jobs.example/1', '--json'], out, err, { start: async () => undefined })).toBe(1);
      expect(JSON.parse(out.write.mock.calls[0]?.[0] as string)).toMatchObject({ appId: null, status: 'error', step: 'capture', exitCode: 1, screenshotDir: null });
      expect(err.write).toHaveBeenCalledWith(expect.stringContaining('capture runs only with the dummy profile'));
    } finally {
      if (previous === undefined) delete process.env['JOB_APPLIER_HOME'];
      else process.env['JOB_APPLIER_HOME'] = previous;
      await rm(temp, { recursive: true, force: true });
    }
  });

  it('maps every outcome to its code and emits the documented redacted JSON shape', async () => {
    const cases = [
      { kind: 'review', code: 0 },
      { kind: 'needs-input', code: 10, pendingQuestions: [{ key: 'q', label: 'Taylor Example', type: 'text', required: true }] },
      { kind: 'blocked', code: 20, blocked: { reason: 'captcha', detail: 'Taylor Example' } },
      { kind: 'unsupported', code: 30 },
      { kind: 'error', code: 1 },
    ] as const;
    for (const item of cases) {
      const pendingQuestions = 'pendingQuestions' in item ? [...item.pendingQuestions] : undefined;
      const run = setup(() => ({ ...item, pendingQuestions, step: 'step', appId: 'app-1', screenshotDir: '/tmp/capture' }) as CommandOutcome);
      const code = await main(['https://jobs.example/1', '--json'], run.out, run.err, run.deps);
      expect(code).toBe(item.code);
      const payload = JSON.parse(run.out.write.mock.calls[0]?.[0] as string) as Record<string, unknown>;
      expect(payload).toMatchObject({ appId: 'app-1', status: item.kind, mode: 'dry-run', step: 'step', exitCode: item.code, screenshotDir: '/tmp/capture' });
      expect(JSON.stringify(payload)).not.toContain('Taylor Example');
      expect(run.err.write).not.toHaveBeenCalled();
      if ('pendingQuestions' in item) expect(payload['pendingQuestions']).toEqual([{ key: 'q', label: '[REDACTED] [REDACTED]', type: 'text', required: true }]);
      if ('blocked' in item) expect(payload['blocked']).toEqual({ reason: 'captcha', detail: '[REDACTED] [REDACTED]' });
    }
  });

  it('preserves contract enums while hiding exact short profile values', async () => {
    const privateProfile = parseProfile(syntheticProfile({
      answers: { outcome: 'review', status: 'blocked', initial: 'M', state: 'NY', questionType: 'text', blockReason: 'captcha', empty: '' },
    }), 'test profile');
    const run = setup(() => ({ kind: 'review', step: 'M', appId: 'NY', message: 'profile M is missing' }));
    expect(await main(['https://jobs.example/1', '--json'], run.out, run.err, { ...run.deps, load: async () => privateProfile })).toBe(0);
    expect(JSON.parse(run.out.write.mock.calls[0]?.[0] as string)).toMatchObject({ status: 'review', step: '[REDACTED]', appId: '[REDACTED]' });
    expect(run.err.write).toHaveBeenCalledWith('profile [REDACTED] is missing\n');

    const thrown = setup(async () => { throw new Error('profile M is missing'); });
    expect(await main(['https://jobs.example/1', '--json'], thrown.out, thrown.err, { ...thrown.deps, load: async () => privateProfile })).toBe(1);
    expect(thrown.err.write).toHaveBeenCalledWith('profile [REDACTED] is missing\n');

    const enums = setup(() => ({
      kind: 'blocked', step: 'review',
      pendingQuestions: [{ key: 'q', label: 'Question', type: 'text', required: true }],
      blocked: { reason: 'captcha', detail: 'needs review' },
    }));
    expect(await main(['https://jobs.example/1', '--json'], enums.out, enums.err, { ...enums.deps, load: async () => privateProfile })).toBe(20);
    expect(JSON.parse(enums.out.write.mock.calls[0]?.[0] as string)).toMatchObject({
      status: 'blocked', pendingQuestions: [{ type: 'text' }], blocked: { reason: 'captcha' },
    });
  });

  it('passes terminal input, hides protected values and carries status payloads into the result', async () => {
    const run = setup((context) => {
      context.protect(['Plover']);
      context.io.output.write('prompt: ');
      return {
        kind: 'review', step: 'status', message: `learned Plover ${context.io.isTTY}`,
        applications: [{ appId: 'Plover', invalid: true }],
        application: {
          appId: 'a', ats: 'greenhouse', jobId: '1', mode: 'dry-run', currentStep: 'Plover', completedSteps: [],
          fields: [], pendingQuestions: [], lastResult: null, finished: false, updatedAt: 'now',
        },
      };
    });
    const io = { input: process.stdin, isTTY: true };
    expect(await main(['https://jobs.example/1', '--json'], run.out, run.err, { ...run.deps, io })).toBe(0);
    expect(JSON.parse(run.out.write.mock.calls[0]?.[0] as string)).toMatchObject({
      applications: [{ appId: '[REDACTED]', invalid: true }], application: { currentStep: '[REDACTED]' },
    });
    expect(run.err.write.mock.calls).toEqual([['prompt: '], ['learned [REDACTED] true\n']]);

    const hidden = setup(() => { throw new Error('cannot read /tmp/private/answers.json'); });
    const deps = { ...hidden.deps, registry: { ...commandRegistry, resume: hidden.invoke } };
    expect(await main(['resume', 'x', '--answers', '/tmp/private/answers.json'], hidden.out, hidden.err, deps)).toBe(1);
    expect(hidden.err.write.mock.calls[0]?.[0]).not.toContain('private');
  });

  it('redacts thrown errors and exits with an error code', async () => {
    const thrown = setup(async () => { throw new Error('Taylor Example'); });
    expect(await main(['https://jobs.example/1', '--json'], thrown.out, thrown.err, thrown.deps)).toBe(1);
    expect(thrown.err.write).toHaveBeenCalledWith('[REDACTED] [REDACTED]\n');
  });

  it('keeps dummy profiles dry-run, and allows live mode for non-dummy profiles', async () => {
    const dummy = setup();
    expect(await main(['https://jobs.example/1', '--live', '--json'], dummy.out, dummy.err, dummy.deps)).toBe(0);
    expect(dummy.invoke).toHaveBeenCalledWith(expect.objectContaining({ mode: 'dry-run' }));
    expect(JSON.parse(dummy.out.write.mock.calls[0]?.[0] as string)).toMatchObject({ mode: 'dry-run' });

    const realProfile = parseProfile(syntheticProfile(), 'test profile');
    const live = setup();
    expect(await main(['https://jobs.example/1', '--live', '--json'], live.out, live.err, { ...live.deps, load: async () => realProfile })).toBe(0);
    expect(live.invoke).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live' }));
    expect(JSON.parse(live.out.write.mock.calls[0]?.[0] as string)).toMatchObject({ mode: 'live' });

    const safe = setup();
    expect(await main(['https://jobs.example/1'], safe.out, safe.err, { ...safe.deps, load: async () => realProfile })).toBe(0);
    expect(safe.invoke).toHaveBeenCalledWith(expect.objectContaining({ mode: 'dry-run' }));
  });

  it('validates all command forms and prune options', async () => {
    const invalid = [
      ['apply'], ['resolve'], ['apply', 'resolve'], ['apply', 'x', 'y'], ['apply', 'ftp://jobs.example/1'], ['apply', 'not-a-url'], ['not-a-url'],
      ['status', 'a', 'b'], ['resume'], ['capture'], ['capture', 'a', 'b'], ['capture', 'not-a-url'], ['prune'], ['prune', '--older-than', 'x'], ['prune', '--older-than', '0d'], ['prune', '--older-than', '0.0'], ['prune', 'old', '--older-than', '3'],
      ['https://jobs.example/1', '--older-than', '3'], ['apply', 'unknown', 'x'], ['status', '--answers', 'a.json'],
      ['status', '--company', 'acme'], ['resolve', 'job-1', '--job-id', '1'], ['https://jobs.example/1', '--once'],
      ['mail'], ['mail', 'connect'], ['mail', 'connect', 'yahoo'], ['mail', 'status', 'x'], ['mail', 'disconnect', 'outlook'],
      ['mail', 'connect', 'outlook', 'x'], ['mail', 'sync', 'x'], ['mail', 'watch', 'x'], ['mail', 'inbox', 'x'],
      ['mail', 'confirm'], ['mail', 'dismiss', 'a', 'b'], ['mail', 'assign', 'a'], ['mail', 'assign', 'a', 'b', 'hired'],
      ['mail', 'assign', 'a', 'b', 'offer', 'x'], ['owned'], ['owned', 'bind'], ['owned', 'status', 'x'], ['owned', 'bind', 'a', 'b'],
      ['import'], ['import', 'linkedin'], ['import', 'facebook', 'x'], ['import', 'prune', 'x'], ['import', 'linkedin', 'a', 'b'],
      ['status', '--accept', 'all'], ['status', '--copy'], ['mail', 'sync', '--no-applications'],
    ];
    for (const args of invalid) {
      const run = setup();
      expect(await main(args, run.out, run.err, run.deps)).toBe(1);
      expect(run.load).not.toHaveBeenCalled();
    }
    for (const [args, name] of [
      [['detect', 'job-1'], 'detect'], [['fill', 'job-1'], 'fill'],
      [['review', 'job-1'], 'review'], [['submit', 'job-1'], 'submit'],
      [['status'], 'status'], [['resume', 'job-1'], 'resume'], [['capture', 'https://jobs.example/1'], 'capture'],
      [['prune', '--older-than', '7'], 'prune'], [['prune', '--older-than', '90d'], 'prune'],
      [['submit', 'job-1', '--company', 'acme', '--job-id', '1'], 'submit'],
      [['mail', 'status'], 'mail'], [['mail', 'connect', 'gmail'], 'mail'], [['mail', 'connect', 'outlook'], 'mail'],
      [['mail', 'sync'], 'mail'], [['mail', 'watch'], 'mail'], [['mail', 'inbox'], 'mail'], [['mail', 'confirm', 'abcdef'], 'mail'],
      [['import', 'linkedin', 'export.zip'], 'import'], [['import', 'linkedin', 'export.zip', '--accept', 'all', '--copy', '--no-applications'], 'import'], [['import', 'prune'], 'import'],
      [['mail', 'dismiss', 'abcdef'], 'mail'], [['mail', 'assign', 'abcdef', 'app'], 'mail'], [['mail', 'assign', 'abcdef', 'app', 'offer'], 'mail'],
    ] as const) {
      const run = setup();
      const invoke = vi.fn(() => ({ kind: 'review' as const, step: name }));
      expect(await main([...args, '--json'], run.out, run.err, { ...run.deps, registry: { ...commandRegistry, [name]: invoke } })).toBe(0);
      expect(invoke).toHaveBeenCalledOnce();
    }
    const mail = setup();
    const status = vi.fn(() => ({ kind: 'review' as const, step: 'mail', mail: { provider: 'outlook' as const, connected: false } }));
    expect(await main(['mail', 'status', '--json'], mail.out, mail.err, { ...mail.deps, registry: { ...commandRegistry, mail: status } })).toBe(0);
    expect(JSON.parse(mail.out.write.mock.calls[0]?.[0] as string)).toMatchObject({ step: 'mail', mail: { provider: 'outlook', connected: false } });
    const report = { scanned: 1, applied: [], inboxed: 1, failed: 0, truncated: false, inboxFull: false };
    const sync = vi.fn(() => ({ kind: 'review' as const, step: 'mail', mailSync: report, inbox: [] }));
    const synced = setup();
    expect(await main(['mail', 'sync', '--json'], synced.out, synced.err, { ...synced.deps, registry: { ...commandRegistry, mail: sync } })).toBe(0);
    expect(JSON.parse(synced.out.write.mock.calls[0]?.[0] as string)).toMatchObject({ mailSync: report, inbox: [] });
  });

  it('prints the result, then waits for a held review window and reports its cleanup failure', async () => {
    let close!: () => void;
    const held = setup(() => ({ kind: 'review', step: 'review', hold: new Promise<void>((resolve) => { close = resolve; }) }));
    let finished = false;
    const running = main(['https://jobs.example/1', '--json', '--headless'], held.out, held.err, held.deps)
      .then((code) => { finished = true; return code; });
    await vi.waitFor(() => expect(held.out.write).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    expect(held.invoke).toHaveBeenCalledWith(expect.objectContaining({ options: expect.objectContaining({ headless: true }) }));
    close();
    expect(await running).toBe(0);

    for (const [reason, message] of [[new Error('Taylor Example stuck'), '[REDACTED] [REDACTED] stuck\n'], ['x', 'browser cleanup failed\n']] as const) {
      const failing = setup(() => ({ kind: 'review', step: 'review', hold: Promise.resolve().then(() => { throw reason; }) }));
      expect(await main(['https://jobs.example/1', '--json'], failing.out, failing.err, failing.deps)).toBe(0);
      expect(failing.out.write).toHaveBeenCalledOnce();
      expect(failing.err.write).toHaveBeenCalledWith(message);
    }
  });

  it('reports startup and profile-load failures as errors', async () => {
    const startup = setup();
    expect(await main(['--json'], startup.out, startup.err, { ...startup.deps, start: async () => { throw new Error('secure home failed'); } })).toBe(1);
    expect(JSON.parse(startup.out.write.mock.calls[0]?.[0] as string)).toMatchObject({ status: 'error', exitCode: 1 });
    expect(startup.load).not.toHaveBeenCalled();

    const loading = setup();
    expect(await main(['https://jobs.example/1'], loading.out, loading.err, { ...loading.deps, load: async () => { throw new Error('profile unavailable'); } })).toBe(1);
    expect(loading.err.write).toHaveBeenCalledWith(expect.stringContaining('profile unavailable'));

    const pathRun = setup();
    const selectedProfilePath = '/tmp/Taylor/profile.json';
    const pathLoader = vi.fn(async (source: ProfileSource) => { throw new Error(`profile unavailable: ${(source as { path: string }).path}`); });
    expect(await main(['https://jobs.example/1', '--profile', selectedProfilePath], pathRun.out, pathRun.err, { ...pathRun.deps, load: pathLoader })).toBe(1);
    const pathDiagnostic = pathRun.err.write.mock.calls[0]?.[0] as string;
    expect(pathDiagnostic).not.toContain(selectedProfilePath);
    expect(pathDiagnostic).toContain('[REDACTED]');

    const nonError = setup();
    expect(await main(['--json'], nonError.out, nonError.err, { ...nonError.deps, start: async () => { throw 'opaque'; } })).toBe(1);
    expect(nonError.err.write).toHaveBeenCalledWith(expect.stringContaining('unexpected CLI error'));
  });

  it('fails startup on a 0755 home directory with a chmod fix-it', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'ja-cli-startup-'));
    const home = path.join(temp, 'home');
    const oldUmask = process.umask(0o022);
    try {
      await mkdir(home, { mode: 0o755 });
      await chmod(home, 0o755);
      const run = setup();
      const code = await main(['--json'], run.out, run.err, {
        ...run.deps,
        start: () => startHome({ env: { JOB_APPLIER_HOME: home } }),
      });
      expect(code).toBe(1);
      expect(run.err.write).toHaveBeenCalledWith(
        `Refusing to run: 1 path(s) under ${home} have unsafe permissions (accessible to other users, or a directory you cannot fully access).\n` +
        `Fix with:\n  chmod 700 '${home}'\n` +
        `Or fix everything at once: chmod -R go-rwx '${home}${path.sep}'\n`,
      );
      expect(run.load).not.toHaveBeenCalled();
    } finally {
      process.umask(oldUmask);
      await rm(temp, { recursive: true, force: true });
    }
  });
});
