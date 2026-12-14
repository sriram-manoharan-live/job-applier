/**
 * More job boards and aggregators (R53): the same rules as R50. Only the board's public job page is
 * read, once; only public redirects and public "apply on the employer's site" links are followed.
 * Handshake and USAJobs always need the candidate's own account (USAJobs signs in through login.gov,
 * which this tool never automates), so nothing is requested from them at all.
 */
import type { BoardSpec } from "./boards.ts";
import { publicUrl } from "./ats-url.ts";
import { elements } from "./public-page.ts";

const domain = (pattern: RegExp) => (host: string) => pattern.test(host);
const path = (pattern: RegExp) => (url: URL) => pattern.test(url.pathname);
const canonical = (url: URL, query = "") => new URL(`https://${url.host}${url.pathname.replace(/\/$/, "")}${query}`);
const pageAt = (pattern: RegExp) => (url: URL) => pattern.test(url.pathname) ? canonical(url) : undefined;

/** Google search parameters that name the jobs panel and the posting; everything else is dropped. */
const googleParams = ["q", "ibp", "htidocid", "hl"];

/** Google wraps outbound links as /url?q=… (or url=…). */
function googleDestination(href: string, page: URL): URL | undefined {
  const link = publicUrl(href, page);
  if (!link) return;
  if (!google.owns(link.hostname) || link.pathname !== "/url") return link;
  return publicUrl(link.searchParams.get("q") ?? link.searchParams.get("url") ?? "") ?? undefined;
}

/** The "Apply on …" options of a Google jobs panel: anchors titled or labelled as an apply option. */
function* googleApplyOptions(html: string, page: URL): Generator<URL> {
  for (const { attributes } of elements(html, "a")) {
    const label = `${attributes.get("title") ?? ""} ${attributes.get("aria-label") ?? ""}`.trim();
    const href = attributes.get("href");
    if (!href || !(/^apply\b/i.test(label) || attributes.has("data-apply-option"))) continue;
    const destination = googleDestination(href, page);
    if (destination) yield destination;
  }
}

/**
 * Hacker News: only the outbound links in the focused comment (the item the link names), never its
 * replies or the rest of the "Who is hiring" thread. A story item has no comment text: nothing.
 */
function* hackerNewsCommentLinks(html: string, page: URL): Generator<URL> {
  const item = html.search(/<table[^>]*class=["']?fatitem/i);
  if (item < 0) return;
  const focused = html.slice(item);
  const tree = focused.search(/class=["']?comment-tree/i);
  const region = tree < 0 ? focused : focused.slice(0, tree);
  const start = region.search(/class=["']?commtext/i);
  if (start < 0) return;
  const comment = region.slice(start);
  for (const { attributes } of elements(comment, "a")) {
    const link = publicUrl(attributes.get("href") ?? "", page);
    if (link) yield link;
  }
}

const google: BoardSpec = {
  name: "Google Jobs",
  owns: domain(/^(?:www\.)?google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/),
  jobPage(url) {
    if (url.pathname !== "/search" || !/(?:^|[;,])htl;jobs(?:$|[;,])/.test(url.searchParams.get("ibp") ?? "")) return;
    const kept = new URLSearchParams();
    for (const name of googleParams) {
      const value = url.searchParams.get(name);
      if (value) kept.set(name, value);
    }
    return new URL(`https://${url.host}/search?${kept.toString()}`);
  },
  outbound: path(/^\/url$/),
  challenge: (url) => /^consent\.google\./.test(url.hostname) || (google.owns(url.hostname) && url.pathname.startsWith("/sorry")),
  links: googleApplyOptions,
};

export const aggregators: readonly BoardSpec[] = [
  {
    name: "Monster",
    owns: domain(/(?:^|\.)monster\.(?:com|[a-z]{2}|co\.uk|com\.[a-z]{2})$/),
    jobPage: pageAt(/^\/job-openings\/[\w-]+\/?$/),
    outbound: path(/^\/job-openings\/[\w-]+\/apply\/?$/),
    inBoard: /quick-?apply|speed-?apply|apply-?on-?monster/i,
  },
  {
    name: "CareerBuilder",
    owns: domain(/(?:^|\.)careerbuilder\.(?:com|ca|co\.uk)$/),
    jobPage: pageAt(/^\/job\/[\w-]+\/?$/),
    outbound: path(/^\/job\/[\w-]+\/(?:apply|external-apply)\/?$/),
    inBoard: /easy-?apply|quick-?apply/i,
  },
  {
    name: "SimplyHired",
    owns: domain(/(?:^|\.)simplyhired\.(?:com|ca|co\.uk|com\.au|de|fr)$/),
    jobPage: pageAt(/^\/job\/[\w-]+\/?$/),
    outbound: path(/^\/(?:job\/[\w-]+\/apply|redirect)\/?$/),
    inBoard: /indeed-?apply|apply-?with-?indeed|quick-?apply/i,
  },
  {
    name: "Handshake",
    owns: domain(/(?:^|\.)joinhandshake\.(?:com|co\.uk)$/),
    jobPage: pageAt(/^\/(?:stu\/)?(?:jobs|job-search)\/\d+\/?$/),
    alwaysInBoard: true,
    inBoardDetail: "Handshake applications need your own student Handshake account. Apply there yourself (assisted mode helps).",
  },
  {
    name: "USAJobs",
    owns: domain(/(?:^|\.)usajobs\.gov$/),
    jobPage: pageAt(/^\/(?:job|GetJob\/ViewDetails)\/\d+\/?$/i),
    alwaysInBoard: true,
    inBoardDetail: "USAJobs applications need your USAJobs account, which signs in through login.gov. " +
      "This tool never automates login.gov. Apply there yourself (assisted mode helps).",
  },
  google,
  {
    name: "Adzuna",
    owns: domain(/(?:^|\.)adzuna\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/),
    jobPage: pageAt(/^\/details\/\d+\/?$/),
    outbound: path(/^\/land\/ad\/\d+\/?$/),
    inBoard: /easy-?apply|apply-?on-?adzuna/i,
  },
  {
    name: "Jooble",
    owns: domain(/(?:^|\.)jooble\.org$/),
    jobPage: pageAt(/^\/desc\/-?\d+\/?$/),
    outbound: path(/^\/away\/-?\d+\/?$/),
    inBoard: /easy-?apply|apply-?on-?jooble/i,
  },
  {
    name: "Remote OK",
    owns: domain(/(?:^|\.)remoteok\.(?:com|io)$/),
    jobPage: pageAt(/^\/remote-jobs\/[\w-]+\/?$/),
    outbound: path(/^\/l\/\d+\/?$/),
    applyMarker: /action-apply/i,
  },
  {
    name: "We Work Remotely",
    owns: domain(/(?:^|\.)weworkremotely\.com$/),
    jobPage: pageAt(/^\/(?:remote-jobs|listings)\/[\w-]+\/?$/),
    applyMarker: /job-cta|apply-?button/i,
  },
  {
    name: "Hacker News",
    owns: domain(/^news\.ycombinator\.com$/),
    jobPage(url) {
      const id = url.searchParams.get("id");
      if (url.pathname === "/item" && id && /^\d+$/.test(id)) return new URL(`https://${url.host}/item?id=${id}`);
    },
    links: hackerNewsCommentLinks,
    noLinkDetail: "Link the Hacker News comment that names the job (not the whole thread), or provide the employer's application URL.",
  },
];
