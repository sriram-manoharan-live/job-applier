/**
 * The kit's own page fill (R48, R11): fills only what it can match with high confidence, and says
 * what it left blank. A field is filled only when a spec maps it, the candidate saved an answer for
 * that very label, or the label matches one profile value exactly, and only through a native control
 * it can read back (text, select, radio group, a lone yes/no checkbox, the resume upload). Anything
 * else (an ambiguous match, a custom widget, a label used twice, no label) is left blank; a required
 * one stops the walk at review for the candidate to finish, and an account wall stops it before
 * anything is typed.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { Frame, Locator, Page } from 'playwright';
import { getProfileValue, matchQuestion, type MatchTables } from '../../fill/match/index.ts';
import { fillCheckbox, fillFile, fillRadio, fillSelect, fillText, type FillContext } from '../../fill/primitives/index.ts';
import { normalizeQuestionKey } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import type { PageFill } from '../../engine/walker/walker.ts';
import type { FieldStatus, PendingQuestion } from '../../types.ts';
import { fieldAttribute, readFields, wallSignals, type FieldInfo, type LabelFrom } from './page-scripts/fields.ts';
import { specField, type AtsSpec } from './spec.ts';

/** A driver's code for one custom widget: the controls inside `selector` are filled by `fill`. */
export interface WidgetHook {
  selector: string;
  /** `key`: the field's state key, which the status the hook returns is to carry. */
  fill(ctx: FillContext, control: Locator, value: string | boolean, field: FieldInfo, key: string): Promise<FieldStatus>;
}

export interface KitFillOptions {
  resumeFirst?: boolean;
  fields?: AtsSpec['fields'];
  labelFrom?: LabelFrom;
  accountWall?: readonly string[];
  widgets?: readonly WidgetHook[];
  /** Fields only the candidate fills (an e-signature, a consent): never touched (R49). */
  candidateOnly?: AtsSpec['candidateOnly'];
  /** The ATS's own account step, for a wall met mid-flow; without it a wall stops the run. */
  account?: () => Promise<PageFill>;
  timeoutMs?: number;
  /** A driver's own plan for a field the kit would otherwise guess at (a consent box); undefined leaves it to the kit. */
  override?: (field: FieldInfo) => FieldPlan | undefined;
}

export type FieldPlan =
  | { kind: 'fill'; value: string | boolean }
  /** An optional field left blank. */
  | { kind: 'blank'; reason: string }
  /** A required field the profile has no answer for: the candidate is asked. */
  | { kind: 'ask'; question: PendingQuestion }
  /** A required field the kit cannot fill with confidence: the walk stops at review. */
  | { kind: 'stop'; reason: string };

type Found = { kind: 'value'; value: string | boolean } | { kind: 'ambiguous' } | { kind: 'none' };

const resumeLabel = /^(resume|cv|resume cv|cv resume)$/;

function usable(value: unknown): Found {
  if (typeof value === 'string' && value.trim() !== '') return { kind: 'value', value };
  if (typeof value === 'boolean') return { kind: 'value', value };
  return { kind: 'none' };
}

/** What the profile says for a field: the spec's mapping, the answer saved for this label, or one exact match. */
function valueOf(field: FieldInfo, profile: Profile, fields: AtsSpec['fields'], tables?: MatchTables, selected?: string): Found {
  const mapped = selected ?? specField({ fields }, field);
  if (mapped && field.kind !== 'file') {
    // A mapped path the profile leaves empty (no employer yet) is no answer, except the one the candidate saved for this label.
    const found = usable(getProfileValue(profile, mapped));
    return found.kind === 'value' ? found : usable(profile.answers[normalizeQuestionKey(field.label)]);
  }
  const key = normalizeQuestionKey(field.label);
  if (field.kind === 'file') {
    const file = (profile as Profile & { resumePath?: string }).resumePath ?? (profile.resume && path.resolve(profile.resume));
    return (mapped === 'resume' || resumeLabel.test(key)) && file ? { kind: 'value', value: file } : { kind: 'none' };
  }
  const saved = usable(profile.answers[key]);
  if (saved.kind === 'value') return saved;
  const match = matchQuestion(field.label, profile, tables);
  if (match.kind === 'ambiguous') return match;
  if (match.kind === 'path') return usable(getProfileValue(profile, match.path));
  return match.kind === 'answer' ? usable(profile.answers[match.answerKey]) : { kind: 'none' };
}

