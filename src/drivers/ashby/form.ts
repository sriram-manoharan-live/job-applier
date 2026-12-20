import { access, constants, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Frame, Locator, Page } from 'playwright';
import { getProfileValue, matchOption, matchQuestion, mergeSynonyms, defaultTables } from '../../fill/match/index.ts';
import { normalize } from '../../fill/primitives/core.ts';
import { normalizeQuestionKey } from '../../profile/normalize.ts';
import type { LoadedProfile, Profile } from '../../profile/index.ts';
import type { PendingQuestion } from '../../types.ts';
import synonymData from './synonyms.json' with { type: 'json' };
import { controlKinds, selectors } from './selectors.ts';

export type Root = Page | Frame;
export type Kind = (typeof controlKinds)[number][0];
export type Value = string | boolean | string[];
export type Step = 'resume' | 'application' | 'voluntary';

/** One question of the rendered form and what the profile says to answer it. */
export interface Entry {
  /** Position among the form's entries; the DOM is addressed by it on every pass. */
  index: number;
  label: string;
  /** Normalized label: the key of `profile.answers` and of a pending question. */
  key: string;
  required: boolean;
  kind: Kind;
  options: string[];
  step: Step;
  /** `undefined` when nothing in the profile answers it. */
  value?: Value;
}

export const asText = (value: Value): string => Array.isArray(value) ? value.join(', ') : String(value);
export const asChoice = (value: Value): string | boolean => typeof value === 'boolean' ? value : asText(value);
export const asList = (value: Value): string[] => Array.isArray(value) ? value : [asText(value)];

const tables = mergeSynonyms(defaultTables, synonymData);


/** Ashby shows one "Name" field; the profile keeps the two halves. */
const fullNameKeys = new Set(['name', 'full name']);

async function kindOf(node: Locator): Promise<Kind> {
  for (const [kind, selector] of controlKinds) {
    if (await node.locator(selector).count() > 0) return kind;
  }
  return 'text';
}

const optionSelectors: Partial<Record<Kind, string>> = {
  radio: selectors.groupOption,
  checkbox: selectors.groupOption,
  select: selectors.dropdownOption,
  yesno: selectors.yesNoButton,
};

async function optionsOf(node: Locator, kind: Kind): Promise<string[]> {
  const selector = optionSelectors[kind];
  return selector ? (await node.locator(selector).allInnerTexts()).map(normalize) : [];
}

/** A file question that wants the resume, not some other attachment (a cover letter, a portfolio). */
const resumeKey = /\b(resume|cv)\b/;

/**
 * A file question's path. The resume comes from the loader's resolved `resumePath` (relative to the
 * profile, defaulting to resume.pdf there), then the raw profile value; any file question, the resume
 * included, can also be answered through `apply resume --answers` under its own key. A page chooses
 * its questions, so only a readable absolute path is ever uploaded: a saved text answer is not one.
 */
async function fileFor(key: string, profile: Profile): Promise<string | undefined> {
  const resume = resumeKey.test(key)
    ? (profile as Partial<LoadedProfile>).resumePath ?? profile.resume
    : undefined;
  const found = resume ?? profile.answers[key];
  if (typeof found !== 'string' || !path.isAbsolute(found)) return undefined;
  const readable = await access(found, constants.R_OK).then(() => stat(found)).then((info) => info.isFile(), () => false);
  return readable ? found : undefined;
}

const choiceKinds = new Set<Kind>(['radio', 'select', 'yesno', 'checkbox']);

/** An answer that names none of the page's options cannot be filled: better to ask than to skip. */
function fitsOptions(kind: Kind, options: readonly string[], value: Value): boolean {
  // A lone consent box can only be satisfied by ticking it: `false` is not an answer to a required one.
  if (kind === 'checkbox' && typeof value === 'boolean' && options.length === 1) return value;
  const wanted = kind === 'checkbox' ? asList(value) : [asChoice(value)];
  return wanted.every((one) => matchOption(one, options).kind === 'option');
}

