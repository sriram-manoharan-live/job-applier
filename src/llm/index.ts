import { createAnthropicProvider } from './anthropic.ts';
import { createClaudeCodeProvider, type ClaudeRunner } from './claude-code.ts';
import type { LlmProvider } from './provider.ts';

export { LlmError, type DraftInput, type DraftOutput, type LlmProvider, type LlmUsage } from './provider.ts';

export const LLM_PROVIDERS = ['anthropic', 'claude-code'] as const;
export type LlmProviderName = (typeof LLM_PROVIDERS)[number];

export interface LlmConfig {
  provider: LlmProviderName;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

/** The provider the config names (R45); `claude-code` runs the given runner, or the real `claude` command. */
export function createProvider(config: LlmConfig, run?: ClaudeRunner): LlmProvider {
  return config.provider === 'claude-code'
    ? createClaudeCodeProvider({ model: config.model, ...(run && { run }) })
    : createAnthropicProvider({ model: config.model, effort: config.effort });
}
