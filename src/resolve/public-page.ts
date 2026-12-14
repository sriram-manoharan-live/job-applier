import { publicUrl } from "./ats-url.ts";

const entities: ReadonlyMap<string, string> = new Map([
  ["amp", "&"], ["quot", '"'], ["apos", "'"], ["lt", "<"], ["gt", ">"],
]);

function decodeAttribute(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (entity, name: string) => {
    if (!name.startsWith("#")) return entities.get(name.toLowerCase())!;
    const hex = name[1]!.toLowerCase() === "x";
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

/** Read opening tags without executing markup or treating script contents as links. */
export function* elements(html: string, wanted: string): Generator<{ attributes: Map<string, string>; content?: string }> {
  const tags = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|code)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'"<>])*)>([\s\S]*?)(?:<\/\1\s*>|$)|<([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'"<>])*)>/gi;
  for (const tag of html.matchAll(tags)) {
    if ((tag[1] ?? tag[4])?.toLowerCase() !== wanted) continue;
    const attributes = new Map<string, string>();
    for (const match of (tag[2] ?? tag[5]!).matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
      const key = match[1]!.toLowerCase();
      if (!attributes.has(key)) {
        attributes.set(key, decodeAttribute(match[2] ?? match[3] ?? match[4] ?? ""));
      }
    }
    yield { attributes, content: tag[3] };
  }
}

export function greenhouseBoard(html: string, page: URL): string | undefined {
  for (const { attributes: script } of elements(html, "script")) {
    const src = publicUrl(script.get("src") ?? "", page);
    if ((src?.hostname === "boards.greenhouse.io" || src?.hostname === "job-boards.greenhouse.io") &&
        src.pathname === "/embed/job_board/js") {
      const token = src.searchParams.get("for");
      if (token && /^[\w-]+$/.test(token)) return token;
    }
  }
}

export function jobviteCareersite(html: string): string | undefined {
  for (const { attributes: div } of elements(html, "div")) {
    const tenant = div.get("data-careersite");
    if (div.get("class")?.split(/\s+/).includes("jv-careersite") && tenant && /^[\w-]+$/.test(tenant)) {
      return tenant;
    }
  }
}

export function isLinkedIn(url: URL): boolean {
  const host = url.hostname.replace(/\.$/, "");
  return host === "linkedin.com" || host.endsWith(".linkedin.com");
}

function externalApplyUrl(href: string, page: URL): URL | undefined {
  const link = publicUrl(href, page);
  if (!link) return;
  if (!isLinkedIn(link)) return link;
  if (link.pathname === "/redir/redirect" || /^\/jobs\/view\/externalApply\/[^/]+\/?$/.test(link.pathname)) {
    const destination = publicUrl(link.searchParams.get("url") ?? "");
    if (destination && !isLinkedIn(destination)) return destination;
  }
}

export function* linkedInApplyLinks(html: string, page: URL): Generator<URL> {
  for (const { attributes, content } of elements(html, "code")) {
    if (attributes.get("id") !== "applyUrl") continue;
    const payload = /^<!--\s*([\s\S]*?)\s*-->$/.exec(content!.trim());
    if (!payload) continue;
    // The public page serializes the URL as a JSON string in an HTML comment.
    let href = payload[1]!;
    if (href.startsWith('"')) {
      try {
        href = JSON.parse(href) as string;
      } catch {
        continue;
      }
    }
    const link = externalApplyUrl(decodeAttribute(href), page);
    if (link) yield link;
  }
  for (const { attributes: anchor } of elements(html, "a")) {
    const applyLink = anchor.has("data-apply-url") ||
      anchor.get("data-tracking-control-name") === "public_jobs_apply-link-offsite" ||
      anchor.get("class")?.split(/\s+/).includes("apply-button");
    if (!applyLink) continue;
    const href = anchor.get("data-apply-url") ?? anchor.get("href");
    if (!href) continue;
    const link = externalApplyUrl(href, page);
    if (link) yield link;
  }
}

export function isHackajob(url: URL): boolean {
  return url.hostname === "hackajob.com" || url.hostname === "www.hackajob.com";
}

export function isHackajobLogin(url: URL): boolean {
  return isHackajob(url) && url.pathname === "/talent/login" && Boolean(url.searchParams.get("job"));
}

export function linksToHackajobLogin(html: string, page: URL, postingId: string): boolean {
  for (const { attributes: anchor } of elements(html, "a")) {
    const url = publicUrl(anchor.get("href") ?? "", page);
    if (url && isHackajobLogin(url) && url.searchParams.get("job") === postingId) return true;
  }
  return false;
}

/** What the public page says about the posting (its JSON-LD JobPosting), for the tracker. Job data only. */
export interface JobHint { title?: string; company?: string }

const MAX_HINT = 200;
const hintText = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_HINT);
  return text || undefined;
};

function* jsonLdNodes(value: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(value)) {
    for (const item of value) yield* jsonLdNodes(item);
  } else if (value && typeof value === "object") {
    const node = value as Record<string, unknown>;
    yield node;
    if (node["@graph"] !== undefined) yield* jsonLdNodes(node["@graph"]);
  }
}

export function jobPostingHint(html: string): JobHint {
  for (const { attributes, content } of elements(html, "script")) {
    if (attributes.get("type")?.toLowerCase() !== "application/ld+json") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(content!);
    } catch {
      continue;
    }
    for (const node of jsonLdNodes(parsed)) {
      if (node["@type"] !== "JobPosting") continue;
      const organization = node["hiringOrganization"];
      const title = hintText(node["title"]);
      const company = hintText(organization && typeof organization === "object" ? (organization as Record<string, unknown>)["name"] : organization);
      return { ...(title && { title }), ...(company && { company }) };
    }
  }
  return {};
}

const INDEED_REDIRECTS = /^\/(?:applystart|rc\/clk|pagead\/clk)\/?$/;

/**
 * Indeed's "Apply on company site" links: its own outbound redirects, or a marked anchor straight to the employer.
 * A posting without one uses Indeed Apply, inside the board.
 */
export function* indeedApplyLinks(html: string, page: URL): Generator<URL> {
  for (const tag of ["a", "button"]) {
    for (const { attributes } of elements(html, tag)) {
      const href = attributes.get("href") ?? attributes.get("data-href");
      const link = href ? publicUrl(href, page) : null;
      if (!link) continue;
      const label = `${attributes.get("aria-label") ?? ""} ${attributes.get("data-testid") ?? ""}`;
      const onIndeed = link.hostname === page.hostname;
      if (onIndeed ? INDEED_REDIRECTS.test(link.pathname) : /company site|companysite|apply-?button-?external/i.test(label)) yield link;
    }
  }
}
