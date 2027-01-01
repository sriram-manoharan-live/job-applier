import type { Frame, Page } from 'playwright';

/** Where a portal puts a question's text when the control has no label of its own (R49: Lever's `.application-label`). */
export interface LabelFrom { container: string; label: string }

/** The attribute each listed control is numbered with, so Node can find it again. */
export const fieldAttribute = 'data-sf-field';

/** How the kit can fill a control; `custom` and `password` it never fills. */
export type FieldKind = 'text' | 'select' | 'radio' | 'checkbox' | 'checkboxes' | 'file' | 'custom' | 'password';

/** A field as the page shows it: its label, kind and choices. Never its value. */
export interface FieldInfo {
  index: number;
  /** The label a person reads, without its required marker; '' when it has none. */
  label: string;
  kind: FieldKind;
  required: boolean;
  automationId?: string;
  /** A native select's options or a radio group's choices. */
  options?: string[];
}

/**
 * Lists the visible fields of `root` in page order. Radios and same-named checkboxes are one field
 * each; custom widgets (ARIA comboboxes and listboxes, date pickers, editable regions) are listed so
 * they can be reported, never filled. Values are never read.
 */
export function readFields(root: Page | Frame, labelFrom?: LabelFrom): Promise<FieldInfo[]> {
  return root.evaluate(({ attribute, from }) => {
    interface Node {
      tagName: string;
      id: string;
      type?: string;
      name?: string;
      required?: boolean;
      multiple?: boolean;
      textContent: string | null;
      parentElement: Node | null;
      labels?: ArrayLike<Node> | null;
      options?: ArrayLike<Node & { value: string }>;
      getAttribute(name: string): string | null;
      setAttribute(name: string, value: string): void;
      removeAttribute(name: string): void;
      hasAttribute(name: string): boolean;
      closest(selector: string): Node | null;
      querySelector(selector: string): Node | null;
      querySelectorAll(selector: string): ArrayLike<Node>;
      getClientRects(): ArrayLike<unknown>;
      checkVisibility?(options?: Record<string, boolean>): boolean;
    }
    const doc = (globalThis as unknown as { document: Node & { getElementById(id: string): Node | null } }).document;
    const all = (selector: string, from: Node = doc) => Array.from(from.querySelectorAll(selector));
    const shown = (node: Node) => (node.checkVisibility
      ? node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      : node.getClientRects().length > 0) && !node.closest('[hidden], [aria-hidden="true"]');
    const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
    const byIds = (ids: string | null) => (ids ?? '').split(/\s+/).filter(Boolean)
      .map((id) => squash(doc.getElementById(id)?.textContent)).filter(Boolean).join(' ');
    // A label's own text, without the text of choices or options inside it.
    const ownText = (label: Node) => {
      const parts: string[] = [];
      const walk = (node: Node) => {
        for (const child of Array.from((node as unknown as { childNodes: ArrayLike<Node & { nodeType: number }> }).childNodes)) {
          if (child.nodeType === 3) parts.push(child.textContent ?? '');
          else if (child.nodeType === 1 && !['SELECT', 'OPTION', 'INPUT', 'TEXTAREA', 'BUTTON'].includes(child.tagName)) walk(child);
        }
      };
      walk(label);
      return squash(parts.join(' '));
    };
    const labelOf = (node: Node) => {
      const own = node.labels?.[0];
      return (own && ownText(own)) || squash(node.getAttribute('aria-label')) || byIds(node.getAttribute('aria-labelledby'));
    };
    const groupLabel = (node: Node) => {
      const group = node.closest('fieldset, [role="radiogroup"], [role="group"]');
      if (!group) return '';
      const legend = group.tagName === 'FIELDSET' ? group.querySelector('legend') : null;
      return squash(legend?.textContent) || squash(group.getAttribute('aria-label')) || byIds(group.getAttribute('aria-labelledby'));
    };
    // A required marker: "*", Lever's "✱" or "(required)".
    const marked = (text: string) => /[*✱∗]\s*$|\(required\)\s*$/i.test(text);
    const clean = (text: string) => text.replace(/\s*([*✱∗]|\(required\))\s*$/i, '').trim();
    // A portal whose questions name their controls by a sibling element, not a <label> (`from`).
    const nearbyLabel = (node: Node) => from ? squash(node.closest(from.container)?.querySelector(from.label)?.textContent) : '';

    // Numbers from an earlier read (a step now hidden) would make two controls answer to one field.
    for (const node of all(`[${attribute}]`)) node.removeAttribute(attribute);
    const fields: { index: number; label: string; kind: string; required: boolean; automationId?: string; options?: string[] }[] = [];
    const groups = new Map<string, number>();
    const skipTypes = ['hidden', 'submit', 'button', 'reset', 'image'];
    const customTypes = ['date', 'month', 'week', 'time', 'datetime-local', 'color', 'range'];
    const controls = all('input, select, textarea, [role="combobox"]:not(input), [role="listbox"], [contenteditable="true"]')
      .filter((node) => !skipTypes.includes(node.type ?? '') && !node.closest('[role="combobox"]:not(input) [role="listbox"]'))
      // A file input is often hidden behind its own button: its container shows.
      .filter((node) => {
        if (node.type === 'file') return !!node.parentElement && shown(node.parentElement);
        // Workable exposes the visible option instead of its nested native radio to assistive technology.
        const option = node.type === 'radio' && node.closest('fieldset[data-ui^="QA_"] [role="radio"][data-ui="option"]');
        return shown(option || node);
      });
    const kindOf = (node: Node) => {
      if (node.tagName === 'TEXTAREA') return 'text';
      if (node.tagName === 'SELECT') return node.multiple ? 'custom' : 'select';
      if (node.tagName !== 'INPUT') return 'custom';
      const type = node.type ?? 'text';
      if (type === 'password') return 'password';
      if (type === 'file' || type === 'radio' || type === 'checkbox') return type;
      if (customTypes.includes(type) || node.getAttribute('role') === 'combobox' || node.hasAttribute('list') ||
          node.hasAttribute('aria-autocomplete') || node.hasAttribute('aria-haspopup')) return 'custom';
      return 'text';
    };
    for (const node of controls) {
      const kind = kindOf(node);
      const required = !!node.required || node.getAttribute('aria-required') === 'true';
      if ((kind === 'radio' || kind === 'checkbox') && node.name) {
        const key = `${kind}:${node.name}`;
        const known = groups.get(key);
        if (known !== undefined) {
          const field = fields[known]!;
          node.setAttribute(attribute, String(field.index));
          // Boxes that share a name are one question: the group's legend names it.
          if (kind === 'checkbox' && field.kind === 'checkbox') field.label = clean(groupLabel(node) || nearbyLabel(node));
          field.kind = kind === 'radio' ? 'radio' : 'checkboxes';
          field.required ||= required;
          field.options!.push(labelOf(node));
          continue;
        }
        groups.set(key, fields.length);
      }
      const grouped = kind === 'radio' || kind === 'checkbox';
      // A lone checkbox's own label is its question ("I agree…"); a group's is its legend.
      const raw = (kind === 'radio' ? groupLabel(node) : labelOf(node) || (grouped ? groupLabel(node) : '')) || nearbyLabel(node);
      const index = fields.length;
      node.setAttribute(attribute, String(index));
      const automationId = node.getAttribute('data-automation-id') ??
        node.closest('[data-automation-id]')?.getAttribute('data-automation-id') ?? undefined;
      fields.push({
        index, label: clean(raw), kind, required: required || marked(raw), ...(automationId && { automationId }),
        ...(kind === 'select' && {
          options: Array.from(node.options ?? []).filter((option) => option.value !== '').map((option) => squash(option.textContent)),
        }),
        ...(grouped && { options: [labelOf(node)] }),
      });
    }
    return fields as FieldInfo[];
  }, { attribute: fieldAttribute, from: labelFrom });
}

