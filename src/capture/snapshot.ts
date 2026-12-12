import { defaultTreeAdapter as tree, parse, serialize, type DefaultTreeAdapterTypes as Html } from 'parse5';

const urlAttributes = new Set([
  'href', 'src', 'action', 'formaction', 'poster', 'data', 'cite', 'background', 'longdesc', 'manifest',
  'data-url', 'data-href', 'data-src', 'data-action', 'data-formaction', 'data-poster',
]);
const removedAttributes = new Set(['srcdoc', 'nonce', 'integrity', 'ping', 'attributionsrc', 'style', 'aria-valuenow', 'aria-valuetext']);
const svgUrlAttributes = new Set(['fill', 'stroke', 'filter', 'clip-path', 'mask', 'cursor', 'marker', 'marker-start', 'marker-mid', 'marker-end']);
const removedElements = new Set(['script', 'noscript', 'base', 'style']);
const removedLinks = new Set(['stylesheet', 'modulepreload', 'prefetch', 'preconnect', 'dns-prefetch', 'prerender']);
const controls = new Set(['input', 'select', 'textarea']);
const selectionDisplay = /(^|[-_ ])(pill|chips?|selected-?item|single-?value|multi-?value|file-?name|resume-?name)($|[-_ ])/i;
const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'">`;

const attr = (element: Html.Element, name: string) => element.attrs.find((item) => item.name === name)?.value;

function cleanUrl(value: string): string {
  const trimmed = value.trim();
  const parsed = URL.parse(trimmed, 'https://capture.invalid/');
  if (parsed?.protocol === 'data:') return 'data:,';
  if (parsed?.protocol !== 'http:' && parsed?.protocol !== 'https:') return '#';
  if (parsed.username || parsed.password) return parsed.origin + parsed.pathname;
  return trimmed.split(/[?#]/)[0]!;
}

function cleanSrcset(value: string): string {
  return value.split(/(\s+)/).map((part) => {
    if (/^\s*$|^\d+(\.\d+)?[wx],?$/.test(part)) return part;
    const url = part.replace(/,+$/, '');
    return cleanUrl(url) + part.slice(url.length);
  }).join('');
}

function drop(element: Html.Element): boolean {
  const tag = element.tagName;
  if (removedElements.has(tag)) return true;
  if (tag === 'link') {
    const rel = (attr(element, 'rel') ?? '').toLowerCase().split(/\s+/);
    return rel.some((value) => removedLinks.has(value)) ||
      (rel.includes('preload') && attr(element, 'as')?.toLowerCase() === 'script');
  }
  return tag === 'meta' && (
    ['refresh', 'content-security-policy'].includes(attr(element, 'http-equiv')?.toLowerCase() ?? '') ||
    /csrf|token|nonce/i.test(`${attr(element, 'name')} ${attr(element, 'property')}`)
  );
}

function containsControl(parent: Html.ParentNode): boolean {
  return parent.childNodes.some((node) => tree.isElementNode(node) &&
    (controls.has(node.tagName) || containsControl(node)));
}

function clean(element: Html.Element): void {
  const tag = element.tagName;
  const editable = attr(element, 'contenteditable');
  const chosen = ['data-testid', 'data-automation-id', 'class', 'id']
    .some((name) => selectionDisplay.test(attr(element, name) ?? ''));
  const isOption = tag === 'option' || attr(element, 'role') === 'option';

  element.attrs = element.attrs.filter((attribute) => {
    const { name, value } = attribute;
    if (name.startsWith('on') || removedAttributes.has(name) ||
      (svgUrlAttributes.has(name) && value.includes('(')) ||
      (controls.has(tag) && name === 'value') ||
      (tag === 'input' && name === 'checked') ||
      (tag === 'option' && name === 'selected')) return false;

    if (name === 'srcset' || name === 'imagesrcset') {
      if (/(?:^|[\s,])data:/i.test(value)) return false;
      attribute.value = cleanSrcset(value);
    } else if (urlAttributes.has(name) || /^\s*(https?:)?\//i.test(value)) {
      attribute.value = cleanUrl(value);
    } else if (name === 'aria-checked' || name === 'aria-pressed' || (name === 'aria-selected' && isOption)) {
      attribute.value = 'false';
    }
    return true;
  });

  if (tag === 'textarea' || (editable !== undefined && editable.toLowerCase() !== 'false') ||
    (chosen && !containsControl(element))) element.childNodes = [];
}

function sanitize(parent: Html.ParentNode): void {
  parent.childNodes = parent.childNodes.filter((node) => {
    if (tree.isCommentNode(node)) return false;
    if (!tree.isElementNode(node)) return true;
    if (drop(node)) return false;
    clean(node);
    sanitize('content' in node ? node.content : node);
    return true;
  });
}

/** Parse captured markup in Node so the job page cannot override the sanitizer's DOM methods. */
export function sanitizeSnapshot(html: string, address: string, skipEmptyBlank = false): string | undefined {
  const document = parse(html);
  sanitize(document);
  if (skipEmptyBlank && address === 'about:blank') {
    const root = document.childNodes.find(tree.isElementNode)!;
    const body = root.childNodes.find((node): node is Html.Element => tree.isElementNode(node) && node.tagName === 'body');
    if (!body?.childNodes.some((node) => tree.isElementNode(node) || (tree.isTextNode(node) && node.value.trim()))) {
      return undefined;
    }
  }
  const url = URL.parse(address);
  const source = url?.protocol === 'http:' || url?.protocol === 'https:'
    ? `${url.origin}${url.pathname}`.replaceAll('--', '%2D%2D')
    : 'embedded document';
  const markup = serialize(document);
  const withoutDoctype = markup.replace(/^<!DOCTYPE html>/i, '');
  return `<!doctype html>\n<!-- job-applier capture: ${source} -->\n${policy}\n${withoutDoctype}\n`;
}