const questionTypes: Record<FieldInfo['kind'], PendingQuestion['type']> = {
  text: 'text', select: 'select', radio: 'radio', checkbox: 'checkbox', checkboxes: 'multiselect', file: 'file',
  custom: 'text', password: 'text',
};

/**
 * What to do with one field. `duplicate`: another field on the page has the same label; `widget`: a
 * driver hook fills this custom control.
 */
export function planField(
  field: FieldInfo, profile: Profile,
  { fields, duplicate = false, widget = false, tables, selected }:
  { fields?: AtsSpec['fields']; duplicate?: boolean; widget?: boolean; tables?: MatchTables; selected?: string } = {},
): FieldPlan {
  const unsure = (reason: string): FieldPlan => field.required ? { kind: 'stop', reason: `${reason}: fill it yourself` } : { kind: 'blank', reason };
  if (field.kind === 'password') return unsure('password field');
  // A field the spec maps (by id or selector) needs no label of its own.
  const mapped = selected !== undefined || (field.automationId !== undefined && fields?.automationIds?.[field.automationId] !== undefined);
  if (!field.label && !mapped) return unsure('no label');
  if (duplicate && !mapped) return unsure('label used by more than one field');
  if ((field.kind === 'custom' || field.kind === 'checkboxes') && !widget) return unsure('custom control');
  const found = valueOf(field, profile, fields, tables, selected);
  if (found.kind === 'ambiguous') return unsure('more than one profile value fits');
  if (found.kind === 'none') {
    if (!field.required) return { kind: 'blank', reason: 'no answer' };
    const { options } = field;
    const label = field.label || field.automationId!;
    return { kind: 'ask', question: { key: label, label, type: questionTypes[field.kind], required: true, ...(options?.length && { options }) } };
  }
  // A lone checkbox is ticked or cleared only for a yes or no.
  if (field.kind === 'checkbox' && typeof found.value !== 'boolean') return unsure('not a yes or no answer');
  return { kind: 'fill', value: found.value };
}

/** Whether `selector` holds the field's control (the control itself, or one inside it). */
const holds = async (root: Page | Frame, selector: string, field: FieldInfo): Promise<boolean> =>
  await root.locator(`:is(${selector}, ${selector} *)[${fieldAttribute}="${field.index}"]`).count() > 0;

/** The hook whose selector holds the field's control. */
async function widgetFor(root: Page | Frame, field: FieldInfo, widgets: readonly WidgetHook[]): Promise<WidgetHook | undefined> {
  for (const hook of widgets) if (await holds(root, hook.selector, field)) return hook;
  return undefined;
}

/** Whether only the candidate may fill this field: its control sits in a candidate-only region, or its label says so. */
async function candidateOnly(root: Page | Frame, field: FieldInfo, rule: KitFillOptions['candidateOnly']): Promise<boolean> {
  if (!rule) return false;
  if (rule.labels?.test(field.label)) return true;
  for (const selector of rule.selectors ?? []) if (await holds(root, selector, field)) return true;
  return false;
}

/** The profile path a spec's selector map gives the field's control. */
async function selectedPath(root: Page | Frame, field: FieldInfo, selectors: Readonly<Record<string, string>>): Promise<string | undefined> {
  for (const [selector, path] of Object.entries(selectors)) if (await holds(root, selector, field)) return path;
  return undefined;
}

export const candidateOnlyReason = 'only you can sign or agree to this: do it yourself';

async function fillField(ctx: FillContext, control: Locator, field: FieldInfo, key: string, value: string | boolean, widget?: WidgetHook): Promise<FieldStatus> {
  if (widget) return await widget.fill(ctx, control, value, field, key);
  switch (field.kind) {
    case 'select': return await fillSelect(ctx, { key, select: control, value });
    case 'radio': return await fillRadio(ctx, { key, radios: control, value });
    case 'checkbox': return await fillCheckbox(ctx, { key, checkbox: control, value: value as boolean });
    case 'file': {
      const file = String(value);
      const regular = await stat(file).then((info) => info.isFile(), () => false);
      return regular ? await fillFile(ctx, { key, input: control, file }) : { key, step: ctx.step, status: 'skipped', reason: 'resume file not found' };
    }
    default: return await fillText(ctx, { key, input: control, value: String(value) });
  }
}

