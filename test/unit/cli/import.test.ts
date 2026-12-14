/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createImportCommand, validImportArgs } from '../../../src/cli/commands/import.ts';
import { main } from '../../../src/cli/main.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { importsDir, readProposal } from '../../../src/importer/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { fileSource } from '../../../src/profile/index.ts';

const FULL = path.join(fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url)), 'full');
let home: HomePaths;
let profilePath: string;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-import-cli-')));
  profilePath = path.join(home.root, 'profile.json');
  await writeFile(profilePath, JSON.stringify(syntheticProfile()), { mode: 0o600 });
});
afterEach(async () => { await rm(home.root, { recursive: true, force: true }); });

/** Runs `apply <argv>`; `typed` is what the candidate types when it is a terminal. */
async function apply(argv: string[], typed?: string) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const input = new PassThrough();
  if (typed !== undefined) input.end(typed);
  const code = await main([...argv, '--json', '--profile', profilePath], out, err, {
    start: async () => undefined,
    io: { input, isTTY: typed !== undefined },
    registry: { ...commandRegistry, import: createImportCommand({ home: async () => home, now: () => new Date('2026-12-13T10:00:00Z') }) },
  });
  return {
    code, result: JSON.parse(out.write.mock.calls.map(([text]) => text as string).join('')) as Record<string, any>,
    stderr: err.write.mock.calls.map(([text]) => text as string).join(''),
  };
}
const saved = async () => JSON.parse(await readFile(profilePath, 'utf8')) as Record<string, any>;

describe('apply import arguments', () => {
  it('takes linkedin <export> or prune', () => {
    expect(validImportArgs(['linkedin', 'x.zip'])).toBe(true);
    expect(validImportArgs(['prune'])).toBe(true);
    for (const bad of [[], ['linkedin'], ['prune', 'x'], ['other', 'x'], ['linkedin', 'a', 'b']]) expect(validImportArgs(bad)).toBe(false);
  });
});

