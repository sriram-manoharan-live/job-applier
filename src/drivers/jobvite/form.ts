import type { Frame, Locator } from 'playwright';
import {
  fillCheckbox, fillFile, fillRadio, fillSelect, fillText, type FillContext,
} from '../../fill/primitives/index.ts';
import type { MatchOptionSettings } from '../../fill/match/index.ts';
import { skipped } from '../../fill/primitives/core.ts';
import { normalizeQuestionKey } from '../../profile/index.ts';
import type { FieldStatus, PendingQuestion } from '../../types.ts';
import { selectors } from './selectors.ts';

export type ControlKind = (typeof selectors.controls)[number][0];

/** What one question on the form is, as the page shows it. Never a value. */
export interface Field {
  /** The label's normalized form, which is also the key an answer is stored under. */
  key: string;
  label: string;
  kind: ControlKind;
  required: boolean;
  /** Inside the voluntary self-identification block. */
  voluntary: boolean;
  /** The options of a select or radio group, without the empty placeholder. */
  options: string[];
  wrapper: Locator;
}

/** What a field is filled with: a profile value or a saved answer. */
export type Answer = string | boolean | string[];

const textControl = selectors.controls.find(([kind]) => kind === 'text')![1];

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

async function controlKind(wrapper: Locator): Promise<ControlKind | undefined> {
  for (const [kind, css] of selectors.controls) {
    if (await wrapper.locator(css).count() > 0) return kind;
  }
}

/** A required marker on the wrapper itself or on anything inside it. */
async function isRequired(wrapper: Locator): Promise<boolean> {
  return await wrapper.locator(selectors.required).count() > 0 || await wrapper.locator(selectors.requiredSelf).count() > 0;
}

async function optionsOf(wrapper: Locator, kind: ControlKind): Promise<string[]> {
  const css = kind === 'select' ? selectors.selectChoice : kind === 'radio' ? selectors.radioOption : undefined;
  return css ? (await wrapper.locator(css).allInnerTexts()).map(squash) : [];
}

/**
 * The questions on the form that can be told apart: a field needs a label and a control. A note
 * without a control and an optional control without a label (a honeypot) are not questions, and are
 * left alone; a required one cannot be answered or asked about, so the run fails instead of passing it by.
 */
export async function readFields(root: Frame): Promise<Field[]> {
  // Positions among every field, hidden ones included: showing a follow-up question must not shift
  // the locators of the fields read before it.
  const wrappers = root.locator(`${selectors.form} ${selectors.field}`);
  const fields: Field[] = [];
  for (let index = 0, count = await wrappers.count(); index < count; index += 1) {
    const wrapper = wrappers.nth(index);
    if (!await wrapper.isVisible()) continue;
    const kind = await controlKind(wrapper);
    const text = (await wrapper.locator(selectors.label).first().allInnerTexts()).join(' ');
    const label = squash(text).replace(/\s*\*$/, '');
    if (!kind) continue;
    if (!label) {
      // A control nobody can name is left alone (a honeypot), unless the form insists on it.
      if (await isRequired(wrapper)) throw new Error('A required Jobvite field has no label');
      continue;
    }
    fields.push({
      key: normalizeQuestionKey(label),
      label,
      kind,
      required: await isRequired(wrapper),
      voluntary: await wrapper.locator(selectors.voluntary).count() > 0,
      options: await optionsOf(wrapper, kind),
      wrapper,
    });
  }
  return fields;
}

export function pendingQuestion({ key, label, kind, options, required }: Field): PendingQuestion {
  return { key, label, type: kind, options, required };
}

/**
 * Fills one field with the primitive for its control. For a file field, `answer` is the path.
 * A value the control cannot take (a yes/no for a text box, text for a lone checkbox) is skipped,
 * never converted by guessing.
 */
export function fillField(
  ctx: FillContext, { key, kind, wrapper }: Field, answer: Answer, settings: MatchOptionSettings = {},
): Promise<FieldStatus> {
  const value = Array.isArray(answer) ? answer.join(', ') : answer;
  switch (kind) {
    case 'select':
      return fillSelect(ctx, { key, select: wrapper.locator('select'), value, ...settings });
    case 'radio':
      return fillRadio(ctx, { key, radios: wrapper.locator('input[type="radio"]'), value, ...settings });
    case 'checkbox':
      return typeof value === 'boolean'
        ? fillCheckbox(ctx, { key, checkbox: wrapper.locator('input[type="checkbox"]'), value })
        : Promise.resolve(skipped(ctx, key, 'not a yes/no answer'));
    case 'file':
      return fillFile(ctx, {
        key,
        input: wrapper.locator('input[type="file"]'),
        file: value as string,
        confirmation: wrapper.locator(selectors.fileName),
      });
    case 'text':
    case 'textarea':
      return typeof value === 'string'
        ? fillText(ctx, { key, input: wrapper.locator(kind === 'text' ? textControl : 'textarea'), value })
        : Promise.resolve(skipped(ctx, key, 'not a text answer'));
  }
}
