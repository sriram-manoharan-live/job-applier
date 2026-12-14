/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resumeOnly } from '../../support/llm.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createImportCommand, validImportArgs } from '../../../src/cli/commands/import.ts';
import { main } from '../../../src/cli/main.ts';
import type { LlmSettings } from '../../../src/config/config.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { readProposal } from '../../../src/importer/index.ts';
import { LlmError, type LlmProvider } from '../../../src/llm/provider.ts';
import { defaultResumePath } from '../../../src/resume/index.ts';
import { syntheticResume } from '../../support/pdf.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { fakeExtraction } from '../resume/extraction.ts';

const FAKE_BIN = fileURLToPath(new URL('../../fixtures/claude/bin', import.meta.url));
let home: HomePaths;
let profilePath: string;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-resume-cli-')));
  profilePath = path.join(home.root, 'profile.json');
  await writeFile(profilePath, JSON.stringify(syntheticProfile()), { mode: 0o600 });
  await writeFile(defaultResumePath(home), syntheticResume());
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(home.root, { recursive: true, force: true }); });

const c = (value: string, quote = value) => ({ value, source_quote: quote });
const fake = (answer: unknown = fakeExtraction(), seen: LlmSettings[] = []): (settings: LlmSettings) => LlmProvider => (settings) => {
  seen.push(settings);
  return { label: `Fake model (${settings.model})`, ...resumeOnly, extractResume: async () => { if (answer instanceof Error) throw answer; return answer; } };
};

/** Runs `apply <argv>`; `typed` is what the candidate types when it is a terminal. */
async function apply(argv: string[], options: { typed?: string; provider?: (settings: LlmSettings) => LlmProvider } = {}) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const input = new PassThrough();
  if (options.typed !== undefined) input.end(options.typed);
  const code = await main([...argv, '--json', '--profile', profilePath], out, err, {
    start: async () => undefined,
    io: { input, isTTY: options.typed !== undefined },
    registry: { ...commandRegistry, import: createImportCommand({ home: async () => home, now: () => new Date('2026-12-13T10:00:00Z'), ...(options.provider && { provider: options.provider }) }) },
  });
  const text = out.write.mock.calls.map(([chunk]) => chunk as string).join('');
  return { code, result: JSON.parse(text) as Record<string, any>, stderr: err.write.mock.calls.map(([chunk]) => chunk as string).join('') };
}
const saved = async () => JSON.parse(await readFile(profilePath, 'utf8')) as Record<string, any>;

describe('[R45] apply import resume arguments', () => {
  it('takes resume with an optional path', () => {
    expect(validImportArgs(['resume'])).toBe(true);
    expect(validImportArgs(['resume', 'cv.pdf'])).toBe(true);
    expect(validImportArgs(['resume', 'a', 'b'])).toBe(false);
  });

  it('accepts --provider only with import resume, and only a known one', async () => {
    expect((await apply(['import', 'linkedin', 'x', '--provider', 'anthropic'])).stderr).toContain('--provider is only valid with import resume');
    expect((await apply(['list', '--provider', 'anthropic'])).stderr).toContain('--provider is only valid with import resume');
    expect((await apply(['import', 'resume', '--provider', 'openai'])).stderr).toContain('--provider takes anthropic or claude-code');
    expect((await apply(['import', 'resume', '--copy'])).stderr).toContain('--copy and --no-applications are only valid with import linkedin');
    expect((await apply(['import', 'prune', '--no-applications'])).stderr).toContain('only valid with import linkedin');
  });
});

