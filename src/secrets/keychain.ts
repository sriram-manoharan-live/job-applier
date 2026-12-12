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

/** Expects the canonical hostname from the tenant URL. */
export function createTenantKeychain({ createEntry, logger }: KeychainOptions = {}): TenantKeychain {
  if (createEntry === undefined && process.platform !== 'darwin') {
    throw new Error('The tenant Keychain is only available on macOS');
  }
  const factory = createEntry ?? nativeEntry;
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
