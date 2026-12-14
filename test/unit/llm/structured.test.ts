import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createAnthropicProvider, defaultClient, type AnthropicLike } from '../../../src/llm/anthropic.ts';
import { createClaudeCodeProvider, type ClaudeRunner } from '../../../src/llm/claude-code.ts';
import { LlmError } from '../../../src/llm/provider.ts';

const schema = z.strictObject({ answer: z.string(), confidence: z.enum(['low', 'high']) });
const input = {
  instructions: 'Fixed rules.', context: '<candidate_sources>\nskills: Go\n</candidate_sources>',
  prompt: '<untrusted_question>\n{"label":"Languages?"}\n</untrusted_question>', schema, effort: 'medium' as const, maxTokens: 4000,
};

/** A fake `beta.messages.parse` that, like the SDK, runs the request's output format on the first text block. */
function fake(message: Record<string, unknown> | (() => never)) {
  const parse = vi.fn(async (body: Record<string, unknown>) => {
    if (typeof message === 'function') message();
    const reply = message as { content: { type: string; text?: string }[] };
    const format = (body['output_config'] as { format: { parse: (text: string) => unknown } }).format;
    const text = reply.content.find((block) => block.type === 'text')?.text;
    return { ...reply, parsed_output: text === undefined ? null : format.parse(text) };
  });
  return { client: { beta: { messages: { parse, stream: vi.fn() } } } as unknown as AnthropicLike, parse };
}
const ok = (text: string, over: Record<string, unknown> = {}) => ({ stop_reason: 'end_turn', content: [{ type: 'thinking' }, { type: 'text', text }], ...over });

describe('[R56] the Anthropic provider\'s structured answers', () => {
  it('calls messages.parse with Opus, adaptive thinking, the call\'s effort, a zod output format, fallbacks and the cache breakpoint', async () => {
    const { client, parse } = fake(ok('{"answer":"Go","confidence":"high"}', { usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 300, cache_creation_input_tokens: 0 } }));
    const provider = createAnthropicProvider({ model: 'claude-opus-5-5', effort: 'high', client });
    const result = await provider.structured({ ...input, pdf: Buffer.from('%PDF-1.4') });
    expect(result).toEqual({ output: { answer: 'Go', confidence: 'high' }, usage: { input: 10, output: 5, cacheRead: 300, cacheWrite: 0 } });
    const body = parse.mock.calls[0]![0];
    expect(body).toMatchObject({
      model: 'claude-opus-5-5', max_tokens: 4000, thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      system: [{ type: 'text', text: 'Fixed rules.' }],
    });
    const schemaSent = (body['output_config'] as { format: { schema: { properties: object; additionalProperties: boolean } } }).format.schema;
    expect(Object.keys(schemaSent.properties)).toEqual(['answer', 'confidence']);
    const [document, context, prompt] = (body['messages'] as { content: Record<string, unknown>[] }[])[0]!.content;
    expect(document).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from('%PDF-1.4').toString('base64') } });
    expect(context).toEqual({ type: 'text', text: input.context, cache_control: { type: 'ephemeral' } });
    expect(prompt).toEqual({ type: 'text', text: input.prompt });
    // Without a PDF, the sources lead.
    await provider.structured(input);
    expect((parse.mock.calls[1]![0]['messages'] as { content: { type: string }[] }[])[0]!.content.map(({ type }) => type)).toEqual(['text', 'text']);
  });

  it('checks the stop reason before the parsed answer: refusal, truncation, an early stop, then bad output', async () => {
    const make = (message: Record<string, unknown>) => createAnthropicProvider({ model: 'm', effort: 'low', client: fake(message).client }).structured(input);
    // A refusal's partial text must not turn into "bad output".
    await expect(make(ok('{"answer":', { stop_reason: 'refusal', stop_details: { category: 'cyber' } }))).rejects.toMatchObject({ kind: 'refused', message: 'The model declined this request (cyber)' });
    await expect(make(ok('{}', { stop_reason: 'refusal' }))).rejects.toMatchObject({ kind: 'refused' });
    await expect(make(ok('{"answer":"G', { stop_reason: 'max_tokens' }))).rejects.toMatchObject({ kind: 'truncated' });
    await expect(make(ok('{}', { stop_reason: 'pause_turn' }))).rejects.toMatchObject({ kind: 'failed' });
    await expect(make(ok('not json'))).rejects.toMatchObject({ kind: 'bad-output' });
    await expect(make(ok('{"answer":"Go","confidence":"medium"}'))).rejects.toMatchObject({ kind: 'bad-output' });
    await expect(make({ stop_reason: 'end_turn', content: [{ type: 'thinking' }] })).rejects.toMatchObject({ kind: 'bad-output' });
    expect((await make(ok('{"answer":"Go","confidence":"low"}'))).usage).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });

  it('maps SDK errors to fixed messages', async () => {
    const provider = createAnthropicProvider({ model: 'm', effort: 'low', client: fake(() => { throw new Anthropic.RateLimitError(429, undefined, 'Avery private', new Headers()); }).client });
    const error = await provider.structured(input).then(() => undefined, (caught: unknown) => caught as LlmError);
    expect(error).toMatchObject({ kind: 'rate-limit' });
    expect(error!.message).not.toContain('Avery');
  });

  it('takes the API key from the Keychain when the environment has none, and never fails on a Keychain error', async () => {
    const readKey = vi.fn(async () => 'sk-ant-test-keychain');
    const fromKeychain = await defaultClient(readKey, {}) as unknown as Anthropic;
    expect(fromKeychain.apiKey).toBe('sk-ant-test-keychain');
    await defaultClient(readKey, { ANTHROPIC_API_KEY: 'sk-ant-env' });
    expect(readKey).toHaveBeenCalledTimes(1);
    const broken = await defaultClient(async () => { throw new Error('locked'); }, {}) as unknown as Anthropic;
    expect(broken).toBeInstanceOf(Anthropic);
    expect(await defaultClient(async () => null, {})).toBeInstanceOf(Anthropic);
    expect(await defaultClient(undefined, { ANTHROPIC_API_KEY: 'sk-ant-env' })).toBeInstanceOf(Anthropic);
  });
});

