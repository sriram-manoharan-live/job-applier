import { describe, expect, it } from 'vitest';
import { costOf, estimate, formatUsd, OUTPUT_TOKENS_PER_QUESTION, priceOf, PRICES, tokensFor, UNKNOWN_MODEL_PRICE } from '../../../src/draft/cost.ts';

describe('[R46] cost estimate', () => {
  it('prices Opus 5.5 from the table, an unknown model at the dearest rates, and an override as given', () => {
    expect(priceOf('claude-opus-5-5')).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
    expect(priceOf('claude-something-new')).toBe(UNKNOWN_MODEL_PRICE);
    const override = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
    expect(priceOf('claude-opus-5-5', override)).toBe(override);
  });

  it('writes the shared prefix to the cache once and reads it for each later question', () => {
    const price = PRICES['claude-opus-5-5']!;
    const result = estimate(40_000, [400, 400], price);
    expect(tokensFor(40_000)).toBe(10_000);
    expect(result).toEqual({ questions: 2, inputTokens: 20_200, outputTokens: 2 * OUTPUT_TOKENS_PER_QUESTION, usd: (10_000 * 5 + 10_000 * 0.2 + 200 * 4 + 4_000 * 20) / 1e6 });
    expect(estimate(40_000, [], price)).toEqual({ questions: 0, inputTokens: 0, outputTokens: 0, usd: 0 });
  });

  it('prices reported usage and formats dollars', () => {
    expect(costOf({ input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6 }, PRICES['claude-opus-5-5']!)).toBeCloseTo(29.2);
    expect(formatUsd(0.004)).toBe('$0.0040');
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(1.5)).toBe('$1.50');
  });
});