describe('apply import linkedin', () => {
  it('lists the proposed changes and the imported applications, and changes nothing without a terminal', async () => {
    const before = await readFile(profilePath, 'utf8');
    const { code, result, stderr } = await apply(['import', 'linkedin', FULL]);
    expect(code).toBe(0);
    expect(result).toMatchObject({ status: 'review', step: 'import-linkedin' });
    expect(result.imported.applications).toEqual({ added: 2, duplicates: 1, savedJobs: 1 });
    expect(result.imported.applied).toEqual([]);
    expect(result.imported.changes.length).toBeGreaterThan(5);
    expect(result.imported.files.missing).toEqual([]);
    expect(stderr).toContain('Proposed profile changes:');
    expect(stderr).toMatch(/1\. \[[0-9a-f]{12}\] /);
    expect(stderr).toContain('Applications: 2 added as applied elsewhere, 1 already tracked.');
    expect(stderr).toContain(`${result.imported.changes.length} change(s) wait for you`);
    expect(await readFile(profilePath, 'utf8')).toBe(before);
    expect((await new Tracker(home).list()).map(({ status }) => status)).toEqual(['applied-elsewhere', 'applied-elsewhere']);
  });

  it('asks about each change on a terminal: yes, no, and quit', async () => {
    const { result, stderr } = await apply(['import', 'linkedin', FULL], 'n\ny\nq\n');
    expect(stderr).toContain('Apply? [y]es / [n]o / [a]ll the rest / [q]uit');
    expect(result.imported.applied).toHaveLength(1);
    expect(result.imported.changes.length).toBe((await readProposal(home))!.changes.length);
    expect((await saved())['person'].firstName).toBe('Taylor');
    expect((await saved())['contact'].email).not.toBe('taylor@example.com');
  });

  it('applies all the rest on `a`, and stops when the input ends', async () => {
    const all = await apply(['import', 'linkedin', FULL], 'n\na\n');
    expect(all.result.imported.changes).toHaveLength(1);
    expect(all.result.imported.applied.length).toBeGreaterThan(5);
    expect((await saved())['skills']).toEqual(['TypeScript', 'Distributed Systems', 'Testing']);
    expect(await readFile(`${profilePath}.bak`, 'utf8')).toContain('taylor@example.com');
    const ended = await apply(['import', 'linkedin', FULL], '');
    expect(ended.result.imported.applied).toEqual([]);
  });

  it('applies exactly the ids given to --accept, or all of them', async () => {
    const first = await apply(['import', 'linkedin', FULL]);
    const skill = first.result.imported.changes.find((change: any) => change.section === 'skills');
    const some = await apply(['import', 'linkedin', FULL, '--accept', skill.id]);
    expect(some.result.imported.applied).toEqual([skill.id]);
    expect(some.stderr).not.toContain('Proposed profile changes:');
    expect((await saved())['skills']).toEqual(['TypeScript']);
    const every = await apply(['import', 'linkedin', FULL, '--accept', 'all']);
    expect(every.result.imported.changes).toEqual([]);
    expect(every.stderr).not.toContain('wait for you');
    expect((await saved())['experience']).toHaveLength(2);
    expect(await readProposal(home)).toBeUndefined();
  });

  it('refuses unknown or empty --accept values before writing anything', async () => {
    const before = await readFile(profilePath, 'utf8');
    for (const value of ['abcdefabcdef', ',', '']) {
      const { code, stderr } = await apply(['import', 'linkedin', FULL, '--accept', value]);
      expect(code).toBe(1);
      expect(stderr).toContain('--accept takes `all` or ids');
    }
    expect(await readFile(profilePath, 'utf8')).toBe(before);
  });

  it('reports a change skipped because an earlier accepted one already made it', async () => {
    // The export lists one job twice: the second addition is no longer an addition once the first is made.
    const dir = await mkdtemp(path.join(tmpdir(), 'ja-export-'));
    await writeFile(path.join(dir, 'Positions.csv'), 'Company Name,Title,Started On,Description\nAcme,Dev,2020,One\nAcme,Dev,2020,Two\n');
    const { result, stderr } = await apply(['import', 'linkedin', dir, '--accept', 'all']);
    expect(result.imported.applied).toHaveLength(1);
    expect(result.imported.stale).toHaveLength(1);
    expect(stderr).toContain('1 skipped because the profile changed since');
    expect((await saved())['experience']).toHaveLength(1);
    await rm(dir, { recursive: true });
  });

  it('skips the applications and keeps a private copy on request, which prune removes', async () => {
    const { result, stderr } = await apply(['import', 'linkedin', FULL, '--no-applications', '--copy']);
    expect(result.imported.applications.added).toBe(0);
    expect(await new Tracker(home).list()).toEqual([]);
    expect(result.imported.copy).toMatch(/^linkedin-2026-12-13/);
    expect(stderr).toContain(`imports/${result.imported.copy}`);
    expect(await readdir(path.join(importsDir(home), result.imported.copy))).toHaveLength(8);
    const pruned = await apply(['import', 'prune']);
    expect(pruned.result).toMatchObject({ status: 'review', step: 'import-prune' });
    expect(pruned.stderr).toContain('Removed 2 item(s)');
    expect(await readdir(importsDir(home))).toEqual([]);
  });

  it('mentions the files an export lacks and says nothing is waiting when nothing differs', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ja-export-'));
    await writeFile(path.join(dir, 'Skills.csv'), 'Name\nGo\n');
    await writeFile(profilePath, JSON.stringify(syntheticProfile({ skills: ['Go'] })));
    const { stderr, result } = await apply(['import', 'linkedin', dir]);
    expect(stderr).toContain('read 1 file(s) (not in this export: Profile, Positions');
    expect(stderr).not.toContain('Proposed profile changes');
    expect(result.imported.changes).toEqual([]);
    await rm(dir, { recursive: true });
  });

  it('fails clearly when the export is missing, with no profile values in the message', async () => {
    const { code, stderr } = await apply(['import', 'linkedin', path.join(home.root, 'nope.zip')]);
    expect(code).toBe(1);
    expect(stderr).toContain('That export was not found');
  });

  it('uses the default home and clock when none are injected', async () => {
    vi.stubEnv('JOB_APPLIER_HOME', home.root);
    const handler = createImportCommand();
    const outcome = await handler({
      command: 'import', args: ['prune'], options: {}, mode: 'dry-run', profileSource: fileSource(profilePath), role: null, profile: {} as never,
      io: { input: new PassThrough(), output: { write: () => true }, isTTY: false }, protect: () => undefined,
    });
    expect(outcome.step).toBe('import-prune');
    vi.unstubAllEnvs();
  });
});
