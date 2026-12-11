// The hosted Greenhouse form: finding its fields and filling one. Every selector lives here,
// so a captured page (R30) can correct them in one place.
import type { Frame, Locator, Page } from 'playwright';
import { getProfileValue, matchQuestion } from '../../fill/match/index.ts';
import { normalize } from '../../fill/primitives/core.ts';
import {
  fillCombobox, fillFile, fillLocation, fillSelect, fillText, type FillContext,
} from '../../fill/primitives/index.ts';
import { normalizeQuestionKey } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import type { FieldStatus, PendingQuestion } from '../../types.ts';

export const sections = {
  /** Name, contact, location, resume and links. */
  main: '#main_fields > .field',
  /** Custom questions. The voluntary self-identification block is left to the EEO ticket. */
  questions: '#custom_fields > .field',
} as const;

export type Control = 'text' | 'textarea' | 'select' | 'combobox' | 'location' | 'file' | 'unsupported';

export interface Block {
  /** The page's label without its required marker. */
  label: string;
  /** Normalized label: the question key. */
  key: string;
  required: boolean;
  control: Control;
  root: Locator;
}

const inputs: Record<Exclude<Control, 'unsupported'>, string> = {
  text: 'input[type=text], input:not([type])',
  textarea: 'textarea',
  select: 'select',
  combobox: 'input[role=combobox]',
  location: 'input[role=combobox]',
  file: 'input[type=file]',
};

async function controlOf(root: Locator): Promise<Control> {
  const has = async (selector: string) => await root.locator(selector).count() > 0;
  if (await has(inputs.file)) return 'file';
  if (await has(inputs.combobox)) return await has('input[name*=latitude i]') ? 'location' : 'combobox';
  if (await has(inputs.select)) return 'select';
  if (await has(inputs.textarea)) return 'textarea';
  return await has(inputs.text) ? 'text' : 'unsupported';
}

/** Every field of a section, in page order. */
export async function scan(page: Page | Frame, selector: string): Promise<Block[]> {
  const blocks: Block[] = [];
  for (const root of await page.locator(selector).all()) {
    const text = normalize(await root.locator(':scope > label, :scope > span, :scope label').first().innerText());
    const label = text.replace(/\s*\*$/, '');
    // A trailing asterisk, or the control's own required flag.
    const required = label !== text || await root.locator('[aria-required=true], [required]').count() > 0;
    blocks.push({ label, key: normalizeQuestionKey(label), required, control: await controlOf(root), root });
  }
  return blocks;
}

export type Filled = { status: FieldStatus } | { pending: PendingQuestion };

const asText = (value: string | boolean): string => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value;

/** What the profile says to enter: a mapped profile value or a saved answer; the resume for the resume upload. */
function valueFor({ label, key, control }: Block, profile: Profile): string | boolean | undefined {
  const match = matchQuestion(label, profile);
  const found = match.kind === 'path' ? getProfileValue(profile, match.path)
    : match.kind === 'answer' ? profile.answers[match.answerKey] : undefined;
  if (typeof found === 'string' || typeof found === 'boolean') return found;
  return control === 'file' && /\b(resume|cv)\b/.test(key) ? profile.resume : undefined;
}

const pendingTypes: Record<Exclude<Control, 'unsupported'>, PendingQuestion['type']> = {
  text: 'text', textarea: 'textarea', select: 'select', combobox: 'select', location: 'text', file: 'file',
};

/** The choices a person can answer with: native options, or what a react-select lists when opened. */
async function optionsOf(ctx: FillContext, { root, control }: Block): Promise<string[] | undefined> {
  if (control === 'select') return await root.locator('option:not([value=""])').allInnerTexts();
  if (control !== 'combobox') return undefined;
  const input = root.locator(inputs.combobox);
  await ctx.guard(input, { kind: 'click' });
  const options = await root.getByRole('option').allInnerTexts();
  await ctx.guard(input, { kind: 'press', key: 'Escape' });
  return options;
}

export async function fillBlock(ctx: FillContext, block: Block, profile: Profile): Promise<Filled> {
  const { key, label, control, required, root } = block;
  const done = (status: FieldStatus): Filled => ({ status: { ...status, label } });
  if (control === 'unsupported') {
    // A required field the driver cannot fill must stand out in the review, not pass as skipped.
    return done(required
      ? { key, step: ctx.step, status: 'mismatch', reason: 'required control not supported' }
      : { key, step: ctx.step, status: 'skipped', reason: 'unsupported control' });
  }
  const value = valueFor(block, profile);
  if (value === undefined) {
    if (!required) return done({ key, step: ctx.step, status: 'skipped', reason: 'no answer' });
    const options = await optionsOf(ctx, block);
    return { pending: { key, label, type: pendingTypes[control], required, ...(options && { options }) } };
  }
  const input = root.locator(inputs[control]);
  switch (control) {
    case 'file': return done(await fillFile(ctx, { key, input, file: String(value) }));
    case 'select': return done(await fillSelect(ctx, { key, select: input, value }));
    case 'combobox':
      return done(await fillCombobox(ctx, {
        key, input, listbox: root.locator('[role=listbox]'), selected: root.locator('.select__single-value'),
        value: asText(value),
      }));
    case 'location':
      return done(await fillLocation(ctx, {
        key, input, listbox: root.locator('[role=listbox]'), value: asText(value),
        latitude: root.locator('input[name*=latitude i]'), longitude: root.locator('input[name*=longitude i]'),
      }));
    default: return done(await fillText(ctx, { key, input, value: asText(value) }));
  }
}
