/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
import { prepareBatch } from '../../../src/ai/batch.ts';
import { SETTINGS } from '../ai/fixture.ts';
import { fakeExtraction } from '../resume/extraction.ts';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROFILE_INSTRUCTIONS, readProfileDraft } from '../../../src/ai/setup.ts';
import { createAnswersCommand } from '../../../src/cli/commands/answers.ts';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { liveWanted } from '../../../src/cli/commands/live.ts';
import { createResumeCommand } from '../../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../../src/cli/commands/run.ts';
import { createSetupCommand } from '../../../src/cli/commands/setup.ts';
import type { CommandOutcome } from '../../../src/cli/commands/types.ts';
import { main } from '../../../src/cli/main.ts';
import { configPath, loadConfig } from '../../../src/config/config.ts';
import { aiRecords, markAiAnswer, valueHash } from '../../../src/draft/provenance.ts';
import { LlmError, type LlmProvider, type StructuredInput } from '../../../src/llm/provider.ts';
import { saveAnswer } from '../../../src/profile/answers.ts';
import { readRoleFiles } from '../../../src/profile/roles.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { fakeModel, seedRole, typed, unknown, type RoleSeed } from '../ai/fixture.ts';

// The engine is stubbed: these tests are about the commands, not about driving a browser.
const engine = vi.hoisted(() => ({ run: vi.fn<(...args: any[]) => Promise<CommandOutcome>>() }));
vi.mock('../../../src/engine/run.ts', () => ({ run: engine.run }));

const FINGERPRINT = `p2:${'1'.repeat(64)}`;
const NOW = new Date('2026-12-13T10:00:00.000Z');
let seed: RoleSeed;
beforeEach(async () => {
  seed = await seedRole();
  engine.run.mockReset();
  engine.run.mockResolvedValue({ kind: 'review', step: 'review' });
});
afterEach(async () => {
  await rm(seed.home.root, { recursive: true, force: true });
});

/** Answers the profile call and every bank chunk: one grounded answer, "nothing" for the rest. */
function setupReply(input: StructuredInput<unknown>): unknown {
  if (input.prompt.startsWith(PROFILE_INSTRUCTIONS)) {
    return { headline: 'Platform lead', summary: 'I build Go services on Kubernetes.', skills: ['Go'], sources: [{ kind: 'profile', quote: 'Built Go services on Kubernetes' }], confidence: 'high' };
  }
  const shape = (input.schema as unknown as { shape: Record<string, { shape: { answer: { safeParse: (value: unknown) => { success: boolean } } } }> }).shape;
  return Object.fromEntries(Object.entries(shape).map(([id, field]) => {
    const label = new RegExp(`${id}:\\n.*?"label":"([^"]+)"`, 's').exec(input.prompt)![1]!;
    if (label === 'Who is your current employer?') return [id, typed('Northwind Example', 'profile', 'company: Northwind Example')];
    const empty = [null, '', []].find((value) => field.shape.answer.safeParse(value).success);
    return [id, unknown(empty)];
  }));
}

interface Run { typed?: string; model?: LlmProvider; config?: Record<string, unknown> }

async function apply(argv: string[], { typed: lines, model = fakeModel(setupReply), config }: Run = {}) {
  if (config) await writeFile(configPath(seed.home.root), JSON.stringify(config), { mode: 0o600 });
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const input = new PassThrough();
  if (lines !== undefined) input.end(lines);
  const provider = () => model;
  const engineDeps = { home: async () => seed.home, fingerprint: async () => FINGERPRINT };
  const liveDeps = { provider, now: () => NOW };
  const code = await main([...argv, '--json'], out, err, {
    start: async () => undefined,
    source: async () => seed.source,
    io: { input, isTTY: lines !== undefined },
    registry: {
      ...commandRegistry,
      setup: createSetupCommand({ home: async () => seed.home, provider, now: () => NOW }),
      answers: createAnswersCommand({ home: async () => seed.home, now: () => NOW }),
      apply: createRunCommand('review', engineDeps, {}, liveDeps),
      resume: createResumeCommand(engineDeps, {}, liveDeps),
    },
  });
  const text = out.write.mock.calls.map(([chunk]) => chunk as string).join('');
  return { code, result: JSON.parse(text) as Record<string, any>, stderr: err.write.mock.calls.map(([chunk]) => chunk as string).join('') };
}