async function answerFor(label: string, kind: Kind, profile: Profile): Promise<Pick<Entry, 'step' | 'value'>> {
  if (kind === 'file') return { step: 'resume', value: await fileFor(normalizeQuestionKey(label), profile) };
  if (fullNameKeys.has(normalizeQuestionKey(label))) {
    return { step: 'application', value: `${profile.person.firstName} ${profile.person.lastName}` };
  }
  const match = matchQuestion(label, profile, tables);
  if (match.kind === 'path') {
    return {
      step: match.path.startsWith('voluntary.') ? 'voluntary' : 'application',
      value: getProfileValue(profile, match.path) as Value,
    };
  }
  return { step: 'application', value: match.kind === 'answer' ? profile.answers[match.answerKey] : undefined };
}

/** Reads every question on the rendered form, and the profile's answer to each. */
export async function scan(root: Root, profile: Profile): Promise<Entry[]> {
  const nodes = root.locator(selectors.entry);
  const entries: Entry[] = [];
  for (let index = 0, count = await nodes.count(); index < count; index++) {
    const node = nodes.nth(index);
    const title = node.locator(selectors.title);
    // A section heading or note can share the entry class; only a titled entry is a question.
    if (await title.count() === 0) continue;
    const label = normalize(await title.first().innerText());
    const kind = await kindOf(node);
    const required = await node.locator(selectors.requiredTitle).count() > 0 || await node.locator(selectors.requiredControl).count() > 0;
    const options = await optionsOf(node, kind);
    const answer = await answerFor(label, kind, profile);
    if (required && choiceKinds.has(kind) && answer.value !== undefined && !fitsOptions(kind, options, answer.value)) {
      // The mapped value fits nothing here: a valid answer saved under the question's own key
      // (what `apply resume --answers` writes) takes its place, else the run asks.
      const saved = profile.answers[normalizeQuestionKey(label)];
      answer.value = saved !== undefined && fitsOptions(kind, options, saved) ? saved : undefined;
    }
    entries.push({ index, label, key: normalizeQuestionKey(label), kind, required, options, ...answer });
  }
  return entries;
}

const questionTypes: Record<Kind, PendingQuestion['type']> = {
  file: 'file', location: 'text', yesno: 'radio', radio: 'radio', checkbox: 'multiselect',
  select: 'select', textarea: 'textarea', text: 'text',
};

/** Required questions nothing in the profile answers: the run asks instead of guessing (R12). */
export function pendingQuestions(entries: readonly Entry[]): PendingQuestion[] {
  return entries.filter((entry) => entry.required && entry.value === undefined).map((entry) => ({
    key: entry.key, label: entry.label, type: questionTypes[entry.kind], required: true,
    ...(entry.options.length > 0 && { options: entry.options }),
  }));
}

/** The label now shown at an entry's position; empty when the page has no such entry any more. */
export async function labelAt(node: Locator, timeout: number): Promise<string> {
  const title = node.locator(selectors.title).first();
  return normalize(await title.innerText({ timeout }).catch(() => ''));
}

/** The little of the DOM the fingerprint reads (the project has no DOM lib). */
interface Shown { type?: string; checked?: boolean; value?: string; textContent: string | null; getAttribute(name: string): string | null }
interface Question { querySelectorAll(selector: string): ArrayLike<Shown> }

/** A question's state as one string: what the page holds, whatever wrote it. */
export function fingerprintOf(node: Locator, timeout?: number): Promise<string> {
  return node.evaluate((element, locationValue) => {
    const all = (selector: string) => Array.from((element as unknown as Question).querySelectorAll(selector));
    return JSON.stringify([
      all('input:not([type="file"]), textarea, select')
        .map((input) => input.type === 'checkbox' || input.type === 'radio' ? input.checked : input.value),
      all('[aria-pressed]').map((button) => button.getAttribute('aria-pressed')),
      all(locationValue).map((shown) => shown.textContent),
    ]);
  }, selectors.locationValue, { timeout });
}
