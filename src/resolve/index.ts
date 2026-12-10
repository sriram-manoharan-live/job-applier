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

function resolveKnownUrl(url: URL): AtsTarget | typeof loginRequired | undefined {
  return isHackajobLogin(url) ? loginRequired : parseAtsUrl(url);
}

async function resolveEmployer(url: URL, client: HttpClient, fromApplyLink = false): Promise<ResolveResult> {
  const known = resolveKnownUrl(url);
  if (known) return known;
  const job = embeddedJob(url);
  const hackajob = isHackajob(url) && /^\/job\/[^/]+\/?$/.test(url.pathname);
  if (!job && !hackajob && !fromApplyLink) return unsupported;

  let redirectResult: ReturnType<typeof resolveKnownUrl>;
  const { response, finalUrl } = await client.get(url, {
    credentials: "omit",
    publicOnly: true,
    followRedirect(next) {
      if (isLinkedIn(next) || !publicUrl(next)) return false;
      redirectResult = resolveKnownUrl(next);
      return !redirectResult;
    },
  });
  if (redirectResult) return redirectResult;
  if (!response.ok) return unsupported;
  const page = new URL(finalUrl);
  const html = await response.text();
  if (hackajob && linksToHackajobLogin(html, page)) return loginRequired;
  // A different host must supply its own job ID alongside the embed marker.
  const embedded = embeddedJob(page) ?? (page.hostname === url.hostname ? job : undefined);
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
      url.protocol = "https:";
      url.search = "";
      url.hash = "";
      const { response } = await client.get(url, {
        credentials: "omit", followRedirect: () => false, retry429: false, publicOnly: true,
      });
      if (!response.ok) return needsEmployerLink;
      const external = linkedInApplyLink(await response.text(), url);
      if (!external) return needsEmployerLink;
      const result = await resolveEmployer(external, client, true);
      return "kind" in result && result.kind === "unsupported" ? needsEmployerLink : result;
    }
    return await resolveEmployer(url, client);
  } catch (error) {
    if (isBlockedChallenge(error)) {
      return { kind: "blocked", reason: "challenge", detail: "The site blocked the public request." };
    }
    throw error;
  }
}
