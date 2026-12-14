import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createAnthropicProvider, defaultClient } from '../../../src/llm/anthropic.ts';

// The Keychain is never touched in tests: the secret module is replaced.
const keychain = vi.hoisted(() => ({ get: vi.fn(async (): Promise<string | null> => 'sk-ant-test-from-keychain') }));
vi.mock('../../../src/secrets/keychain.ts', () => ({ createKeychainSecret: () => keychain }));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('[R56] the default Anthropic client', () => {
  it('reads the API key from the Keychain service when the environment has none', async () => {
    const client = await defaultClient(undefined, {}) as unknown as { apiKey: string };
    expect(client.apiKey).toBe('sk-ant-test-from-keychain');
  });

  it('is made once, on the first call; a request that cannot connect is a fixed "unavailable" error', async () => {
    // Loopback with nothing listening: no request leaves the machine.
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:9');
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    keychain.get.mockClear();
    const provider = createAnthropicProvider({ model: 'claude-opus-5-5', effort: 'low' });
    const input = { instructions: 'x', context: 'y', prompt: 'z', schema: z.object({}), effort: 'low' as const, maxTokens: 10 };
    await expect(provider.structured(input)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(provider.structured(input)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(keychain.get).toHaveBeenCalledTimes(1);
  }, 60_000);
});
