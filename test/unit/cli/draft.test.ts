/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createDraftCommand, summarize } from '../../../src/cli/commands/draft.ts';
import { createResumeCommand } from '../../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../../src/cli/commands/run.ts';
import { main } from '../../../src/cli/main.ts';
import type { LlmSettings } from '../../../src/config/config.ts';
import { approvedKeys } from '../../../src/draft/provenance.ts';
import { draftsPath, readDrafts } from '../../../src/draft/store.ts';
import { LlmError, type LlmProvider } from '../../../src/llm/provider.ts';
import type { CommandOutcome } from '../../../src/cli/commands/types.ts';
import { fakeDrafter, grounded, type FakeAnswer } from '../../support/llm.ts';
import { Q, seedDrafting, type DraftSeed } from '../draft/fixture.ts';

// The engine is stubbed: these tests are about drafting and approval, not about driving a browser.
const engine = vi.hoisted(() => ({ run: vi.fn<(...args: unknown[]) => Promise<CommandOutcome>>() }));
vi.mock('../../../src/engine/run.ts', () => ({ run: engine.run }));

const ANSWERS: FakeAnswer = {
  [Q.languages.label]: grounded('Go and TypeScript', 'profile', 'skills: Go, TypeScript', { reason: 'Listed\u001b[2J in your skills' }),
  [Q.kubernetes.label]: grounded('Yes', 'profile', 'Kubernetes', { option: 'Yes' }),
  [Q.why.label]: grounded('I build platform tooling', 'profile', 'Built Go services on Kubernetes', { confidence: 'medium', reason: '' }),
};
const FINGERPRINT = `p2:${'1'.repeat(64)}`;

let seed: DraftSeed;
beforeEach(async () => {
  seed = await seedDrafting();
  engine.run.mockReset();
  engine.run.mockResolvedValue({ kind: 'review', step: 'review' });
});

interface Options { typed?: string; model?: LlmProvider; seen?: LlmSettings[] }

async function apply(argv: string[], { typed, model = fakeDrafter(ANSWERS), seen = [] }: Options = {}) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const input = new PassThrough();
  if (typed !== undefined) input.end(typed);
  const draftDeps = { home: async () => seed.home, provider: (settings: LlmSettings) => { seen.push(settings); return model; }, now: () => new Date('2026-12-13T10:00:00Z'), clock: () => 0 };
  const engineDeps = { home: async () => seed.home, fingerprint: async () => FINGERPRINT };
  const code = await main([...argv, '--json', '--profile', seed.profilePath], out, err, {
    start: async () => undefined,
    io: { input, isTTY: typed !== undefined },
    registry: {
      ...commandRegistry,
      draft: createDraftCommand(draftDeps),
      resume: createResumeCommand(engineDeps, draftDeps),
      apply: createRunCommand('review', engineDeps, draftDeps),
    },
  });
  const text = out.write.mock.calls.map(([chunk]) => chunk as string).join('');
  return { code, result: JSON.parse(text) as Record<string, any>, stderr: err.write.mock.calls.map(([chunk]) => chunk as string).join('') };
}
const bank = async () => (JSON.parse(await readFile(seed.profilePath, 'utf8')) as { answers: Record<string, unknown> }).answers;

describe('[R46] apply draft arguments', () => {
  it('validates --draft, --yes, --provider and --accept', async () => {
    expect((await apply(['draft'])).stderr).toContain('draft requires exactly one URL or appId');
    expect((await apply(['list', '--draft'])).stderr).toContain('--draft is only valid with apply <url> and resume');
    expect((await apply(['resume', seed.appId, '--draft', '--answers', 'a.json'])).stderr).toContain('--draft and --answers cannot be used together');
    expect((await apply(['list', '--yes'])).stderr).toContain('--yes is only valid with draft, --draft or setup');
    expect((await apply(['status', '--provider', 'anthropic'])).stderr).toContain('--provider is only valid with import resume, draft, --draft or setup');
    expect((await apply(['draft', seed.appId, '--provider', 'openai'])).stderr).toContain('--provider takes anthropic or claude-code');
    expect((await apply(['list', '--accept', 'all'])).stderr).toContain('--accept is only valid with import, draft and answers');
    expect((await apply(['list', '--copy'])).stderr).toContain('--copy and --no-applications are only valid with import');
  });
});