describe('[R56] apply setup', () => {
  it('shows the estimate, asks, drafts the role profile and common answers, and offers live answers', async () => {
    const model = fakeModel(setupReply);
    const { result, stderr } = await apply(['setup', '--title', 'Platform Lead'], { model, typed: 'y\ny\ny\n' });
    expect(result).toMatchObject({ status: 'review', step: 'setup' });
    expect(stderr).toMatch(/Setting up "Platform Lead" with Fake model \(test\).*≈ \$[\d.]+ \(cap \$5\.00\)/);
    expect(stderr).toContain('Saved 1 AI answer(s) to this role, marked for your review');
    expect(stderr).toContain('Headline: Platform lead');
    expect(stderr).toContain('The role profile was updated.');
    expect((await readRoleFiles(seed.home.root, 'lead')).role).toMatchObject({ headline: 'Platform lead' });
    expect((await readRoleFiles(seed.home.root, 'lead')).roleAnswers).toMatchObject({ 'who is your current employer': 'Northwind Example' });
    expect((await loadConfig(seed.home.root)).llm.liveAnswers).toBe(true);
    expect(model.calls[0]!.prompt).toContain('Platform Lead');
  });

  it('sends nothing without consent, and without a terminal unless --yes', async () => {
    const model = fakeModel(setupReply);
    expect((await apply(['setup'], { model, typed: 'n\n' })).stderr).toContain('Nothing was sent.');
    expect((await apply(['setup'], { model })).stderr).toContain('pass --yes');
    expect(model.calls).toHaveLength(0);
    const { stderr } = await apply(['setup', '--yes'], { model });
    expect(stderr).toContain('A drafted role profile waits for you in the portal');
    expect(await readProfileDraft(seed.source)).toBeDefined();
  });

  it('reads the role description from a file or the role, refuses an unreadable one, and keeps a declined profile waiting', async () => {
    const model = fakeModel(setupReply);
    const file = path.join(seed.home.root, 'role.txt');
    await writeFile(file, 'Lead the platform team', { mode: 0o600 });
    await apply(['setup', '--description', file], { model, typed: 'y\nn\nn\n' });
    expect(model.calls[0]!.prompt).toContain('Lead the platform team');
    expect(await readProfileDraft(seed.source)).toBeDefined();
    expect((await apply(['setup', '--description', path.join(seed.home.root, 'missing.txt')], { model })).stderr).toContain('Cannot read the role description file');
    const roleFile = path.join(seed.home.root, 'profiles', 'lead', 'profile.json');
    await writeFile(roleFile, JSON.stringify({ ...JSON.parse(await readFile(roleFile, 'utf8')), description: 'From the role file' }), { mode: 0o600 });
    await apply(['setup', '--yes'], { model, config: { llm: { liveAnswers: true } } });
    expect(model.calls.at(-1 - 4)!.prompt).toContain('From the role file');
  });

  it('refuses over the cap, reports model failures, and needs role profiles', async () => {
    expect((await apply(['setup', '--yes'], { config: { llm: { maxSetupCostUsd: 0 } } })).stderr).toContain('llm.maxSetupCostUsd');
    expect((await apply(['setup', '--yes', '--provider', 'claude-code'], { config: { llm: { maxSetupCostUsd: 0 } }, model: fakeModel(setupReply, { kind: 'claude-code' }) })).stderr).toContain('billed to your Claude plan');
    const failing = await apply(['setup', '--yes'], { model: fakeModel(new LlmError('auth')), config: {} });
    expect(failing.result.status).toBe('error');
    expect(failing.stderr).toContain('ant auth login');
    const thrown = fakeModel(() => { throw new Error('bug'); });
    expect((await apply(['setup', '--yes'], { model: thrown })).code).toBe(1);
    const file = path.join(seed.home.root, 'single.json');
    await writeFile(file, JSON.stringify(seed.profile), { mode: 0o600 });
    const out = { write: vi.fn() };
    await main(['setup', '--profile', file, '--json'], out, { write: vi.fn() }, { start: async () => undefined, registry: { setup: createSetupCommand({ home: async () => seed.home }) } });
    expect(JSON.parse(out.write.mock.calls[0]![0] as string)).toMatchObject({ status: 'error' });
  });
});

