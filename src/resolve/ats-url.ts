import { adpSpec } from "../drivers/adp/spec.ts";
import { applicantproSpec } from "../drivers/applicantpro/spec.ts";
import { clearcompanySpec } from "../drivers/clearcompany/spec.ts";
import { comeetSpec } from "../drivers/comeet/spec.ts";
import { dayforceSpec } from "../drivers/dayforce/spec.ts";
import { freshteamSpec } from "../drivers/freshteam/spec.ts";
import { greenhouseSpec } from "../drivers/greenhouse/spec.ts";
import { guestSpecs } from "../drivers/guest/specs.ts";
import { leverSpec } from "../drivers/lever/spec.ts";
import { icimsSpec } from "../drivers/icims/spec.ts";
import { manatalSpec } from "../drivers/manatal/spec.ts";
import { paycomSpec } from "../drivers/paycom/spec.ts";
import { paycorSpec } from "../drivers/paycor/spec.ts";
import { specTarget, type AtsSpec } from "../drivers/kit/spec.ts";
import { workableSpec } from "../drivers/workable/spec.ts";
import { paylocitySpec } from "../drivers/paylocity/spec.ts";
import { smartrecruitersSpec } from "../drivers/smartrecruiters/spec.ts";
import { successfactorsSpec } from "../drivers/successfactors/spec.ts";
import { ukgSpec } from "../drivers/ukg/spec.ts";
import { zohorecruitSpec } from "../drivers/zohorecruit/spec.ts";
import type { KnownTarget } from "../types.ts";

const segment = /^[\w-]+$/;

export function publicUrl(input: string | URL, base?: URL): URL | null {
  const url = URL.parse(String(input), base?.href);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username || url.password || url.port) return null;
  // Supported job pages use DNS names. Keep literal addresses and local names out of lookups.
  const host = url.hostname.replace(/\.$/, "");
  if (!host.includes(".") || /^[\d.]+$/.test(host) || /\.(?:localhost|local)$/.test(host)) return null;
  return url;
}

export function greenhouseTarget(host: string, boardToken: string, jobId: string): KnownTarget {
  return greenhouseSpec.urls.target(host, [boardToken, jobId])!;
}

export function jobviteTarget(tenant: string, jobId: string): KnownTarget {
  return { ats: "jobvite", tenant, jobId, applyUrl: `https://jobs.jobvite.com/${tenant}/job/${jobId}/apply` };
}

export function parseWorkdayPosting(hostname: string, path: string) {
  const host = /^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/.exec(hostname);
  if (!host) return;
  const posting = /^\/(?:[a-z]{2,3}-[a-z]{2}\/)?([\w.-]+)\/job\/(.+)$/i.exec(path);
  if (!posting) return;
  const apply = /\/apply(?:\/(?:autofillWithResume|applyManually))?$/.exec(posting[2]!);
  const jobPath = posting[2]!.slice(0, apply?.index ?? posting[2]!.length);
  const jobSegments = jobPath.split("/");
  const slug = jobSegments.at(-1)!;
  const jobId = slug.slice(slug.lastIndexOf("_") + 1);
  if (!segment.test(jobId) || jobSegments.includes("apply") || jobSegments.includes("")) return;
  return { tenant: host[1]!, site: posting[1]!, jobPath, jobId, hasApplySuffix: apply !== null };
}

/** The ATSes whose URL rules are their driver specs (R48, R49, R54). Bullhorn and CEIPAL live on agencies' own domains: no URL rule. */
export const urlSpecs: readonly (AtsSpec & { urls: NonNullable<AtsSpec['urls']> })[] = [
  greenhouseSpec, leverSpec, smartrecruitersSpec, icimsSpec, ukgSpec, adpSpec, paylocitySpec, dayforceSpec, workableSpec, successfactorsSpec, ...guestSpecs,
  zohorecruitSpec, manatalSpec, comeetSpec, freshteamSpec, paycomSpec, paycorSpec, clearcompanySpec, applicantproSpec,
];

/** Pure URL matching for the resolver and ATS detector. */
export function parseAtsUrl(input: string | URL): KnownTarget | undefined {
  const url = publicUrl(input);
  if (!url) return;
  const { hostname, pathname } = url;
  const path = pathname.replace(/\/$/, "");
  for (const spec of urlSpecs) {
    const target = specTarget(spec, hostname, path, url.searchParams);
    if (target) return target;
  }
  if (hostname === "jobs.jobvite.com") {
    const match = /^\/([\w-]+)\/job\/([\w-]+)\/apply$/.exec(path);
    if (match) return jobviteTarget(match[1]!, match[2]!);
  }
  if (hostname === "jobs.ashbyhq.com") {
    const match = /^\/([\w-]+)\/([\w-]+)(?:\/application)?$/.exec(path);
    if (match) {
      const boardToken = match[1]!;
      const jobId = match[2]!;
      return { ats: "ashby", boardToken, jobId, applyUrl: `https://jobs.ashbyhq.com/${boardToken}/${jobId}/application` };
    }
  }
  const posting = parseWorkdayPosting(hostname, path);
  if (!posting) return;
  return {
    ats: "workday",
    tenant: posting.tenant,
    jobId: posting.jobId,
    applyUrl: `https://${hostname}${path}${posting.hasApplySuffix ? "" : "/apply"}`,
  };
}
