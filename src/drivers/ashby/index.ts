import { confirmAts, urlMatches } from '../../detect/index.ts';
import type { Locator } from 'playwright';
import type { FillContext } from '../../fill/primitives/index.ts';
import type { Profile } from '../../profile/index.ts';
import type { AtsDriver, FieldStatus, PendingQuestion, RunContext, StepResult } from '../../types.ts';
import { pageFill, walkApplication } from '../../engine/walker/dom.ts';
import { fillEntry } from './fields.ts';
import { fingerprintOf, labelAt, pendingQuestions, scan, type Entry, type Root } from './form.ts';
import { selectors } from './selectors.ts';
import { createSubmitter } from '../submit.ts';

export interface AshbyOptions {
  /** How long the client-rendered form may take to appear. */
  renderTimeoutMs?: number;
  /** How long "autofill from resume" may take to finish. */
  parseTimeoutMs?: number;
  /** How long the parser's busy marker may take to appear after the upload. */
  parseStartTimeoutMs?: number;
  /** Limit for each browser action and for read-back to settle. */
  fillTimeoutMs?: number;
  /** Quiet time before the form is read back for writes that landed after a field was filled. */
  settleMs?: number;
  /** How many times a field the page rewrote is filled again before it is reported a mismatch. */
  refills?: number;
}

/** The same questions, asking the same: a label that turns required or changes its options is a new one. */
const shape = (entry: Entry): string => JSON.stringify([entry.label, entry.required, entry.kind, entry.options]);
const sameQuestions = (a: readonly Entry[], b: readonly Entry[]): boolean =>
  a.length === b.length && a.every((entry, index) => shape(entry) === shape(b[index]!));

/** Waits for a state, and says whether it came instead of throwing when it did not. */
async function reaches(locator: Locator, state: 'attached' | 'detached', timeout: number): Promise<boolean> {
  return locator.waitFor({ state, timeout }).then(() => true, () => false);
}

