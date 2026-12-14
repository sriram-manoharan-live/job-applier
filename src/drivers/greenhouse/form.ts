// The hosted Greenhouse form: finding its fields and filling one. Every selector lives here,
// so a captured page (R30) can correct them in one place.
import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Frame, Locator, Page } from 'playwright';
import { GuardStop } from '../../browser/guard.ts';
import { getProfileValue, matchOption, matchQuestion } from '../../fill/match/index.ts';
import { normalize, readOptions } from '../../fill/primitives/core.ts';
import {
  choiceLabel, fillCombobox, fillFile, fillLocation, fillRadio, fillSelect, fillText, type FillContext,
} from '../../fill/primitives/index.ts';
import { normalizeQuestionKey } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import type { FieldStatus, PendingQuestion } from '../../types.ts';

/**
 * The job-boards layout (job-boards.greenhouse.io) keeps the main fields in the first
 * `.application--questions` block, the one holding the first name, and the custom questions in the
 * next. Its phone is a bare group of a country picker and a number, so each is a field of its own.
 */
const boards = '.application--questions:has(#first_name)';
const boardsQuestions = '.application--questions:not(:has(#first_name))';

export const sections = {
  /** Name, contact, location, resume and links. */
  main: `#main_fields > .field, ${boards} > .field-wrapper, ${boards} :is(.phone-input__country, .phone-input__phone)`,
  /** Custom questions. */
  questions: `#custom_fields > .field, ${boardsQuestions} > .field-wrapper`,
  /**
   * Voluntary self-identification (gender, ethnicity, race, veteran, disability) and the newer
   * demographic questions. A question the form has not revealed yet is hidden (by attribute or by
   * style), so it is not listed.
   */
  voluntary: '#eeoc_fields > .field:visible, #demographic_questions > .field:visible, .eeoc__question__wrapper:visible',
  /** The same, revealed or not: a question hidden behind another's answer is still on the page. */
  allVoluntary: '#eeoc_fields > .field, #demographic_questions > .field, .eeoc__question__wrapper',
} as const;

export type Control =
  'text' | 'textarea' | 'select' | 'combobox' | 'location' | 'file' | 'radio' | 'checkboxes' | 'unsupported';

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
  // Text-like inputs, but not a picker's search box (a phone number's country select).
  // A react-select keeps an untyped, aria-hidden copy of its value for form validation: not a text box.
  text: ':is(input[type=text], input[type=email], input[type=tel], input[type=url], input[type=number], input:not([type])):not([role=combobox], [aria-hidden=true])',
  textarea: 'textarea',
  select: 'select',
  combobox: 'input[role=combobox]',
  location: 'input[role=combobox]',
  file: 'input[type=file]',
  radio: 'input[type=radio]',
  checkboxes: 'input[type=checkbox]',
};

async function controlOf(root: Locator, groups: boolean): Promise<Control> {
  const has = async (selector: string) => await root.locator(selector).count() > 0;
  if (await has(inputs.file)) return 'file';
  // Only the self-identification questions are answered with choices from a group.
  if (groups && await has(inputs.radio)) return 'radio';
  if (groups && await has(inputs.checkboxes)) return 'checkboxes';
  const combobox = await has(inputs.combobox);
  // The job-boards location picker has no coordinates, only its own id.
  if (combobox && await has('input[name*=latitude i], input#candidate-location')) return 'location';
  // The field's own input wins over a picker beside it, such as a phone number's country code.
  if (await has(inputs.text)) return 'text';
  if (combobox) return 'combobox';
  if (await has(inputs.select)) return 'select';
  if (await has(inputs.textarea)) return 'textarea';
  return 'unsupported';
}

/**
 * The heading span, a group's legend, an upload's heading or the label, whichever comes first. A
 * label that names a radio or checkbox (wrapping it, or pointing at it by `for`) is that choice's
 * name, not the question; a visually hidden one ("Attach", the phone's legend) is not on show.
 */
async function captionOf(root: Locator): Promise<Locator | undefined> {
  for (const candidate of await root.locator(':scope > span, legend:not(.visually-hidden), .upload-label, label:not(:has(input), .visually-hidden)').all()) {
    const target = await candidate.getAttribute('for');
    if (!target || await root.locator(`:is(${inputs.radio}, ${inputs.checkboxes})[id="${target}"]`).count() === 0) return candidate;
  }
  return undefined;
}

/** Every field of a section, in page order. */
export async function scan(page: Page | Frame, selector: string, groups = false): Promise<Block[]> {
  const blocks: Block[] = [];
  for (const root of await page.locator(selector).all()) {
    // A block without a caption falls back to its own first line of text.
    const caption = await captionOf(root);
    const text = normalize((caption ? await caption.innerText() : await root.innerText()).split('\n')[0]!);
    const label = text.replace(/\s*\*$/, '');
    // A trailing asterisk, or the control's own required flag.
    const required = label !== text || await root.locator('[aria-required=true], [required]').count() > 0;
    blocks.push({ label, key: normalizeQuestionKey(label), required, control: await controlOf(root, groups), root });
  }
  return blocks;
}

export type Filled = { status: FieldStatus } | { pending: PendingQuestion };

const asText = (value: string | boolean): string => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value;

/**
 * The resume file, if it exists: the loader's `resumePath` (relative to the profile, defaulting
 * to resume.pdf there), else `resume` as given.
 */
async function resumeFile(profile: Profile & { resumePath?: string }): Promise<string | undefined> {
  const file = profile.resumePath ?? (profile.resume && path.resolve(profile.resume));
  return file && await access(file).then(() => file, () => undefined);
}

