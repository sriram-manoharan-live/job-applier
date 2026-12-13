import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { acceptChanges, importLinkedIn } from '../../../src/importer/index.ts';
import { copyExport, importsDir, pruneImports, readProposal, saveProposal, settleChanges, type Proposal } from '../../../src/importer/store.ts';
import { fileSource, ProfileError, profileStore, type ProfileStore } from '../../../src/profile/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { zipOfDirectory } from '../../support/zip.ts';

const FULL = path.join(fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url)), 'full');
const now = () => new Date('2026-12-13T10:00:00Z');
const mode = async (file: string) => (await stat(file)).mode & 0o777;

let home: HomePaths;
let profilePath: string;
let store: ProfileStore;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-import-')));
  profilePath = path.join(home.root, 'profile.json');
  store = profileStore(fileSource(profilePath));
  await writeFile(profilePath, JSON.stringify(syntheticProfile({ answers: { 'years of experience': '5' } })), { mode: 0o600 });
});
afterEach(async () => { await rm(home.root, { recursive: true, force: true }); });

const sample = (over: Partial<Proposal> = {}): Proposal => ({
  source: 'linkedin',
  createdAt: '2026-12-13T10:00:00.000Z',
  changes: [
    { id: 'aaaaaaaaaaaa', section: 'skills', op: 'add', path: 'skills', label: 'Add skill: Go', after: 'Go' },
    { id: 'bbbbbbbbbbbb', section: 'skills', op: 'add', path: 'skills', label: 'Add skill: Rust', after: 'Rust' },
  ],
  files: { found: ['Skills'], missing: [] },
  applications: { added: 0, duplicates: 0, savedJobs: 0 },
  ...over,
});

describe('the imports folder', () => {
  it('is private, holds the proposal as 0600 and gives it back', async () => {
    await saveProposal(home, sample());
    expect(await mode(importsDir(home))).toBe(0o700);
    expect(await mode(path.join(importsDir(home), 'linkedin-proposal.json'))).toBe(0o600);
    expect(await readProposal(home)).toEqual(sample());
  });

  it('has no proposal before an import, or when the file is not one', async () => {
    expect(await readProposal(home)).toBeUndefined();
    await saveProposal(home, sample());
    await writeFile(path.join(importsDir(home), 'linkedin-proposal.json'), '{"changes":"no"}');
    expect(await readProposal(home)).toBeUndefined();
    await writeFile(path.join(importsDir(home), 'linkedin-proposal.json'), 'not json');
    expect(await readProposal(home)).toBeUndefined();
  });

  it('refuses an imports folder that is a symlink', async () => {
    await mkdir(path.join(home.root, 'elsewhere'));
    await symlink(path.join(home.root, 'elsewhere'), importsDir(home));
    await expect(saveProposal(home, sample())).rejects.toThrow(/real directory/);
  });

  it('settles decided changes and removes the proposal with its last one', async () => {
    expect(await settleChanges(home, new Set(['aaaaaaaaaaaa']))).toBeUndefined();
    await saveProposal(home, sample());
    expect((await settleChanges(home, new Set(['aaaaaaaaaaaa'])))?.changes.map(({ id }) => id)).toEqual(['bbbbbbbbbbbb']);
    expect((await readProposal(home))?.changes).toHaveLength(1);
    expect(await settleChanges(home, new Set(['bbbbbbbbbbbb']))).toBeUndefined();
    expect(await readProposal(home)).toBeUndefined();
  });

  it('keeps a private, flat copy of the CSV files and prunes everything', async () => {
    const name = await copyExport(home, [{ name: '../../Jobs/Job Applications.csv', text: 'x' }, { name: 'a:b.csv', text: 'y' }], now());
    expect(name).toBe('linkedin-2026-12-13T10-00-00-000Z');
    const copy = path.join(importsDir(home), name);
    expect(await readdir(copy)).toEqual(['01-Job Applications.csv', '02-a_b.csv']);
    expect(await mode(copy)).toBe(0o700);
    expect(await mode(path.join(copy, '01-Job Applications.csv'))).toBe(0o600);
    await saveProposal(home, sample());
    expect(await pruneImports(home)).toBe(2);
    expect(await readdir(importsDir(home))).toEqual([]);
    expect(await pruneImports(home)).toBe(0);
  });

  it('prunes nothing when there is no imports folder', async () => {
    expect(await pruneImports(home)).toBe(0);
  });
});

describe('[R45] one proposal per source', () => {
  it('keeps the LinkedIn and the resume proposals apart, and reads one saved before sources existed', async () => {
    await saveProposal(home, sample());
    await saveProposal(home, sample({ source: 'resume', applications: undefined, dropped: { skills: 2 } }));
    expect((await readProposal(home))!.source).toBe('linkedin');
    expect(await readProposal(home, 'resume')).toMatchObject({ source: 'resume', dropped: { skills: 2 } });
    expect(await mode(path.join(importsDir(home), 'resume-proposal.json'))).toBe(0o600);
    const legacy: Record<string, unknown> = { ...sample() };
    delete legacy['source'];
    await writeFile(path.join(importsDir(home), 'linkedin-proposal.json'), JSON.stringify(legacy));
    expect((await readProposal(home))!.source).toBe('linkedin');
    expect(await readProposal(home, 'resume')).toMatchObject({ source: 'resume' });
  });

  it('settles and accepts per source, and prunes both', async () => {
    await saveProposal(home, sample());
    await saveProposal(home, sample({ source: 'resume' }));
    expect(await settleChanges(home, new Set(['aaaaaaaaaaaa']), 'resume')).toMatchObject({ source: 'resume', changes: [{ id: 'bbbbbbbbbbbb' }] });
    expect((await readProposal(home))!.changes).toHaveLength(2);
    const { applied } = await acceptChanges(home, store, new Set(['bbbbbbbbbbbb']), 'resume');
    expect(applied.map(({ id }) => id)).toEqual(['bbbbbbbbbbbb']);
    expect(await readProposal(home, 'resume')).toBeUndefined();
    expect(await readProposal(home)).toBeDefined();
    await saveProposal(home, sample({ source: 'resume' }));
    expect(await pruneImports(home)).toBe(2);
    expect(await readProposal(home)).toBeUndefined();
  });
});

