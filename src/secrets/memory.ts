import type { TenantKeychain } from './keychain.ts';

/**
 * A password store that lives only in memory, in `passwords` (shared by the runs of one process). The mock ATS run (R32) uses it, so the dummy
 * profile's accounts never reach the macOS Keychain. Passwords are registered for redaction like the real one's.
 */
export function createMemoryKeychain(
  addSecret: (secret: string) => void, passwords: Map<string, string> = new Map(),
): TenantKeychain {
  return {
    async getPassword(tenantHost) {
      const password = passwords.get(tenantHost) ?? null;
      if (password !== null) addSecret(password);
      return password;
    },
    async setPassword(tenantHost, password) {
      addSecret(password);
      passwords.set(tenantHost, password);
    },
    async deletePassword(tenantHost) {
      passwords.delete(tenantHost);
    },
  };
}