describe('[R46] apply draft', () => {
  it('refuses an unknown application, and one with nothing pending', async () => {
    expect((await apply(['draft', 'a'.repeat(64)])).stderr).toContain('No stored application has that ID');
    const done = await seedDrafting([]);
    seed = { ...seed, home: done.home, store: done.store, appId: done.appId, profilePath: done.profilePath };
    expect((await apply(['draft', done.appId])).stderr).toContain('No questions are pending');
  });

  it('shows the estimate and sends nothing without consent: no terminal, or a "no" on the terminal', async () => {
    const model = fakeDrafter(ANSWERS);
    const quiet = await apply(['draft', seed.appId], { model });
    expect(quiet.stderr).toMatch(/Drafting 3 answer\(s\) with Fake model \(test\) from your profile, saved answers: about [\d,]+ input and 6,000 output tokens, ≈ \$0\.\d+ \(cap \$2\.00\)/);
    expect(quiet.stderr).toContain('Nothing was sent: pass --yes to draft without a terminal.');
    const asked = await apply(['draft', seed.appId], { model, typed: 'n\n' });
    expect(asked.stderr).toContain('Nothing was sent.');
    expect(model.calls).toHaveLength(0);
    expect(asked.result).toMatchObject({ status: 'needs-input', drafts: [] });
  });

  it('refuses a batch whose estimate is over the cap', async () => {
    await writeFile(path.join(seed.home.root, 'config.json'), JSON.stringify({ llm: { maxDraftCostUsd: 0 } }));
    const model = fakeDrafter(ANSWERS);
    const { stderr } = await apply(['draft', seed.appId, '--yes'], { model });
    expect(stderr).toContain('The estimate is over the cap: raise llm.maxDraftCostUsd');
    expect(model.calls).toHaveLength(0);
  });

  it('with --yes and no terminal: drafts, reports counts only in JSON, and leaves every decision to the candidate', async () => {
    const seen: LlmSettings[] = [];
    const { code, result, stderr } = await apply(['draft', seed.appId, '--yes', '--provider', 'claude-code'], { seen, model: fakeDrafter(ANSWERS, { kind: 'claude-code' }) });
    expect(seen[0]).toMatchObject({ provider: 'claude-code', model: 'claude-opus-5-5' });
    expect(code).toBe(10);
    expect(stderr).toContain('billed to your Claude plan');
    expect(stderr).toContain('Drafted 3; 0 need you; 2 are yours to answer.');
    expect(result['drafts']).toEqual([
      { key: Q.languages.key, status: 'drafted', confidence: 'high', sources: 1 },
      // Like every CLI result, a profile value (here the skill "Kubernetes") is redacted from the key.
      { key: 'do you have [REDACTED] experience', status: 'drafted', confidence: 'high', sources: 1 },
      { key: Q.gender.key, status: 'never-draft', category: 'demographic', sources: 0 },
      { key: Q.salary.key, status: 'never-draft', category: 'salary', sources: 0 },
      { key: Q.why.key, status: 'drafted', confidence: 'medium', sources: 1 },
    ]);
    // The JSON never carries a drafted answer or a quote.
    expect(JSON.stringify(result)).not.toMatch(/Go and TypeScript|skills: Go/);
    expect(stderr).toContain('0 of 5 answer(s) approved');
    expect(Object.keys(await bank())).toHaveLength(3);
  });

  it('--accept takes drafted keys only, and saves them to the bank labelled ai-draft-approved', async () => {
    await apply(['draft', seed.appId, '--yes']);
    expect((await apply(['draft', seed.appId, '--accept', Q.gender.key])).stderr).toContain('--accept takes `all` or the keys of drafted answers');
    expect((await apply(['draft', seed.appId, '--accept', ' , '])).stderr).toContain('--accept takes');
    const { stderr } = await apply(['draft', seed.appId, '--accept', `${Q.languages.key},${Q.kubernetes.key}`]);
    expect(stderr).toContain('2 of 5 answer(s) approved');
    expect(await bank()).toMatchObject({ [Q.languages.key]: 'Go and TypeScript', [Q.kubernetes.key]: 'Yes' });
    expect(await approvedKeys(seed.home, 'profile')).toEqual([Q.kubernetes.key, Q.languages.key].sort());
    // Already drafted: nothing is sent again.
    const model = fakeDrafter(ANSWERS);
    await apply(['draft', seed.appId, '--accept', 'all'], { model });
    expect(model.calls).toHaveLength(0);
    expect((await bank())[Q.why.key]).toBe('I build platform tooling');
  });

  it('on a terminal: shows each draft with its sources and takes accept, edit, reject, a typed answer and skip', async () => {
    const typed = ['y', 'a', 'e', '2', 't', '3', 's', 'r'].join('\n') + '\n';
    const { stderr, result } = await apply(['draft', seed.appId], { typed });
    expect(stderr).toContain('Draft (high confidence): Go and TypeScript\n     from your profile: "skills: Go, TypeScript"\n   Why: Listed [2J in your skills');
    expect(stderr).toContain('Voluntary self-identification is yours to answer');
    expect(result['drafts'].map(({ status }: { status: string }) => status)).toEqual(['accepted', 'edited', 'edited', 'never-draft', 'rejected']);
    expect(await bank()).toMatchObject({ [Q.languages.key]: 'Go and TypeScript', [Q.kubernetes.key]: 'No', [Q.gender.key]: 'Decline' });
    expect((await bank())[Q.why.key]).toBeUndefined();
    expect(stderr).toContain('3 of 5 answer(s) approved');
  });

  it('on a terminal: retries an invalid edit, and stops at quit or the end of input', async () => {
    const { result, stderr } = await apply(['draft', seed.appId], { typed: 'y\ns\ne\n9\n9\n9\nq\n' });
    expect(stderr).toContain('must be one of the listed options');
    expect(result['drafts'][1].status).toBe('drafted');
    const ended = await apply(['draft', seed.appId], { typed: 's\nt\n' });
    expect(ended.result['drafts'].map(({ status }: { status: string }) => status)).toEqual(['drafted', 'drafted', 'never-draft', 'never-draft', 'drafted']);
    const quitNever = await apply(['draft', seed.appId], { typed: 's\ns\nq\n' });
    expect(quitNever.code).toBe(10);
    // An optional question typed blank is skipped; Enter on an unknown choice moves on.
    const blank = await apply(['draft', seed.appId], { typed: 's\ns\nt\n\nx\n' });
    expect(blank.result['drafts'][2].status).toBe('never-draft');
  });

  it('reports a model failure as the command\'s error, and summarizes drafts without values', async () => {
    const failing = fakeDrafter(ANSWERS, { fail: () => new LlmError('auth') });
    const { stderr, result } = await apply(['draft', seed.appId, '--yes'], { model: failing });
    expect(result['status']).toBe('error');
    expect(stderr).toContain('ant auth login');
    expect(summarize({ key: 'k', questionHash: 'a'.repeat(64), status: 'drafted', answer: 'secret', sources: [], reason: 'r' })).toEqual({ key: 'k', status: 'drafted', sources: 0 });
  });

  it('refuses to work from a damaged drafts file', async () => {
    await writeFile(draftsPath(seed.store, seed.appId), '{', { mode: 0o600 });
    expect((await apply(['draft', seed.appId, '--yes'])).stderr).toContain('The stored drafts are damaged');
  });
});

