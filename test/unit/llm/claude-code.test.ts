import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createClaudeCodeProvider, spawnClaude, type ClaudeRunner } from '../../../src/llm/claude-code.ts';
import { createProvider } from '../../../src/llm/index.ts';
import { LlmError } from '../../../src/llm/provider.ts';

const SLOW = fileURLToPath(new URL('../../fixtures/claude/slow/claude', import.meta.url));
const EARLY = fileURLToPath(new URL('../../fixtures/claude/early/claude', import.meta.url));
const FAKE = fileURLToPath(new URL('../../fixtures/claude/bin/claude', import.meta.url));
const input = { pdf: Buffer.from('%PDF-'), text: 'Avery Example\nPlatform engineer', jsonSchema: { type: 'object', properties: {} }, instructions: 'Read it.' };
const ok = (structured: unknown) => JSON.stringify({ type: 'result', is_error: false, result: '{}', structured_output: structured });
const failure = async (run: ClaudeRunner): Promise<LlmError> => {
  const error = await createClaudeCodeProvider({ model: 'claude-opus-5-5', run }).extractResume(input).then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(LlmError);
  return error as LlmError;
};

describe('[R45] the Claude Code provider', () => {
  it('runs `claude -p` with no tools and no saved session, the text on stdin and nothing of the resume on argv', async () => {
    const run = vi.fn<ClaudeRunner>(async () => ({ stdout: ok({ skills: [] }), code: 0 }));
    const provider = createClaudeCodeProvider({ model: 'claude-opus-5-5', run });
    expect(provider.label).toBe('Claude Code (claude-opus-5-5)');
    expect(await provider.extractResume(input)).toEqual({ skills: [] });
    const [args, stdin] = run.mock.calls[0]!;
    expect(args).toEqual(['-p', '--output-format', 'json', '--json-schema', JSON.stringify(input.jsonSchema), '--tools', '', '--no-session-persistence', '--model', 'claude-opus-5-5']);
    expect(args.join(' ')).not.toContain('Avery');
    expect(stdin).toContain('Read it.');
    expect(stdin).toContain('<resume>\nAvery Example\nPlatform engineer\n</resume>');
  });

  it('runs a real child process (a fake `claude` script) and reads its structured answer', async () => {
    const provider = createClaudeCodeProvider({ model: 'claude-opus-5-5', run: spawnClaude(FAKE) });
    expect(await provider.extractResume(input)).toMatchObject({ skills: [{ value: 'Go', source_quote: 'Go' }, { value: 'TypeScript', source_quote: 'TypeScript' }] });
  });

  it('reports a command that exits with an error, from the fake script', async () => {
    vi.stubEnv('FAKE_CLAUDE_MODE', 'error');
    try {
      expect((await failure(spawnClaude(FAKE))).message).toContain('is it signed in');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('says when `claude` is not installed, and when it takes too long', async () => {
    expect((await failure(spawnClaude('/nonexistent/claude-for-tests'))).message).toContain('is not installed');
    expect((await failure(async () => ({ stdout: '', code: null, timedOut: true }))).kind).toBe('unavailable');
  });

  it('survives a `claude` that exits without reading its input', async () => {
    const error = await createClaudeCodeProvider({ model: 'm', run: spawnClaude(EARLY) })
      .extractResume({ ...input, text: 'x'.repeat(8 * 1024 * 1024) }).then(() => undefined, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(LlmError);
  });

  it('kills a `claude` that does not answer within the time limit', async () => {
    const error = await createClaudeCodeProvider({ model: 'm', run: spawnClaude(SLOW, 150) }).extractResume(input).then(() => undefined, (caught: unknown) => caught);
    expect((error as LlmError).message).toContain('took too long');
  });

  it('turns a non-zero exit, an error result, no structured output and garbage into fixed errors', async () => {
    expect((await failure(async () => ({ stdout: 'not json Avery', code: 1 }))).message).toBe('The model request failed (Claude Code exited with an error)');
    expect((await failure(async () => ({ stdout: 'not json', code: 0 }))).kind).toBe('bad-output');
    expect((await failure(async () => ({ stdout: JSON.stringify({ is_error: true, result: 'Avery' }), code: 0 }))).message).not.toContain('Avery');
    expect((await failure(async () => ({ stdout: ok(null), code: 0 }))).kind).toBe('bad-output');
    expect((await failure(async () => ({ stdout: JSON.stringify({ is_error: false }), code: 0 }))).kind).toBe('bad-output');
    expect((await failure(async () => ({ stdout: ok({}), code: 3 }))).kind).toBe('failed');
  });
});

describe('[R45] createProvider', () => {
  it('picks the provider the config names', () => {
    expect(createProvider({ provider: 'claude-code', model: 'm1', effort: 'low' }).label).toBe('Claude Code (m1)');
    expect(createProvider({ provider: 'claude-code', model: 'm1', effort: 'low' }, async () => ({ stdout: '', code: 0 })).label).toBe('Claude Code (m1)');
    expect(createProvider({ provider: 'anthropic', model: 'm2', effort: 'high' }).label).toBe('Anthropic API (m2)');
  });
});

describe('[R46] the Claude Code provider drafting an answer', () => {
  const draft = { instructions: 'Fixed rules.', context: '<candidate_sources>\nskills: Go\n</candidate_sources>', question: '<untrusted_question>\n{"label":"Avery?"}\n</untrusted_question>', jsonSchema: { type: 'object' } };

  it('puts only the fixed rules on the command line, and the sources and question on stdin', async () => {
    const run = vi.fn<ClaudeRunner>(async () => ({ stdout: ok({ answer: 'Go' }), code: 0 }));
    const provider = createClaudeCodeProvider({ model: 'claude-opus-5-5', run });
    expect(provider.kind).toBe('claude-code');
    expect(await provider.draftAnswer(draft)).toEqual({ output: { answer: 'Go' } });
    const [args, stdin] = run.mock.calls[0]!;
    expect(args.slice(-2)).toEqual(['--system-prompt', 'Fixed rules.']);
    expect(args).toContain('--no-session-persistence');
    expect(args.join(' ')).not.toMatch(/Avery|skills: Go/);
    expect(stdin).toBe(`${draft.context}\n\n${draft.question}\n`);
  });

  it('reads the usage Claude Code reports, from a real child process', async () => {
    const reply = await createClaudeCodeProvider({ model: 'm', run: spawnClaude(FAKE) }).draftAnswer(draft);
    expect(reply).toEqual({
      output: { answer: 'Go', option: null, confidence: 'high', sources: [{ kind: 'profile', quote: 'skills: Go' }], needsCandidate: false, reason: 'Listed in your skills' },
      usage: { input: 120, output: 40, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it('fills in usage parts Claude Code leaves out, and fails like resume reading does', async () => {
    const partial = JSON.stringify({ is_error: false, structured_output: { answer: 'x' }, usage: {} });
    expect((await createClaudeCodeProvider({ model: 'm', run: async () => ({ stdout: partial, code: 0 }) }).draftAnswer(draft)).usage)
      .toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    await expect(createClaudeCodeProvider({ model: 'm', run: async () => ({ stdout: 'nope', code: 0 }) }).draftAnswer(draft)).rejects.toMatchObject({ kind: 'bad-output' });
  });
});
