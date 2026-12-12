import { setTimeout as sleep } from 'node:timers/promises';
import type { Locator } from 'playwright';
import { GuardStop, type createActionGuard } from '../../browser/guard.ts';
import type { FieldStatus } from '../../types.ts';
import { matchOption, type MatchOptionSettings, type OptionMatch } from '../match/index.ts';

export interface FillContext {
  guard: ReturnType<typeof createActionGuard>;
  step: string;
  /** Limit for each browser action and for read-back to settle. */
  timeoutMs?: number;
}

const defaultTimeoutMs = 5_000;
const pollMs = 100;

export const timeoutOf = (ctx: FillContext) => ({ timeout: ctx.timeoutMs ?? defaultTimeoutMs });

/** Collapses the whitespace that layout and line endings add, so read-back compares content. */
export const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();

export const skipped = (ctx: FillContext, key: string, reason: string): FieldStatus =>
  ({ key, step: ctx.step, status: 'skipped', reason });

/** Reasons never include field values: they end up in logs and reports. */
export const verified = (ctx: FillContext, key: string, ok: boolean, reason = 'read-back differs'): FieldStatus =>
  ok ? { key, step: ctx.step, status: 'filled' } : { key, step: ctx.step, status: 'mismatch', reason };

/**
 * Turns an ordinary browser failure (including a control that refuses the change) into a
 * `mismatch`. A guard refusal of a dangerous action is a run-level stop and is rethrown.
 */
export async function attempt(
  ctx: FillContext,
  key: string,
  run: () => Promise<FieldStatus>,
): Promise<FieldStatus> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof GuardStop && error.actionClass !== 'safe') throw error;
    return verified(ctx, key, false, 'action failed');
  }
}

/**
 * Polls `check` until it holds or the timeout passes. A check that throws counts as not yet
 * holding: a re-render can briefly detach or duplicate the element being read.
 */
export async function settles(ctx: FillContext, check: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + timeoutOf(ctx).timeout;
  for (;;) {
    if (await check().catch(() => false)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(pollMs);
  }
}

/**
 * What a commit signal shows: a form control's value, else the element's text. An element not
 * rendered yet (react-select's value label before the first pick) reads as empty.
 */
export async function readText(ctx: FillContext, locator: Locator): Promise<string> {
  if (await locator.count() === 0) return '';
  // Relative to the element itself, so it also works inside an iframe (Greenhouse embeds).
  const control = locator.locator('xpath=self::input | self::textarea | self::select');
  return await control.count() > 0
    ? await locator.inputValue(timeoutOf(ctx))
    : await locator.innerText(timeoutOf(ctx));
}

export const matchReason = (match: Exclude<OptionMatch, { kind: 'option' }>): string =>
  match.kind === 'ambiguous'
    ? `ambiguous option (${match.candidates.length} candidates)`
    : 'no matching option';

/** How long a list must stay unchanged: long enough for a debounced search to answer. */
const quietMs = 500;

interface AriaNode { role?: string; name?: string; children?: (AriaNode | string)[] }

const optionNames = (nodes: (AriaNode | string)[]): string[] => nodes.flatMap((node) => {
  if (typeof node === 'string') return [];
  return node.role === 'option' ? [node.name ?? ''] : optionNames(node.children ?? []);
});

/**
 * Accessible names of the options, once the list is non-empty and has stayed unchanged for
 * `quietMs`. A list that never settles reads as empty.
 */
export async function readOptions(ctx: FillContext, listbox: Locator): Promise<string[]> {
  let previous = '';
  let since = 0;
  let labels: string[] = [];
  const stable = await settles(ctx, async () => {
    labels = optionNames(await listbox.ariaSnapshotJSON(timeoutOf(ctx)) as AriaNode[]);
    const snapshot = JSON.stringify(labels);
    if (snapshot !== previous) {
      previous = snapshot;
      since = Date.now();
    }
    return labels.length > 0 && Date.now() - since >= quietMs;
  });
  return stable ? labels : [];
}

type Picked = { label: string } | { skip: string };

/**
 * Types `value` into a search input and clicks the option that `matchOption` picks. With
 * `browseAll`, an unmatched search is retried with an empty query, so that wordings the page's
 * own filter hides ("USA" for "United States") can still match. A skip leaves no typed text behind.
 */
export async function pickOption(
  ctx: FillContext,
  input: Locator,
  listbox: Locator,
  value: string,
  settings: MatchOptionSettings & { browseAll?: boolean; beforeClick?: () => Promise<void> } = {},
): Promise<Picked> {
  // Typed Enter or Tab would submit the form or leave the field, bypassing the guard.
  if (/[\r\n\t]/.test(value)) return { skip: 'value has control characters' };
  let reason = 'no options';
  for (const query of settings.browseAll === false ? [value] : [value, '']) {
    await input.clear(timeoutOf(ctx));
    if (query) await input.pressSequentially(query, timeoutOf(ctx));
    const labels = await readOptions(ctx, listbox);
    if (labels.length === 0) continue;
    const match = matchOption(value, labels, settings);
    if (match.kind === 'option') {
      await settings.beforeClick?.();
      // By name, not position: a list that changed since it was read cannot get a different
      // pick, and a duplicate that has appeared since fails the click.
      const option = listbox.getByRole('option', { name: match.option, exact: true });
      await ctx.guard(option, { kind: 'click' });
      return { label: match.option };
    }
    reason = matchReason(match);
    if (match.kind === 'ambiguous') break;
  }
  await input.clear(timeoutOf(ctx));
  return { skip: reason };
}
