import { confirmAts, urlMatches } from '../../detect/index.ts';
import type { FillContext } from '../../fill/primitives/index.ts';
import type { Profile } from '../../profile/index.ts';
import type { AtsDriver, FieldStatus, RunContext, StepResult } from '../../types.ts';
import { fillEntry } from './fields.ts';
import { pendingQuestions, scan, type Entry, type Root } from './form.ts';
import { selectors } from './selectors.ts';

export interface AshbyOptions {
  /** How long the client-rendered form may take to appear. */
  renderTimeoutMs?: number;
  /** How long "autofill from resume" may take to finish. */
  parseTimeoutMs?: number;
  /** Limit for each browser action and for read-back to settle. */
  fillTimeoutMs?: number;
}

export function createAshbyDriver(
  { renderTimeoutMs = 20_000, parseTimeoutMs = 30_000, fillTimeoutMs }: AshbyOptions = {},
): AtsDriver {
  /** One pass over the questions in `entries` order, filling each from the profile. */
  async function pass(ctx: RunContext, root: Root, entries: readonly Entry[]): Promise<FieldStatus[]> {
    const fillContext: FillContext = { guard: ctx.guard, step: 'application', timeoutMs: fillTimeoutMs };
    const nodes = root.locator(selectors.entry);
    const statuses: FieldStatus[] = [];
    for (const entry of entries) statuses.push(await fillEntry(fillContext, nodes.nth(entry.index), entry));
    return statuses;
  }

  async function* steps(ctx: RunContext): AsyncIterable<StepResult> {
    const root: Root = ctx.frame ?? ctx.page;
    // The server sends no form: wait for the page's own script to render it.
    await root.locator(selectors.entry).first().waitFor({ state: 'visible', timeout: renderTimeoutMs });
    const entries = await scan(root, ctx.profile as Profile);

    // Ask before touching anything, so a stop leaves nothing half-filled.
    const questions = pendingQuestions(entries);
    if (questions.length > 0) {
      yield { kind: 'needs-input', step: 'application', questions };
      return;
    }

    // The resume first: its parser then overwrites fields, and only a fill after it can win (R13).
    const files = entries.filter((entry) => entry.kind === 'file');
    const uploaded = await pass(ctx, root, files);
    // The parser's busy marker is already up once the upload is accepted; wait for it to go.
    await root.locator(selectors.autofillBusy).waitFor({ state: 'detached', timeout: parseTimeoutMs });
    yield { kind: 'filled', step: 'resume', fields: uploaded };

    // Twice: a parse that lands late, or a field a later field's handler rewrites, is put back by
    // the second pass, and only its read-back is reported.
    const rest = entries.filter((entry) => entry.kind !== 'file');
    await pass(ctx, root, rest);
    const final = await pass(ctx, root, rest);
    for (const step of ['application', 'voluntary'] as const) {
      yield {
        kind: 'filled', step,
        fields: final.filter((field) => field.step === step),
      };
    }
    // Submit is never clicked: the guard refuses it, and review is where the person decides (R16).
    yield { kind: 'review', step: 'review' };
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
  };
}

export default createAshbyDriver();