describe('importLinkedIn', () => {
  it('adds the applications to the board and leaves the profile untouched until accepted', async () => {
    const before = await readFile(profilePath, 'utf8');
    const result = await importLinkedIn({ home, profile: store, source: FULL, now });
    expect(result.imported).toEqual({ added: 2, duplicates: 1 });
    expect(result.proposal.applications).toEqual({ added: 2, duplicates: 1, savedJobs: 1 });
    expect(result.proposal.changes.length).toBeGreaterThan(5);
    expect(result.copy).toBeUndefined();
    expect(await readFile(profilePath, 'utf8')).toBe(before);
    const entries = await new Tracker(home).list();
    expect(entries.map(({ company, status }) => [company, status]).sort()).toEqual([
      ['Hooli Example, Inc.', 'applied-elsewhere'], ['Pied Piper Example', 'applied-elsewhere'],
    ]);
    expect(await readProposal(home)).toEqual(result.proposal);
  });

  it('is idempotent for the applications, can skip them, and can keep a copy (also from a ZIP)', async () => {
    const zip = path.join(home.root, 'export.zip');
    await writeFile(zip, await zipOfDirectory(FULL));
    await importLinkedIn({ home, profile: store, source: zip, now });
    const again = await importLinkedIn({ home, profile: store, source: FULL, now, copy: true });
    expect(again.imported).toEqual({ added: 0, duplicates: 3 });
    expect(again.copy).toMatch(/^linkedin-/);
    expect(await readdir(path.join(importsDir(home), again.copy!))).toHaveLength(8);
    const skipped = await importLinkedIn({ home, profile: store, source: FULL, applications: false });
    expect(skipped.imported).toEqual({ added: 0, duplicates: 0 });
    expect(skipped.proposal.applications!.added).toBe(0);
    expect(await new Tracker(home).list()).toHaveLength(2);
  });

  it('reads a profile reached through a symlink', async () => {
    const link = path.join(home.root, 'link.json');
    await symlink(profilePath, link);
    expect((await importLinkedIn({ home, profile: profileStore(fileSource(link)), source: FULL })).proposal.changes.length).toBeGreaterThan(5);
  });
});

describe('acceptChanges', () => {
  it('applies only the accepted changes through the profile save, keeping a backup and the answers', async () => {
    const { proposal } = await importLinkedIn({ home, profile: store, source: FULL, now });
    const skills = proposal.changes.filter(({ section }) => section === 'skills');
    const result = await acceptChanges(home, store, new Set(skills.map(({ id }) => id)));
    expect(result.applied).toHaveLength(3);
    expect(result.stale).toEqual([]);
    const saved = JSON.parse(await readFile(profilePath, 'utf8')) as Record<string, unknown>;
    expect(saved['skills']).toEqual(['TypeScript', 'Distributed Systems', 'Testing']);
    expect(saved['answers']).toEqual({ 'years of experience': '5' });
    expect((saved['person'] as Record<string, string>)['firstName']).toBe('Taylor');
    expect(await mode(profilePath)).toBe(0o600);
    expect(JSON.parse(await readFile(`${profilePath}.bak`, 'utf8'))['skills']).toBeUndefined();
    expect((await readProposal(home))?.changes).toHaveLength(proposal.changes.length - 3);
  });

  it('reports a change as stale when the profile moved on, and writes nothing then', async () => {
    const { proposal } = await importLinkedIn({ home, profile: store, source: FULL, now });
    const skill = proposal.changes.find(({ section }) => section === 'skills')!;
    await writeFile(profilePath, JSON.stringify(syntheticProfile({ skills: [String(skill.after).toLowerCase()] })));
    const before = await readFile(profilePath, 'utf8');
    const result = await acceptChanges(home, store, new Set([skill.id]));
    expect(result).toMatchObject({ applied: [], stale: [{ id: skill.id }] });
    expect(await readFile(profilePath, 'utf8')).toBe(before);
    await expect(readFile(`${profilePath}.bak`)).rejects.toThrow();
  });

  it('does nothing without a proposal, and keeps the proposal when the profile would be invalid', async () => {
    expect(await acceptChanges(home, store, new Set(['aaaaaaaaaaaa']))).toEqual({ applied: [], stale: [] });
    const { proposal } = await importLinkedIn({ home, profile: store, source: FULL, now });
    const email = proposal.changes.find(({ path: at }) => at === 'contact.email')!;
    // A change that would make the profile invalid is refused by the schema, and stays proposed.
    await saveProposal(home, { ...proposal, changes: [{ ...email, after: 'not an email' }] });
    await expect(acceptChanges(home, store, new Set([email.id]))).rejects.toBeInstanceOf(ProfileError);
    expect((await readProposal(home))?.changes).toHaveLength(1);
    await chmod(profilePath, 0o600);
  });
});
