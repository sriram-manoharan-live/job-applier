import Anthropic from '@anthropic-ai/sdk';
import { LlmError, type DraftInput, type DraftOutput, type ExtractInput, type LlmProvider, type LlmUsage } from './provider.ts';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** The part of the SDK client this provider uses; tests pass a fake with the same shape. */
export interface AnthropicLike {
  beta: { messages: { stream(body: Record<string, unknown>): { finalMessage(): Promise<StreamedMessage> } } };
}

interface StreamedMessage {
  stop_reason: string | null;
  stop_details?: { category?: string | null } | null;
  content: { type: string; text?: string }[];
  usage?: {
    input_tokens?: number | null;
    output_tokens?: number | null;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
  } | null;
}

export interface AnthropicOptions {
  model: string;
  effort: Effort;
  /** The SDK client; by default one that finds its credentials the SDK's way (`ant auth login`, or ANTHROPIC_API_KEY). */
  client?: AnthropicLike;
}

/** Maps an SDK error to a fixed `LlmError`: no part of the request or the response is kept. */
function classify(error: unknown): LlmError {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.CredentialsError) return new LlmError('auth');
  if (error instanceof Anthropic.RateLimitError) return new LlmError('rate-limit');
  if (error instanceof Anthropic.BadRequestError) return new LlmError('failed', 'the request was rejected');
  if (error instanceof Anthropic.APIConnectionError || error instanceof Anthropic.InternalServerError) return new LlmError('unavailable');
  return new LlmError('failed');
}

const usageOf = (message: StreamedMessage): LlmUsage => ({
  input: message.usage?.input_tokens ?? 0,
  output: message.usage?.output_tokens ?? 0,
  cacheRead: message.usage?.cache_read_input_tokens ?? 0,
  cacheWrite: message.usage?.cache_creation_input_tokens ?? 0,
});

/** The first-party Claude API: reads the PDF itself, drafts answers, and answers in the given JSON schema. */
export function createAnthropicProvider({ model, effort, client = new Anthropic() as unknown as AnthropicLike }: AnthropicOptions): LlmProvider {
  /** One streamed beta request in the given JSON schema; checks how it stopped before reading the answer. */
  async function call(body: Record<string, unknown>, jsonSchema: Record<string, unknown>, maxTokens: number): Promise<DraftOutput> {
    let message: StreamedMessage;
    try {
      // Streamed: a long adaptive-thinking turn would otherwise hit the HTTP timeout.
      message = await client.beta.messages.stream({
        model,
        max_tokens: maxTokens,
        thinking: { type: 'adaptive' },
        output_config: { effort, format: { type: 'json_schema', schema: jsonSchema } },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        ...body,
      }).finalMessage();
    } catch (error) {
      throw classify(error);
    }
    if (message.stop_reason === 'refusal') throw new LlmError('refused', message.stop_details?.category ?? undefined);
    if (message.stop_reason === 'max_tokens') throw new LlmError('truncated');
    if (message.stop_reason !== 'end_turn') throw new LlmError('failed', 'the model stopped early');
    const answer = message.content.find((block) => block.type === 'text')?.text;
    try {
      return { output: JSON.parse(answer ?? '') as unknown, usage: usageOf(message) };
    } catch {
      throw new LlmError('bad-output');
    }
  }

  return {
    label: `Anthropic API (${model})`,
    kind: 'anthropic',
    async extractResume({ pdf, jsonSchema, instructions }: ExtractInput): Promise<unknown> {
      const { output } = await call({
        messages: [{
          role: 'user',
          content: [
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } },
            { type: 'text', text: instructions },
          ],
        }],
      }, jsonSchema, 32000);
      return output;
    },
    draftAnswer({ instructions, context, question, jsonSchema }: DraftInput): Promise<DraftOutput> {
      return call({
        // Instructions first (fixed), then the candidate's sources with the one cache breakpoint: every question of a
        // batch shares this prefix, so the second and later ones read it from the cache.
        system: [
          { type: 'text', text: instructions },
          { type: 'text', text: context, cache_control: { type: 'ephemeral' } },
        ],
        messages: [{ role: 'user', content: [{ type: 'text', text: question }] }],
      }, jsonSchema, 8000);
    },
  };
}
