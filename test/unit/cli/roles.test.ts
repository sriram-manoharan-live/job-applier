/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createImportCommand } from '../../../src/cli/commands/import.ts';
import { createListCommand, createShowCommand } from '../../../src/cli/commands/tracker.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { profileCommand, validProfileArgs } from '../../../src/cli/commands/profile.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { main, selectSource } from '../../../src/cli/main.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import {
  createRole, DUMMY_PROFILE, legacyProfilePath, profilesRoot, setDefaultRole, splitProfile,
} from '../../../src/profile/index.ts';
import { writeNewLayer } from '../../../src/profile/roles.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

let home: HomePaths;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-cli-roles-')));
});
afterEach(async () => {
  await rm(home.root, { recursive: true, force: true });
});

/** A base and two roles, `lead` (the default) and `ic`, each with its own headline. */
async function seedRoles(base: Record<string, unknown> = syntheticProfile()) {
  await writeNewLayer(path.join(profilesRoot(home.root), 'base'), splitProfile(base).base, {});
  await writeNewLayer(path.join(profilesRoot(home.root), 'lead'), { title: 'Lead', headline: 'Leads teams' }, {});
  await writeNewLayer(path.join(profilesRoot(home.root), 'ic'), { title: 'Individual Contributor', headline: 'Ships code' }, {});
  await setDefaultRole(home.root, 'lead');
}

/** Runs the CLI against the temp home, capturing the context the command got. */
async function run(argv: string[]) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const seen: CommandContext[] = [];
  const capture = vi.fn(async (context: CommandContext) => {
    seen.push(context);
    return { kind: 'review' as const, step: 'review' };
  });
  const code = await main(argv, out, err, {
    start: async () => undefined,
    source: (request) => selectSource(request, home.root),
    profileCommand: (args) => profileCommand(args, home.root),
    registry: { ...commandRegistry, apply: capture, resume: capture, portal: capture },
  });
  const stdout = out.write.mock.calls.map(([text]) => text as string).join('');
  return {
    code, context: seen[0], result: stdout ? JSON.parse(stdout) as Record<string, any> : undefined,
    stderr: err.write.mock.calls.map(([text]) => text as string).join(''),
  };
}

describe('apply profile [R55]', () => {
  it('accepts each subcommand with its arguments only', () => {
    expect(validProfileArgs(['list'])).toBe(true);
    expect(validProfileArgs(['create', 'Lead'])).toBe(true);
    expect(validProfileArgs(['copy', 'a', 'b'])).toBe(true);
    expect(validProfileArgs(['rename', 'a', 'b'])).toBe(true);
    expect(validProfileArgs(['delete', 'a'])).toBe(true);
    expect(validProfileArgs(['default', 'a'])).toBe(true);
    expect(validProfileArgs([])).toBe(false);
    expect(validProfileArgs(['create'])).toBe(false);
    expect(validProfileArgs(['list', 'x'])).toBe(false);
    expect(validProfileArgs(['toString'])).toBe(false);
  });

  it('creates, copies, sets the default, renames, lists and deletes roles from the CLI', async () => {
    let step = await run(['profile', 'list', '--json']);
    expect(step.code).toBe(0);
    expect(step.result).toMatchObject({ status: 'review', step: 'profile', roles: [] });
    expect(step.stderr).toContain('No role profiles yet');

    step = await run(['profile', 'create', 'Software Engineer Lead', '--json']);
    expect(step.stderr).toContain('Created role software-engineer-lead');
    expect(step.result!['roles']).toEqual([{ slug: 'software-engineer-lead', title: 'Software Engineer Lead', default: false }]);
    step = await run(['profile', 'copy', 'software-engineer-lead', 'Data Engineer']);
    expect(step.stderr).toContain('Copied software-engineer-lead to data-engineer');
    step = await run(['profile', 'default', 'data-engineer']);
    expect(step.stderr).toContain('Default role is now data-engineer');
    expect(step.stderr).toMatch(/\* data-engineer +Data Engineer/);
    step = await run(['profile', 'rename', 'software-engineer-lead', 'Eng Lead']);
    expect(step.stderr).toContain('Renamed software-engineer-lead to eng-lead');
    step = await run(['profile', 'delete', 'eng-lead', '--json']);
    expect(step.stderr).toContain('Deleted role eng-lead');
    expect(step.result!['roles']).toEqual([{ slug: 'data-engineer', title: 'Data Engineer', default: true }]);

    step = await run(['profile', 'delete', 'data-engineer', '--json']);
    expect(step.code).toBe(1);
    expect(step.stderr).toContain('The default role cannot be deleted');
  });

  it('migrates a single profile first, refuses an invalid one, and rejects bad usage', async () => {
    await writeFile(legacyProfilePath(home.root), JSON.stringify({ person: {} }), { mode: 0o600 });
    let step = await run(['profile', 'list']);
    expect(step.code).toBe(1);
    expect(step.stderr).toContain('profile.json is not valid');
    await writeFile(legacyProfilePath(home.root), JSON.stringify(syntheticProfile()), { mode: 0o600 });
    step = await run(['profile', 'list', '--json']);
    expect(step.result!['roles']).toEqual([{ slug: 'default', title: 'Default', default: true }]);

    expect((await run(['profile', 'explode'])).stderr).toContain('profile requires list, check, create <name>');
    expect((await run(['profile', 'list', '--profile', '/tmp/x.json'])).stderr).toContain('--profile is not used by profile');
    expect((await run(['profile', 'list', '--role', 'lead'])).stderr).toContain('--role is not valid with profile');
  });
});

