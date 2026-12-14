/**
 * Job boards (R50). Each spec says what the board's job links look like, which of its paths are
 * outbound redirects to the employer, and which markup means "apply inside the board".
 * Nothing here logs in or reads more than the public job page.
 */
import { aggregators } from "./aggregators.ts";

export interface BoardSpec {
  readonly name: string;
  owns(host: string): boolean;
  /** The canonical public job page, without tracking, or undefined for any other board URL. */
  jobPage(url: URL): URL | undefined;
  /** Applying always happens inside the board (needs its account): no request is made. */
  readonly alwaysInBoard?: true;
  /** The board's own redirect to the employer's site. */
  outbound?(url: URL): boolean;
  /** Markup that offers an in-board apply. */
  readonly inBoard?: RegExp;
  /** Why an always-in-board posting stops, when the board needs saying more than "needs an account" (R53). */
  readonly inBoardDetail?: string;
  /** The board's own class/id marker on its external apply link, besides the shared ones (R53). */
  readonly applyMarker?: RegExp;
  /** A redirect that means the board is challenging the request (consent wall, bot check): never followed. */
  challenge?(url: URL): boolean;
  /**
   * Reads the apply options itself (Google Jobs, Hacker News). They may point at other job boards: employer
   * and ATS links are tried first, and other boards are never followed (R53).
   */
  links?(html: string, page: URL): Iterable<URL>;
  /** What to ask for when the page gives no apply option. */
  readonly noLinkDetail?: string;
}

const id = /^[\w-]+$/;

/** https, same host, the path without a trailing slash, and an optional validated query. */
function canonical(url: URL, path: string, query = ""): URL {
  return new URL(`https://${url.host}${path.replace(/\/$/, "")}${query}`);
}

const domain = (pattern: RegExp) => (host: string) => pattern.test(host);

const r50Boards: readonly BoardSpec[] = [
  {
    name: "Indeed",
    owns: domain(/(?:^|\.)indeed\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/),
    jobPage(url) {
      if (!/^\/(?:m\/)?(?:viewjob|jobs)$|^\/rc\/clk$/.test(url.pathname)) return;
      const key = url.searchParams.get("jk") ?? url.searchParams.get("vjk");
      if (key && id.test(key)) return new URL(`https://${url.host}/viewjob?jk=${key}`);
    },
    outbound: (url) => url.pathname === "/applystart" || url.pathname === "/clk",
    inBoard: /indeedApply|indeed-apply-button/i,
  },
  {
    name: "Glassdoor",
    owns: domain(/(?:^|\.)glassdoor\.[a-z.]+$/),
    jobPage(url) {
      const listing = url.searchParams.get("jl");
      if (listing && /^\d+$/.test(listing) && /^\/(?:job-listing\/[^/]+|Job\/[^/]+\.htm)$/.test(url.pathname)) {
        return canonical(url, url.pathname, `?jl=${listing}`);
      }
    },
    outbound: (url) => url.pathname === "/partner/jobListing.htm",
    inBoard: /easy-?apply/i,
  },
  {
    name: "ZipRecruiter",
    owns: domain(/(?:^|\.)ziprecruiter\.(?:com|co\.uk|ca|de|ie)$/),
    jobPage: (url) =>
      /^\/(?:c\/[^/]+\/Job\/[^/]+|jobs\/[^/]+|k\/[^/]+|ek\/[^/]+)\/?$/.test(url.pathname)
        ? canonical(url, url.pathname)
        : undefined,
    outbound: (url) => /^\/(?:clk|ek\/clk|job\/redirect)(?:\/|$)/.test(url.pathname),
    inBoard: /one-?click-?apply|1-click|quick-?apply/i,
  },
  {
    name: "Dice",
    owns: domain(/(?:^|\.)dice\.com$/),
    jobPage: (url) =>
      /^\/(?:job-detail|jobs\/detail)\/[\w-]+\/?$/.test(url.pathname) ? canonical(url, url.pathname) : undefined,
    inBoard: /easy-?apply/i,
  },
  {
    name: "Built In",
    owns: domain(/(?:^|\.)builtin(?:nyc|la|sf|boston|chicago|austin|colorado|seattle)?\.com$/),
    jobPage: (url) => /^\/job\/[\w-]+\/\d+\/?$/.test(url.pathname) ? canonical(url, url.pathname) : undefined,
    inBoard: /easy-?apply/i,
  },
  {
    name: "Wellfound",
    owns: domain(/(?:^|\.)(?:wellfound|angel)\.(?:com|co)$/),
    jobPage: (url) =>
      /^\/(?:company\/[\w-]+\/)?jobs\/\d+(?:-[\w-]+)?\/?$/.test(url.pathname) ? canonical(url, url.pathname) : undefined,
    alwaysInBoard: true,
  },
  {
    name: "Welcome to the Jungle",
    owns: domain(/(?:^|\.)welcometothejungle\.com$/),
    jobPage: (url) =>
      /^\/(?:[a-z]{2}\/companies\/[\w-]+\/)?jobs\/[\w-]+\/?$/.test(url.pathname) ? canonical(url, url.pathname) : undefined,
    inBoard: /apply-?in-?platform|job_application_button_internal/i,
  },
];

export const boards: readonly BoardSpec[] = [...r50Boards, ...aggregators];

export function boardFor(url: URL): BoardSpec | undefined {
  const host = url.hostname.replace(/\.$/, "");
  return boards.find((board) => board.owns(host));
}
