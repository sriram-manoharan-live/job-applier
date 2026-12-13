export {
  checkedQuery,
  MailReadError,
  SAFE_DOMAIN,
  senderInDomain,
  type MailLink,
  type MailMessage,
  type MailProvider,
  type MailProviderId,
  type MailQuery,
} from "./provider.ts";
export { createGmailProvider, gmailQuery } from "./gmail.ts";
export { configuredMailProvider, createMailProvider, outlookAuthFor, type MailProviderDeps } from "./factory.ts";
export { createOrcaGmailClient, OrcaReadError, type OrcaGmailClient, type OrcaMessage } from "./orca.ts";
export {
  readVerificationCode,
  type EmailCodeResult,
  type ReaderOptions,
  type VerificationEmailConfig,
} from "./reader.ts";
export {
  parseVerificationEmailPolicies,
  loadVerificationEmailPolicies,
  readVerificationCodeFor,
  readVerificationCodeForConfiguredPair,
  type VerificationEmailPolicies,
} from "./policy.ts";
