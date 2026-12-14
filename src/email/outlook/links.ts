import { defaultTreeAdapter as tree, parse, type DefaultTreeAdapterTypes as Html } from "parse5";
import type { MailLink } from "../provider.ts";

const MAX_LINKS = 100;
const MAX_TEXT_CHARS = 500;

const isElement = (node: Html.Node): node is Html.Element => tree.isElementNode(node);

const absoluteWebUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

/** Text of every descendant text node, in document order, whitespace collapsed. */
const textOf = (anchor: Html.Element): string => {
  const parts: string[] = [];
  const stack: Html.Node[] = [...anchor.childNodes].reverse();
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (tree.isTextNode(node)) parts.push(node.value);
    else if (isElement(node)) stack.push(...[...node.childNodes].reverse());
  }
  return parts.join("").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_CHARS);
};

/**
 * Absolute http(s) links of an HTML mail body: the href as written and the anchor text. Pure and in memory:
 * the markup is parsed, never rendered or fetched, and only `{ url, text }` leave this function. The walk is
 * iterative so deeply nested hostile mail cannot overflow the stack.
 */
export function linksFromHtml(html: string): MailLink[] {
  const links: MailLink[] = [];
  const stack: Html.Node[] = [parse(html)];
  for (let node = stack.pop(); node && links.length < MAX_LINKS; node = stack.pop()) {
    if (!("childNodes" in node)) continue;
    if (isElement(node) && node.tagName === "a") {
      const href = node.attrs.find((attribute) => attribute.name === "href")?.value.trim();
      if (href && absoluteWebUrl(href)) {
        const text = textOf(node);
        links.push({ url: href, ...(text ? { text } : {}) });
      }
    }
    stack.push(...[...node.childNodes].reverse());
  }
  return links;
}
