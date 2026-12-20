import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockAtsGrant, mockVerificationPolicy } from '../../../src/browser/mock-ats.ts';
import { createAccountServices } from '../../../src/engine/account.ts';
import type { AtsDriver } from '../../../src/types.ts';

const mocks = vi.hoisted(() => ({ keychain: vi.fn(), read: vi.fn() }));
vi.mock('../../../src/secrets/index.ts', async (importOriginal) => ({
  createTenantKeychain: mocks.keychain,
  createMemoryKeychain: (await importOriginal<typeof import('../../../src/secrets/index.ts')>()).createMemoryKeychain,
}));
vi.mock('../../../src/email/index.ts', () => ({ readVerificationCode: mocks.read }));

const driver = (extra: Partial<AtsDriver> = {}): AtsDriver => ({
  ats: 'workday', matches: () => true, confirm: async () => true, steps: async function* () {},
  dangerousActions: [], verificationSenders: ['no-reply@tenant.test'], ...extra,
});
const logger = { addSecret: vi.fn() };
const mailProvider = { id: 'gmail' as const, search: vi.fn(), read: vi.fn() };
const emailClient = async () => mailProvider;

function terminal(lines: string, isTTY = true) {
  const input = new PassThrough();
  const output = { write: vi.fn() };
  input.end(lines);
  return { input, output, isTTY };
}

beforeEach(() => vi.clearAllMocks());

it('[R49] confines Oracle mail to the configured host and asks for PIN permission without promising a password', async () => {
  const senders = ['mail@acme.example'];
  const codePattern = /^One-time PIN (\d{6})$/;
  vi.stubEnv('SF_VERIFICATION_EMAIL_POLICIES', JSON.stringify({
    'fusion:acme.oraclecloud.com': { senders, codePattern: codePattern.source },
  }));
  try {
    const io = terminal('yes\n');
    const options = { driver: driver({ ats: 'fusion' }), io, logger, emailClient };
    const since = new Date();
    const services = createAccountServices({ ...options, postingHost: 'acme.oraclecloud.com' });
    expect(await services.confirmCreate('acme.oraclecloud.com', 'candidate@example.com')).toBe(true);
    expect(io.output.write).toHaveBeenCalledWith(expect.stringContaining('one-time PIN'));
    await services.verificationEmail(since);
    expect(mocks.read).toHaveBeenCalledWith({ senders, codePattern }, since, { client: mailProvider });
    const other = createAccountServices({ ...options, postingHost: 'other.oraclecloud.com' });
    expect(await other.verificationEmail(since)).toEqual({ kind: 'ask-candidate' });
    const taleo = createAccountServices({ ...options, driver: driver({ ats: 'taleo' }), postingHost: 'acme.taleo.net' });
    expect(await taleo.verificationEmail(since)).toEqual({ kind: 'ask-candidate' });
    expect(mocks.read).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
  }
});

