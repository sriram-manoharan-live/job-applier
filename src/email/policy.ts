import {
  readVerificationCode,
  type EmailCodeResult,
  type ReaderOptions,
  type VerificationEmailConfig,
} from "./reader.ts";

export type VerificationEmailPolicies = Readonly<Record<string, VerificationEmailConfig>>;

/** Resolve a trusted policy configured for this ATS and employer; unknown pairs fail closed. */
export function readVerificationCodeFor(
  ats: string,
  employer: string,
  policies: VerificationEmailPolicies,
  triggeringTimestamp: number | Date,
  options: ReaderOptions,
): Promise<EmailCodeResult> {
  const key = `${ats.trim().toLowerCase()}:${employer.trim().toLowerCase()}`;
  const policy = policies[key];
  if (!policy) return Promise.resolve({ kind: "ask-candidate" });
  return readVerificationCode(policy, triggeringTimestamp, options);
}
