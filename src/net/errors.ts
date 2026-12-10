import { sanitizeUrl } from "../log/url.ts";
import type { BlockedReason } from "../types.ts";

export type NetErrorCode =
  | "blocked:challenge"
  | "too-many-redirects"
  | "bad-redirect"
  | "bad-url"
  | "body-too-large";

export interface NetErrorDetails {
  url: string;
  status?: number;
  hops?: readonly string[];
}

/** A typed request failure. URLs are stored without query strings, so it is safe to log. */
export class NetError extends Error {
  readonly code: NetErrorCode;
  /** Set for challenges, so callers can map straight to a blocked step result. */
  readonly reason: BlockedReason | undefined;
  readonly url: string;
  readonly status: number | undefined;
  readonly hops: string[];

  constructor(code: NetErrorCode, details: NetErrorDetails) {
    const url = sanitizeUrl(details.url);
    super(`${code}: ${url}`);
    this.name = "NetError";
    this.code = code;
    this.reason = code === "blocked:challenge" ? "challenge" : undefined;
    this.url = url;
    this.status = details.status;
    this.hops = (details.hops ?? []).map(sanitizeUrl);
  }
}

export function isBlockedChallenge(err: unknown): err is NetError {
  return err instanceof NetError && err.code === "blocked:challenge";
}
