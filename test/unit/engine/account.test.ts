import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountServices } from '../../../src/engine/account.ts';
import type { AtsDriver } from '../../../src/types.ts';

const mocks = vi.hoisted(() => ({ keychain: vi.fn(), read: vi.fn() }));
vi.mock('../../../src/secrets/index.ts', () => ({ createTenantKeychain: mocks.keychain }));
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
      expect(io.output.write).toHaveBeenCalledWith(expect.stringMatching(/taylor@example\.com.*terms and privacy notice/));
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
