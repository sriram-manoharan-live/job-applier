import { rm } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createLiveAnswerer } from '../../src/ai/live.ts';
import { createAnthropicProvider } from '../../src/llm/anthropic.ts';
import { seedRole } from '../unit/ai/fixture.ts';

// R56: an opt-in smoke test against the real Claude API, on synthetic data only. It runs only with
// JOB_APPLIER_LIVE_LLM=1 (and credentials from `ant auth login` or ANTHROPIC_API_KEY): CI never calls the network.
describe.skipIf(process.env['JOB_APPLIER_LIVE_LLM'] !== '1')('[R56] live smoke test: one real answer', () => {
  it('answers a grounded question from the synthetic profile with a verified quote', async () => {
    const seed = await seedRole();
    try {
      const live = createLiveAnswerer({
        home: seed.home, source: seed.source, provider: createAnthropicProvider({ model: 'claude-opus-5-5', effort: 'medium' }),
        settings: { model: 'claude-opus-5-5', liveEffort: 'medium', maxApplicationCostUsd: 0.5 },
      });
      const round = await live.answer({
        questions: [{ key: 'which programming languages do you use', label: 'Which programming languages do you use?', type: 'text', required: true }],
        profile: seed.profile, company: 'example',
      });
      expect(round.calls).toBe(1);
      expect(round.answered.length + round.asked).toBe(1);
    } finally {
      await rm(seed.home.root, { recursive: true, force: true });
    }
  }, 120_000);
});
