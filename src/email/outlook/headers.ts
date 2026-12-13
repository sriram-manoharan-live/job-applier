export interface InternetMessageHeader {
  name?: unknown;
  value?: unknown;
}

/** Hosts whose Authentication-Results stamp is Microsoft's own receiving server. */
const MICROSOFT_AUTHSERV = /(?:^|\.)(?:outlook\.com|office365\.com|microsoft\.com)$/i;

/**
 * The sender address Microsoft's receiving server verified, or undefined.
 *
 * Graph has no verified-sender field, so this reads the topmost `Authentication-Results` header:
 * Exchange Online stamps it on receipt above anything the sender wrote. It counts only when it is
 * Microsoft's (no authserv-id, as Exchange Online writes it, or a Microsoft one) and reports
 * `dmarc=pass` with `header.from` equal to the sender's domain. Lower headers are never read, so
 * a forged one in the message cannot vouch for it.
 */
export function authenticatedSender(
  headers: readonly InternetMessageHeader[] | undefined,
  sender: string,
): string | undefined {
  const top = headers?.find((header) =>
    typeof header.name === "string" && header.name.toLowerCase() === "authentication-results");
  if (typeof top?.value !== "string") return undefined;
  const results = top.value.replace(/\([^()]*\)/g, " ").split(";").map((part) => part.trim());
  // split always yields at least one part.
  const first = results[0] as string;
  if (!first.includes("=") && !MICROSOFT_AUTHSERV.test(first)) return undefined;
  const dmarc = results.find((part) => /^dmarc\s*=/i.test(part));
  const verdict = dmarc?.match(/^dmarc\s*=\s*(\w+)/i)?.[1]?.toLowerCase();
  const fromDomain = dmarc?.match(/\bheader\.from\s*=\s*([^\s;]+)/i)?.[1]?.toLowerCase();
  const senderDomain = sender.slice(sender.lastIndexOf("@") + 1).toLowerCase();
  return verdict === "pass" && fromDomain === senderDomain ? sender : undefined;
}
