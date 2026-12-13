import { setTimeout as sleep } from 'node:timers/promises';
import type { Frame, Page } from 'playwright';
import type { ActionGuard } from '../../browser/guard.ts';
import type { Profile } from '../../profile/index.ts';
import type { RunContext, StepResult } from '../../types.ts';
import { chooseAdvance, chooseBack } from './buttons.ts';
import { identifyPage, isFinalPage, type PageSnapshot } from './identify.ts';
import { buttonAttribute, readPage } from './page-scripts/snapshot.ts';
import { waitForChange } from './transition.ts';
import { walkPages, type PageAdapter, type PageFill, type WalkPage } from './walker.ts';

export interface DomPage extends WalkPage {
  snapshot: PageSnapshot;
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
}

/**
 * The walker's view of an ordinary page: it reads the page (heading, step indicator, buttons,
 * errors) in one script, classifies its buttons, and clicks only through the guard (R15).
 */
export function domAdapter({ root, guard, fill, timeoutMs = 15_000, idleMs = 2_000 }: DomAdapterOptions): PageAdapter<DomPage> {
  const pollMs = 100;
  const read = (markStale = false) => readPage(root, markStale);
  const button = (index: number) => root.locator(`[${buttonAttribute}="${index}"]`);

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
  async function leave(before: PageSnapshot, index: number) {
    await guard(button(index), { kind: 'click' });
    const answer = await waitForChange(() => read(), before, { timeoutMs });
    if (answer.kind === 'changed') await Promise.allSettled([root.waitForLoadState('networkidle', { timeout: idleMs })]);
    return answer;
  }

  return {
    async identify() {
      const snapshot = await settled();
      // A review summary with nothing left to fill is the end: nothing is filled or clicked there.
      return { key: identifyPage(snapshot).key, terminal: snapshot.review && snapshot.fields.length === 0, snapshot };
    },
    fill,
    async advance(_page, chosen) {
      // Marks the errors showing now, so the answer to this click is told from the last one.
      const before = await read(true);
      if (isFinalPage(before)) return { kind: 'final' };
      const choice = chooseAdvance(before.buttons, chosen);
      if (choice.kind === 'none') return { kind: 'final' };
      if (choice.kind === 'ambiguous') return choice;
      const answer = await leave(before, choice.button.index);
      if (answer.kind === 'changed') return { kind: 'advanced' };
      return answer.kind === 'errors' ? answer : { kind: 'stuck', detail: `"${choice.button.name}" did not change the page` };
    },
    async errors() {
      return (await read()).errors.map(({ key, message }) => ({ key, message }));
    },
    async back() {
      const before = await read();
      const back = chooseBack(before.buttons);
      return !!back && (await leave(before, back.index)).kind === 'changed';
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

export interface WalkApplicationOptions {
  label: string;
  timeoutMs?: number;
  idleMs?: number;
}

/** Walks an ordinary multi-page application with a driver's per-page fill (R47). */
export function walkApplication(
  ctx: RunContext, fill: DomAdapterOptions['fill'], { label, ...timing }: WalkApplicationOptions,
): AsyncGenerator<StepResult> {
  const adapter = domAdapter({ root: ctx.frame ?? ctx.page, guard: ctx.guard, fill, ...timing });
  return walkPages(adapter, { label, resume: ctx.resume, answers: (ctx.profile as Partial<Profile>).answers });
}