export function createAshbyDriver(
  {
    renderTimeoutMs = 20_000, parseTimeoutMs = 30_000, parseStartTimeoutMs = 5_000, fillTimeoutMs,
    settleMs = 500, refills = 3,
  }: AshbyOptions = {},
): AtsDriver {
  const nodeOf = (root: Root, entry: Entry): Locator => root.locator(selectors.entry).nth(entry.index);
  /** A question's state; one the page has removed or replaced reads as changed, not as a crash. */
  const printOf = (node: Locator): Promise<string> =>
    fingerprintOf(node, fillTimeoutMs ?? 5_000).catch(() => 'gone');

  const limit = fillTimeoutMs ?? 5_000;

  /**
   * One pass over the questions in `entries` order, filling each from the profile. Each question's
   * state is taken right after its own fill, so a write that lands later shows. A position that no
   * longer holds the question that was scanned there (an answer inserted or removed a follow-up)
   * is never written to: the pass stops and says the form is stale.
   */
  async function pass(ctx: RunContext, root: Root, entries: readonly Entry[]) {
    const fillContext: FillContext = { guard: ctx.guard, step: 'application', timeoutMs: fillTimeoutMs };
    const statuses: FieldStatus[] = [];
    const prints: string[] = [];
    for (const entry of entries) {
      const node = nodeOf(root, entry);
      if (await labelAt(node, limit) !== entry.label) return { statuses, prints, stale: true };
      statuses.push(await fillEntry(fillContext, node, entry));
      prints.push(await printOf(node));
    }
    return { statuses, prints, stale: false };
  }

  /**
   * Fills every question, then reads the form back after a quiet spell and fills again only what
   * the page changed since: a parse that lands late, or one field's handler rewriting another.
   * What the page still changes after `refills` rounds is reported a mismatch, never `filled`.
   * `undefined` means the form's questions moved under it and must be scanned again.
   */
  async function reconcile(ctx: RunContext, root: Root, entries: readonly Entry[]): Promise<FieldStatus[] | undefined> {
    const first = await pass(ctx, root, entries);
    if (first.stale) return undefined;
    const { statuses, prints: expected } = first;
    for (let round = 0; ; round++) {
      await root.waitForTimeout(settleMs);
      const now = await Promise.all(entries.map((entry) => printOf(nodeOf(root, entry))));
      const changed = entries.flatMap((_, index) => now[index] === expected[index] ? [] : [index]);
      if (changed.length === 0) return statuses;
      if (round === refills) {
        for (const index of changed) {
          statuses[index] = { ...statuses[index]!, status: 'mismatch', reason: 'the page keeps changing it' };
        }
        return statuses;
      }
      const again = await pass(ctx, root, changed.map((index) => entries[index]!));
      if (again.stale) return undefined;
      changed.forEach((index, at) => {
        statuses[index] = again.statuses[at]!;
        expected[index] = again.prints[at]!;
      });
    }
  }

  /**
   * The parser's busy marker may go up only once the upload request returns: wait for it to appear
   * before waiting for it to go. No marker is no parse. One that stays up is not a form to trust:
   * whatever it writes later would land after review, so the run fails and can be started again.
   */
  async function awaitParse(root: Root): Promise<void> {
    const busy = root.locator(selectors.autofillBusy);
    if (await reaches(busy, 'attached', parseStartTimeoutMs) && !await reaches(busy, 'detached', parseTimeoutMs)) {
      throw new Error('The resume parser is still running; run again once autofill has finished.');
    }
  }

  /** One page of the application; the walker decides from the page whether another follows (R47). */
  async function* fillPage(ctx: RunContext): AsyncIterable<StepResult> {
    const root: Root = ctx.frame ?? ctx.page;
    const profile = ctx.profile as Profile;
    // The server sends no form: wait for the page's own script to render it.
    await root.locator(selectors.entry).first().waitFor({ state: 'visible', timeout: renderTimeoutMs });

    // The form is read again whenever it moved: after the resume parse, and after an answer that
    // revealed or hid a question. Every round first asks about what the profile cannot answer, so a
    // stop leaves nothing half-filled; files go first, since their parser overwrites fields and only
    // a fill after it can win (R13).
    const uploaded = new Set<string>();
    const attachments: FieldStatus[] = [];
    let final: FieldStatus[] | undefined;
    let questions: PendingQuestion[] = [];
    for (let round = 0; final === undefined && questions.length === 0; round++) {
      if (round > refills + 2) throw new Error('The form kept changing and never settled.');
      const entries = await scan(root, profile);
      questions = pendingQuestions(entries);
      if (questions.length > 0) continue;
      const files = entries.filter((entry) => entry.kind === 'file' && !uploaded.has(entry.key));
      if (files.length > 0 || round === 0) {
        const done = await pass(ctx, root, files);
        // Only the files the pass reached count as done; a stale one is scanned and tried again.
        files.slice(0, done.statuses.length).forEach((entry) => uploaded.add(entry.key));
        if (done.statuses.some((field) => field.status === 'filled')) await awaitParse(root);
        // The engine keeps the last result of a step: each one carries every attachment so far.
        attachments.push(...done.statuses);
        yield { kind: 'filled', step: 'resume', fields: [...attachments] };
        continue;
      }
      const filled = await reconcile(ctx, root, entries.filter((entry) => entry.kind !== 'file'));
      if (filled === undefined) continue;
      const after = await scan(root, profile);
      if (sameQuestions(after, entries)) final = filled;
    }
    // The walker reads no further than a question, so asking is the last thing a page's fill does.
    if (questions.length > 0) yield { kind: 'needs-input', step: 'application', questions };
    else {
      for (const step of ['application', 'voluntary'] as const) {
        yield { kind: 'filled', step, fields: final!.filter((field) => field.step === step) };
      }
    }
  }

  /** Submit is never clicked: the guard refuses it, and review is where the person decides (R16). */
  function steps(ctx: RunContext): AsyncIterable<StepResult> {
    return walkApplication(ctx, () => pageFill(fillPage(ctx)), { label: 'Ashby' });
  }

  return {
    ats: 'ashby',
    matches: (url) => urlMatches('ashby', url),
    confirm: (page) => confirmAts(page, 'ashby'),
    steps,
    dangerousActions: [
      { class: 'submit', selector: selectors.submitButton },
      { class: 'submit', role: 'button', name: /submit application/i },
    ],
    verificationSenders: [],
    // Only the submission gate calls this, with its one-time token (R17).
    submitApplication: createSubmitter((root) => root.locator(selectors.submitButton)),
  };
}

export default createAshbyDriver();
