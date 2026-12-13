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
    ...fetchOption(deps),
    ...(deps.logger ? { logger: deps.logger } : {}),
  });
}

const fetchOption = (deps: MailProviderDeps) => (deps.fetch ? { fetch: deps.fetch } : {});

function outlookProvider(auth: OutlookAuth, deps: MailProviderDeps): MailProvider {
  return createOutlookMailClient({
    getAccessToken: (forceRefresh) => auth.getAccessToken(forceRefresh),
    ...fetchOption(deps),
  });
}

/** The configured provider: Gmail (default) or Outlook. */
export function createMailProvider(mail: MailConfig, deps: MailProviderDeps = {}): MailProvider {
  if (mail.provider === "gmail") return createGmailProvider(deps.orca ?? createOrcaGmailClient(), deps.wallNow);
  return outlookProvider(outlookAuthFor(mail, deps), deps);
}

/**
 * The provider `mail.provider` in `~/.job-applier/config.json` names (Gmail when unset).
 * Outlook without a stored sign-in fails here, so the candidate is asked for the code at once
 * instead of after a poll window of searches that can never succeed.
 */
export async function configuredMailProvider(
  home: string = resolveHomeRoot(),
  deps: MailProviderDeps = {},
): Promise<MailProvider> {
  const { mail } = await loadConfig(home);
  if (mail.provider === "gmail") return createMailProvider(mail, deps);
  const auth = outlookAuthFor(mail, deps);
  // A token, not just a cached account: an expired, revoked or widened sign-in fails here, so the
  // candidate is asked for the code at once instead of after a poll window of failing searches.
  await auth.getAccessToken();
  return outlookProvider(auth, deps);
}
