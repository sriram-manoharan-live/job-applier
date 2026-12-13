import type { Logger } from '../log/index.ts';

export interface KeychainEntry {
  getPassword(): string | null | Promise<string | null>;
  setPassword(password: string): void | Promise<void>;
  deletePassword(): boolean | Promise<boolean>;
}

type EntryFactory = (service: string, account: string) => KeychainEntry | Promise<KeychainEntry>;

export interface KeychainOptions {
  createEntry?: EntryFactory;
  logger?: Pick<Logger, 'addSecret'>;
}

export interface TenantKeychain {
  getPassword(tenantHost: string): Promise<string | null>;
  setPassword(tenantHost: string, password: string): Promise<void>;
  /** Forgets the tenant's password, e.g. for an account the tenant never created. */
  deletePassword(tenantHost: string): Promise<void>;
}

async function nativeEntry(service: string, account: string): Promise<KeychainEntry> {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  return new AsyncEntry(service, account);
}

/** One opaque secret (e.g. a serialized token cache) under a fixed Keychain service. */
export interface KeychainSecret {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
}

function entryFactory(createEntry: EntryFactory | undefined, what: string): EntryFactory {
  if (createEntry === undefined && process.platform !== 'darwin') {
    throw new Error(`The ${what} Keychain is only available on macOS`);
  }
  return createEntry ?? nativeEntry;
}

/**
 * A secret stored at `service` with the fixed `job-applier` account. Failures carry fixed
 * messages only: a backend could echo the value it was given.
 */
export function createKeychainSecret(
  service: string,
  { createEntry }: Pick<KeychainOptions, 'createEntry'> = {},
): KeychainSecret {
  const factory = entryFactory(createEntry, 'secret');
  return {
    async get() {
      try {
        return await (await factory(service, 'job-applier')).getPassword();
      } catch {
        throw new Error('Could not read the secret from Keychain');
      }
    },
    async set(value) {
      try {
        await (await factory(service, 'job-applier')).setPassword(value);
      } catch {
        throw new Error('Could not write the secret to Keychain');
      }
    },
  };
}

/** Expects the canonical hostname from the tenant URL. */
export function createTenantKeychain({ createEntry, logger }: KeychainOptions = {}): TenantKeychain {
  const factory = entryFactory(createEntry, 'tenant');
  const entryFor = (tenantHost: string) => factory(`job-applier:${tenantHost}`, 'job-applier');

  return {
    async getPassword(tenantHost) {
      try {
        const entry = await entryFor(tenantHost);
        const password = await entry.getPassword();
        if (password !== null) logger?.addSecret(password);
        return password;
      } catch {
        throw new Error('Could not read the tenant password from Keychain');
      }
    },
    async setPassword(tenantHost, password) {
      try {
        logger?.addSecret(password);
        const entry = await entryFor(tenantHost);
        await entry.setPassword(password);
      } catch {
        throw new Error('Could not write the tenant password to Keychain');
      }
    },
    async deletePassword(tenantHost) {
      try {
        const entry = await entryFor(tenantHost);
        await entry.deletePassword();
      } catch {
        throw new Error('Could not remove the tenant password from Keychain');
      }
    },
  };
}