describe('[R56] apply answers review', () => {
  async function aiAnswer(key: string, value: string) {
    await saveAnswer(seed.source, key, value);
    await markAiAnswer(seed.home, 'role:lead', key, { at: NOW.toISOString(), model: 'm', via: 'setup', sources: [], question: { label: key, type: 'text' }, valueHash: valueHash(value) });
  }

  it('walks the open answers on a terminal, or accepts them all; nothing waits afterwards', async () => {
    await aiAnswer('notice period', 'Two weeks');
    await aiAnswer('preferred stack', 'Go');
    expect((await apply(['answers', 'review'])).stderr).toContain('2 AI answer(s) wait for review');
    expect((await apply(['answers', 'review'], { typed: 'a\ns\n' })).stderr).toContain('Accepted 1, edited 0, rejected 0; 1 still wait for review.');
    expect((await apply(['answers', 'review', '--accept', 'all'])).stderr).toContain('Accepted 1 AI answer(s).');
    expect(Object.values(await aiRecords(seed.home, 'role:lead')).every(({ reviewed }) => reviewed)).toBe(true);
    expect((await apply(['answers', 'review'])).stderr).toContain('No AI answers are waiting for review.');
    expect((await apply(['answers', 'review', '--accept', 'some'])).stderr).toContain('--accept takes `all` here');
  });
});

