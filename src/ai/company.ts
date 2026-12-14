import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import { layerDir } from '../profile/roles.ts';
import { AnswerValueSchema } from '../profile/schema.ts';
import type { ProfileSource } from '../profile/source.ts';
import { readPrivateFile } from '../state/files.ts';

/**
 * Company-specific answers (R56): "Why do you want to work at X?" is saved for that company only. Another company's
 * answer is never filled; it is only handed to the model as a starting point.
 */
const WHY_US = /\b(why (do you want to|would you like to|are you interested in|are you excited (about|to)|do you wish to) (work|join|be part)\b|why (us|this company)\b|what (excites|interests|attracts) you (about|to) (us|our|working (at|for|with)|joining)|interest in (joining|working (at|for|with)))/i;

const fileSchema = z.record(z.string(), z.record(z.string(), AnswerValueSchema));
type CompanyFile = z.infer<typeof fileSchema>;

/** Whether a question is about this employer in particular. */
export function isCompanySpecific(label: string, company: string): boolean {
  const name = normalizeQuestionKey(company);
  const text = normalizeQuestionKey(label);
  return WHY_US.test(label) || (name.length >= 3 && ` ${text} `.includes(` ${name} `));
}

/** The question key with the company's name taken out, so the same question at another company finds the template. */
export function companyKey(label: string, company: string): string {
  const name = normalizeQuestionKey(company);
  const text = normalizeQuestionKey(label);
  return (name ? ` ${text} `.split(` ${name} `).join(' company ') : text).replace(/\s+/g, ' ').trim();
}

/** Where a source keeps its company answers: beside the role's answers, or beside the single profile file. */
export function companyAnswersPath(source: ProfileSource): string {
  return source.kind === 'role'
    ? path.join(layerDir(source.home, source.role), 'company-answers.json')
    : path.join(path.dirname(source.path), 'company-answers.json');
}

async function read(source: ProfileSource): Promise<CompanyFile> {
  const raw = await readPrivateFile(companyAnswersPath(source));
  if (raw === undefined) return {};
  try {
    return fileSchema.parse(JSON.parse(raw));
  } catch {
    return {};
  }
}

export interface CompanyLookup {
  /** This company's own saved answer: filled as is. */
  own?: unknown;
  /** Another company's answer to the same question: a starting point only. */
  template?: string;
}

export async function lookupCompanyAnswer(source: ProfileSource, company: string, key: string): Promise<CompanyLookup> {
  const file = await read(source);
  const name = normalizeQuestionKey(company);
  const own = file[name]?.[key];
  if (own !== undefined) return { own };
  for (const [other, answers] of Object.entries(file).sort(([a], [b]) => a.localeCompare(b))) {
    const value = answers[key];
    if (other !== name && typeof value === 'string') return { template: value };
  }
  return {};
}

export async function saveCompanyAnswer(source: ProfileSource, company: string, key: string, value: unknown): Promise<void> {
  const file = await read(source);
  const name = normalizeQuestionKey(company);
  file[name] = { ...file[name], [key]: AnswerValueSchema.parse(value) };
  await writeFileAtomic(companyAnswersPath(source), `${JSON.stringify(file, null, 2)}\n`);
}

/** Removes a company answer the candidate rejected. */
export async function removeCompanyAnswer(source: ProfileSource, company: string, key: string): Promise<void> {
  const file = await read(source);
  const name = normalizeQuestionKey(company);
  // Only called for an answer the review just listed: it is there.
  delete file[name]![key];
  await writeFileAtomic(companyAnswersPath(source), `${JSON.stringify(file, null, 2)}\n`);
}
