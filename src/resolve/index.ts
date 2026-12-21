import { defaultHttpClient, isBlockedChallenge, type HttpClient } from "../net/index.ts";
import type { AtsTarget } from "../types.ts";
import { needsEmployerLink, resolveBoard, resolveCandidates, type ResolveResult } from "./board.ts";
import { teamtailor } from "../drivers/guest/specs.ts";
import { boardFor } from "./boards.ts";
import { greenhouseTarget, jobviteTarget, parseAtsUrl, publicUrl } from "./ats-url.ts";
import {
  elements, greenhouseBoard, isHackajob, isHackajobLogin, isLinkedIn, jobviteCareersite,
  linkedInApplyLinks, linksToHackajobLogin,
} from "./public-page.ts";

export { parseAtsUrl } from "./ats-url.ts";

export type { ResolveResult } from "./board.ts";

const unsupported = { kind: "unsupported" } as const;
const loginRequired = {
  kind: "blocked", reason: "login-required", detail: "hackajob requires login. Provide the employer's application URL.",
} as const;

function embeddedJob(url: URL): { ats: "greenhouse" | "jobvite"; id: string } | undefined {
  const greenhouseId = url.searchParams.get("gh_jid");
  if (greenhouseId && /^\d+$/.test(greenhouseId)) return { ats: "greenhouse", id: greenhouseId };
  const jobvite = /^job\/([\w-]+)\/apply$/.exec(url.searchParams.get("p") ?? "");
  if (jobvite) return { ats: "jobvite", id: jobvite[1]! };
}

/** Government and identity sign-in services (login.gov, ID.me): never requested, never automated (R53). */
const identityLogin = {
  kind: "blocked", reason: "login-required",
  detail: "This application signs in through login.gov or ID.me, which this tool never automates. Apply there yourself.",
} as const;

export function isIdentityProvider(url: URL): boolean {
  return /(?:^|\.)(?:login\.gov|id\.me)$/.test(url.hostname.replace(/\.$/, ""));
}

function resolveKnownUrl(url: URL): AtsTarget | typeof loginRequired | typeof identityLogin | undefined {
  if (isIdentityProvider(url)) return identityLogin;
  return isHackajobLogin(url) ? loginRequired : parseAtsUrl(url);
}

async function resolveEmployer(url: URL, client: HttpClient, fromApplyLink = false): Promise<ResolveResult> {
  const known = resolveKnownUrl(url);
  if (known) return known;
  const posting = isHackajob(url) ? /^\/job\/([^/]+)\/?$/.exec(url.pathname)?.[1] : undefined;
  const uuid = posting?.match(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?=-|$)/i)?.[0];
  const postingId = uuid ?? posting;
  let job = embeddedJob(url);
  const careerPage = teamtailor.urls.path.test(url.pathname.replace(/\/$/, ""));
  if (!careerPage && !job && !postingId && !fromApplyLink) return unsupported;

  let hostname = url.hostname;
  let redirectResult: ReturnType<typeof resolveKnownUrl>;
  const { response, finalUrl } = await client.get(url, {
    credentials: "omit",
    publicOnly: true,
    followRedirect(next) {
      if (isLinkedIn(next) || !publicUrl(next)) return false;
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
  // On a custom domain a jobs path alone is ambiguous. Require Teamtailor's form or career site controller.
  const match = teamtailor.urls.path.exec(page.pathname.replace(/\/$/, ""));
  if (match && [...elements(html, "form"), ...elements(html, "body")].some(({ attributes }) =>
    /(?:^|\s)careersite--(?:ready|form|job-application|jobs)(?:\s|$)/.test(attributes.get("data-controller") ?? ""))) {
    return teamtailor.urls.target(page.hostname, match.slice(1), page.searchParams)!;
  }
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

export async function resolve(input: string | URL, client: HttpClient = defaultHttpClient()): Promise<ResolveResult> {
  const url = publicUrl(input);
  if (!url) return unsupported;
  try {
    if (isLinkedIn(url)) {
      if (!/^\/jobs\/view\/[^/]+\/?$/.test(url.pathname)) return needsEmployerLink;
      url.protocol = "https:";
      url.search = "";
      url.hash = "";
      const { response } = await client.get(url, {
        credentials: "omit", followRedirect: () => false, retry429: false, publicOnly: true,
      });
      if (!response.ok) return needsEmployerLink;
      const { result } = await resolveCandidates(linkedInApplyLinks(await response.text(), url), client, resolveEmployer);
      if (result) return result;
      return needsEmployerLink;
    }
    const board = boardFor(url);
    if (board) return await resolveBoard(url, board, client, resolveEmployer);
    return await resolveEmployer(url, client);
  } catch (error) {
    if (isBlockedChallenge(error)) {
      return { kind: "blocked", reason: "challenge", detail: "The site blocked the public request." };
    }
    throw error;
  }
}
