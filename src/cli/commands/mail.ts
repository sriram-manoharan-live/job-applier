import { loadConfig, saveMailProvider } from '../../config/index.ts';
import { outlookAuthFor, type MailProviderId } from '../../email/index.ts';
import { OutlookNotConnectedError, type OutlookAuth } from '../../email/outlook/index.ts';
import type { MailConfig } from '../../config/index.ts';
import { ensureHome, resolveHomeRoot } from '../../home/layout.ts';
import type { CommandContext, CommandHandler, CommandOutcome } from './types.ts';

export interface MailCommandDeps {
  home?: () => Promise<string>;
  outlookAuth?: (mail: MailConfig) => OutlookAuth;
}

const PROVIDERS = new Set<MailProviderId>(['gmail', 'outlook']);

/** `apply mail` arguments: `status` or `connect gmail|outlook`. */
export function validMailArgs(args: string[]): boolean {
  if (args.length === 1) return args[0] === 'status';
  return args.length === 2 && args[0] === 'connect' && PROVIDERS.has(args[1] as MailProviderId);
}

/** Gmail's sign-in belongs to Orca, so only Outlook reports `connected`. */
const done = (provider: MailProviderId, connected: boolean | undefined, message: string): CommandOutcome =>
  ({ kind: 'review', step: 'mail', mail: { provider, ...(connected === undefined ? {} : { connected }) }, message });

/**
 * R40: which mailbox verification codes are read from. Outlook signs in with the device-code flow
 * (Mail.Read only) and keeps its tokens in the Keychain; Gmail uses Orca's Google connector.
 */
export function createMailCommand({
  home = async () => (await ensureHome(resolveHomeRoot())).root,
  outlookAuth = (mail) => outlookAuthFor(mail),
}: MailCommandDeps = {}): CommandHandler {
  const connect = async (context: CommandContext, root: string, provider: MailProviderId): Promise<CommandOutcome> => {
    const { mail } = await loadConfig(root);
    if (provider === 'gmail') {
      await saveMailProvider(root, 'gmail');
      return done('gmail', undefined, 'Verification codes are now read from Gmail through Orca\'s Google connector.');
    }
    // The account address is not repeated: CLI output never carries the candidate's details.
    await outlookAuth(mail).connect((instructions) => context.io.output.write(`${instructions}\n`));
    await saveMailProvider(root, 'outlook');
    return done('outlook', true, 'Outlook connected with read-only mail access. Verification codes are now read from Outlook.');
  };

  const status = async (root: string): Promise<CommandOutcome> => {
    const { mail } = await loadConfig(root);
    if (mail.provider === 'gmail') {
      return done('gmail', undefined, 'Mail provider: Gmail, through Orca\'s Google connector.');
    }
    if (!mail.outlook) {
      return done('outlook', false, 'Mail provider: Outlook, not set up. Set mail.outlook.clientId in config.json, then run `apply mail connect outlook`.');
    }
    const auth = outlookAuth(mail);
    if (!(await auth.status()).connected) {
      return done('outlook', false, 'Mail provider: Outlook, not connected. Run `apply mail connect outlook`.');
    }
    // A cached account is not enough: the sign-in may have expired, been revoked or widened.
    const unusable = await auth.getAccessToken().then(() => undefined, (error: unknown) => error);
    if (unusable instanceof OutlookNotConnectedError) {
      return done('outlook', false, `Mail provider: Outlook, not usable. ${unusable.message}`);
    }
    if (unusable) throw unusable;
    return done('outlook', true, 'Mail provider: Outlook, connected with read-only mail access.');
  };

  return async (context) => {
    const root = await home();
    const [action, provider] = context.args;
    return action === 'connect' ? connect(context, root, provider as MailProviderId) : status(root);
  };
}

export const mailCommand = createMailCommand();
