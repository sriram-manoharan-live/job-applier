import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTenantKeychain, generateTenantPassword } from '../../../src/secrets/index.ts';

const enabled = process.platform === 'darwin' && !process.env.CI &&
  process.env.JOB_APPLIER_TEST_KEYCHAIN === '1';

it.runIf(enabled)('round-trips a temporary credential through the macOS Keychain', async () => {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  const host = `smoke-${randomUUID()}.example.test`;
  const entry = new AsyncEntry(`job-applier:${host}`, 'job-applier');
  const keychain = createTenantKeychain();
  const password = generateTenantPassword();

  expect((await keychain.getPassword(host)) === null).toBe(true);
  try {
    await keychain.setPassword(host, password);
    expect((await keychain.getPassword(host)) === password).toBe(true);
  } finally {
    await entry.deletePassword();
  }
});
