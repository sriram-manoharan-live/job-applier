/* eslint-disable @typescript-eslint/no-explicit-any -- the profile is asserted on loosely */
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { resumeOnly } from '../../support/llm.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { acceptChanges, readProposal } from '../../../src/importer/index.ts';
import { LlmError, type LlmProvider } from '../../../src/llm/provider.ts';
import { fileSource, profileStore, type ProfileStore } from '../../../src/profile/index.ts';
import { defaultResumePath, importResume, ResumeError } from '../../../src/resume/index.ts';
import { syntheticResume } from '../../support/pdf.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { fakeExtraction } from './extraction.ts';

let home: HomePaths;
let profilePath: string;
let store: ProfileStore;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-resume-')));
  profilePath = path.join(home.root, 'profile.json');
  store = profileStore(fileSource(profilePath));
  await writeFile(profilePath, JSON.stringify(syntheticProfile()), { mode: 0o600 });
  await writeFile(defaultResumePath(home), syntheticResume());
});
afterEach(async () => { await rm(home.root, { recursive: true, force: true }); });

const provider = (answer: unknown = fakeExtraction()): LlmProvider & { seen: unknown[] } => {
  const seen: unknown[] = [];
  return { label: 'fake', ...resumeOnly, seen, extractResume: async (given) => { seen.push(given); return answer; } };
};
const run = (model: LlmProvider, file = defaultResumePath(home)) => importResume({ home, profile: store, path: file, provider: model, now: () => new Date('2026-12-13T10:00:00Z') });

describe('[R45] importResume', () => {
  it('proposes only verified values, with their quotes, and writes nothing to the profile', async () => {
    const before = await readFile(profilePath, 'utf8');
    const model = provider();
    const { proposal, dropped } = await run(model);
    expect(await readFile(profilePath, 'utf8')).toBe(before);
    expect(await readProfileBak()).toBe(false);
    expect(proposal).toMatchObject({ source: 'resume', createdAt: '2026-12-13T10:00:00.000Z', files: { found: ['resume.pdf'], missing: [] } });
    const labels = proposal.changes.map(({ label }) => label).join('\n');
    expect(labels).toContain('Add experience: Staff Engineer at Initech Example');
    expect(labels).toContain('Add education: Example State University');
    expect(labels).toContain('Add skill: Kubernetes');
    // Fabricated values are gone, and counted by section only.
    expect(labels).not.toMatch(/Hooli|Rust|invented/);
    expect(dropped).toEqual({ skills: 1, experience: 3, links: 1 });
    expect(await readProposal(home, 'resume')).toEqual(proposal);
    expect(await readProposal(home)).toBeUndefined();
    const withQuote = proposal.changes.find(({ label }) => label.startsWith('Add skill: Kubernetes'));
    expect(withQuote?.quote).toBe('Kubernetes');
    // The provider got the PDF bytes, the locally extracted text and the schema.
    expect((model.seen[0] as any).pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((model.seen[0] as any).text).toContain('Avery Example');
    expect((model.seen[0] as any).jsonSchema).toHaveProperty('properties');
  });

  it('applies only the accepted changes on accept, and never touches EEO or work authorization', async () => {
    const { proposal } = await run(provider());
    const before = JSON.parse(await readFile(profilePath, 'utf8'));
    const ids = new Set(proposal.changes.filter(({ section }) => section === 'skills' || section === 'education').map(({ id }) => id));
    const { applied } = await acceptChanges(home, store, ids, 'resume');
    expect(applied).toHaveLength(ids.size);
    const after = JSON.parse(await readFile(profilePath, 'utf8'));
    expect(after.skills).toContain('Kubernetes');
    expect(after.experience).toEqual(before.experience);
    expect(after.person).toEqual(before.person);
    expect(after.voluntary).toEqual(before.voluntary);
    expect(after.workAuthorization).toEqual(before.workAuthorization);
    expect((await stat(`${profilePath}.bak`)).isFile()).toBe(true);
    expect((await readProposal(home, 'resume'))!.changes).toHaveLength(proposal.changes.length - ids.size);
  });

  it('refuses a missing file, a directory and a symlink without naming the path', async () => {
    const missing = await run(provider(), path.join(home.root, 'nobody-avery.pdf')).catch((error: unknown) => error as Error);
    expect(missing).toBeInstanceOf(ResumeError);
    expect((missing as Error).message).toBe('The resume file was not found');
    await expect(run(provider(), home.root)).rejects.toThrow('The resume must be a regular file');
    const link = path.join(home.root, 'link.pdf');
    await symlink(defaultResumePath(home), link);
    await expect(run(provider(), link)).rejects.toThrow('The resume must be a regular file');
  });

  it('refuses a file over the size cap before reading it', async () => {
    const big = path.join(home.root, 'big.pdf');
    await writeFile(big, Buffer.alloc(10 * 1024 * 1024 + 1));
    await expect(run(provider(), big)).rejects.toThrow('The resume is larger than 10 MiB');
  });

  it('rejects an answer that does not match the schema, before anything is stored', async () => {
    await expect(run(provider({ person: 'Avery' }))).rejects.toThrow(LlmError);
    expect(await readProposal(home, 'resume')).toBeUndefined();
  });

  it('passes a provider failure through, and a PDF failure before the model is called', async () => {
    const failing: LlmProvider = { label: 'fake', ...resumeOnly, extractResume: async () => { throw new LlmError('rate-limit'); } };
    await expect(run(failing)).rejects.toThrow('rate limiting');
    await writeFile(defaultResumePath(home), 'not a pdf');
    const model = provider();
    await expect(run(model)).rejects.toThrow('not a PDF file');
    expect(model.seen).toHaveLength(0);
  });

  it('proposes nothing for a resume that matches the profile', async () => {
    const first = await run(provider());
    await acceptChanges(home, store, new Set(first.proposal.changes.map(({ id }) => id)), 'resume');
    expect((await run(provider())).proposal.changes).toEqual([]);
  });
});

async function readProfileBak(): Promise<boolean> {
  return stat(`${profilePath}.bak`).then(() => true, () => false);
}