export const accountWallDetail = 'The site asks you to sign in or create an account before applying. ' +
  'Do that yourself in the browser, then run apply resume.';

/** Fills one page conservatively. `step` names the page's state step. */
export async function conservativeFill(
  root: Page | Frame, guard: FillContext['guard'], profile: Profile, step: string, options: KitFillOptions = {},
): Promise<PageFill> {
  if (await wallSignals(root, options.accountWall ?? [])) {
    if (options.account) return await options.account();
    return { kind: 'stop', steps: [], result: { kind: 'blocked', reason: 'account-required', detail: accountWallDetail } };
  }
  const ctx: FillContext = { guard, step, ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }) };
  let fields = await readFields(root, options.labelFrom);
  const statuses: FieldStatus[] = [];
  // A parser may replace or prefill the contact controls after upload. Discover them again
  // and fill from the profile, without attaching the same document twice.
  if (options.resumeFirst) {
    const selectors = options.fields!.selectors!;
    for (const field of fields) {
      if (field.kind !== 'file' || await selectedPath(root, field, selectors) !== 'resume') continue;
      const plan = planField(field, profile, { selected: 'resume' });
      if (plan.kind !== 'fill') break;
      const input = root.locator(`[${fieldAttribute}="${field.index}"]`);
      const status = await fillField(ctx, input, field, 'resume', plan.value);
      statuses.push({ ...status, label: 'Resume' });
      if (status.status === 'filled') {
        await root.waitForTimeout(750);
        await root.locator('[aria-busy="true"]:visible').first().waitFor({ state: 'hidden', timeout: 10_000 });
      }
      fields = await readFields(root, options.labelFrom);
      break;
    }
  }
  const uploaded = statuses.length > 0;
  const uses = new Map<string, number>();
  for (const { label } of fields) if (label) uses.set(normalizeQuestionKey(label), (uses.get(normalizeQuestionKey(label)) ?? 0) + 1);
  const questions: PendingQuestion[] = [];
  let stopped = false;
  for (const field of fields) {
    const key = field.label ? normalizeQuestionKey(field.label) : field.automationId ?? `field-${field.index + 1}`;
    const control = root.locator(`[${fieldAttribute}="${field.index}"]`);
    const label = { ...(field.label && { label: field.label }), required: field.required && field.kind !== 'file' };
    if (await candidateOnly(root, field, options.candidateOnly)) {
      // Signed or agreed to by the candidate in the window, never by the run (R49). A required one stops the walk at
      // review; so does any one a spec lists `always`, since pages mark a consent required only in ways no field reads.
      const stop = field.required || !!options.candidateOnly?.always;
      stopped ||= stop;
      statuses.push({ key, step, status: stop ? 'mismatch' : 'skipped', reason: candidateOnlyReason, ...label });
      continue;
    }
    const widget = field.kind === 'custom' || field.kind === 'checkboxes' ? await widgetFor(root, field, options.widgets ?? []) : undefined;
    const selected = await selectedPath(root, field, options.fields?.selectors ?? {});
    if (uploaded && selected === 'resume') continue;
    const plan = options.override?.(field) ??
      planField(field, profile, { fields: options.fields, duplicate: (uses.get(key) ?? 0) > 1, widget: !!widget, ...(selected && { selected }) });
    if (plan.kind === 'fill') statuses.push({ ...await fillField(ctx, control, field, key, plan.value, widget), ...label });
    else if (plan.kind === 'ask') questions.push(plan.question);
    else {
      stopped ||= plan.kind === 'stop';
      statuses.push({ key, step, status: plan.kind === 'stop' ? 'mismatch' : 'skipped', reason: plan.reason, ...label });
    }
  }
  const steps = [{ step, fields: statuses }];
  if (questions.length > 0) return { kind: 'stop', steps, result: { kind: 'needs-input', step, questions } };
  // Review: the candidate finishes what the kit would only guess at, in the window.
  if (stopped) return { kind: 'stop', steps, result: { kind: 'review', step } };
  return { kind: 'filled', steps };
}
