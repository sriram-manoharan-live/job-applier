import type { LlmUsage } from '../llm/provider.ts';

/** US dollars per million tokens. */
export interface Price { input: number; output: number; cacheRead: number; cacheWrite: number }

/** First-party API list prices (per MTok); a 5-minute cache write costs 1.25× input. `llm.pricing` overrides. */
export const PRICES: Record<string, Price> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};

/** For a model not in the table: the dearest listed rates, so an estimate errs high and the cap holds. */
export const UNKNOWN_MODEL_PRICE: Price = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };

export const priceOf = (model: string, override?: Price): Price => override ?? PRICES[model] ?? UNKNOWN_MODEL_PRICE;

/** Rough characters per token for English prose and JSON. */
const CHARS_PER_TOKEN = 4;
/** Output per question: adaptive thinking plus the JSON answer. An allowance, not a measurement. */
export const OUTPUT_TOKENS_PER_QUESTION = 2_000;

export const tokensFor = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

export interface Estimate {
  questions: number;
  inputTokens: number;
  outputTokens: number;
  usd: number;
}

/**
 * The cost of drafting `questions` questions, worked out locally (nothing is sent to count tokens before the
 * candidate agrees): the shared prefix is written to the cache once and read for every later question.
 */
export function estimate(prefixChars: number, questionChars: readonly number[], price: Price): Estimate {
  const prefix = tokensFor(prefixChars);
  const questions = questionChars.length;
  if (!questions) return { questions: 0, inputTokens: 0, outputTokens: 0, usd: 0 };
  const own = questionChars.reduce((sum, chars) => sum + tokensFor(chars), 0);
  const outputTokens = questions * OUTPUT_TOKENS_PER_QUESTION;
  const usd = (prefix * price.cacheWrite + prefix * (questions - 1) * price.cacheRead + own * price.input + outputTokens * price.output) / 1_000_000;
  return { questions, inputTokens: prefix * questions + own, outputTokens, usd };
}

/** What a call that reported its usage cost. */
export const costOf = (usage: LlmUsage, price: Price): number =>
  (usage.input * price.input + usage.output * price.output + usage.cacheRead * price.cacheRead + usage.cacheWrite * price.cacheWrite) / 1_000_000;

export const formatUsd = (usd: number): string => `$${usd < 0.01 && usd > 0 ? usd.toFixed(4) : usd.toFixed(2)}`;
