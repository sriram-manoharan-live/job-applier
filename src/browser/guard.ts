import type { ElementHandle, Locator } from 'playwright';
import type { Logger } from '../log/index.ts';
import type { ActionClass, ActionMatcher, RunMode } from '../types.ts';
import type { ConsumeSubmitAuthorization, SubmitAuthorization } from './authorization.ts';

export type BrowserAction =
  | { kind: 'click' | 'dblclick' | 'tap' | 'check' | 'uncheck' | 'submit' | 'requestSubmit' }
  | { kind: 'press'; key: string }
  | { kind: 'setChecked'; checked: boolean }
  | { kind: 'selectOption'; value: Parameters<ElementHandle['selectOption']>[0] }
  | { kind: 'dispatchEvent'; event: string; init?: Record<string, unknown> };

interface GuardOptions {
  mode: RunMode;
  logger: Pick<Logger, 'warn'>;
  dangerousActions?: readonly ActionMatcher[];
  consumeAuthorization?: ConsumeSubmitAuthorization;
}

export class GuardStop extends Error {
  readonly actionClass: ActionClass;

  constructor(actionClass: ActionClass, reason: string) {
    super(reason);
    this.name = 'GuardStop';
    this.actionClass = actionClass;
  }
}

const dangerousNames = [
  ['submit', /\bsubmit\b|^(?:apply now|send application)$/i],
  ['create-account', /\b(?:create|register)(?: an?| your)? account\b/i],
  ['send-verification', /\b(?:send|resend|request)\b.*\b(?:verification|code|otp)\b/i],
  ['sign-up', /\bsign[\s-]*up\b/i],
] as const;

interface BrowserElement {
  closest(selector: string): BrowserElement | null;
  control?: BrowserElement | null;
  getAttribute(name: string): string | null;
  form?: BrowserElement | null;
  isConnected: boolean;
  tagName: string;
  type?: string;
  textContent: string | null;
  ownerDocument: {
    getElementById(id: string): BrowserElement | null;
    defaultView: { HTMLFormElement: { prototype: Record<'submit' | 'requestSubmit', () => void> } };
  };
}

type ResolvedElement = Awaited<ReturnType<Locator['elementHandle']>>;

async function classify(
  target: Locator,
  element: ResolvedElement,
  action: BrowserAction,
  matchers: readonly ActionMatcher[],
): Promise<ActionClass> {
  const key = action.kind === 'press' ? action.key.split('+').at(-1) : undefined;
  const metadata = await element.evaluate((resolved, selectors) => {
    const node = resolved as BrowserElement;
    const ancestor = node.closest('button, input, label, select, textarea, a[href], [role]') ?? node;
    const control = ancestor.control ?? ancestor;
    const form = control.form ?? control.closest('form');
    const labelledBy = control.getAttribute('aria-labelledby')?.split(/\s+/)
      .map((id) => control.ownerDocument.getElementById(id)?.textContent?.trim()).join(' ');
    return {
      attached: node.isConnected,
      text: control.textContent?.trim(),
      label: control.getAttribute('aria-label'),
      labelledBy,
      nativeSubmit: !!form && (
        (control.tagName === 'BUTTON' && control.type === 'submit') ||
        (control.tagName === 'INPUT' && (control.type === 'submit' || control.type === 'image'))
      ),
      enterMaySubmit: !!form && control.tagName === 'INPUT',
      matches: selectors.map((selector) => selector === undefined || !!node.closest(selector)),
    };
  }, matchers.map(({ selector }) => selector));
  const snapshot = await target.ariaSnapshotJSON({ depth: 1, timeout: 5_000 }) as
    { name?: string; role?: string }[];
  const sameElement = await target.evaluate((node, resolved) => node === resolved, element);
  if (!metadata.attached || !sameElement) throw new GuardStop('safe', 'Action target changed');
  const labels = [snapshot[0]?.name, metadata.label, metadata.labelledBy, metadata.text]
    .map((label) => label?.replace(/\s+/g, ' ').trim());
  const classified = new Set<ActionClass>();
  for (const [kind, pattern] of dangerousNames) {
    if (labels.some((label) => label && pattern.test(label))) {
      classified.add(kind);
    }
  }
  for (const [index, matcher] of matchers.entries()) {
    const name = matcher.name;
    if (metadata.matches[index] &&
        (matcher.role === undefined || snapshot[0]?.role === matcher.role) &&
        (name === undefined || labels.some((label) => label &&
          (typeof name === 'string' ? label === name : new RegExp(name).test(label))))) {
      classified.add(matcher.class);
    }
  }
  const event = action.kind === 'dispatchEvent' ? action.event : undefined;
  if (metadata.nativeSubmit || ((key === 'Enter' || key === 'NumpadEnter') && metadata.enterMaySubmit) ||
      action.kind === 'submit' || action.kind === 'requestSubmit' ||
      (event !== undefined && !['input', 'change', 'blur', 'focus'].includes(event))) {
    classified.add('submit');
  }
  return classified.has('submit') ? 'submit' : classified.values().next().value ?? 'safe';
}

async function dispatch(element: ResolvedElement, action: BrowserAction) {
  switch (action.kind) {
    case 'click': return element.click({ timeout: 5_000 });
    case 'dblclick': return element.dblclick({ timeout: 5_000 });
    case 'tap': return element.tap({ timeout: 5_000 });
    case 'press': return element.press(action.key, { timeout: 5_000 });
    case 'check': return element.check({ timeout: 5_000 });
    case 'uncheck': return element.uncheck({ timeout: 5_000 });
    case 'setChecked': return element.setChecked(action.checked, { timeout: 5_000 });
    case 'selectOption': return element.selectOption(action.value, { timeout: 5_000 });
    case 'dispatchEvent': return element.dispatchEvent(action.event, action.init);
    case 'submit':
    case 'requestSubmit':
      return element.evaluate((resolved, kind) => {
        const node = resolved as BrowserElement;
        if (node.tagName !== 'FORM') throw new Error('Expected a form');
        node.ownerDocument.defaultView.HTMLFormElement.prototype[kind].call(node);
      }, action.kind);
  }
}

export function createActionGuard(options: GuardOptions) {
  return async (target: Locator, action: BrowserAction, token?: SubmitAuthorization) => {
    let element: ResolvedElement | undefined;
    try {
      let kind: ActionClass;
      try {
        element = await target.elementHandle({ timeout: 5_000 });
        kind = await classify(target, element, action, options.dangerousActions ?? []);
      } catch (error) {
        if (error instanceof GuardStop) throw error;
        throw new GuardStop('safe', 'Action target could not be verified');
      }
      if (kind !== 'safe' && options.mode === 'dry-run') {
        throw new GuardStop(kind, 'Dangerous action refused in dry-run');
      }
      if (kind === 'submit') {
        if (action.kind === 'dblclick') throw new GuardStop(kind, 'Submit requires a single action');
        const operation = action.kind === 'press' ? `press:${action.key}`
          : action.kind === 'dispatchEvent' ? `dispatchEvent:${action.event}` : action.kind;
        if (!token || !await options.consumeAuthorization?.(token, target, element, operation)) {
          throw new GuardStop(kind, 'Submit authorization required');
        }
      }
      return await dispatch(element, action);
    } catch (error) {
      if (error instanceof GuardStop) {
        options.logger.warn({
          step: 'browser-action', status: 'blocked', msg: `${error.actionClass}: ${error.message}`,
        });
      }
      throw error;
    } finally {
      await element?.dispose();
    }
  };
}