/** What the profile says to enter: a mapped profile value or a saved answer; the resume for the resume upload. */
async function valueFor({ label, key, control }: Block, profile: Profile): Promise<string | boolean | undefined> {
  const match = matchQuestion(label, profile);
  const found = match.kind === 'path' ? getProfileValue(profile, match.path)
    : match.kind === 'answer' ? profile.answers[match.answerKey] : undefined;
  if (control === 'file') {
    // A saved answer is a path the person gave for this very upload; only the resume upload itself
    // gets the profile's resume, never another attachment that merely mentions one.
    // Only a person's saved answer, never a value mapped from the profile, and only a regular file.
    if (match.kind === 'answer' && typeof found === 'string') {
      return await stat(found).then((info) => info.isFile() ? found : undefined, () => undefined);
    }
    return /^(resume|cv|resume cv|cv resume)$/.test(key) ? await resumeFile(profile) : undefined;
  }
  return typeof found === 'string' || typeof found === 'boolean' ? found : undefined;
}

const pendingTypes: Record<Exclude<Control, 'unsupported'>, PendingQuestion['type']> = {
  text: 'text', textarea: 'textarea', select: 'select', combobox: 'select', location: 'text', file: 'file',
  // One box is ticked, like a radio, so the answer saved for it is one choice rather than a list.
  radio: 'radio', checkboxes: 'radio',
};

/**
 * The choices a person can answer with: native options, or what a react-select lists once its
 * options have loaded. A list that cannot be read leaves the question without choices.
 */
async function optionsOf(ctx: FillContext, { root, control }: Block): Promise<string[] | undefined> {
  if (control === 'select') return await root.locator('option:not([value=""])').allInnerTexts();
  if (control === 'radio' || control === 'checkboxes') {
    // Each choice's own name: a question title written as a <label> is not a choice.
    const labels: string[] = [];
    for (const choice of await root.locator(inputs[control]).all()) labels.push(normalize(await choiceLabel(ctx, choice)));
    return labels;
  }
  if (control !== 'combobox') return undefined;
  const input = root.locator(inputs.combobox);
  try {
    await ctx.guard(input, { kind: 'click' });
    const options = await readOptions(ctx, root.locator('[role=listbox]'));
    await ctx.guard(input, { kind: 'press', key: 'Escape' });
    return options.length > 0 ? options : undefined;
  } catch (error) {
    if (error instanceof GuardStop && error.actionClass !== 'safe') throw error;
    return undefined;
  }
}

/**
 * A choice from a group: the option whose own name is the answer. A required question whose answer
 * no option offers is asked for, not skipped. Boxes ticked before are cleared only once the chosen
 * one is verified, so a failed choice never destroys the person's earlier answer.
 */
async function chosen(ctx: FillContext, block: Block, selector: string, value: string | boolean): Promise<Filled> {
  const { key, label, required, root } = block;
  const boxes = root.locator(selector);
  const status = { ...await fillRadio(ctx, { key, radios: boxes, value }), label };
  if (status.status === 'skipped' && required) {
    return { pending: { key, label, type: 'radio', required, options: await optionsOf(ctx, block) as string[] } };
  }
  if (status.status === 'filled') {
    // Any other box ticked before is cleared, so the form never carries two answers.
    // A filled choice was matched, so the match is an option.
    const { index: kept } = matchOption(value, await optionsOf(ctx, block) as string[]) as { index: number };
    for (const [index, box] of (await boxes.all()).entries()) {
      if (index !== kept && await box.isChecked()) {
        await ctx.guard(box, { kind: 'setChecked', checked: false });
      }
    }
  }
  return { status };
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
  const value = await valueFor(block, profile);
  if (value === undefined) {
    if (!required) return done({ key, step: ctx.step, status: 'skipped', reason: 'no answer' });
    const options = await optionsOf(ctx, block);
    return { pending: { key, label, type: pendingTypes[control], required, ...(options && { options }) } };
  }
  const input = root.locator(inputs[control]).first();
  switch (control) {
    case 'file':
      // Greenhouse clears the input once it takes the file: only the shown name confirms it.
      // The job-boards layout has no `.filename`: its upload group shows the name, and the exact
      // name is what confirms it (`Accepted file types: pdf` never does).
      return done(await fillFile(ctx, {
        key, input, file: String(value),
        confirmation: await root.locator('.filename').count() > 0 ? root.locator('.filename') : root,
      }));
    case 'select': return done(await fillSelect(ctx, { key, select: input, value }));
    case 'radio': return await chosen(ctx, block, inputs.radio, value);
    // One box, chosen like a radio.
    case 'checkboxes': return await chosen(ctx, block, inputs.checkboxes, value);
    case 'combobox':
      return done(await fillCombobox(ctx, {
        key, input, listbox: root.locator('[role=listbox]'), selected: root.locator('.select__single-value'),
        value: asText(value),
      }));
    case 'location': {
      const coordinates = await root.locator('input[name*=latitude i]').count() > 0;
      return done(await fillLocation(ctx, {
        key, input, listbox: root.locator('[role=listbox]'), value: asText(value),
        // Without coordinates the chosen place shows as the picker's value.
        ...coordinates
          ? { latitude: root.locator('input[name*=latitude i]'), longitude: root.locator('input[name*=longitude i]') }
          : { selected: root.locator('.select__single-value') },
      }));
    }
    default: return done(await fillText(ctx, { key, input, value: asText(value) }));
  }
}
