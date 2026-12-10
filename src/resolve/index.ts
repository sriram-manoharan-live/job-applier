import { defaultHttpClient, isBlockedChallenge, type HttpClient } from "../net/index.ts";
import type { AtsTarget, BlockedReason } from "../types.ts";
import { greenhouseTarget, jobviteTarget, parseAtsUrl, publicUrl } from "./ats-url.ts";
import {
  greenhouseBoard, isHackajob, isHackajobLogin, isLinkedIn, jobviteCareersite,
  linkedInApplyLink, linksToHackajobLogin,
} from "./public-page.ts";

export { parseAtsUrl } from "./ats-url.ts";

export type ResolveResult =
  | AtsTarget
  | { kind: "blocked"; reason: BlockedReason; detail: string }
  | { kind: "unsupported" };

const unsupported = { kind: "unsupported" } as const;
const needsEmployerLink = {
  kind: "blocked", reason: "needs-employer-link", detail: "Provide the employer's application URL.",
} as const;
const loginRequired = {
  kind: "blocked", reason: "login-required", detail: "hackajob requires login. Provide the employer's application URL.",
} as const;

function embeddedJob(url: URL): { ats: "greenhouse" | "jobvite"; id: string } | undefined {
  const greenhouseId = url.searchParams.get("gh_jid");
  if (greenhouseId && /^\d+$/.test(greenhouseId)) return { ats: "greenhouse", id: greenhouseId };
  const jobvite = /^job\/([\w-]+)\/apply$/.exec(url.searchParams.get("p") ?? "");
  if (jobvite) return { ats: "jobvite", id: jobvite[1]! };
}

async function resolveEmployer(url: URL, client: HttpClient): Promise<ResolveResult> {
  const target = parseAtsUrl(url);
  if (target) return target;
  if (isHackajobLogin(url)) return loginRequired;
  const job = embeddedJob(url);
  const hackajob = isHackajob(url) && /^\/job\/[^/]+\/?$/.test(url.pathname);
  if (!job && !hackajob) return unsupported;

  let hackajobLogin = false;
  const { response, finalUrl } = await client.get(url, {
    credentials: "omit",
    followRedirect(next) {
      hackajobLogin = isHackajobLogin(next);
      return !hackajobLogin && !isLinkedIn(next) && publicUrl(next) !== null;
    },
  });
  if (hackajobLogin) return loginRequired;
  const page = new URL(finalUrl);
  if (!response.ok) return unsupported;
  const redirectedTarget = parseAtsUrl(page);
  if (redirectedTarget) return redirectedTarget;
  const html = await response.text();
  if (hackajob && linksToHackajobLogin(html, page)) return loginRequired;
  const embedded = embeddedJob(page) ?? job;
  if (embedded?.ats === "greenhouse") {
    const board = greenhouseBoard(html, page);
    if (board) return greenhouseTarget("job-boards.greenhouse.io", board, embedded.id);
  }
  if (embedded?.ats === "jobvite") {
    const tenant = jobviteCareersite(html);
    if (tenant) return jobviteTarget(tenant, embedded.id);
  }
  return unsupported;
}

export async function resolve(input: string | URL, client: HttpClient = defaultHttpClient()): Promise<ResolveResult> {
  const url = publicUrl(input);
  if (!url) return unsupported;
  try {
    if (isLinkedIn(url)) {
      if (!/^\/jobs\/view\/[^/]+\/?$/.test(url.pathname)) return needsEmployerLink;
      const { response } = await client.get(url, {
        credentials: "omit", followRedirect: () => false, retry429: false,
      });
      if (!response.ok) return needsEmployerLink;
      const external = linkedInApplyLink(await response.text(), url);
      return external ? await resolveEmployer(external, client) : needsEmployerLink;
    }
    return await resolveEmployer(url, client);
  } catch (error) {
    if (isBlockedChallenge(error)) {
      return { kind: "blocked", reason: "challenge", detail: "The site blocked the public request." };
    }
    throw error;
  }
}
