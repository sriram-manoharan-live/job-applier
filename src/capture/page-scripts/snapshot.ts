/**
 * The sanitiser runs inside the page, which v8 Node coverage cannot measure (see CONTRIBUTING.md);
 * test/integration/capture.test.ts exercises it. It works on an inert copy of the document, so the
 * live page is never changed and the copy loads nothing.
 */
import type { Frame } from 'playwright';

interface Attribute { name: string; value: string }
interface PageNode {
  nodeType: number;
  childNodes: ArrayLike<PageNode>;
  removeChild(child: PageNode): void;
}
interface PageElement extends PageNode {
  localName: string;
  attributes: ArrayLike<Attribute>;
  textContent: string;
  outerHTML: string;
  content?: PageNode;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelector(selector: string): PageElement | null;
}
interface PageDocument {
  documentElement: PageElement;
  implementation: { createHTMLDocument(): { importNode(node: PageElement, deep: boolean): PageElement } };
}

export function snapshotFrame(frame: Frame): Promise<string> {
  return frame.evaluate(() => {
    const page = globalThis as unknown as {
      document: PageDocument;
      location: { protocol: string; origin: string; pathname: string };
    };
    const root = page.document.implementation.createHTMLDocument().importNode(page.document.documentElement, true);

    const urlAttributes = ['href', 'src', 'action', 'formaction', 'poster', 'data', 'cite', 'background', 'xlink:href', 'longdesc', 'manifest'];
    const bare = (url: string) => url.split(/[?#]/)[0]!;
    const cleanUrl = (url: string) => {
      const trimmed = url.trim();
      const parsed = URL.parse(trimmed, 'https://capture.invalid/');
      if (parsed?.protocol === 'data:') return 'data:,';
      if (parsed?.protocol !== 'http:' && parsed?.protocol !== 'https:') return '#';
      if (parsed.username || parsed.password) return parsed.origin + parsed.pathname;
      return bare(trimmed);
    };
    const cleanSrcset = (value: string) => value.split(/(\s+)/).map((part) => {
      if (/^\s*$|^\d+(\.\d+)?[wx],?$/.test(part)) return part;
      const url = part.replace(/,+$/, '');
      return cleanUrl(url) + part.slice(url.length);
    }).join('');
    const cleanCss = (css: string) => css.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi,
      (_match, quote: string, url: string) => `url(${quote}${cleanUrl(url)}${quote})`);
    // Widgets that render a selection outside any form control (chips, pills, chosen file names).
    const selectionDisplay = /(^|[-_ ])(pill|chips?|selected-?item|single-?value|multi-?value|file-?name|resume-?name)($|[-_ ])/i;

    const dropped = (element: PageElement) => {
      const name = element.localName;
      if (name === 'script' || name === 'noscript' || name === 'base') return true;
      const rel = element.getAttribute('rel')?.toLowerCase();
      if (name === 'link' && (rel === 'modulepreload' ||
        (rel === 'preload' && element.getAttribute('as')?.toLowerCase() === 'script'))) return true;
      if (name !== 'meta') return false;
      return element.getAttribute('http-equiv')?.toLowerCase() === 'refresh' ||
        /csrf|token|nonce/i.test(`${element.getAttribute('name')} ${element.getAttribute('property')}`);
    };

    const clean = (element: PageElement) => {
      const name = element.localName;
      for (const { name: attribute, value } of Array.from(element.attributes)) {
        const lower = attribute.toLowerCase();
        if (lower.startsWith('on') || ['srcdoc', 'nonce', 'integrity', 'ping'].includes(lower)) {
          element.removeAttribute(attribute);
        } else if (urlAttributes.includes(lower)) element.setAttribute(attribute, cleanUrl(value));
        else if (lower === 'srcset' || lower === 'imagesrcset') {
          // A data URL can include commas and payload text that resembles another candidate.
          if (/(?:^|[\s,])data:/i.test(value)) element.removeAttribute(attribute);
          else element.setAttribute(attribute, cleanSrcset(value));
        } else if (lower === 'style') element.setAttribute(attribute, cleanCss(value));
        // data-href and the like.
        else if (/^\s*(https?:)?\/\/|^\//i.test(value)) element.setAttribute(attribute, cleanUrl(value));
      }
      if (name === 'input') {
        element.removeAttribute('checked');
        element.removeAttribute('value');
      }
      if (name === 'option') element.removeAttribute('selected');
      for (const state of ['aria-checked', 'aria-pressed']) {
        if (element.getAttribute(state) !== null) element.setAttribute(state, 'false');
      }
      if (element.getAttribute('role') === 'option' && element.getAttribute('aria-selected') !== null) {
        element.setAttribute('aria-selected', 'false');
      }
      element.removeAttribute('aria-valuenow');
      element.removeAttribute('aria-valuetext');
      const editable = element.getAttribute('contenteditable');
      const chosen = ['data-testid', 'data-automation-id', 'class', 'id']
        .some((key) => selectionDisplay.test(element.getAttribute(key) ?? ''));
      if (name === 'textarea' || (editable !== null && editable !== 'false') ||
        (chosen && !element.querySelector('input, select, textarea'))) element.textContent = '';
      if (name === 'style') element.textContent = cleanCss(element.textContent);
    };

    const walk = (node: PageNode) => {
      for (const child of Array.from(node.childNodes)) {
        const element = child as PageElement;
        // Comments can hold server-rendered state.
        if (child.nodeType === 8 || (child.nodeType === 1 && dropped(element))) node.removeChild(child);
        else if (child.nodeType === 1) {
          clean(element);
          walk(element.localName === 'template' ? element.content! : element);
        }
      }
    };
    clean(root);
    walk(root);
    const { protocol, origin, pathname } = page.location;
    const source = protocol === 'http:' || protocol === 'https:'
      ? `${origin}${pathname}`.replaceAll('--', '%2D%2D')
      : 'embedded document';
    // Keep URLs as fixture reference material without loading their resources on preview.
    const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`;
    return `<!doctype html>\n<!-- job-applier capture: ${source} -->\n${policy}\n${root.outerHTML}\n`;
  });
}
