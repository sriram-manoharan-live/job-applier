import { NetError, type HttpClient } from "../net/index.ts";
import type { AtsTarget, BlockedReason } from "../types.ts";
import { boardFor, type BoardSpec } from "./boards.ts";
import { detectDestinationAts } from "./destination-ats.ts";
import { parseAtsUrl, publicUrl } from "./ats-url.ts";
import { elements, isLinkedIn } from "./public-page.ts";
import { stripTracking } from "./tracking.ts";

export type ResolveResult =
  | AtsTarget
  | { kind: "blocked"; reason: BlockedReason; detail: string; board?: string }
  | { kind: "unsupported"; destination?: { url: string; ats?: string } };

/** Resolves an employer page that is not on a board. */
export type EmployerResolver = (url: URL, client: HttpClient, fromApplyLink: boolean) => Promise<ResolveResult>;

const maxApplyCandidates = 5;
const externalMarker = /external|company-?site|employer-?site|offsite|apply-?(?:on|at)-?(?:company|employer)/i;
const unwrapParams = ["url", "q", "dest", "destination", "redirect", "redirectUrl", "target"];
const loginPath = /(?:^|\/)(?:log-?in|sign-?in|sign-?up|register|auth|account|sso)(?:[/.]|$)/i;
/** Apply options read from one page: at most this many are looked at. */
const maxOptions = 20;

export const needsEmployerLink = {
  kind: "blocked", reason: "needs-employer-link", detail: "Provide the employer's application URL.",
} as const;

function loginRequired(board: BoardSpec): ResolveResult {
  return {
    kind: "blocked",
    reason: "login-required",
    board: board.name,
    detail: board.inBoardDetail ??
      `Applying on ${board.name} needs a ${board.name} account. Apply there yourself (assisted mode helps) or provide the employer's application URL.`,
  };
}

const challenged = {
  kind: "blocked", reason: "challenge", detail: "The site blocked the public request.",
} as const;

/** A link that leaves job boards entirely: the only kind that can be an employer's application. */
const foreign = (url: URL): boolean => !isLinkedIn(url) && !boardFor(url);

function* applyLinks(html: string, page: URL, board: BoardSpec): Generator<URL> {
  for (const { attributes: anchor } of elements(html, "a")) {
    const marker = ["class", "id", "data-testid", "data-test", "data-tn-element"]
      .map((name) => anchor.get(name) ?? "").join(" ");
    const href = anchor.get("data-apply-url") ?? anchor.get("href");
    const marked = externalMarker.test(marker) || board.applyMarker?.test(marker) === true;
    if (!href || !(anchor.has("data-apply-url") || marked)) continue;
    const link = publicUrl(href, page);
    if (!link) continue;
    if (!boardFor(link)) {
      if (!isLinkedIn(link)) yield link;
      continue;
    }
    if (!board.owns(link.hostname) || !board.outbound?.(link)) continue;
    yield unwrap(link) ?? link;
  }
}

/** The destination is often a parameter of the board's own redirect: read it without a request. */
function unwrap(link: URL): URL | undefined {
  return unwrapParams.map((name) => publicUrl(link.searchParams.get(name) ?? "")).find(
    (candidate): candidate is URL => candidate !== null && foreign(candidate),
  );
}

/** The board (or LinkedIn) a link belongs to, for naming it. */
const boardName = (url: URL): string | undefined => isLinkedIn(url) ? "LinkedIn" : boardFor(url)?.name;

/**
 * Apply options in the order they are tried: a supported ATS first, then any employer site. Links to other job
 * boards are never followed (that would be a second board page fetch); they are only named.
 */
function rankOptions(options: Iterable<URL>, board: BoardSpec): { ranked: URL[]; elsewhere: string[] } {
  const ats: URL[] = [];
  const employers: URL[] = [];
  const elsewhere = new Set<string>();
  let looked = 0;
  for (const option of options) {
    if (++looked > maxOptions) break;
    const link = stripTracking(option);
    const other = boardName(link);
    if (!other) (parseAtsUrl(link) ? ats : employers).push(link);
    else if (other !== board.name) elsewhere.add(other);
  }
  return { ranked: [...ats, ...employers], elsewhere: [...elsewhere] };
}

