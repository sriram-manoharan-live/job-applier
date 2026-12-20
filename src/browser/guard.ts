import type { ElementHandle, Locator } from 'playwright';
import type { Logger } from '../log/index.ts';
import type { ActionClass, ActionMatcher, RunMode } from '../types.ts';
import { verifySubmitAuthorization, type ConsumeSubmitAuthorization, type SubmitAuthorization } from './authorization.ts';
import { onMockOrigin, type MockAtsGrant } from './mock-ats.ts';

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
  /**
   * R32: in a dry run, dangerous actions are allowed only on the loopback mock ATS this grant names,
   * checked on the element's own frame and every frame above it. Submit still needs a token.
   */
  mockAts?: MockAtsGrant;
  /**
   * A driver's page-step controls whose native form submit only moves to the ATS's next page (a
   * server-rendered Next). Their submit event is allowed through; their class still comes from
   * their name and the dangerous matchers, so a final or account control stays one.
   */
  formNavigation?: readonly string[];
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
const actionTimeout = { timeout: 5_000 };

interface BrowserElement {
  closest(selector: string): BrowserElement | null;
  control?: BrowserElement | null;
  getAttribute(name: string): string | null;
  matches(selector: string): boolean;
  querySelector(selector: string): BrowserElement | null;
  form?: BrowserElement | null;
  isConnected: boolean;
  tagName: string;
  type?: string;
  textContent: string | null;
  ownerDocument: {
    getElementById(id: string): BrowserElement | null;
    defaultView: Pick<EventTarget, 'addEventListener'> & {
      HTMLFormElement: { prototype: Record<'submit' | 'requestSubmit', () => void> };
    };
  };
}

type ResolvedElement = Awaited<ReturnType<Locator['elementHandle']>>;

function isPointerActivation(action: BrowserAction): boolean {
  return action.kind === 'click' || action.kind === 'dblclick' || action.kind === 'tap';
}

async function classify(
  target: Locator,
  element: ResolvedElement,
  action: BrowserAction,
  matchers: readonly ActionMatcher[],
  navigation: readonly string[] = [],
): Promise<{ kind: ActionClass; navigates: boolean }> {
  const key = action.kind === 'press' ? action.key.split('+').at(-1) : undefined;
  const metadata = await element.evaluate((resolved, [selectors, steps]) => {
    const node = resolved as BrowserElement;
    const controls = 'button, input, label, select, textarea, a[href], [role="button"], [role="link"]';
    const ancestor = node.closest(controls) ?? node;
    const control = ancestor.control ?? ancestor;
    const native = node.closest('button, input') ?? control;
    const form = native.form ?? native.closest('form');
    const labelledBy = control.getAttribute('aria-labelledby')?.split(/\s+/)
      .map((id) => control.ownerDocument.getElementById(id)?.textContent?.trim()).join(' ');
    return {
      attached: node.isConnected,
      focused: node.matches(':focus'),
      hasNestedControl: !!node.querySelector(controls),
      text: control.textContent?.trim(),
      label: control.getAttribute('aria-label'),
      labelledBy,
      role: control.getAttribute('role') ?? (control.tagName === 'BUTTON' ? 'button' : undefined),
      nativeSubmit: !!form && (
        (native.tagName === 'BUTTON' && native.type === 'submit') ||
        (native.tagName === 'INPUT' && (native.type === 'submit' || native.type === 'image'))
      ),
      enterMaySubmit: !!form && native.tagName === 'INPUT',
      // Only the control itself: a page-step control is never found by an ancestor.
      navigation: steps.length > 0 && native.matches(steps.join(', ')),
      matches: selectors.map((selector) =>
        selector === undefined || !!node.closest(selector) || !!control.closest(selector)),
    };
  }, [matchers.map(({ selector }) => selector), [...navigation]] as const);
  const snapshot = await target.ariaSnapshotJSON({ ...actionTimeout, depth: 1 }) as
    { name?: string; role?: string }[];
  const sameElement = await target.evaluate((node, resolved) => node === resolved, element);
  if (!metadata.attached || !sameElement) throw new GuardStop('safe', 'Action target changed');
  if (action.kind === 'press' && !metadata.focused) {
    throw new GuardStop('safe', 'Keyboard target could not be focused');
  }
  if (metadata.hasNestedControl && isPointerActivation(action)) {
    throw new GuardStop('safe', 'Select the actionable control directly');
  }
  const labels = [snapshot[0]?.name, metadata.label, metadata.labelledBy, metadata.text]
    .map((label) => label?.replace(/\s+/g, ' ').trim());
  const classified: ActionClass[] = [];
  for (const [kind, pattern] of dangerousNames) {
    if (labels.some((label) => label && pattern.test(label))) {
      classified.push(kind);
    }
  }
  for (const [index, matcher] of matchers.entries()) {
    const name = matcher.name;
    if (metadata.matches[index] &&
        (matcher.role === undefined || metadata.role === matcher.role || snapshot[0]?.role === matcher.role) &&
        (name === undefined || labels.some((label) => label &&
          (typeof name === 'string' ? label === name : new RegExp(name).test(label))))) {
      classified.push(matcher.class);
    }
  }
  const event = action.kind === 'dispatchEvent' ? action.event : undefined;
  // A driver's page-step control posts its form by pointer only; a key press stays a submit.
  const navigates = metadata.nativeSubmit && metadata.navigation && isPointerActivation(action);
  if (classified.includes('submit') ||
      (metadata.nativeSubmit && !navigates) || ((key === 'Enter' || key === 'NumpadEnter') && metadata.enterMaySubmit) ||
      action.kind === 'submit' || action.kind === 'requestSubmit' ||
      (event !== undefined && !['input', 'change', 'blur', 'focus'].includes(event))) {
    return { kind: 'submit', navigates: false };
  }
  return { kind: classified[0] ?? 'safe', navigates };
}

