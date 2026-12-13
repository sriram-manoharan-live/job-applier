import type { Frame, Page } from 'playwright';
import type { PageSnapshot } from '../identify.ts';

/** The attribute the snapshot numbers each button with, so the walker can find it again. */
export const buttonAttribute = 'data-sf-button';
/** The attribute that marks an error as seen before the last click. */
export const staleAttribute = 'data-sf-stale';

/**
 * Reads the page in the browser: its heading, step indicator, markers, field names, buttons,
 * errors and spinners. Values are never read. With `markStale`, every error showing now is marked,
 * so the answer to the next click is told apart from the last one's.
 */
export function readPage(root: Page | Frame, markStale = false): Promise<PageSnapshot> {
  return root.evaluate(([buttonAttr, staleAttr, mark]) => {
    interface Node {
      tagName: string;
      id: string;
      textContent: string | null;
      innerText?: string;
      hidden?: boolean;
      disabled?: boolean;
      type?: string;
      getAttribute(name: string): string | null;
      setAttribute(name: string, value: string): void;
      closest(selector: string): Node | null;
      querySelector(selector: string): Node | null;
      querySelectorAll(selector: string): ArrayLike<Node>;
      getClientRects(): ArrayLike<unknown>;
      checkVisibility?(options?: Record<string, boolean>): boolean;
    }
    const doc = (globalThis as unknown as { document: Node & { body: Node; getElementById(id: string): Node | null } }).document;
    const href = (globalThis as unknown as { location: { href: string } }).location.href;
    const all = (selector: string, from: Node = doc) => Array.from(from.querySelectorAll(selector));
    const visible = (node: Node) => (node.checkVisibility
      ? node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      : node.getClientRects().length > 0) && !node.closest('[hidden], [aria-hidden="true"]');
    const text = (node: Node | null | undefined) => (node?.innerText ?? node?.textContent ?? '').replace(/\s+/g, ' ').trim();
    // A name may come from hidden text (as ARIA allows); a message must show: a hidden template is no complaint.
    const byIds = (ids: string | null, shown = false) => (ids ?? '').split(/\s+/).filter(Boolean)
      .map((id) => doc.getElementById(id)).filter((node) => !!node && (!shown || visible(node))).map(text).filter(Boolean).join(' ');
    const nameOf = (node: Node) => node.getAttribute('aria-label') || byIds(node.getAttribute('aria-labelledby')) ||
      (node.tagName === 'INPUT' ? node.getAttribute('value') ?? '' : text(node));
    const fieldKey = (node: Node) => node.id || node.getAttribute('name') || node.getAttribute('data-automation-id') ||
      node.getAttribute('aria-label') || '';

    // Two headings: the job title often tops every page, and the section heading tells them apart.
    // A heading inside an error summary ("There is a problem") is the page's complaint, not its name.
    const complaint = '[role="alert"], .error, .error-summary, .invalid-feedback, [data-error], [data-automation-id="errorMessage"]';
    const heading = all('[data-page-title], h1, h2, h3, [role="heading"]').filter((node) => visible(node) && !node.closest(complaint))
      .slice(0, 2).map(text)
      .filter(Boolean).join(' ');
    const indicatorNode = all('[aria-current="step"], [data-step-indicator], .step-indicator, [data-automation-id="progressBarActiveStep"]')
      .find(visible);
    const body = text(doc.body).slice(0, 20_000);
    const counted = /(?<![\p{L}\p{N}])(?:step|schritt|[ée]tape|paso|passo|stap|krok)\s+(\d+)\s*(?:of|von|sur|de|di|van|z|\/)\s*(\d+)/iu
      .exec(indicatorNode ? text(indicatorNode) : body);
    const indicatorText = counted?.[0] ?? (indicatorNode ? text(indicatorNode) : '');
    const markers = all('[data-automation-id$="Page"], [data-page]').filter(visible)
      .map((node) => node.getAttribute('data-page') || node.getAttribute('data-automation-id') || '').filter(Boolean);
    const review = all('[data-review-summary], [data-automation-id="reviewJobApplicationPage"], .review-summary')
      .some(visible);
    const fields = all('input, select, textarea')
      .filter((node) => !['hidden', 'submit', 'button', 'reset', 'image'].includes(node.type ?? '') && visible(node))
      .map(fieldKey).filter(Boolean);

    // A button numbered by an earlier read and hidden since must not share a number with a visible one.
    for (const node of all(`[${buttonAttr}]`)) node.setAttribute(buttonAttr, '');
    let numbered = 0;
    const buttons = all('button, input[type="submit"], input[type="button"], [role="button"], a[role="link"][data-nav]')
      .filter(visible).map((node) => {
        const index = numbered++;
        node.setAttribute(buttonAttr, String(index));
        return { name: nameOf(node), index, disabled: !!node.disabled || node.getAttribute('aria-disabled') === 'true' };
      });

    // A progress bar with a value is a step bar on every page; only one with no value is a spinner.
    const busy = all('[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]), .spinner, .loading, [data-loading]').some(visible);

    const errors: { key: string; message: string; stale: boolean }[] = [];
    const seen = new Set<string>();
    const add = (key: string, message: string, node: Node) => {
      const id = `${key}\u0000${message}`;
      if (!message || seen.has(id)) return;
      seen.add(id);
      errors.push({ key: key || 'validation', message, stale: node.getAttribute(staleAttr) !== null });
      if (mark) node.setAttribute(staleAttr, '');
    };
    const controlFor = (node: Node): Node | null => {
      const id = node.id;
      if (id) {
        const pointing = all(`[aria-describedby~="${id}"], [aria-errormessage="${id}"]`)[0];
        if (pointing) return pointing;
      }
      const container = node.closest('.field, [data-field-container], [data-automation-id^="formField-"], fieldset, label, li, p, div');
      return container?.querySelector('input:not([type="hidden"]), select, textarea') ?? null;
    };
    for (const node of all('[role="alert"], .error, .field-error, .invalid-feedback, [data-automation-id="errorMessage"], [data-error]')
      .filter(visible)) {
      const linked = node.querySelector('a[href^="#"]')?.getAttribute('href')?.slice(1);
      const target = controlFor(node);
      const control = node.getAttribute('data-field') ?? linked ?? (target ? fieldKey(target) : '');
      add(control, text(node), node);
    }
    for (const node of all('[aria-invalid="true"]').filter(visible)) {
      const message = byIds(node.getAttribute('aria-errormessage'), true) || byIds(node.getAttribute('aria-describedby'), true);
      // A control marked invalid with no message wired to it is still an error the page shows; one whose
      // message is hidden is not.
      const wired = node.getAttribute('aria-errormessage') !== null || node.getAttribute('aria-describedby') !== null;
      const label = text(node.closest('label') ?? all('label').find((l) => l.getAttribute('for') === node.getAttribute('id')) ?? node) || node.getAttribute('aria-label') || fieldKey(node);
      if (message || !wired) add(fieldKey(node), message || `${label} is invalid`, node);
    }

    const password = all('input[type="password"]').some(visible);
    const signedOut = /\bsession (?:has )?(?:expired|timed out)\b|\byou have been (?:signed|logged) out\b|\bplease (?:sign|log) in again\b/i.test(body) ||
      (password && /(?:sign|log)[-_]?in/i.test(href));

    return {
      url: href, heading, indicator: {
        text: indicatorText,
        ...(counted && { current: Number(counted[1]), total: Number(counted[2]) }),
      },
      markers, review, fields, buttons, busy, errors, signedOut,
    };
  }, [buttonAttribute, staleAttribute, markStale] as const);
}