describe('[R56] live answers on apply and resume', () => {
  const live = () => engine.run.mock.calls.map(([, options]) => (options as { live?: unknown }).live !== undefined);

  it('passes a live answerer when --ai or llm.liveAnswers says so, never with --no-ai', async () => {
    await apply(['https://boards.jobhost.test/acme/jobs/42']);
    await apply(['https://boards.jobhost.test/acme/jobs/42', '--ai']);
    await apply(['https://boards.jobhost.test/acme/jobs/42'], { config: { llm: { liveAnswers: true } } });
    await apply(['https://boards.jobhost.test/acme/jobs/42', '--no-ai']);
    expect(live()).toEqual([false, true, true, false]);
    expect(engine.run.mock.calls[1]![1]).toMatchObject({ source: seed.source });
    expect(liveWanted({ options: {} }, { liveAnswers: false })).toBe(false);
  });

  it('asks on the terminal for what the model left, then resumes without the model', async () => {
    const store = new ApplicationStore(seed.home);
    const target = { ats: 'greenhouse' as const, jobId: '42', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/42' };
    const state = await store.create({ target, mode: 'dry-run', profileFingerprint: FINGERPRINT, currentStep: 'start', role: 'lead' });
    const question = { key: 'what is your gender', label: 'What is your gender?', type: 'text' as const, required: true };
    await store.update(state.appId, { pendingQuestions: [question], lastResult: { status: 'needs-input', step: 'questions' } });
    engine.run.mockResolvedValueOnce({ kind: 'needs-input', appId: state.appId, step: 'questions', pendingQuestions: [question] });
    const { result } = await apply(['https://boards.jobhost.test/acme/jobs/42', '--ai'], { typed: 'Decline\n' });
    expect(result.status).toBe('review');
    expect(live()).toEqual([true, false]);
    expect((await seed.reload()).answers['what is your gender']).toBe('Decline');
    // Without a terminal the run just stops at needs-input.
    engine.run.mockResolvedValueOnce({ kind: 'needs-input', appId: state.appId, step: 'questions', pendingQuestions: [question] });
    expect((await apply(['https://boards.jobhost.test/acme/jobs/42', '--ai'])).result.status).toBe('needs-input');
  });

  it('resume with live answers sends nothing first, lets the run ask the model, then asks the candidate the rest', async () => {
    const store = new ApplicationStore(seed.home);
    const target = { ats: 'greenhouse' as const, jobId: '42', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/42' };
    const state = await store.create({ target, mode: 'dry-run', profileFingerprint: FINGERPRINT, currentStep: 'start', role: 'lead' });
    const question = { key: 'notice', label: 'Notice?', type: 'text' as const, required: true };
    await store.update(state.appId, { pendingQuestions: [question], lastResult: { status: 'needs-input', step: 'questions' } });
    engine.run.mockResolvedValueOnce({ kind: 'needs-input', appId: state.appId, step: 'questions', pendingQuestions: [question] });
    await apply(['resume', state.appId, '--ai'], { typed: 'Two weeks\n' });
    expect(live()).toEqual([true, false]);
    // No terminal: the run's outcome stands.
    engine.run.mockResolvedValueOnce({ kind: 'needs-input', appId: state.appId, step: 'questions', pendingQuestions: [question] });
    expect((await apply(['resume', state.appId, '--ai'])).result.status).toBe('needs-input');
    // An application that cannot be resumed is refused before anything runs.
    expect((await apply(['resume', 'f'.repeat(64), '--ai'])).stderr).toContain('No stored application');
    // --answers means no model.
    const answers = path.join(seed.home.root, 'answers.json');
    await writeFile(answers, JSON.stringify({ notice: 'Now' }), { mode: 0o600 });
    engine.run.mockClear();
    await apply(['resume', state.appId, '--ai', '--answers', answers]);
    expect(live()).toEqual([false]);
  });
});

describe('[R56] the commands\' own defaults (home from JOB_APPLIER_HOME, the configured provider; nothing is sent)', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('setup and answers review find the home and the provider themselves', async () => {
    vi.stubEnv('JOB_APPLIER_HOME', seed.home.root);
    const run = async (argv: string[]) => {
      const err = { write: vi.fn() };
      await main([...argv, '--json'], { write: vi.fn() }, err, { start: async () => undefined, source: async () => seed.source, io: { input: new PassThrough(), isTTY: false } });
      return err.write.mock.calls.map(([chunk]) => chunk as string).join('');
    };
    expect(await run(['setup'])).toContain('Anthropic API (claude-opus-5-5)');
    expect(await run(['answers', 'review'])).toContain('No AI answers are waiting for review.');
  });

  it('a live answerer is built with the configured provider, and resume finds the home and fingerprint itself', async () => {
    vi.stubEnv('JOB_APPLIER_HOME', seed.home.root);
    const { liveAnswererFor } = await import('../../../src/cli/commands/live.ts');
    const context = { options: { ai: true }, profileSource: seed.source } as never;
    expect(await liveAnswererFor(context, seed.home)).toHaveProperty('answer');
    const store = new ApplicationStore(seed.home);
    const target = { ats: 'greenhouse' as const, jobId: '9', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/9' };
    const state = await store.create({ target, mode: 'dry-run', profileFingerprint: FINGERPRINT, currentStep: 'start', role: 'lead' });
    const err = { write: vi.fn() };
    await main(['resume', state.appId, '--ai', '--json'], { write: vi.fn() }, err, {
      start: async () => undefined, source: async () => seed.source, io: { input: new PassThrough(), isTTY: false },
      registry: { ...commandRegistry, resume: createResumeCommand({}, {}, { provider: () => fakeModel(setupReply) }) },
    });
    // The real fingerprint differs from the stored one: refused before anything runs.
    expect(err.write.mock.calls.map(([chunk]) => chunk as string).join('')).toContain('Application profile changed');
    expect(engine.run).not.toHaveBeenCalled();
  });

  it('setup on Claude Code shows no cost, says when the cap stopped it, and treats ended input as no', async () => {
    const copy = path.join(seed.home.root, 'imports', 'linkedin-2026-12-13');
    await mkdir(copy, { recursive: true, mode: 0o700 });
    await writeFile(path.join(copy, '1-Skills.csv'), 'Name\nTerraform\n', { mode: 0o600 });
    const plan = fakeModel(setupReply, { kind: 'claude-code' });
    const { stderr } = await apply(['setup', '--yes', '--provider', 'claude-code'], { model: plan, typed: '' });
    expect(stderr).toContain('billed to your Claude plan');
    expect(stderr).toContain('from your profile, resume, LinkedIn export:');
    expect(stderr).not.toContain('Cost $');
    expect(stderr).toContain('The drafted role profile waits in the portal');
    const costly = fakeModel(setupReply, { usage: { input: 2_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } });
    expect((await apply(['setup', '--yes'], { model: costly, config: {} })).stderr).toContain('the cost cap stopped setup early');
    const profileless = fakeModel((input: StructuredInput<unknown>) => input.prompt.startsWith(PROFILE_INSTRUCTIONS) ? new LlmError('refused') : setupReply(input));
    expect((await apply(['setup', '--yes'], { model: profileless, config: { llm: { liveAnswers: true } } })).stderr).not.toContain('drafted role profile');
  });
});

describe('[R56] flag rules', () => {
  it.each([
    [['setup', 'extra'], 'setup does not accept positional arguments'],
    [['answers'], 'answers requires review'],
    [['answers', 'other'], 'answers requires review'],
    [['status', '--ai'], '--ai and --no-ai are only valid'],
    [['https://x.test/a', '--ai', '--no-ai'], 'cannot be used together'],
    [['https://x.test/a', '--title', 'x'], '--title and --description are only valid with setup'],
    [['status', '--yes'], '--yes is only valid with draft, --draft or setup'],
    [['status', '--accept', 'all'], '--accept is only valid with import, draft and answers'],
  ])('refuses %j', async (argv, message) => {
    const err = { write: vi.fn() };
    expect(await main(argv, { write: vi.fn() }, err, { start: async () => undefined, source: async () => seed.source })).toBe(1);
    expect(err.write.mock.calls[0]![0]).toContain(message);
  });
});

describe('setup --roles', () => {
  it('extracts once, reuses sources, and saves only reviewed roles', async () => {
    const model = fakeModel(setupReply);
    model.extractResume = vi.fn(async () => fakeExtraction());
    const result = await apply(['setup', '--roles', 'Director,Staff Engineer,QA', '--resume', path.join(seed.home.root, 'resume.pdf')], { model, typed: 'y\ny\ny\nn\n' });
    expect(result.stderr).toContain('Roles saved: 2');
    expect(model.extractResume).toHaveBeenCalledTimes(1);
    expect(new Set(model.calls.map(({ context }) => context)).size).toBe(1);
    expect(model.calls.every(({ pdf }) => !pdf)).toBe(true);
    expect(model.calls.filter(({ prompt }) => prompt.startsWith(PROFILE_INSTRUCTIONS))).toHaveLength(3);
    expect((await readRoleFiles(seed.home.root, 'director')).base).toMatchObject({ person: { firstName: 'Avery' }, skills: ['TypeScript', 'Kubernetes'] });
    await expect(readRoleFiles(seed.home.root, 'qa')).rejects.toThrow();
  });
  it('requires review, consent, a valid file and valid arguments', async () => {
    const args = ['setup', '--roles', 'Staff,VP'];
    expect((await apply(args)).stderr).toContain('terminal');
    expect((await apply(args, { typed: 'n\n' })).stderr).toContain('Nothing was sent');
    expect((await apply([...args, '--resume', 'missing.pdf'], { typed: '' })).stderr).toContain('not found');
    expect((await apply(['setup', '--resume', 'a'])).code).not.toBe(0);
    expect((await apply([...args, '--title', 'a'])).code).not.toBe(0);
    expect((await apply(['list', '--roles', 'a'])).code).not.toBe(0);
  });
});

it('keeps batch drafts private until review and binds AI history to each new role', async () => {
  const model = fakeModel((input: StructuredInput<unknown>) => {
    if (input.prompt.startsWith(PROFILE_INSTRUCTIONS)) {
      return { headline: input.prompt.includes('Director') ? 'Director' : 'Staff', summary: 'I use TypeScript.', skills: ['TypeScript'],
        sources: [{ kind: 'resume', quote: 'Staff Engineer, Initech Example' }], confidence: 'high' };
    }
    const reply = setupReply(input) as Record<string, unknown>;
    for (const id of Object.keys(reply)) {
      if (input.prompt.split(id + ':\n')[1]?.split('\n\n')[0]?.includes('Who is your current employer')) {
        reply[id] = typed('Initech Example', 'resume', 'Staff Engineer, Initech Example');
      }
    }
    return reply;
  });
  model.extractResume = async () => fakeExtraction();
  await rm(path.join(seed.home.root, 'profiles'), { recursive: true });
  const batch = await prepareBatch(seed.home, 'Staff,Director', model, SETTINGS);
  const review = await batch.draft();
  await expect(readRoleFiles(seed.home.root, 'staff')).rejects.toThrow();
  expect(await review.save(['staff', 'director'])).toBe('staff');
  for (const slug of ['staff', 'director']) {
    const files = await readRoleFiles(seed.home.root, slug);
    expect(files.role['headline']).toBe(files.role['title']);
    expect(files.role['skills']).toEqual(['TypeScript']);
    expect(files.roleAnswers['who is your current employer']).toBe('Initech Example');
    expect((await aiRecords(seed.home, 'role:' + slug))['who is your current employer']?.reviewed).toBe(false);
    expect(files.base).not.toHaveProperty('voluntary');
    expect(files.base).not.toHaveProperty('workAuthorization');
  }
  await expect(review.save(['staff'])).rejects.toThrow(/retry/);
});

it('handles cap limits, declined proposals and failures without creating roles', async () => {
  const args = ['setup', '--roles', 'Dev', '--yes', '--provider', 'anthropic'];
  const model = fakeModel(setupReply);
  model.extractResume = async () => fakeExtraction();
  expect((await apply(args, { model, typed: 'n\n' })).stderr).toContain('Roles saved: 0');
  expect((await apply(args, { model, typed: '', config: { llm: { maxSetupCostUsd: 0 } } })).stderr).toContain('exceeds');
  expect((await apply(args, { typed: '', config: {} })).code).toBe(1);
  const expensive = fakeModel(setupReply, { usage: { input: 0, output: 10000000, cacheRead: 0, cacheWrite: 0 } });
  expensive.extractResume = async () => fakeExtraction();
  const batch = await prepareBatch(seed.home, 'Dev', expensive, SETTINGS);
  await expect(batch.draft()).rejects.toThrow(/cap/);
  await expect(readRoleFiles(seed.home.root, 'dev')).rejects.toThrow();
});
