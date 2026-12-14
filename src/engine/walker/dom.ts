import { setTimeout as sleep } from 'node:timers/promises';
import type { Frame, Page } from 'playwright';
import { GuardStop, type ActionGuard } from '../../browser/guard.ts';
import type { Profile } from '../../profile/index.ts';
import type { RunContext, StepResult } from '../../types.ts';
import { chooseAdvance, chooseBack, movesOn, type Button, type ButtonRules } from './buttons.ts';
import { identifyPage, isFinalPage, plainErrors, type PageSnapshot } from './identify.ts';
import { buttonAttribute, readPage } from './page-scripts/snapshot.ts';
import { waitForChange } from './transition.ts';
import { walkPages, WalkStop, type PageAdapter, type PageFill, type WalkPage } from './walker.ts';

export interface DomPage extends WalkPage {
  snapshot: PageSnapshot;
  /** The key the page's heading, marker and route give, before telling it from the page before. */
  base: string;
}

/** A short, stable name for a set of field names. */
function fieldPrint(fields: readonly string[]): string {
  let hash = 5381;
  for (const char of [...new Set(fields)].sort().join('\u0000')) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return hash.toString(36);
}

/**
 * The page's key. Pages that share their heading and have no step indicator, marker or route of
 * their own ("Application" on every step) are told apart by their fields: a page whose fields are
 * all new after one with the same name is another page.
 */
function keyOf(snapshot: PageSnapshot, previous: DomPage | undefined): { key: string; base: string } {
  const base = identifyPage(snapshot).key;
  const before = previous?.snapshot.fields ?? [];
  if (previous?.base !== base) return { base, key: base };
  const other = before.length > 0 && snapshot.fields.length > 0 && snapshot.fields.every((field) => !before.includes(field));
  // The same page read again keeps the name it was given.
  return { base, key: other ? `${base.slice(0, 52)}-${fieldPrint(snapshot.fields)}` : previous.key };
}

export interface DomAdapterOptions {
  root: Page | Frame;
  guard: ActionGuard;
  /** Fills the page; `visit` is its 0-based place in the flow. */
  fill(page: DomPage, visit: number): Promise<PageFill>;
  /** How long a page may take to settle, and to answer Next. */
  timeoutMs?: number;
  /** How long to wait for the network to go quiet after a page changed (best effort). */
  idleMs?: number;
  /** How long a change of address alone waits for the page's content to follow (a hash route redraws a task later). */
  addressOnlyGraceMs?: number;
  /** A driver's own button names (R48). */
  buttons?: ButtonRules;
  /** Selectors that show the review page, beside the walker's own markers (R48). */
  review?: readonly string[];
}

/**
 * The walker's view of an ordinary page: it reads the page (heading, step indicator, buttons,
 * errors) in one script, classifies its buttons, and clicks only through the guard (R15).
 */
export function domAdapter({
  root, guard, fill, timeoutMs = 15_000, idleMs = 2_000, addressOnlyGraceMs = 1_500, buttons: rules, review = [],
}: DomAdapterOptions): PageAdapter<DomPage> {
  const pollMs = 100;
  const read = (markStale = false) => readPage(root, markStale);
  const button = (index: number) => root.locator(`[${buttonAttribute}="${index}"]`);
  /** A driver's own review marker is showing. */
  const reviewShown = async () => review.length > 0 && await root.locator(review.join(', ')).filter({ visible: true }).count() > 0;

  /** The page once its spinner is gone, or as it is at the deadline. */
  async function settled(): Promise<PageSnapshot> {
    const deadline = Date.now() + timeoutMs;
    let snapshot = await read();
    while (snapshot.busy && Date.now() < deadline) {
      await sleep(pollMs);
      snapshot = await read();
    }
    return snapshot;
  }

  /** Clicks and waits for the page to answer; network quiet is waited for, but not required (SPAs poll). */
  async function leave(before: PageSnapshot, { index, name }: Button) {
    try {
      await guard(button(index), { kind: 'click' });
    } catch (error) {
      // A Next that submits its form (a server-rendered flow) is refused as a submit: the pages after
      // it cannot be reached, and the run must not claim the application is ready for review.
      if (error instanceof GuardStop && error.actionClass === 'submit') {
        throw new WalkStop(`"${name}" sends its form, ` +
          `which the action guard refuses (${error.message}); the pages after it were not reached`);
      }
      throw error;
    }
    const answer = await waitForChange(() => read(), before, { timeoutMs, addressOnlyGraceMs });
    if (answer.kind === 'changed') await Promise.allSettled([root.waitForLoadState('networkidle', { timeout: idleMs })]);
    return answer;
  }

  return {
    async identify(previous) {
      const snapshot = await settled();
      // A review summary with nothing left to fill is the end: nothing is filled or clicked there.
      return { ...keyOf(snapshot, previous), terminal: snapshot.review && snapshot.fields.length === 0, snapshot };
    },
    fill,
    async advance(_page, chosen) {
      // Marks the errors showing now, so the answer to this click is told from the last one.
      const before = await read(true);
      if (isFinalPage(before, rules) || await reviewShown()) return { kind: 'final' };
      const choice = chooseAdvance(before.buttons, chosen, rules);
      if (choice.kind === 'none') {
        // A Next that is there but disabled (a required answer missing) is not the end of the flow.
        const disabled = before.buttons.find((b) => b.disabled && movesOn(b, rules));
        return disabled ? { kind: 'stuck', detail: `"${disabled.name}" is disabled` } : { kind: 'final' };
      }
      if (choice.kind === 'ambiguous') return choice;
      const answer = await leave(before, choice.button);
      if (answer.kind === 'changed') return { kind: 'advanced' };
      return answer.kind === 'errors' ? answer : { kind: 'stuck', detail: `"${choice.button.name}" did not change the page` };
    },
    async errors() {
      return plainErrors((await read()).errors);
    },
    async back() {
      const before = await read();
      const back = chooseBack(before.buttons);
      return !!back && (await leave(before, back)).kind === 'changed';
    },
    signedOut: (page) => page.snapshot.signedOut,
  };
}

/**
 * A driver's own fill, run as one page's fill: its `filled` sections become the page's steps, and
 * `needs-input` or `blocked` ends the walk. Its `review` only means "this page is done": whether the
 * application is, is for the walker to tell from the page.
 */
export async function pageFill(results: AsyncIterable<StepResult>): Promise<PageFill> {
  const steps: Extract<PageFill, { kind: 'filled' }>['steps'] = [];
  for await (const result of results) {
    if (result.kind === 'filled') steps.push({ step: result.step, fields: result.fields });
    else if (result.kind === 'review') break;
    else return { kind: 'stop', steps, result };
  }
  return { kind: 'filled', steps };
}

export interface WalkApplicationOptions extends Pick<DomAdapterOptions, 'timeoutMs' | 'idleMs' | 'buttons' | 'review'> {
  label: string;
}

/** Walks an ordinary multi-page application with a driver's per-page fill (R47). */
export function walkApplication(
  ctx: RunContext, fill: DomAdapterOptions['fill'], { label, ...options }: WalkApplicationOptions,
): AsyncGenerator<StepResult> {
  const adapter = domAdapter({ root: ctx.frame ?? ctx.page, guard: ctx.guard, fill, ...options });
  return walkPages(adapter, { label, resume: ctx.resume, answers: (ctx.profile as Partial<Profile>).answers });
}
