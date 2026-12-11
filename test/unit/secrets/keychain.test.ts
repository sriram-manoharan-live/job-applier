import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, memorySink, REDACTED } from '../../../src/log/index.ts';
import { createTenantKeychain } from '../../../src/secrets/index.ts';

const native = vi.hoisted(() => ({ entry: vi.fn(), get: vi.fn(), set: vi.fn() }));
vi.mock('@napi-rs/keyring', () => ({
  Entry: class {
    constructor(service: string, account: string) { native.entry(service, account); }
    getPassword = native.get;
    setPassword = native.set;
  },
}));

afterEach(() => vi.unstubAllGlobals());

describe('tenant Keychain', () => {
  it('uses the exact service on reads and writes, with separate tenant entries', async () => {
    const saved = new Map<string, string>();
    const createEntry = vi.fn((service: string) => ({
      getPassword: () => saved.get(service) ?? null,
      setPassword: (password: string) => { saved.set(service, password); },
    }));
    const keychain = createTenantKeychain({ createEntry });
    const host = 'first.example.test';
    expect(await keychain.getPassword(host)).toBeNull();
    await keychain.setPassword(host, 'Fixture-one');
    await keychain.setPassword('second.example.test', 'Fixture-other');
    await keychain.setPassword(host, 'Fixture-new');
    expect(await keychain.getPassword(host)).toBe('Fixture-new');
    expect(await keychain.getPassword('second.example.test')).toBe('Fixture-other');
    expect(createEntry.mock.calls).toEqual([
      'first', 'first', 'second', 'first', 'first', 'second',
    ].map((tenant) => [`job-applier:${tenant}.example.test`, 'job-applier']));
  });

  it('registers secrets before the backend write and before returning a read', async () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    const read = 'Fixture+Read7!';
    const written = 'Fixture+Write3!';
    const keychain = createTenantKeychain({
      logger,
      createEntry: () => ({
        getPassword: () => read,
        setPassword: (password) => logger.info({ step: 'write', msg: password }),
      }),
    });
    await keychain.setPassword('tenant.example.test', written);
    const password = await keychain.getPassword('tenant.example.test');
    expect(password).toBe(read);
    logger.info({ step: 'read', msg: `Loaded ${password} from Keychain` });
    expect(sink.lines.map((line) => JSON.parse(line).msg)).toEqual([
      REDACTED, `Loaded ${REDACTED} from Keychain`,
    ]);
    expect(sink.lines.join('')).not.toContain(read);
    expect(sink.lines.join('')).not.toContain(written);
  });

  it('replaces backend errors with fixed messages and omits the cause', async () => {
    const backendError = new Error('Locked store: Fixture+Private8!');
    const keychain = createTenantKeychain({
      createEntry: () => ({
        getPassword() { throw backendError; },
        setPassword() { throw backendError; },
      }),
    });
    const host = 'tenant.example.test';
    await expect(keychain.getPassword(host)).rejects.toHaveProperty('message',
      'Could not read the tenant password from Keychain');
    const write = keychain.setPassword(host, 'Fixture+Private8!');
    await expect(write).rejects.toHaveProperty('message',
      'Could not write the tenant password to Keychain');
    await expect(write).rejects.not.toHaveProperty('cause');
  });

  it('uses the native Entry on macOS when a backend is omitted', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
    native.get.mockReturnValue('Fixture-native');
    const keychain = createTenantKeychain();
    expect(native.entry).not.toHaveBeenCalled();
    await keychain.setPassword('native.example.test', 'Fixture-native');
    expect(await keychain.getPassword('native.example.test')).toBe('Fixture-native');
    expect(native.entry.mock.calls).toEqual([
      ['job-applier:native.example.test', 'job-applier'],
      ['job-applier:native.example.test', 'job-applier'],
    ]);
    expect(native.set).toHaveBeenCalledWith('Fixture-native');
  });

  it('rejects the default backend on other platforms', () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
    expect(() => createTenantKeychain()).toThrow('The tenant Keychain is only available on macOS');
  });
});
