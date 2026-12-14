import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import { createKeychainSecret } from '../secrets/keychain.ts';
import {
  LlmError, type DraftInput, type DraftOutput, type Effort, type ExtractInput, type LlmProvider, type LlmUsage,
  type StructuredInput, type StructuredOutput,
} from './provider.ts';

export type { Effort } from './provider.ts';

/** The part of the SDK client this provider uses; tests pass a fake with the same shape. */
export interface AnthropicLike {
  beta: {
    messages: {
      stream(body: Record<string, unknown>): { finalMessage(): Promise<StreamedMessage> };
      parse(body: Record<string, unknown>): PromiseLike<StreamedMessage & { parsed_output?: unknown }>;
    };
  };
}

/** What the lenient output format's `parse` returns: the SDK would throw on a bad reply, losing why the model stopped. */
type Parsed = { ok: true; data: unknown } | { ok: false };

/** The fallback beta (R56): a refused request is retried server-side on the fallback model chain. */
const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as const;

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
  /**
   * The SDK client; by default one that finds its credentials the SDK's way (`ant auth login`, or ANTHROPIC_API_KEY),
   * with the API key from the macOS Keychain when the environment has none (R56).
   */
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
/** Where `apply` keeps an API key in the Keychain (service name; the account is `job-applier`). */
export const KEYCHAIN_SERVICE = 'job-applier.anthropic-api-key';

/**
 * The default client: ANTHROPIC_API_KEY or `ant auth login` as the SDK finds them; without the variable, a key saved in
 * the Keychain is used when there is one. A Keychain that cannot be read only means the SDK's own lookup applies.
 */
export async function defaultClient(
  readKey: () => Promise<string | null> = async () => createKeychainSecret(KEYCHAIN_SERVICE).get(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<AnthropicLike> {
  const apiKey = env['ANTHROPIC_API_KEY'] ? null : await readKey().catch(() => null);
  return new Anthropic(apiKey ? { apiKey } : {}) as unknown as AnthropicLike;
}

export function createAnthropicProvider({ model, effort, client: given }: AnthropicOptions): LlmProvider {
  let pending: Promise<AnthropicLike> | undefined;
  const getClient = () => given ? Promise.resolve(given) : pending ??= defaultClient();
  /** One streamed beta request in the given JSON schema; checks how it stopped before reading the answer. */
  async function call(body: Record<string, unknown>, jsonSchema: Record<string, unknown>, maxTokens: number): Promise<DraftOutput> {
    let message: StreamedMessage;
    try {
      // Streamed: a long adaptive-thinking turn would otherwise hit the HTTP timeout.
      const client = await getClient();
      message = await client.beta.messages.stream({
        model,
        max_tokens: maxTokens,
        thinking: { type: 'adaptive' },
        output_config: { effort, format: { type: 'json_schema', schema: jsonSchema } },
        ...FALLBACK,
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

  /** `messages.parse` with a zod output format; the stop reason is checked before the parsed answer is read. */
  async function structured<T>({ instructions, context, pdf, prompt, schema, effort: callEffort, maxTokens }: StructuredInput<T>): Promise<StructuredOutput<T>> {
    const zod = schema as unknown as z.ZodType<T>;
    const format = betaZodOutputFormat(zod);
    const lenient = {
      ...format,
      parse: (content: string): Parsed => {
        try {
          const result = zod.safeParse(JSON.parse(content));
          return result.success ? { ok: true, data: result.data } : { ok: false };
        } catch {
          return { ok: false };
        }
      },
    };
    let message: StreamedMessage & { parsed_output?: unknown };
    try {
      const client = await getClient();
      message = await client.beta.messages.parse({
        model,
        max_tokens: maxTokens,
        thinking: { type: 'adaptive' },
        output_config: { effort: callEffort, format: lenient },
        ...FALLBACK,
        // Instructions first (fixed), then the candidate's sources (and resume PDF) with the one cache breakpoint: every
        // call of a setup or an application shares this prefix, so the later ones read it from the cache.
        system: [{ type: 'text', text: instructions }],
        messages: [{
          role: 'user',
          content: [
            ...(pdf ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } }] : []),
            { type: 'text', text: context, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: prompt },
          ],
        }],
      });
    } catch (error) {
      throw classify(error);
    }
    if (message.stop_reason === 'refusal') throw new LlmError('refused', message.stop_details?.category ?? undefined);
    if (message.stop_reason === 'max_tokens') throw new LlmError('truncated');
    if (message.stop_reason !== 'end_turn') throw new LlmError('failed', 'the model stopped early');
    const parsed = message.parsed_output as Parsed | null | undefined;
    if (!parsed?.ok) throw new LlmError('bad-output');
    return { output: parsed.data as T, usage: usageOf(message) };
  }

  return {
    label: `Anthropic API (${model})`,
    structured,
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