async function dispatch(element: ResolvedElement, action: BrowserAction, trial = false) {
  switch (action.kind) {
    case 'click': return element.click({ ...actionTimeout, trial });
    case 'dblclick': return element.dblclick({ ...actionTimeout, trial });
    case 'tap': return element.tap({ ...actionTimeout, trial });
    case 'press': return element.press(action.key, actionTimeout);
    case 'check': return element.check(actionTimeout);
    case 'uncheck': return element.uncheck(actionTimeout);
    case 'setChecked': return element.setChecked(action.checked, actionTimeout);
    case 'selectOption': return element.selectOption(action.value, actionTimeout);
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

async function dispatchWithoutNativeSubmit(element: ResolvedElement, action: BrowserAction) {
  // Cover native form submission even if a control changes during the real
  // Playwright action, after the last actionability and classification checks.
  const release = await element.evaluateHandle((resolved) => {
    const view = (resolved as BrowserElement).ownerDocument.defaultView;
    const controller = new AbortController();
    let blocked = false;
    view.addEventListener('submit', (event) => {
      blocked = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { capture: true, signal: controller.signal });
    return () => {
      controller.abort();
      return blocked;
    };
  });
  let result: Awaited<ReturnType<typeof dispatch>>;
  let blocked: PromiseSettledResult<boolean>;
  try {
    result = await dispatch(element, action);
  } finally {
    // Successful ordinary navigation can destroy the originating document.
    [blocked] = await Promise.allSettled([release.evaluate((end) => end())]);
    await Promise.allSettled([release.dispose()]);
  }
  if (blocked.status === 'fulfilled' && blocked.value) {
    throw new GuardStop('submit', 'Submit authorization required');
  }
  return result;
}

export type ActionGuard = ReturnType<typeof createActionGuard>;

export function createActionGuard({
  mode, logger, dangerousActions = [], consumeAuthorization, mockAts, formNavigation = [],
}: GuardOptions) {
  // A dry run acts only where the mock exception holds for this very element.
  const acts = async (kind: ActionClass, element: ResolvedElement) =>
    mode === 'live' || (kind !== 'safe' && mockAts !== undefined && await onMockOrigin(mockAts, element));
  return async (target: Locator, requestedAction: BrowserAction, token?: SubmitAuthorization) => {
    const action = { ...requestedAction };
    let element: ResolvedElement | undefined;
    try {
      let kind: ActionClass;
      let navigates = false;
      try {
        element = await target.elementHandle(actionTimeout);
        if (action.kind === 'press') await element.focus();
        ({ kind, navigates } = await classify(target, element, action, dangerousActions, formNavigation));
        if ((kind === 'safe' || (kind !== 'submit' && await acts(kind, element))) && isPointerActivation(action)) {
          // Playwright can wait for the element to become actionable. Check its
          // semantics again after that wait before requesting a real activation.
          await dispatch(element, action, true);
          ({ kind, navigates } = await classify(target, element, action, dangerousActions, formNavigation));
        }
      } catch (error) {
        if (error instanceof GuardStop) throw error;
        throw new GuardStop('safe', 'Action target could not be verified');
      }
      if (kind !== 'safe' && !await acts(kind, element)) {
        throw new GuardStop(kind, 'Dangerous action refused in dry-run');
      }
      if (kind === 'submit') {
        if (action.kind === 'dblclick') throw new GuardStop(kind, 'Submit requires a single action');
        const operation = action.kind === 'press' ? `press:${action.key}`
          : action.kind === 'dispatchEvent' ? `dispatchEvent:${action.event}` : action.kind;
        if (!token || !await verifySubmitAuthorization(consumeAuthorization, token, target, element, operation)) {
          throw new GuardStop(kind, 'Submit authorization required');
        }
      }
      // A page step's own form post is the page step; any other native submit is still stopped.
      return await (kind !== 'submit' && isPointerActivation(action) && !navigates
        ? dispatchWithoutNativeSubmit(element, action) : dispatch(element, action));
    } catch (error) {
      if (error instanceof GuardStop) {
        logger.warn({
          step: 'browser-action', status: 'blocked', msg: `${error.actionClass}: ${error.message}`,
        });
      }
      throw error;
    } finally {
      if (element) await Promise.allSettled([element.dispose()]);
    }
  };
}
