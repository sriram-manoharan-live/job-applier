import type { Logger } from '../log/index.ts';

export interface KeychainEntry {
  getPassword(): string | null;
  setPassword(password: string): void;
}

type EntryFactory = (service: string, account: string) => KeychainEntry | Promise<KeychainEntry>;

export interface KeychainOptions {
  createEntry?: EntryFactory;
  logger?: Pick<Logger, 'addSensitive'>;
}

export interface TenantKeychain {
  getPassword(tenantHost: string): Promise<string | null>;
  setPassword(tenantHost: string, password: string): Promise<void>;
}

async function nativeEntry(service: string, account: string): Promise<KeychainEntry> {
  const { Entry } = await import('@napi-rs/keyring');
  return new Entry(service, account);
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
        const password = entry.getPassword();
        if (password !== null) logger?.addSensitive(password);
        return password;
      } catch {
        throw new Error('Could not read the tenant password from Keychain');
      }
    },
    async setPassword(tenantHost, password) {
      try {
        logger?.addSensitive(password);
        const entry = await entryFor(tenantHost);
        entry.setPassword(password);
      } catch {
        throw new Error('Could not write the tenant password to Keychain');
      }
    },
  };
}