describe('the account services of a live run', () => {
  it('opens the Keychain only when asked, once, with the run logger', () => {
    mocks.keychain.mockReturnValue({ marker: 'keychain' });
    const services = createAccountServices({ driver: driver(), logger, emailClient });
    expect(mocks.keychain).not.toHaveBeenCalled();
    expect(services.keychain()).toBe(services.keychain());
    expect(mocks.keychain).toHaveBeenCalledOnce();
    expect(mocks.keychain).toHaveBeenCalledWith({ logger });
  });

  it.each([['yes\n', true], ['Y\n', true], ['no\n', false], ['\n', false], ['', false]])(
    'asks on the terminal and takes %j as %s', async (typed, expected) => {
      const io = terminal(typed);
      const services = createAccountServices({ driver: driver(), logger, emailClient, io });
      expect(await services.confirmCreate('tenant.test', 'taylor@example.com')).toBe(expected);
      expect(io.output.write).toHaveBeenCalledWith(expect.stringContaining('tenant.test'));
      // The prompt is read from the terminal by whoever drives the run: it never prints the profile's email address.
      expect(io.output.write).toHaveBeenCalledWith(expect.stringMatching(/email address in your profile.*terms and privacy notice/));
      expect(io.output.write).not.toHaveBeenCalledWith(expect.stringContaining('taylor@example.com'));
    },
  );

  it('never confirms without a terminal, and does not even ask', async () => {
    const io = terminal('yes\n', false);
    expect(await createAccountServices({ driver: driver(), logger, emailClient, io }).confirmCreate('tenant.test', 'taylor@example.com')).toBe(false);
    expect(await createAccountServices({ driver: driver(), logger, emailClient }).confirmCreate('tenant.test', 'taylor@example.com')).toBe(false);
    expect(io.output.write).not.toHaveBeenCalled();
  });

  it('reads the verification mail with the driver\'s senders and wording', async () => {
    mocks.read.mockResolvedValue({ kind: 'link', sender: 'no-reply@tenant.test', subject: 'Verify' });
    const verificationEmail = { codePattern: /^code (\d{6})$/, linkPattern: /^verify$/ };
    const since = new Date();
    const services = createAccountServices({ driver: driver({ verificationEmail }), logger, emailClient });
    expect(await services.verificationEmail(since)).toEqual({ kind: 'link', sender: 'no-reply@tenant.test', subject: 'Verify' });
    expect(mocks.read).toHaveBeenCalledWith(
      { senders: ['no-reply@tenant.test'], ...verificationEmail }, since, { client: mailProvider },
    );
  });

  it('asks the candidate when the mail provider cannot be set up', async () => {
    const verificationEmail = { codePattern: /^code (\d{6})$/, linkPattern: /^verify$/ };
    const services = createAccountServices({
      driver: driver({ verificationEmail }), logger, emailClient: async () => { throw new Error('Outlook is not connected'); },
    });
    expect(await services.verificationEmail(new Date())).toEqual({ kind: 'ask-candidate' });
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('asks the candidate when the driver has no wording for its mail', async () => {
    const services = createAccountServices({ driver: driver(), logger, emailClient });
    expect(await services.verificationEmail(new Date())).toEqual({ kind: 'ask-candidate' });
    expect(mocks.read).not.toHaveBeenCalled();
  });
});

describe('the account services of a mock ATS run (R32)', () => {
  const grant = createMockAtsGrant(43_210, 'me@mail.example');

  it('keeps passwords in memory, never the Keychain, shared by the runs of one grant and hidden from logs', async () => {
    const first = createAccountServices({ driver: driver(), logger, emailClient, mock: grant });
    await first.keychain().setPassword('127.0.0.1', 'Generated-1!');
    const addSecret = vi.fn();
    const second = createAccountServices({ driver: driver(), logger: { addSecret }, emailClient, mock: grant });
    expect(await second.keychain().getPassword('127.0.0.1')).toBe('Generated-1!');
    expect(addSecret).toHaveBeenCalledWith('Generated-1!');
    expect(logger.addSecret).toHaveBeenCalledWith('Generated-1!');
    await second.keychain().deletePassword('127.0.0.1');
    expect(await first.keychain().getPassword('127.0.0.1')).toBeNull();
    // Another grant has its own accounts.
    const other = createAccountServices({ driver: driver(), logger, emailClient, mock: createMockAtsGrant(43_211, 'me@mail.example') });
    await first.keychain().setPassword('127.0.0.1', 'Generated-2!');
    expect(await other.keychain().getPassword('127.0.0.1')).toBeNull();
    expect(mocks.keychain).not.toHaveBeenCalled();
  });

  it('reads only the mock\'s own mail, never the driver\'s senders', async () => {
    mocks.read.mockResolvedValue({ kind: 'code', code: 'AB12CD' });
    const since = new Date();
    const services = createAccountServices({
      driver: driver({ verificationEmail: { codePattern: /^code (\d{6})$/ } }), logger, emailClient, mock: grant,
    });
    expect(await services.verificationEmail(since)).toEqual({ kind: 'code', code: 'AB12CD' });
    expect(mocks.read).toHaveBeenCalledWith(mockVerificationPolicy(grant), since, { client: mailProvider });
  });
});