describe('[R46] apply draft: the rest of the terminal conversation', () => {
  it('builds the configured model and finds the home when none is given; a "no" sends nothing', async () => {
    vi.stubEnv('JOB_APPLIER_HOME', seed.home.root);
    try {
      const out = { write: vi.fn() };
      const err = { write: vi.fn() };
      const input = new PassThrough();
      input.end('n\n');
      await main(['draft', seed.appId, '--profile', seed.profilePath], out, err, {
        start: async () => undefined, io: { input, isTTY: true }, registry: { ...commandRegistry, draft: createDraftCommand() },
      });
      expect(err.write.mock.calls.join('')).toContain('with Anthropic API (claude-opus-5-5)');
      expect(err.write.mock.calls.join('')).toContain('Nothing was sent.');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('names the resume and LinkedIn export when they are there, and says when the cap stopped the batch', async () => {
    await writeFile(path.join(seed.home.root, 'resume.pdf'), (await import('../../support/pdf.ts')).syntheticPdf([['Quinn Fixture']]), { mode: 0o600 });
    const copy = path.join(seed.home.root, 'imports', 'linkedin-2026-01-01T00-00-00-000Z');
    await (await import('node:fs/promises')).mkdir(copy, { recursive: true, mode: 0o700 });
    await writeFile(path.join(copy, '01-Profile.csv'), 'Headline\nPlatform\n', { mode: 0o600 });
    const { stderr } = await apply(['draft', seed.appId, '--yes'], { model: fakeDrafter(ANSWERS, { usage: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } }) });
    expect(stderr).toContain('from your profile, saved answers, resume, LinkedIn export');
    expect(stderr).toContain('The cost cap stopped the batch early.');
  });

  it('sends nothing and asks nothing when every question is one the candidate answers', async () => {
    const own = await seedDrafting([Q.gender, Q.salary]);
    seed = { ...seed, ...own };
    const model = fakeDrafter(ANSWERS);
    const { stderr, result } = await apply(['draft', seed.appId], { model });
    expect(model.calls).toHaveLength(0);
    expect(stderr).not.toContain('Send these questions');
    expect(result['drafts'].map(({ status }: { status: string }) => status)).toEqual(['never-draft', 'never-draft']);
  });

  it('shows multi-select and yes/no drafts in words', async () => {
    const stack = { key: 'stack', label: 'Your stack', type: 'multiselect' as const, options: ['Go', 'TypeScript', 'Java'], required: true };
    const remote = { key: 'k8s', label: 'Used Kubernetes?', type: 'checkbox' as const, required: true };
    const docker = { key: 'docker', label: 'Used Docker Swarm?', type: 'checkbox' as const, required: true };
    const own = await seedDrafting([stack, remote, docker]);
    seed = { ...seed, ...own };
    const model = fakeDrafter({ 'Your stack': grounded('Go\nTypeScript', 'profile', 'skills: Go, TypeScript'), 'Used Kubernetes?': grounded('yes', 'profile', 'Kubernetes'), 'Used Docker Swarm?': grounded('no', 'profile', 'Kubernetes') });
    const { stderr } = await apply(['draft', seed.appId], { model, typed: 'y\ns\ns\ns\n' });
    expect(stderr).toContain('Draft (high confidence): Go, TypeScript');
    expect(stderr).toContain('Draft (high confidence): yes');
    expect(stderr).toContain('Draft (high confidence): no');
  });

  it('stops typing when the input ends, and a failed save ends the command', async () => {
    const ended = await apply(['draft', seed.appId], { typed: 'y\ns\ne\n' });
    expect(ended.result['drafts'][1].status).toBe('drafted');
    seed = { ...seed, ...await seedDrafting() };
    const breaking = fakeDrafter(ANSWERS, { fail: () => { void writeFile(seed.profilePath, '{', { mode: 0o600 }); return undefined; } });
    const failed = await apply(['draft', seed.appId], { model: breaking, typed: 'y\ns\ns\nt\n1\n' });
    expect(failed.result['status']).toBe('error');
    expect(failed.stderr).toContain('not valid JSON');
  });
});

describe('[R46] resume --draft and apply <url> --draft', () => {
  it('uses only approved answers, asks on the terminal for the rest, then resumes the run', async () => {
    const typed = ['y', 'a', 'r', 's', 's', 's', 'No', 'Decline', '160000', ''].join('\n') + '\n';
    const { code, stderr } = await apply(['resume', seed.appId, '--draft'], { typed });
    expect(stderr).not.toContain('must be');
    expect(code).toBe(0);
    expect(engine.run).toHaveBeenCalledTimes(1);
    expect(await bank()).toMatchObject({ [Q.languages.key]: 'Go and TypeScript', [Q.kubernetes.key]: 'No', [Q.salary.key]: '160000' });
    // A rejected draft is never used, even though the run resumed.
    expect(JSON.stringify(await bank())).not.toContain('Yes');
    expect((await readDrafts(seed.store, seed.appId))?.drafts.find(({ key }) => key === Q.kubernetes.key)?.status).toBe('rejected');
  });

  it('without a terminal, waits for the candidate while a required answer is not approved', async () => {
    const { code, result, stderr } = await apply(['resume', seed.appId, '--draft', '--yes']);
    expect(code).toBe(10);
    expect(result['drafts']).toHaveLength(5);
    expect(stderr).toContain('Some answers still need you');
    expect(engine.run).not.toHaveBeenCalled();
  });

  it('without a terminal, resumes once every required answer is approved (optional ones may stay open)', async () => {
    await apply(['draft', seed.appId, '--yes', '--accept', 'all']);
    await apply(['draft', seed.appId], { typed: 's\nt\n200000\n' });
    expect((await bank())[Q.salary.key]).toBe('200000');
    const { code } = await apply(['resume', seed.appId, '--draft']);
    expect(code).toBe(0);
    expect(engine.run).toHaveBeenCalledTimes(1);
  });

  it('resumes at once when every pending question is approved, and stops on a model failure', async () => {
    const all = await seedDrafting([Q.languages]);
    seed = { ...seed, ...all };
    await apply(['draft', seed.appId, '--yes', '--accept', 'all']);
    expect((await apply(['resume', seed.appId, '--draft'])).code).toBe(0);
    const other = await seedDrafting([Q.languages]);
    seed = { ...seed, ...other };
    const { result, stderr } = await apply(['resume', seed.appId, '--draft', '--yes'], { model: fakeDrafter(ANSWERS, { fail: () => new LlmError('unavailable') }) });
    expect(result['status']).toBe('error');
    expect(stderr).toContain('could not be reached');
  });

  it('apply <url> --draft drafts when the run stops at needs-input, then resumes; without --draft it just stops', async () => {
    engine.run.mockResolvedValueOnce({ kind: 'needs-input', appId: seed.appId, step: 'fill', pendingQuestions: [] });
    const plain = await apply(['https://boards.jobhost.test/acme/jobs/42']);
    expect(plain.code).toBe(10);
    expect(engine.run).toHaveBeenCalledTimes(1);
    engine.run.mockReset();
    engine.run.mockResolvedValueOnce({ kind: 'needs-input', appId: seed.appId, step: 'fill', pendingQuestions: [] }).mockResolvedValueOnce({ kind: 'review', appId: seed.appId, step: 'review' });
    const typed = ['y', 'a', 'a', 's', 's', 'a', 'Decline', '160000'].join('\n') + '\n';
    const { code } = await apply(['https://boards.jobhost.test/acme/jobs/42', '--draft'], { typed });
    expect(code).toBe(0);
    expect(engine.run).toHaveBeenCalledTimes(2);
    expect(engine.run.mock.calls[1]![0]).toBe(seed.appId);
    engine.run.mockReset();
    engine.run.mockResolvedValueOnce({ kind: 'review', appId: seed.appId, step: 'review' });
    expect((await apply(['https://boards.jobhost.test/acme/jobs/42', '--draft'])).code).toBe(0);
    expect(engine.run).toHaveBeenCalledTimes(1);
  });
});
