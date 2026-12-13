import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { createAnthropicProvider, type AnthropicLike } from '../../../src/llm/anthropic.ts';
import { LlmError } from '../../../src/llm/provider.ts';

const input = { pdf: Buffer.from('%PDF-1.4 synthetic Avery Example bytes'), text: 'Avery Example', jsonSchema: { type: 'object' }, instructions: 'Read it.' };
const reply = (over: Record<string, unknown> = {}) => ({ stop_reason: 'end_turn', content: [{ type: 'thinking' }, { type: 'text', text: '{"skills":[]}' }], ...over });

function fake(outcome: () => Promise<unknown>) {
  const stream = vi.fn<(body: Record<string, unknown>) => { finalMessage: () => Promise<unknown> }>(() => ({ finalMessage: outcome }));
  return { client: { beta: { messages: { stream } } } as unknown as AnthropicLike, stream };
}
const failure = async (provider: ReturnType<typeof createAnthropicProvider>): Promise<LlmError> => {
  const error = await provider.extractResume(input).then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(LlmError);
  return error as LlmError;
};
const api = (status: number) => Anthropic.APIError.generate(status, { error: { message: 'Avery Example private detail' } }, 'Avery Example private detail', new Headers());

describe('[R45] the Anthropic provider', () => {
  it('streams one beta request: Opus 5.5, adaptive thinking, explicit effort, the PDF inline, JSON schema output, fallbacks', async () => {
    const { client, stream } = fake(async () => reply());
    const provider = createAnthropicProvider({ model: 'claude-opus-5-5', effort: 'high', client });
    expect(provider.label).toBe('Anthropic API (claude-opus-5-5)');
    expect(await provider.extractResume(input)).toEqual({ skills: [] });
    const body = stream.mock.calls[0]![0];
    expect(body).toMatchObject({
      model: 'claude-opus-5-5', max_tokens: 32000, thinking: { type: 'adaptive' },
      output_config: { effort: 'high', format: { type: 'json_schema', schema: { type: 'object' } } },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    });
    const [document, instructions] = (body['messages'] as { content: Record<string, unknown>[] }[])[0]!.content;
    expect(document).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: input.pdf.toString('base64') } });
    expect(instructions).toEqual({ type: 'text', text: 'Read it.' });
  });

  it('builds a default client from the SDK credential chain when none is given', () => {
    expect(createAnthropicProvider({ model: 'claude-opus-5-5', effort: 'medium' }).label).toContain('claude-opus-5-5');
  });

  it('reports a refusal with its category, a cut-off answer, and any other stop', async () => {
    const make = (over: Record<string, unknown>) => createAnthropicProvider({ model: 'm', effort: 'low', client: fake(async () => reply(over)).client });
    expect((await failure(make({ stop_reason: 'refusal', stop_details: { category: 'cyber' } }))).message).toBe('The model declined this request (cyber)');
    expect((await failure(make({ stop_reason: 'refusal', stop_details: null }))).kind).toBe('refused');
    expect((await failure(make({ stop_reason: 'max_tokens' }))).kind).toBe('truncated');
    expect((await failure(make({ stop_reason: 'pause_turn' }))).message).toBe('The model request failed (the model stopped early)');
  });

  it('rejects an answer that is not JSON, or has no text', async () => {
    const make = (content: unknown[]) => createAnthropicProvider({ model: 'm', effort: 'low', client: fake(async () => reply({ content })).client });
    expect((await failure(make([{ type: 'text', text: 'Sure! Here you go' }]))).kind).toBe('bad-output');
    expect((await failure(make([{ type: 'thinking' }]))).kind).toBe('bad-output');
  });

  it.each([
    [401, 'auth'], [403, 'auth'], [429, 'rate-limit'], [400, 'failed'], [500, 'unavailable'], [529, 'unavailable'], [404, 'failed'],
  ])('maps an HTTP %i to the %s kind, without the API message', async (status, kind) => {
    const provider = createAnthropicProvider({ model: 'm', effort: 'low', client: fake(async () => { throw api(status); }).client });
    const error = await failure(provider);
    expect(error.kind).toBe(kind);
    expect(error.message).not.toMatch(/Avery|private/);
  });

  it('maps connection failures and missing credentials', async () => {
    const connection = createAnthropicProvider({ model: 'm', effort: 'low', client: fake(async () => { throw new Anthropic.APIConnectionError({ message: 'Avery Example socket' }); }).client });
    expect((await failure(connection)).kind).toBe('unavailable');
    const credentials = createAnthropicProvider({ model: 'm', effort: 'low', client: fake(async () => { throw new Anthropic.CredentialsError('no credentials'); }).client });
    expect((await failure(credentials)).message).toContain('ant auth login');
    const other = createAnthropicProvider({ model: 'm', effort: 'low', client: fake(async () => { throw new Error('boom Avery'); }).client });
    expect((await failure(other)).message).toBe('The model request failed');
  });
});

describe('[R46] the Anthropic provider drafting an answer', () => {
  const draft = { instructions: 'Fixed rules.', context: '<candidate_sources>\nskills: Go\n</candidate_sources>', question: '<untrusted_question>\n{"label":"Languages?"}\n</untrusted_question>', jsonSchema: { type: 'object' } };

  it('sends the rules, then the sources with the one cache breakpoint, then the question; with thinking, effort, schema and fallbacks', async () => {
    const answer = '{"answer":"Go"}';
    const { client, stream } = fake(async () => reply({
      content: [{ type: 'text', text: answer }],
      usage: { input_tokens: 30, output_tokens: 12, cache_read_input_tokens: 400, cache_creation_input_tokens: null },
    }));
    const provider = createAnthropicProvider({ model: 'claude-opus-5-5', effort: 'high', client });
    expect(provider.kind).toBe('anthropic');
    expect(await provider.draftAnswer(draft)).toEqual({ output: { answer: 'Go' }, usage: { input: 30, output: 12, cacheRead: 400, cacheWrite: 0 } });
    const body = stream.mock.calls[0]![0];
    expect(body).toMatchObject({
      model: 'claude-opus-5-5', max_tokens: 8000, thinking: { type: 'adaptive' },
      output_config: { effort: 'high', format: { type: 'json_schema', schema: { type: 'object' } } },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    });
    expect(body['system']).toEqual([
      { type: 'text', text: 'Fixed rules.' },
      { type: 'text', text: draft.context, cache_control: { type: 'ephemeral' } },
    ]);
    // The untrusted question is only ever in the user turn, after the cached prefix.
    expect(body['messages']).toEqual([{ role: 'user', content: [{ type: 'text', text: draft.question }] }]);
    expect(JSON.stringify(body['system'])).not.toContain('untrusted_question');
  });

  it('reports zero usage when the API leaves it out, and checks the stop reason first', async () => {
    const { client } = fake(async () => reply({ content: [{ type: 'text', text: '{}' }] }));
    expect((await createAnthropicProvider({ model: 'm', effort: 'low', client }).draftAnswer(draft)).usage).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    const refused = createAnthropicProvider({ model: 'm', effort: 'low', client: fake(async () => reply({ stop_reason: 'refusal', stop_details: { category: 'cyber' } })).client });
    await expect(refused.draftAnswer(draft)).rejects.toMatchObject({ kind: 'refused' });
    const limited = createAnthropicProvider({ model: 'm', effort: 'low', client: fake(async () => { throw api(429); }).client });
    await expect(limited.draftAnswer(draft)).rejects.toMatchObject({ kind: 'rate-limit' });
  });
});
