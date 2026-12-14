import type { HttpClient } from "../net/index.ts";
import type { AtsTarget, BlockedReason } from "../types.ts";
import { boardFor, type BoardSpec } from "./boards.ts";
import { detectDestinationAts } from "./destination-ats.ts";
import { publicUrl } from "./ats-url.ts";
import { elements, isLinkedIn } from "./public-page.ts";
import { stripTracking } from "./tracking.ts";

export type ResolveResult =
  | AtsTarget
  | { kind: "blocked"; reason: BlockedReason; detail: string }
  | { kind: "unsupported"; destination?: { url: string; ats?: string } };

/** Resolves an employer page that is not on a board. */
export type EmployerResolver = (url: URL, client: HttpClient, fromApplyLink: boolean) => Promise<ResolveResult>;

const maxApplyCandidates = 5;
const externalMarker = /external|company-?site|employer-?site|offsite|apply-?(?:on|at)-?(?:company|employer)/i;
const unwrapParams = ["url", "dest", "destination", "redirect", "redirectUrl", "target"];
const loginPath = /(?:^|\/)(?:log-?in|sign-?in|sign-?up|register|auth|account)(?:[/.]|$)/i;

export const needsEmployerLink = {
  kind: "blocked", reason: "needs-employer-link", detail: "Provide the employer's application URL.",
} as const;

function loginRequired(board: BoardSpec): ResolveResult {
  return {
    kind: "blocked",
    reason: "login-required",
    detail: `Applying on ${board.name} needs a ${board.name} account. Provide the employer's application URL.`,
  };
}

/** A link that leaves job boards entirely: the only kind that can be an employer's application. */
const foreign = (url: URL): boolean => !isLinkedIn(url) && !boardFor(url);

function* applyLinks(html: string, page: URL, board: BoardSpec): Generator<URL> {
  for (const { attributes: anchor } of elements(html, "a")) {
    const marker = ["class", "id", "data-testid", "data-test", "data-tn-element"]
      .map((name) => anchor.get(name) ?? "").join(" ");
    const href = anchor.get("data-apply-url") ?? anchor.get("href");
    if (!href || !(anchor.has("data-apply-url") || externalMarker.test(marker))) continue;
    const link = publicUrl(href, page);
    if (!link) continue;
    if (!boardFor(link)) {
      if (!isLinkedIn(link)) yield link;
      continue;
    }
    if (!board.owns(link.hostname) || !board.outbound?.(link)) continue;
    // The destination is often a parameter of the board's own redirect: read it without a request.
    const wrapped = unwrapParams.map((name) => publicUrl(link.searchParams.get(name) ?? "")).find(
      (candidate) => candidate && foreign(candidate),
    );
    yield wrapped ?? link;
  }
}

/**
 * Follow the board's own redirect only until it leaves the board. The employer's page is not
 * fetched here and no board page body is read.
 */
async function leaveBoard(link: URL, board: BoardSpec, client: HttpClient): Promise<URL | undefined> {
  let left: URL | undefined;
  await client.get(link, {
    credentials: "omit", publicOnly: true, retry429: false,
    followRedirect(next) {
      if (board.owns(next.hostname)) return !loginPath.test(next.pathname) && publicUrl(next) !== null;
      left = publicUrl(next) ?? undefined;
      return false;
    },
  });
  return left && foreign(left) ? stripTracking(left) : undefined;
}

export interface CandidateOutcome {
  result?: ResolveResult;
  /** The first employer link that led nowhere supported. */
  destination?: URL;
}

/** Try distinct employer links in order, up to a small bound, until one resolves or blocks. */
export async function resolveCandidates(
  links: Iterable<URL>, client: HttpClient, employer: EmployerResolver, board?: BoardSpec,
): Promise<CandidateOutcome> {
  const seen = new Set<string>();
  let destination: URL | undefined;
  for (const raw of links) {
    const link = stripTracking(raw);
    if (seen.has(link.href)) continue;
    seen.add(link.href);
    const landing = board?.owns(link.hostname) ? await leaveBoard(link, board, client) : link;
    if (landing) {
      const result = await employer(landing, client, true);
      if (!("kind" in result) || result.kind !== "unsupported") return { result };
      destination ??= landing;
    }
    if (seen.size >= maxApplyCandidates) break;
  }
  return { destination };
}

/**
 * One public fetch of the board's job page (no cookies, no login, no retry against a challenge).
 * An external "apply on company site" link is followed to the employer's ATS; in-board apply or a
 * login wall stops and asks for the employer's link.
 */
export async function resolveBoard(
  url: URL, board: BoardSpec, client: HttpClient, employer: EmployerResolver,
): Promise<ResolveResult> {
  const page = board.jobPage(url);
  if (!page) return needsEmployerLink;
  if (board.alwaysInBoard) return loginRequired(board);
  let loginRedirect = false;
  let left: URL | undefined;
  const { response, finalUrl } = await client.get(page, {
    credentials: "omit", publicOnly: true, retry429: false,
    followRedirect(next) {
      if (board.owns(next.hostname)) {
        loginRedirect = loginPath.test(next.pathname);
        return !loginRedirect && publicUrl(next) !== null;
      }
      left = publicUrl(next) ?? undefined;
      return false;
    },
  });
  if (loginRedirect || response.status === 401 || response.status === 403) return loginRequired(board);
  let links: Iterable<URL>;
  let html = "";
  if (left && foreign(left)) {
    links = [left];
  } else {
    if (!response.ok) return needsEmployerLink;
    html = await response.text();
    if (hasPasswordField(html)) return loginRequired(board);
    links = applyLinks(html, new URL(finalUrl), board);
  }
  const { result, destination } = await resolveCandidates(links, client, employer, board);
  if (result) return result;
  if (destination) {
    return { kind: "unsupported", destination: { url: destination.href, ats: detectDestinationAts(destination) } };
  }
  return board.inBoard?.test(html) || /"directApply"\s*:\s*true/.test(html) ? loginRequired(board) : needsEmployerLink;
}

function hasPasswordField(html: string): boolean {
  for (const { attributes } of elements(html, "input")) {
    if (attributes.get("type")?.toLowerCase() === "password") return true;
  }
  return false;
}
