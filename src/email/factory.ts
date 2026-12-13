import { loadConfig, type MailConfig } from "../config/index.ts";
import { resolveHomeRoot } from "../home/layout.ts";
import type { Logger } from "../log/index.ts";
import { createKeychainSecret, type KeychainSecret } from "../secrets/index.ts";
import { createGmailProvider } from "./gmail.ts";
import { createOrcaGmailClient, type OrcaGmailClient } from "./orca.ts";
import {
  createOutlookAuth,
  createOutlookMailClient,
  OUTLOOK_KEYCHAIN_SERVICE,
  type Fetch,
  type OutlookAuth,
} from "./outlook/index.ts";
import type { MailProvider } from "./provider.ts";

export interface MailProviderDeps {
  orca?: OrcaGmailClient;
  secret?: KeychainSecret;
  fetch?: Fetch;
  logger?: Pick<Logger, "addSecret">;
  wallNow?: () => number;
}

/** Outlook sign-in for the configured app registration; tokens live in the Keychain. */
export function outlookAuthFor(mail: MailConfig, deps: MailProviderDeps = {}): OutlookAuth {
  if (!mail.outlook) {
    throw new Error("Outlook needs an app registration: set mail.outlook.clientId in config.json");
  }
  return createOutlookAuth({
    clientId: mail.outlook.clientId,
    tenant: mail.outlook.tenant,
    secret: deps.secret ?? createKeychainSecret(OUTLOOK_KEYCHAIN_SERVICE),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.logger ? { logger: deps.logger } : {}),
  });
}

/** The configured provider: Gmail (default) or Outlook. */
export function createMailProvider(mail: MailConfig, deps: MailProviderDeps = {}): MailProvider {
  if (mail.provider === "gmail") return createGmailProvider(deps.orca ?? createOrcaGmailClient(), deps.wallNow);
  const auth = outlookAuthFor(mail, deps);
  return createOutlookMailClient({
    getAccessToken: (forceRefresh) => auth.getAccessToken(forceRefresh),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
}

/** The provider `mail.provider` in `~/.job-applier/config.json` names (Gmail when unset). */
export async function configuredMailProvider(
  home: string = resolveHomeRoot(),
  deps: MailProviderDeps = {},
): Promise<MailProvider> {
  return createMailProvider((await loadConfig(home)).mail, deps);
}