describe('choosing a role [R55]', () => {
  it('runs with --role, else the default role, with that role\'s merged profile', async () => {
    await seedRoles();
    const chosen = await run(['https://jobs.example.test/1', '--role', 'ic', '--json']);
    expect(chosen.code).toBe(0);
    expect(chosen.context).toMatchObject({ role: 'ic', profileSource: { kind: 'role', role: 'ic', home: home.root } });
    expect(chosen.context!.profile['headline']).toBe('Ships code');
    const fallback = await run(['https://jobs.example.test/1']);
    expect(fallback.context).toMatchObject({ role: 'lead' });
    expect(fallback.context!.profile['headline']).toBe('Leads teams');
  });

  it('shows the role of each tracked application in list and show', async () => {
    await seedRoles();
    const state = await new ApplicationStore(home).create({
      target: { ats: 'greenhouse', jobId: '42', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/42' },
      mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start', role: 'ic',
    });
    const plain = await new ApplicationStore(home).create({
      target: { ats: 'greenhouse', jobId: '43', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/43' },
      mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
    });
    const tracker = new Tracker(home);
    await tracker.upsert(state);
    await tracker.upsert(plain);
    const deps = { home: async () => home };
    const cli = async (argv: string[]) => {
      const out = { write: vi.fn() };
      const err = { write: vi.fn() };
      await main([...argv, '--json'], out, err, {
        start: async () => undefined, source: (request) => selectSource(request, home.root),
        registry: { ...commandRegistry, list: createListCommand(deps), show: createShowCommand(deps) },
      });
      return { result: JSON.parse(out.write.mock.calls[0]![0] as string) as Record<string, any>, stderr: err.write.mock.calls.map(([text]) => text as string).join('') };
    };
    const listed = await cli(['list']);
    expect(listed.result['tracked'].find((entry: { appId: string }) => entry.appId === state.appId)).toMatchObject({ role: 'ic' });
    expect(listed.result['tracked'].find((entry: { appId: string }) => entry.appId === plain.appId)).not.toHaveProperty('role');
    expect(listed.stderr).toContain('[ic]');
    expect((await cli(['show', state.appId])).stderr).toContain('Role ic');
    expect((await cli(['show', plain.appId])).stderr).not.toContain('Role ');
  });

  it('resumes an application with the role it was filled with', async () => {
    await seedRoles();
    const state = await new ApplicationStore(home).create({
      target: { ats: 'greenhouse', jobId: '42', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/42' },
      mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start', role: 'ic',
    });
    expect((await run(['resume', state.appId])).context).toMatchObject({ role: 'ic' });
    expect((await run(['resume', state.appId, '--role', 'lead'])).context).toMatchObject({ role: 'lead' });
    // An unknown ID: the default role.
    expect((await run(['resume', 'f'.repeat(64)])).context).toMatchObject({ role: 'lead' });
    expect((await run(['resume', 'not-an-id'])).context).toMatchObject({ role: 'lead' });
  });

  it('keeps a dummy role run dry even with --live, and a real one live', async () => {
    await seedRoles();
    expect((await run(['https://jobs.example.test/1', '--role', 'ic', '--live', '--json'])).result).toMatchObject({ mode: 'live' });
    await writeNewLayer(path.join(profilesRoot(home.root), 'trial'), { title: 'Trial', dummy: true }, {});
    expect((await run(['https://jobs.example.test/1', '--role', 'trial', '--live', '--json'])).result).toMatchObject({ mode: 'dry-run' });
    await rm(profilesRoot(home.root), { recursive: true });
    await seedRoles(DUMMY_PROFILE);
    expect((await run(['https://jobs.example.test/1', '--role', 'ic', '--live', '--json'])).result).toMatchObject({ mode: 'dry-run' });
  });

  it('reports a missing role, bad role names, and --role where it does not belong', async () => {
    await seedRoles();
    const missing = await run(['https://jobs.example.test/1', '--role', 'ghost']);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('No role profile "ghost"');
    expect((await run(['https://jobs.example.test/1', '--role', 'Not A Slug'])).stderr).toContain('--role takes a role name');
    expect((await run(['https://jobs.example.test/1', '--role', 'ic', '--profile', '/tmp/p.json'])).stderr).toContain('--role and --profile cannot be used together');
    expect((await run(['list', '--role', 'ic'])).stderr).toContain('--role is not valid with list');
    expect((await run(['portal', '--role', 'ic'])).context).toMatchObject({ role: 'ic' });
    expect((await run(['portal'])).context).toMatchObject({ role: 'lead' });
  });

  it('migrates a single profile on first use; an invalid one keeps being used as a file, so its errors show', async () => {
    await writeFile(legacyProfilePath(home.root), JSON.stringify(syntheticProfile()), { mode: 0o600 });
    const migrated = await run(['https://jobs.example.test/1']);
    expect(migrated.context).toMatchObject({ role: 'default' });
    await rm(profilesRoot(home.root), { recursive: true });
    await writeFile(legacyProfilePath(home.root), JSON.stringify({ person: {} }), { mode: 0o600 });
    const invalid = await run(['https://jobs.example.test/1']);
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain('Invalid profile');
    expect((await run(['https://jobs.example.test/1', '--role', 'lead'])).stderr).toContain('profile.json is not valid, so it has no roles yet');
  });

  it('without any profile, says how to create a role', async () => {
    const none = await run(['https://jobs.example.test/1']);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain('No role profile "default"');
    expect(none.stderr).toContain('apply profile create <name>');
  });

  it('uses the real home by default', async () => {
    const previous = process.env['JOB_APPLIER_HOME'];
    process.env['JOB_APPLIER_HOME'] = home.root;
    try {
      await createRole(home.root, 'Only');
      expect((await profileCommand(['list'])).roles).toEqual([{ slug: 'only', title: 'Only', default: false }]);
      expect(await selectSource({ role: 'only' })).toEqual({ kind: 'role', home: home.root, role: 'only' });
      const out = { write: vi.fn() };
      expect(await main(['profile', 'list', '--json'], out, { write: vi.fn() }, { start: async () => undefined })).toBe(0);
      expect(JSON.parse(out.write.mock.calls[0]![0] as string)).toMatchObject({ roles: [{ slug: 'only' }] });
    } finally {
      if (previous === undefined) delete process.env['JOB_APPLIER_HOME'];
      else process.env['JOB_APPLIER_HOME'] = previous;
    }
  });
});

describe('apply import with role profiles [R55]', () => {
  it('applies the accepted changes to the chosen role, over the shared base', async () => {
    await seedRoles();
    const out = { write: vi.fn() };
    const code = await main(
      ['import', 'linkedin', path.join(fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url)), 'full'), '--role', 'ic', '--accept', 'all', '--json'],
      out, { write: vi.fn() }, {
        start: async () => undefined, source: (request) => selectSource(request, home.root),
        registry: { ...commandRegistry, import: createImportCommand({ home: async () => home }) },
      },
    );
    expect(code).toBe(0);
    const skills = JSON.parse(await readFile(path.join(profilesRoot(home.root), 'ic', 'profile.json'), 'utf8')) as Record<string, any>;
    expect(skills['skills']).toEqual(['TypeScript', 'Distributed Systems', 'Testing']);
    expect(JSON.parse(await readFile(path.join(profilesRoot(home.root), 'lead', 'profile.json'), 'utf8'))['skills']).toBeUndefined();
  });
});