/** Whether a frame holds an application form: enough labelled fields, one of them a way to reach the candidate. */
export function formSignals(root: Page | Frame): Promise<{ labelled: number; contact: boolean; password: boolean }> {
  return root.evaluate(() => {
    interface Node {
      type?: string;
      labels?: ArrayLike<{ textContent: string | null }> | null;
      getAttribute(name: string): string | null;
      closest(selector: string): Node | null;
      getClientRects(): ArrayLike<unknown>;
    }
    const doc = (globalThis as unknown as { document: { querySelectorAll(selector: string): ArrayLike<Node> } }).document;
    const fields = Array.from(doc.querySelectorAll('input:not([type=hidden], [type=submit], [type=button], [type=reset], [type=image]), select, textarea'))
      .filter((node) => node.getClientRects().length > 0 && !node.closest('[hidden], [aria-hidden="true"]'));
    const name = (node: Node) => `${node.labels?.[0]?.textContent ?? ''} ${node.getAttribute('aria-label') ?? ''} ${node.getAttribute('name') ?? ''}`;
    const labelled = fields.filter((node) => name(node).trim() !== '').length;
    const contact = fields.some((node) => node.type === 'email' || node.type === 'tel' ||
      /\b(e-?mail|first.?name|last.?name|full.?name|phone)\b/i.test(name(node)));
    const password = fields.some((node) => node.type === 'password');
    return { labelled, contact, password };
  });
}

/** Whether the page shows an account wall: a password field, or a sign-in or sign-up prompt instead of the form. */
export function wallSignals(root: Page | Frame, selectors: readonly string[]): Promise<boolean> {
  return root.evaluate((extra) => {
    interface Node {
      textContent: string | null;
      closest(selector: string): Node | null;
      getClientRects(): ArrayLike<unknown>;
    }
    const doc = (globalThis as unknown as { document: { body: Node | null; querySelectorAll(selector: string): ArrayLike<Node> } }).document;
    const shown = (node: Node) => node.getClientRects().length > 0 && !node.closest('[hidden], [aria-hidden="true"]');
    const any = (selector: string) => Array.from(doc.querySelectorAll(selector)).some(shown);
    if (any('input[type=password]') || extra.some(any)) return true;
    const headings = Array.from(doc.querySelectorAll('h1, h2, h3, [role="heading"], legend')).filter(shown)
      .map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim());
    return headings.some((text) => /\b(sign in|log in|login|create (an |your )?account|sign up|register)\b.*\b(to )?(apply|continue)\b|^(sign in|log in|create (an |your )?account)$/i.test(text));
  }, [...selectors]);
}
