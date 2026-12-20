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
  fill(ctx: FillContext, control: Locator, value: string | boolean, field: FieldInfo): Promise<FieldStatus>;
}

export interface KitFillOptions {
  fields?: AtsSpec['fields'];
  labelFrom?: LabelFrom;
  accountWall?: readonly string[];
  widgets?: readonly WidgetHook[];
  candidateOnly?: AtsSpec['candidateOnly'];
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
function valueOf(field: FieldInfo, profile: Profile, fields: AtsSpec['fields'], tables?: MatchTables): Found {
  const mapped = specField({ fields }, field);
  if (mapped) {
    // A mapped path the profile leaves empty (no employer yet) is no answer, except the one the candidate saved for this label.
    const found = usable(getProfileValue(profile, mapped));
    return found.kind === 'value' ? found : usable(profile.answers[normalizeQuestionKey(field.label)]);
  }
  const key = normalizeQuestionKey(field.label);
  if (field.kind === 'file') {
    const file = (profile as Profile & { resumePath?: string }).resumePath ?? (profile.resume && path.resolve(profile.resume));
    return resumeLabel.test(key) && file ? { kind: 'value', value: file } : { kind: 'none' };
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
  { fields, duplicate = false, widget = false, tables }: { fields?: AtsSpec['fields']; duplicate?: boolean; widget?: boolean; tables?: MatchTables } = {},
): FieldPlan {
  const unsure = (reason: string): FieldPlan => field.required ? { kind: 'stop', reason: `${reason}: fill it yourself` } : { kind: 'blank', reason };
  if (field.kind === 'password') return unsure('password field');
  if (!field.label) return unsure('no label');
  if (duplicate) return unsure('label used by more than one field');
  if ((field.kind === 'custom' || field.kind === 'checkboxes') && !widget) return unsure('custom control');
  const found = valueOf(field, profile, fields, tables);
  if (found.kind === 'ambiguous') return unsure('more than one profile value fits');
  if (found.kind === 'none') {
    if (!field.required) return { kind: 'blank', reason: 'no answer' };
    const { label, options } = field;
    return { kind: 'ask', question: { key: label, label, type: questionTypes[field.kind], required: true, ...(options?.length && { options }) } };
  }
  // A lone checkbox is ticked or cleared only for a yes or no.
  if (field.kind === 'checkbox' && typeof found.value !== 'boolean') return unsure('not a yes or no answer');
  return { kind: 'fill', value: found.value };
}

/** The hook whose selector holds the field's control (the control itself, or one inside it). */
async function widgetFor(root: Page | Frame, field: FieldInfo, widgets: readonly WidgetHook[]): Promise<WidgetHook | undefined> {
  const own = `[${fieldAttribute}="${field.index}"]`;
  for (const hook of widgets) {
    if (await root.locator(`:is(${hook.selector}, ${hook.selector} *)${own}`).count() > 0) return hook;
  }
  return undefined;
}

/** Whether only the candidate may fill this field: its control sits in a candidate-only region, or its label says so. */
async function candidateOnly(root: Page | Frame, field: FieldInfo, rule: KitFillOptions['candidateOnly']): Promise<boolean> {
  if (!rule) return false;
  if (rule.labels?.test(field.label)) return true;
  const own = `[${fieldAttribute}="${field.index}"]`;
  for (const selector of rule.selectors ?? []) {
    if (await root.locator(`:is(${selector}, ${selector} *)${own}`).count() > 0) return true;
  }
  return false;
}

async function fillField(ctx: FillContext, control: Locator, field: FieldInfo, value: string | boolean, widget?: WidgetHook): Promise<FieldStatus> {
  const key = normalizeQuestionKey(field.label);
  if (widget) return await widget.fill(ctx, control, value, field);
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
    return { kind: 'stop', steps: [], result: { kind: 'blocked', reason: 'account-required', detail: accountWallDetail } };
  }
  const ctx: FillContext = { guard, step, ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }) };
  const fields = await readFields(root, options.labelFrom);
  const uses = new Map<string, number>();
  for (const { label } of fields) if (label) uses.set(normalizeQuestionKey(label), (uses.get(normalizeQuestionKey(label)) ?? 0) + 1);
  const statuses: FieldStatus[] = [];
  const questions: PendingQuestion[] = [];
  let stopped = false;
  for (const field of fields) {
    const key = field.label ? normalizeQuestionKey(field.label) : `field-${field.index + 1}`;
    const control = root.locator(`[${fieldAttribute}="${field.index}"]`);
    const widget = field.kind === 'custom' || field.kind === 'checkboxes' ? await widgetFor(root, field, options.widgets ?? []) : undefined;
    const plan = options.override?.(field) ??
      planField(field, profile, { fields: options.fields, duplicate: (uses.get(key) ?? 0) > 1, widget: !!widget });
    const label = { ...(field.label && { label: field.label }), required: field.required && field.kind !== 'file' };
    if (await candidateOnly(root, field, options.candidateOnly)) {
      // Signed or agreed to by the candidate in the window, never by the run (R49).
      stopped ||= field.required;
      statuses.push({ key, step, status: field.required ? 'mismatch' : 'skipped', reason: 'only you can sign or agree to this: do it yourself', ...label });
      continue;
    }
    if (plan.kind === 'fill') statuses.push({ ...await fillField(ctx, control, field, plan.value, widget), ...label });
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