/**
 * Follow the board's own redirect only until it leaves the board. The employer's page is not
 * fetched here and no board page body is read.
 */
async function leaveBoard(link: URL, board: BoardSpec, client: HttpClient): Promise<URL | undefined> {
  let left: URL | undefined;
  let challenge: URL | undefined;
  await client.get(link, {
    credentials: "omit", publicOnly: true, retry429: false,
    followRedirect(next) {
      if (board.challenge?.(next)) {
        challenge = next;
        return false;
      }
      if (board.owns(next.hostname)) return !loginPath.test(next.pathname) && publicUrl(next) !== null;
      left = publicUrl(next) ?? undefined;
      return false;
    },
  });
  if (challenge) throw new NetError("blocked:challenge", { url: challenge.href });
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
  if (!page) return board.outbound?.(url) ? await resolveOutbound(url, board, client, employer) : needsEmployerLink;
  if (board.alwaysInBoard) return loginRequired(board);
  let loginRedirect = false;
  let challenge = false;
  let left: URL | undefined;
  const { response, finalUrl } = await client.get(page, {
    credentials: "omit", publicOnly: true, retry429: false,
    followRedirect(next) {
      if (board.challenge?.(next)) {
        challenge = true;
        return false;
      }
      if (board.owns(next.hostname)) {
        loginRedirect = loginPath.test(next.pathname);
        return !loginRedirect && publicUrl(next) !== null;
      }
      left = publicUrl(next) ?? undefined;
      return false;
    },
  });
  if (challenge) return challenged;
  if (loginRedirect || response.status === 401 || response.status === 403) return loginRequired(board);
  let links: Iterable<URL>;
  let html = "";
  if (left && foreign(left)) {
    links = [left];
  } else {
    if (!response.ok) return needsEmployerLink;
    html = await response.text();
    if (hasPasswordField(html)) return loginRequired(board);
    if (board.links) return await resolveOptions(board.links(html, new URL(finalUrl)), board, client, employer);
    links = applyLinks(html, new URL(finalUrl), board);
  }
  const { result, destination } = await resolveCandidates(links, client, employer, board);
  if (result) return result;
  if (destination) return unsupportedAt(destination);
  return board.inBoard?.test(html) || /"directApply"\s*:\s*true/.test(html) ? loginRequired(board) : needsEmployerLink;
}

function unsupportedAt(destination: URL): ResolveResult {
  return { kind: "unsupported", destination: { url: destination.href, ats: detectDestinationAts(destination) } };
}

/** Apply options a board lists itself (Google Jobs, Hacker News): employer and ATS links only, best first. */
async function resolveOptions(
  options: Iterable<URL>, board: BoardSpec, client: HttpClient, employer: EmployerResolver,
): Promise<ResolveResult> {
  const { ranked, elsewhere } = rankOptions(options, board);
  const { result, destination } = await resolveCandidates(ranked, client, employer);
  if (result) return result;
  if (destination) return unsupportedAt(destination);
  if (elsewhere.length > 0) {
    return {
      ...needsEmployerLink,
      detail: `${board.name} lists this job only on other job boards (${elsewhere.join(", ")}). ` +
        "Run apply on that board's link, or provide the employer's application URL.",
    };
  }
  return board.noLinkDetail ? { ...needsEmployerLink, detail: board.noLinkDetail } : needsEmployerLink;
}

/**
 * The link given is the board's own outbound redirect (Adzuna /land/ad, Jooble /away, Remote OK /l): no board
 * page is read. A destination in the link is used without a request; otherwise the redirect is followed only
 * until it leaves the board.
 */
async function resolveOutbound(
  url: URL, board: BoardSpec, client: HttpClient, employer: EmployerResolver,
): Promise<ResolveResult> {
  const { result, destination } = await resolveCandidates([unwrap(url) ?? url], client, employer, board);
  if (result) return result;
  return destination ? unsupportedAt(destination) : needsEmployerLink;
}

function hasPasswordField(html: string): boolean {
  for (const { attributes } of elements(html, "input")) {
    if (attributes.get("type")?.toLowerCase() === "password") return true;
  }
  return false;
}
