import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { profileCheckCommand } from '../../../src/cli/commands/profile.ts';
import { main } from '../../../src/cli/main.ts';
import { stringLeaves } from '../../../src/log/index.ts';
import { checkProfile, describeCheck, usable } from '../../../src/profile/check.ts';
import { parseProfile } from '../../../src/profile/load.ts';
import { fileSource, roleSource } from '../../../src/profile/index.ts';
import { syntheticProfile } from './fixture.ts';

/** Values nobody could guess, so any appearance in output is a leak. */
const real = {
  person: { firstName: 'Zephyrine', lastName: 'Quillborough' },
  contact: { email: 'zephyrine.q@private-mail.example', phone: '+1 646 555 0188' },
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ja-check-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function profileFile(overrides: Record<string, unknown> = {}, resume: string | null = '%PDF-1.7 content') {
  if (resume !== null) await writeFile(path.join(dir, 'resume.pdf'), resume);
  const file = path.join(dir, 'profile.json');
  await writeFile(file, JSON.stringify(syntheticProfile({ ...real, answers: { 'why us': 'Because Zephyrine says so', other: 'x' }, ...overrides })));
  return file;
}

const leaks = (text: string) => [...stringLeaves(syntheticProfile(real)), 'Because Zephyrine says so', dir].filter((value) => text.includes(value));

describe('checkProfile (R34)', () => {
  it('reports a valid real profile with its résumé and answer count, and nothing else', async () => {
    const check = await checkProfile(fileSource(await profileFile()));
    expect(check).toEqual({ profile: 'valid', issues: [], kind: 'real', resume: 'ok', answers: 2 });
    expect(usable(check)).toBe(true);
    expect(describeCheck(check)).toBe('profile: valid\nkind: real\nresume: ok\nanswers: 2 saved');
  });

  it('says a dummy profile is not usable for a real application', async () => {
    const check = await checkProfile(fileSource(await profileFile({ dummy: true })));
    expect(check).toMatchObject({ profile: 'valid', kind: 'dummy' });
    expect(usable(check)).toBe(false);
    expect(describeCheck(check)).toContain('A dummy profile never submits');
  });

  it.each([
    ['missing', null, 'missing'],
    ['not a PDF', 'plain text, not a pdf', 'not-a-pdf'],
    ['too short to be a PDF', '%PD', 'not-a-pdf'],
  ])('flags a résumé that is %s', async (_name, content, status) => {
    const check = await checkProfile(fileSource(await profileFile({}, content)));
    expect(check.resume).toBe(status);
    expect(usable(check)).toBe(false);
  });

  it('treats a résumé path that is a directory as missing', async () => {
    const file = await profileFile({ resume: 'folder' }, null);
    await mkdir(path.join(dir, 'folder'));
    expect((await checkProfile(fileSource(file))).resume).toBe('missing');
  });

  it('lists invalid fields by path and a fixed message, never by value', async () => {
    const file = await profileFile({ contact: { email: 'not-an-email-zephyrine', phone: '+1 646 555 0188' }, workAuthorization: 'Quillborough' });
    const check = await checkProfile(fileSource(file));
    expect(check.profile).toBe('invalid');
    expect(check.issues.map((issue) => issue.path)).toEqual(expect.arrayContaining(['contact.email', 'workAuthorization']));
    expect(usable(check)).toBe(false);
    const text = describeCheck(check);
    expect(text).toContain('contact.email: expected an email address');
    expect(text).not.toMatch(/zephyrine|quillborough/i);
  });

  it('reports an unreadable profile without quoting the error, which can hold a path or a value', async () => {
    const broken = path.join(dir, 'profile.json');
    await writeFile(broken, '{ "person": "Zephyrine Quillborough", ');
    expect(await checkProfile(fileSource(broken))).toEqual({ profile: 'unreadable', issues: [] });
    expect(await checkProfile(fileSource(path.join(dir, 'absent.json')))).toEqual({ profile: 'unreadable', issues: [] });
    expect(await checkProfile(roleSource(dir, 'no-such-role'))).toEqual({ profile: 'unreadable', issues: [] });
    expect(describeCheck({ profile: 'unreadable', issues: [] })).toBe('profile: unreadable');
  });

  it('names the role file for an invalid role profile', () => {
    expect(describeCheck({ profile: 'invalid', issues: [{ path: 'title', message: 'required', file: 'lead/profile.json' }] }))
      .toBe('profile: invalid\n  lead/profile.json: title: required');
  });
});

describe('apply profile check, through the CLI', () => {
  async function run(argv: string[], deps: Parameters<typeof main>[3] = {}) {
    const out = { write: vi.fn() };
    const err = { write: vi.fn() };
    const code = await main(argv, out, err, { start: async () => undefined, ...deps });
    return { code, stdout: out.write.mock.calls.join(''), stderr: err.write.mock.calls.join('') };
  }

  it('exits 0 for a usable real profile and prints no profile value, path or file name', async () => {
    const file = await profileFile();
    const ok = await run(['profile', 'check', '--profile', file, '--json']);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({
      status: 'review', step: 'profile-check', profileCheck: { profile: 'valid', kind: 'real', resume: 'ok', answers: 2 },
    });
    expect(leaks(ok.stdout + ok.stderr)).toEqual([]);
    expect(ok.stderr).toContain('profile: valid');
  });

  it('exits non-zero for a dummy, invalid or résumé-less profile', async () => {
    expect((await run(['profile', 'check', '--profile', await profileFile({ dummy: true })])).code).toBe(1);
    const invalid = await run(['profile', 'check', '--profile', await profileFile({ person: 'Zephyrine Quillborough' })]);
    expect(invalid.code).toBe(1);
    expect(leaks(invalid.stdout + invalid.stderr)).toEqual([]);
    await rm(path.join(dir, 'resume.pdf'));
    expect((await run(['profile', 'check', '--profile', await profileFile({}, null)])).stderr).toContain('resume: missing');
  });

  it('reads the role profile when no file is given, and accepts --role', async () => {
    const source = vi.fn(async () => fileSource(await profileFile()));
    const check = vi.fn(profileCheckCommand);
    expect((await run(['profile', 'check', '--role', 'lead'], { source, profileCheck: check })).code).toBe(0);
    expect(source).toHaveBeenCalledWith({ role: 'lead' });
    expect(check).toHaveBeenCalledOnce();
  });

  it('hides a role profile\'s result the same way, and the report command\'s result is carried through', async () => {
    const check = vi.fn(async () => ({ kind: 'review' as const, step: 'profile-check' }));
    const role = await run(['profile', 'check', '--json'], { source: async () => roleSource(dir, 'lead'), profileCheck: check });
    expect(role.code).toBe(0);
    const report = { appId: 'a', ats: 'greenhouse', mode: 'live', status: 'none', finished: false, steps: [], audit: [], screenshots: [] };
    const reported = await run(['report', 'a', '--json'], {
      source: async () => fileSource('/tmp/p.json'), load: async () => parseProfile(syntheticProfile(), 'test'),
      registry: { report: async () => ({ kind: 'review', step: 'report', report: report as never }) },
    });
    expect(JSON.parse(reported.stdout)).toMatchObject({ report: { appId: 'a', ats: 'greenhouse' } });
  });

  it('finds the profile in the home directory when it is not told where', async () => {
    await profileFile();
    vi.stubEnv('JOB_APPLIER_HOME', dir);
    try {
      expect((await run(['profile', 'check'])).code).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps the other profile subcommands from taking --profile or --role', async () => {
    expect((await run(['profile', 'list', '--profile', 'x'])).stderr).toContain('--profile is not used by profile');
    expect((await run(['profile', 'list', '--role', 'lead'])).stderr).toContain('--role is not valid with profile');
    expect((await run(['profile', 'check', 'extra'])).stderr).toContain('profile requires list, check');
  });
});
