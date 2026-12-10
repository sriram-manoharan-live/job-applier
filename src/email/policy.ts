import {
  readVerificationCode,
  type EmailCodeResult,
  type ReaderOptions,
  type VerificationEmailConfig,
} from "./reader.ts";

export type VerificationEmailPolicies = Readonly<Record<string, VerificationEmailConfig>>;

const SAFE_SENDER = /^[A-Za-z0-9](?:[A-Za-z0-9._+-]{0,62}[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

/** Parse deployment-provided JSON policies; no sender is trusted unless explicitly configured. */
export function parseVerificationEmailPolicies(serialized: string): VerificationEmailPolicies {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized) as unknown;
  } catch {
    throw new Error("Invalid verification email policy configuration");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid verification email policy configuration");
  }
  const policies: Record<string, VerificationEmailConfig> = {};
  for (const [rawKey, rawPolicy] of Object.entries(parsed)) {
    const key = rawKey.trim().toLowerCase();
    const separator = key.indexOf(":");
    if (separator < 1 || separator === key.length - 1 || rawPolicy === null || typeof rawPolicy !== "object" || Array.isArray(rawPolicy)) {
      throw new Error("Invalid verification email policy configuration");
    }
    const value = rawPolicy as Record<string, unknown>;
    if (
      !Array.isArray(value.senders) ||
      !value.senders.every((sender) => typeof sender === "string" && SAFE_SENDER.test(sender)) ||
      typeof value.codePattern !== "string" ||
      !value.codePattern.startsWith("^") ||
      !value.codePattern.endsWith("$") ||
      (value.linkPattern !== undefined && (typeof value.linkPattern !== "string" || !value.linkPattern.startsWith("^") || !value.linkPattern.endsWith("$")))
    ) throw new Error("Invalid verification email policy configuration");
    try {
      const codePattern = new RegExp(value.codePattern);
      const linkPattern = typeof value.linkPattern === "string" ? new RegExp(value.linkPattern) : undefined;
      policies[key] = {
        senders: value.senders as string[],
        codePattern,
        ...(linkPattern ? { linkPattern } : {}),
      };
    } catch {
      throw new Error("Invalid verification email policy configuration");
    }
  }
  return policies;
}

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
