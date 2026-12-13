export interface InternetMessageHeader {
  name?: unknown;
  value?: unknown;
}

/** Hosts whose Authentication-Results stamp is Microsoft's own receiving server. */
const MICROSOFT_AUTHSERV = /(?:^|\.)(?:outlook\.com|office365\.com|microsoft\.com)$/i;

const firstHeader = (headers: readonly InternetMessageHeader[] | undefined, name: string): string | undefined => {
  const found = headers?.find((header) => typeof header.name === "string" && header.name.toLowerCase() === name);
  return typeof found?.value === "string" ? found.value : undefined;
};

/**
 * The sender address Microsoft's receiving server verified, or undefined.
 *
 * Graph has no verified-sender field, so this reads the topmost `Authentication-Results` header.
 * Exchange stamps that header only on mail it received from outside (anonymously); internal,
 * connector or relayed mail may carry a sender-written one on top. So the message must also carry
 * `X-MS-Exchange-Organization-AuthAs: Anonymous`, which Exchange strips from incoming mail and
 * writes itself, proving the external-receipt path ran. The stamp counts only when it is
 * Microsoft's (no authserv-id, as Exchange Online writes it, or a Microsoft one) and reports
 * `dmarc=pass` with `header.from` equal to the sender's domain plus `compauth=pass`. Lower headers
 * are never read, so a forged one in the message cannot vouch for it.
 *
 * Trust is per domain: a DMARC pass for the sender's domain vouches for the address, as Gmail's
 * verification through Orca does.
 */
export function authenticatedSender(
  headers: readonly InternetMessageHeader[] | undefined,
  sender: string,
): string | undefined {
  if (firstHeader(headers, "x-ms-exchange-organization-authas")?.trim().toLowerCase() !== "anonymous") return undefined;
  const top = firstHeader(headers, "authentication-results");
  if (top === undefined) return undefined;
  const results = top.replace(/\([^()]*\)/g, " ").split(";").map((part) => part.trim());
  // split always yields at least one part.
  const first = results[0] as string;
  if (!first.includes("=") && !MICROSOFT_AUTHSERV.test(first)) return undefined;
  const verdict = (method: string) =>
    results.find((part) => new RegExp(`^${method}\\s*=`, "i").test(part));
  const dmarc = verdict("dmarc");
  const dmarcPass = dmarc?.match(/^dmarc\s*=\s*(\w+)/i)?.[1]?.toLowerCase() === "pass";
  const compauthPass = verdict("compauth")?.match(/^compauth\s*=\s*(\w+)/i)?.[1]?.toLowerCase() === "pass";
  const fromDomain = dmarc?.match(/\bheader\.from\s*=\s*([^\s;]+)/i)?.[1]?.toLowerCase();
  const senderDomain = sender.slice(sender.lastIndexOf("@") + 1).toLowerCase();
  return dmarcPass && compauthPass && fromDomain === senderDomain ? sender : undefined;
}
