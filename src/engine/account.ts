import { createLineAsker, plain } from '../cli/prompt.ts';
import type { CommandIo } from '../cli/commands/types.ts';
import { loadVerificationEmailPolicies } from '../email/policy.ts';
import { readVerificationCode, type MailProvider } from '../email/index.ts';
import type { Logger } from '../log/index.ts';
import { verificationPolicy, type MockAtsGrant } from '../browser/mock-ats.ts';
import { createMemoryKeychain, createTenantKeychain } from '../secrets/index.ts';
import type { AccountServices, AtsDriver } from '../types.ts';

export interface AccountOptions {
  driver: AtsDriver;
  postingHost?: string;
  logger: Pick<Logger, 'addSecret'>;
  /** Resolved when a verification code is needed; a mail setup that fails means the candidate is asked. */
  emailClient: () => Promise<MailProvider>;
  /** Without a terminal there is nobody to confirm, so no account is ever created. */
  io?: CommandIo;
  /** R32: a run against the loopback mock ATS keeps passwords in memory and reads only the mock's own mail. */
  mock?: MockAtsGrant;
}

/** The mock's accounts, kept for the life of its grant so a resumed run signs in to the account it made. */
const mockPasswords = new WeakMap<MockAtsGrant, Map<string, string>>();
const mockStore = (grant: MockAtsGrant) => {
  const store = mockPasswords.get(grant) ?? new Map<string, string>();
  mockPasswords.set(grant, store);
  return store;
};

/**
 * The account tools of a live run with the real profile (R20). The Keychain is only opened when a
 * driver asks, so a machine without one fails only at an account wall.
 */
export function createAccountServices({ driver, logger, emailClient, io, mock, postingHost }: AccountOptions): AccountServices {
  let keychain: ReturnType<typeof createTenantKeychain> | undefined;
  // Oracle mail is tenant-specific. Never trust another employer's sender or code format.
  const policy = !mock && postingHost && (driver.ats === 'taleo' || driver.ats === 'fusion')
    ? loadVerificationEmailPolicies()[driver.ats + ':' + postingHost]
    : verificationPolicy(driver, mock);
  return {
    keychain: () => (keychain ??= mock ? createMemoryKeychain((secret) => logger.addSecret(secret), mockStore(mock)) : createTenantKeychain({ logger })),
    async confirmCreate(tenantHost) {
      if (!io?.isTTY) return false;
      const asker = createLineAsker(io);
      try {
        const answer = await asker.ask(
          driver.ats === 'fusion'
            ? `Request a one-time PIN from ${plain(tenantHost)} using the email address in your profile? [yes/no]: `
            : `No saved ${plain(driver.ats)} account for ${plain(tenantHost)}. Create one for the email address in your profile with a ` +
          'generated password stored only in your Keychain, accepting the site\'s account terms and privacy notice? [yes/no]: ',
        );
        return /^\s*y(?:es)?\s*$/i.test(answer ?? '');
      } finally {
        asker.close();
      }
    },
    verificationEmail: async (since) => {
      if (!policy) return { kind: 'ask-candidate' };
      const client = await emailClient().catch(() => undefined);
      return client ? await readVerificationCode(policy, since, { client }) : { kind: 'ask-candidate' };
    },
  };
}