describe('[R56] the Claude Code provider\'s structured answers', () => {
  const ok = (structured: unknown, usage?: unknown) => JSON.stringify({ is_error: false, structured_output: structured, ...(usage !== undefined && { usage }) });

  it('sends the schema as JSON Schema and the rules as the system prompt; the sources and prompt on stdin; validates the answer', async () => {
    const run = vi.fn<ClaudeRunner>(async () => ({ stdout: ok({ answer: 'Go', confidence: 'high' }, { input_tokens: 9 }), code: 0 }));
    const provider = createClaudeCodeProvider({ model: 'claude-opus-5-5', run });
    expect(await provider.structured({ ...input, pdf: Buffer.from('%PDF') })).toEqual({ output: { answer: 'Go', confidence: 'high' }, usage: { input: 9, output: 0, cacheRead: 0, cacheWrite: 0 } });
    const [args, stdin] = run.mock.calls[0]!;
    expect(JSON.parse(args[args.indexOf('--json-schema') + 1]!)).toMatchObject({ type: 'object', required: ['answer', 'confidence'] });
    expect(args.slice(-2)).toEqual(['--system-prompt', 'Fixed rules.']);
    expect(args.join(' ')).not.toContain('skills: Go');
    expect(stdin).toBe(`${input.context}\n\n${input.prompt}\n`);
    const bad = createClaudeCodeProvider({ model: 'm', run: async () => ({ stdout: ok({ answer: 5 }), code: 0 }) });
    await expect(bad.structured(input)).rejects.toMatchObject({ kind: 'bad-output' });
    const noUsage = createClaudeCodeProvider({ model: 'm', run: async () => ({ stdout: ok({ answer: 'x', confidence: 'low' }), code: 0 }) });
    expect(await noUsage.structured(input)).toEqual({ output: { answer: 'x', confidence: 'low' } });
  });
});
