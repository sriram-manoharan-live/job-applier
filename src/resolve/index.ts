import { defaultHttpClient, isBlockedChallenge, type HttpClient } from "../net/index.ts";
import { BOARDS, boardOf, canonicalJobUrl, isBoardLogin, type BoardName } from "../boards/index.ts";
import type { AtsTarget, BlockedReason } from "../types.ts";
import { greenhouseTarget, jobviteTarget, parseAtsUrl, publicUrl } from "./ats-url.ts";
import {
  greenhouseBoard, indeedApplyLinks, isHackajob, isHackajobLogin, isLinkedIn, jobPostingHint, jobviteCareersite,
  linkedInApplyLinks, linksToHackajobLogin, type JobHint,
} from "./public-page.ts";

export { parseAtsUrl } from "./ats-url.ts";

export type ResolveResult =
  | AtsTarget
  | BlockedResult
  | { kind: "unsupported" };

export interface BlockedResult {
  kind: "blocked";
  reason: BlockedReason;
  detail: string;
  /** R52: the job board the posting is on, so the candidate can be offered assisted mode. */
  board?: BoardName;
  /** What the board's public page says about the posting (title, company), when it was fetched. */
  job?: JobHint;
}

const unsupported = { kind: "unsupported" } as const;
const needsEmployerLink = {
  kind: "blocked", reason: "needs-employer-link", detail: "Provide the employer's application URL.",
} as const;
const loginRequired = {
  kind: "blocked", reason: "login-required", detail: "hackajob requires login. Provide the employer's application URL.",
} as const;
const maxApplyCandidates = 5;

/** R52: a posting the candidate applies to inside the board, never through this tool. */
function inBoard(board: BoardName, job: JobHint = {}): BlockedResult {
  return {
    kind: "blocked", reason: "in-board-apply", board, job,
    detail: `${BOARDS[board].label} only takes this application inside the board. Apply there yourself; assisted mode helps.`,
  };
}

function boardLogin(board: BoardName): BlockedResult {
  return {
    kind: "blocked", reason: "login-required", board, job: {},
    detail: `${BOARDS[board].label} asks you to sign in to see this posting. Apply there yourself; assisted mode helps.`,
  };
}

function embeddedJob(url: URL): { ats: "greenhouse" | "jobvite"; id: string } | undefined {
  const greenhouseId = url.searchParams.get("gh_jid");
  if (greenhouseId && /^\d+$/.test(greenhouseId)) return { ats: "greenhouse", id: greenhouseId };
  const jobvite = /^job\/([\w-]+)\/apply$/.exec(url.searchParams.get("p") ?? "");
  if (jobvite) return { ats: "jobvite", id: jobvite[1]! };
}

function resolveKnownUrl(url: URL): AtsTarget | typeof loginRequired | undefined {
  return isHackajobLogin(url) ? loginRequired : parseAtsUrl(url);
}

async function resolveEmployer(url: URL, client: HttpClient, fromApplyLink = false): Promise<ResolveResult> {
  const known = resolveKnownUrl(url);
  if (known) return known;
  const posting = isHackajob(url) ? /^\/job\/([^/]+)\/?$/.exec(url.pathname)?.[1] : undefined;
  const uuid = posting?.match(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?=-|$)/i)?.[0];
  const postingId = uuid ?? posting;
  let job = embeddedJob(url);
  if (!job && !postingId && !fromApplyLink) return unsupported;

  let hostname = url.hostname;
  let redirectResult: ReturnType<typeof resolveKnownUrl>;
  const { response, finalUrl } = await client.get(url, {
    credentials: "omit",
    publicOnly: true,
    followRedirect(next) {
      if (isLinkedIn(next) || isBoardLogin(next) || !publicUrl(next)) return false;
      redirectResult = resolveKnownUrl(next);
      if (redirectResult) {
        if (redirectResult === loginRequired && postingId && next.searchParams.get("job") !== postingId) {
          redirectResult = undefined;
        }
        return false;
      }
      // Keep the most recent query marker only while following the same host.
      job = embeddedJob(next) ?? (next.hostname === hostname ? job : undefined);
      hostname = next.hostname;
      return true;
    },
  });
  if (redirectResult) return redirectResult;
  if (!response.ok) return unsupported;
  const page = new URL(finalUrl);
  const html = await response.text();
  if (postingId && linksToHackajobLogin(html, page, postingId)) return loginRequired;
  if (job?.ats === "greenhouse") {
    const board = greenhouseBoard(html, page);
    if (board) return greenhouseTarget("job-boards.greenhouse.io", board, job.id);
  }
  if (job?.ats === "jobvite") {
    const tenant = jobviteCareersite(html);
    if (tenant) return jobviteTarget(tenant, job.id);
  }
  return unsupported;
}

/** Tries a board page's "Apply on company site" links in turn: the first supported ATS (or block) wins. */
async function firstEmployer(links: Iterable<URL>, client: HttpClient): Promise<ResolveResult | undefined> {
  const seen = new Set<string>();
  for (const external of links) {
    external.hash = "";
    if (seen.has(external.href)) continue;
    seen.add(external.href);
    const result = await resolveEmployer(external, client, true);
    if (!("kind" in result) || result.kind !== "unsupported") return result;
    if (seen.size >= maxApplyCandidates) break;
  }
  return undefined;
}

async function resolveLinkedIn(url: URL, client: HttpClient): Promise<ResolveResult> {
  if (!/^\/jobs\/view\/[^/]+\/?$/.test(url.pathname)) return needsEmployerLink;
  url.protocol = "https:";
  url.search = "";
  url.hash = "";
  const { response } = await client.get(url, {
    credentials: "omit", followRedirect: () => false, retry429: false, publicOnly: true,
  });
  // A redirect away from a public job page is the sign-in wall.
  if (response.status >= 300 && response.status < 400) return boardLogin("linkedin");
  if (!response.ok) return needsEmployerLink;
  const html = await response.text();
  return await firstEmployer(linkedInApplyLinks(html, url), client) ?? inBoard("linkedin", jobPostingHint(html));
}

async function resolveIndeed(input: URL, client: HttpClient): Promise<ResolveResult> {
  // The posting's own ID only (`jk`): no tracking parameters go back to the board.
  const url = new URL(canonicalJobUrl(input));
  const { response, finalUrl } = await client.get(url, {
    credentials: "omit", retry429: false, publicOnly: true,
    followRedirect: (next) => boardOf(next) === "indeed" && !isBoardLogin(next),
  });
  if (response.status >= 300 && response.status < 400) return boardLogin("indeed");
  if (!response.ok) return inBoard("indeed");
  const html = await response.text();
  return await firstEmployer(indeedApplyLinks(html, new URL(finalUrl)), client) ?? inBoard("indeed", jobPostingHint(html));
}

export async function resolve(input: string | URL, client: HttpClient = defaultHttpClient()): Promise<ResolveResult> {
  const url = publicUrl(input);
  if (!url) return unsupported;
  const board = boardOf(url);
  try {
    // R52: only LinkedIn and Indeed pages are fetched, once each, to look for "Apply on company site". The other
    // boards' postings are applied to inside the board, so nothing is requested from them.
    if (board === "linkedin") return await resolveLinkedIn(url, client);
    if (board === "indeed") return await resolveIndeed(url, client);
    if (board) return inBoard(board);
    return await resolveEmployer(url, client);
  } catch (error) {
    if (isBlockedChallenge(error)) {
      return {
        kind: "blocked", reason: "challenge", detail: "The site blocked the public request.",
        ...(board && { board, job: {} }),
      };
    }
    throw error;
  }
}
