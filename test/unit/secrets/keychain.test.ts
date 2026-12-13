import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, memorySink, REDACTED } from '../../../src/log/index.ts';
import { createKeychainSecret, createTenantKeychain } from '../../../src/secrets/index.ts';

const native = vi.hoisted(() => ({ entry: vi.fn(), get: vi.fn(), set: vi.fn(), remove: vi.fn() }));
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    constructor(service: string, account: string) { native.entry(service, account); }
    getPassword = native.get;
    setPassword = native.set;
    deletePassword = native.remove;
  },
}));

afterEach(() => vi.unstubAllGlobals());

describe('tenant Keychain', () => {
  it('uses the exact service on reads and writes, with separate tenant entries', async () => {
    const saved = new Map<string, string>();
    const createEntry = vi.fn((service: string) => ({
      getPassword: () => saved.get(service) ?? null,
      setPassword: (password: string) => { saved.set(service, password); },
      deletePassword: () => saved.delete(service),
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
    await keychain.deletePassword(host);
    expect(await keychain.getPassword(host)).toBeNull();
    expect(await keychain.getPassword('second.example.test')).toBe('Fixture-other');
  });

  it('registers secrets before the backend write and before returning a read', async () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    const read = '?Fixture$Read7*';
    const written = '#Fixture=Write3_&';
    const keychain = createTenantKeychain({
      logger,
      createEntry: () => ({
        getPassword: () => read,
        setPassword: (password) => logger.info({ step: 'write', msg: password }),
        deletePassword: () => true,
      }),
    });
    await keychain.setPassword('tenant.example.test', written);
    const password = await keychain.getPassword('tenant.example.test');
    expect(password).toBe(read);
    logger.info({ step: 'read', msg: `prefix${password}suffix` });
    logger.info({ step: 'encoded', msg: `prefix${encodeURIComponent(read)}suffix` });
    logger.addSecret('');
    logger.info({ step: 'url', url: `https://example.test/prefix${encodeURIComponent(read)}suffix` });
    expect(sink.lines.map((line) => JSON.parse(line).msg)).toEqual([
      REDACTED, REDACTED, REDACTED, undefined,
    ]);
    expect(JSON.parse(sink.lines[3]!).url).toBe(REDACTED);
    expect(sink.lines.join('')).not.toContain(read);
    expect(sink.lines.join('')).not.toContain(written);
  });

  it('redacts the full password when another registered password is its prefix', async () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    const keychain = createTenantKeychain({
      logger,
      createEntry: () => ({ getPassword: () => null, setPassword: () => {}, deletePassword: () => true }),
    });
    const prefix = 'Fixture$Pass7';
    const rotated = `${prefix}NewTail!`;
    await keychain.setPassword('tenant.example.test', prefix);
    await keychain.setPassword('tenant.example.test', rotated);
    await keychain.setPassword('tenant.example.test', rotated);
    logger.info({ step: 'rotated', msg: rotated });
    expect(JSON.parse(sink.lines[0]!).msg).toBe(REDACTED);
  });

  it('replaces backend errors with fixed messages and omits the cause', async () => {
    const backendError = new Error('Locked store: Fixture+Private8!');
    const keychain = createTenantKeychain({
      createEntry: () => ({
        async getPassword() { throw backendError; },
        async setPassword() { throw backendError; },
        async deletePassword() { throw backendError; },
      }),
    });
    const host = 'tenant.example.test';
    const read = keychain.getPassword(host);
    await expect(read).rejects.toHaveProperty('message',
      'Could not read the tenant password from Keychain');
    await expect(read).rejects.not.toHaveProperty('cause');
    const write = keychain.setPassword(host, 'Fixture+Private8!');
    await expect(write).rejects.toHaveProperty('message',
      'Could not write the tenant password to Keychain');
    await expect(write).rejects.not.toHaveProperty('cause');
    const remove = keychain.deletePassword(host);
    await expect(remove).rejects.toHaveProperty('message',
      'Could not remove the tenant password from Keychain');
    await expect(remove).rejects.not.toHaveProperty('cause');
  });

  it('uses the native AsyncEntry on macOS when a backend is omitted', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
    native.get.mockResolvedValue('Fixture-native');
    native.set.mockResolvedValue(undefined);
    native.remove.mockResolvedValue(true);
    const keychain = createTenantKeychain();
    expect(native.entry).not.toHaveBeenCalled();
    await keychain.setPassword('native.example.test', 'Fixture-native');
    expect(await keychain.getPassword('native.example.test')).toBe('Fixture-native');
    await keychain.deletePassword('native.example.test');
    expect(native.entry.mock.calls).toEqual([
      ['job-applier:native.example.test', 'job-applier'],
      ['job-applier:native.example.test', 'job-applier'],
      ['job-applier:native.example.test', 'job-applier'],
    ]);
    expect(native.remove).toHaveBeenCalledOnce();
    expect(native.set).toHaveBeenCalledWith('Fixture-native');
  });

  it('rejects the default backend on other platforms', () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
    expect(() => createTenantKeychain()).toThrow('The tenant Keychain is only available on macOS');
  });
});

describe('Keychain secret', () => {
  it('stores one value under the exact service and fixed account', async () => {
    const saved = new Map<string, string>();
    const createEntry = vi.fn((...[service]: [string, string]) => ({
      getPassword: () => saved.get(service) ?? null,
      setPassword: (value: string) => { saved.set(service, value); }, deletePassword: () => saved.delete(service),
    }));
    const secret = createKeychainSecret('job-applier:mail:outlook', { createEntry });
    expect(await secret.get()).toBeNull();
    await secret.set('{"synthetic":"cache"}');
    expect(await secret.get()).toBe('{"synthetic":"cache"}');
    expect(createEntry.mock.calls.every((call) => call[0] === 'job-applier:mail:outlook' && call[1] === 'job-applier')).toBe(true);
  });

  it('hides backend failures behind fixed messages', async () => {
    const secret = createKeychainSecret('job-applier:mail:outlook', {
      createEntry: () => ({
        getPassword: () => { throw new Error('backend echoed Fixture-value'); },
        setPassword: () => { throw new Error('backend echoed Fixture-value'); },
        deletePassword: () => false,
      }),
    });
    await expect(secret.get()).rejects.toThrow(/^Could not read the secret from Keychain$/);
    await expect(secret.set('Fixture-value')).rejects.toThrow(/^Could not write the secret to Keychain$/);
  });

  it('uses the native entry on macOS and refuses other platforms', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
    native.get.mockResolvedValue('Fixture-cache');
    expect(await createKeychainSecret('job-applier:mail:outlook').get()).toBe('Fixture-cache');
    expect(native.entry).toHaveBeenLastCalledWith('job-applier:mail:outlook', 'job-applier');
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
    expect(() => createKeychainSecret('job-applier:mail:outlook')).toThrow('The secret Keychain is only available on macOS');
  });
});
