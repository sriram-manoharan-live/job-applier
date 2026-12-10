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
function* elements(html: string, wanted: string): Generator<Map<string, string>> {
  const tags = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b((?:"[^"]*"|'[^']*'|[^'">])*)>[\s\S]*?(?:<\/\1\s*>|$)|<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  for (const tag of html.matchAll(tags)) {
    if ((tag[1] ?? tag[3])?.toLowerCase() !== wanted) continue;
    const attributes = new Map<string, string>();
    for (const match of (tag[2] ?? tag[4]!).matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
      const key = match[1]!.toLowerCase();
      if (!attributes.has(key)) {
        attributes.set(key, decodeAttribute(match[2] ?? match[3] ?? match[4] ?? ""));
      }
    }
    yield attributes;
  }
}

export function greenhouseBoard(html: string, page: URL): string | undefined {
  for (const script of elements(html, "script")) {
    const src = publicUrl(script.get("src") ?? "", page);
    if ((src?.hostname === "boards.greenhouse.io" || src?.hostname === "job-boards.greenhouse.io") &&
        src.pathname === "/embed/job_board/js") {
      const token = src.searchParams.get("for");
      if (token && /^[\w-]+$/.test(token)) return token;
    }
  }
}

export function jobviteCareersite(html: string): string | undefined {
  for (const div of elements(html, "div")) {
    const tenant = div.get("data-careersite");
    if (div.get("class")?.split(/\s+/).includes("jv-careersite") && tenant && /^[\w-]+$/.test(tenant)) {
      return tenant;
    }
  }
}

export function isLinkedIn(url: URL): boolean {
  return url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com");
}

export function linkedInApplyLink(html: string, page: URL): URL | undefined {
  for (const anchor of elements(html, "a")) {
    const href = anchor.get("data-apply-url") ?? anchor.get("href");
    if (!href) continue;
    const link = publicUrl(href, page);
    if (!link) continue;
    // LinkedIn exposes some external links through a public outbound URL.
    if (isLinkedIn(link) && link.pathname === "/redir/redirect") {
      const destination = publicUrl(link.searchParams.get("url") ?? "");
      if (destination && !isLinkedIn(destination)) return destination;
    }
    const applyLink = anchor.has("data-apply-url") ||
      anchor.get("class")?.split(/\s+/).some((name) => name === "apply-button" || name === "topcard__link");
    if (applyLink && !isLinkedIn(link)) return link;
  }
}

export function isHackajob(url: URL): boolean {
  return url.hostname === "hackajob.com" || url.hostname === "www.hackajob.com";
}

export function isHackajobLogin(url: URL): boolean {
  return isHackajob(url) && url.pathname === "/talent/login" && Boolean(url.searchParams.get("job"));
}

export function linksToHackajobLogin(html: string, page: URL): boolean {
  for (const anchor of elements(html, "a")) {
    const url = publicUrl(anchor.get("href") ?? "", page);
    if (url && isHackajobLogin(url)) return true;
  }
  return false;
}