describe('[R45] apply import resume', () => {
  it('says where the resume goes, lists the changes with their quotes, and changes nothing without a terminal', async () => {
    const before = await readFile(profilePath, 'utf8');
    const { code, result, stderr } = await apply(['import', 'resume'], { provider: fake() });
    expect(code).toBe(0);
    expect(await readFile(profilePath, 'utf8')).toBe(before);
    expect(result).toMatchObject({ status: 'review', step: 'import-resume' });
    expect(result.imported.applied).toEqual([]);
    expect(result.imported.dropped).toEqual({ skills: 1, experience: 3, links: 1 });
    expect(stderr.indexOf('Sending your resume to Fake model (claude-opus-5-5) to read it…')).toBe(0);
    expect(stderr).toContain('Add skill: Kubernetes\n     from your resume: "Kubernetes"');
    expect(stderr).toContain('Add experience: Staff Engineer at Initech Example');
    expect(stderr).toContain('5 value(s) were left out because the resume\'s own text does not back them (experience: 3, skills: 1, links: 1)');
    expect(stderr).not.toMatch(/Hooli|Rust|invented/);
    expect(stderr).toContain('wait for you');
    expect((await readProposal(home, 'resume'))!.changes.length).toBe(result.imported.changes.length);
  });

  it('applies exactly the ids given to --accept, to the chosen profile, with EEO untouched', async () => {
    const first = await apply(['import', 'resume'], { provider: fake() });
    const skill = first.result.imported.changes.find(({ label }: any) => label === 'Add skill: Kubernetes');
    const before = await saved();
    const { result, stderr } = await apply(['import', 'resume', defaultResumePath(home), '--accept', skill.id], { provider: fake() });
    expect(result.imported.applied).toEqual([skill.id]);
    expect(stderr).toContain('1 applied');
    const after = await saved();
    expect(after.skills).toEqual(['Kubernetes']);
    expect({ ...after, skills: undefined }).toEqual({ ...before, skills: undefined });
    const all = await apply(['import', 'resume', '--accept', 'all'], { provider: fake() });
    expect(all.result.imported.changes).toEqual([]);
    const final = await saved();
    expect(final.voluntary).toEqual(before.voluntary);
    expect(final.workAuthorization).toEqual(before.workAuthorization);
    expect(final.experience.map((item: any) => item.company)).toContain('Initech Example');
    expect(await readProposal(home, 'resume')).toBeUndefined();
  });

  it('asks about each change on a terminal', async () => {
    const { result, stderr } = await apply(['import', 'resume'], { provider: fake(), typed: 'n\ny\nq\n' });
    expect(stderr).toContain('Apply? [y]es / [n]o');
    expect(result.imported.applied).toHaveLength(1);
  });

  it('reports a resume that matches the profile, with nothing waiting', async () => {
    await apply(['import', 'resume', '--accept', 'all'], { provider: fake() });
    const { result, stderr } = await apply(['import', 'resume'], { provider: fake() });
    expect(result.imported.changes).toEqual([]);
    expect(stderr).toContain('0 profile change(s) proposed');
    expect(stderr).not.toContain('wait for you');
  });

  it('skips a change an earlier accepted one already made, and says so', async () => {
    const twice = fakeExtraction({
      education: [
        { school: c('Example State University'), degree: c('B.S.', 'B.S. Computer Science'), field: null, start: null, end: null, gpa: null },
        { school: c('Example State University'), degree: c('B.S.', 'B.S. Computer Science'), field: c('Computer Science'), start: null, end: null, gpa: null },
      ],
    });
    const { result, stderr } = await apply(['import', 'resume', '--accept', 'all'], { provider: fake(twice) });
    expect(result.imported.stale).toHaveLength(1);
    expect(result.imported.applied.length).toBeGreaterThan(5);
    expect(stderr).toContain('1 skipped because the profile changed since');
    expect((await saved()).education).toHaveLength(1);
  });

  it('does not mention dropped values when every value was backed by the resume', async () => {
    const clean = { ...fakeExtraction(), links: { linkedin: null, github: null, website: null }, experience: [], skills: [c('TypeScript')] };
    const { result, stderr } = await apply(['import', 'resume'], { provider: fake(clean) });
    expect(result.imported).not.toHaveProperty('dropped');
    expect(stderr).not.toContain('were left out');
  });

  it('refuses an id the new proposal does not contain, before anything is written', async () => {
    const before = await readFile(profilePath, 'utf8');
    const { code, stderr } = await apply(['import', 'resume', '--accept', 'ffffffffffff'], { provider: fake() });
    expect(code).toBe(1);
    expect(stderr).toContain('--accept takes `all` or ids from the proposed changes');
    expect(await readFile(profilePath, 'utf8')).toBe(before);
  });

  it('takes the model from config.json, and --provider overrides the provider only', async () => {
    const seen: LlmSettings[] = [];
    await apply(['import', 'resume'], { provider: fake(fakeExtraction(), seen) });
    await writeFile(path.join(home.root, 'config.json'), JSON.stringify({ llm: { model: 'claude-sonnet-5-5', effort: 'medium' } }));
    await apply(['import', 'resume', '--provider', 'claude-code'], { provider: fake(fakeExtraction(), seen) });
    expect(seen).toEqual([
      { provider: 'anthropic', model: 'claude-opus-5-5', effort: 'high', maxDraftCostUsd: 2, liveAnswers: false, maxSetupCostUsd: 5, maxApplicationCostUsd: 1, setupEffort: 'high', liveEffort: 'medium' },
      { provider: 'claude-code', model: 'claude-sonnet-5-5', effort: 'medium', maxDraftCostUsd: 2, liveAnswers: false, maxSetupCostUsd: 5, maxApplicationCostUsd: 1, setupEffort: 'high', liveEffort: 'medium' },
    ]);
  });

  it('reads an explicit path, and fails clearly for a missing file without naming it', async () => {
    const missing = await apply(['import', 'resume', path.join(home.root, 'avery-cv.pdf')], { provider: fake() });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('The resume file was not found');
    expect(missing.stderr).not.toContain('avery-cv');
    const other = path.join(home.root, 'other.pdf');
    await writeFile(other, syntheticResume());
    expect((await apply(['import', 'resume', other], { provider: fake() })).code).toBe(0);
  });

  it('shows a model failure as its fixed message, with nothing of the resume', async () => {
    const failed = await apply(['import', 'resume'], { provider: fake(new LlmError('rate-limit')) });
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain('rate limiting');
    expect(failed.stderr).not.toContain('Avery');
  });

  it('runs headless Claude Code end to end through a fake `claude` on the PATH (the default provider factory)', async () => {
    vi.stubEnv('PATH', `${FAKE_BIN}${path.delimiter}${process.env['PATH'] ?? ''}`);
    const out = { write: vi.fn() };
    const err = { write: vi.fn() };
    const code = await main(['import', 'resume', '--provider', 'claude-code', '--json', '--profile', profilePath], out, err, {
      start: async () => undefined, io: { input: new PassThrough(), isTTY: false },
      registry: { ...commandRegistry, import: createImportCommand({ home: async () => home }) },
    });
    const stderr = err.write.mock.calls.map(([chunk]) => chunk as string).join('');
    expect(code).toBe(0);
    expect(stderr).toContain('Sending your resume to Claude Code (claude-opus-5-5) to read it…');
    // The fake answers Go and TypeScript: "Go" is not in the resume and is dropped, TypeScript is kept.
    expect(stderr).toContain('1 value(s) were left out because the resume\'s own text does not back them (skills: 1)');
    expect(stderr).toContain('Add skill: TypeScript');
  });
});
