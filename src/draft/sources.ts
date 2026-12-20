import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { HomePaths } from '../home/layout.ts';
import { importsDir } from '../importer/store.ts';
import type { LoadedProfile } from '../profile/index.ts';
import { defaultResumePath } from '../resume/index.ts';
import { extractPdfText, MAX_PDF_BYTES } from '../resume/pdf.ts';
import { isGuardedKey } from './guard.ts';
import type { SourceKind } from './schema.ts';

/** The candidate's own material, each as plain text, so a quote can be checked against exactly what the model saw. */
export type Sources = Partial<Record<SourceKind, string>>;

/** Longest text kept per source; a resume or export beyond this is cut (the model is told nothing past it exists). */
export const MAX_SOURCE_CHARS = 60_000;

/**
 * Profile sections that never go to the model: demographics, work authorization (legal statements), contact details
 * and address (the form fills those itself; keeping them out means an injected question cannot draw them out), the
 * dummy flag, file paths, and the answers (they are their own source, filtered).
 */
const HIDDEN = new Set(['voluntary', 'workAuthorization', 'contact', 'address', 'phoneType', 'dummy', 'answers', 'resume', 'resumePath', 'pronouns', 'schemaVersion']);

/** `path: value` lines, one per leaf, in a stable order so the cached prefix is the same for every question. */
function lines(value: unknown, prefix: string, out: string[]): void {
  if (value === null || value === undefined || value === '') return;
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item !== 'object' || item === null)) {
      if (value.length) out.push(`${prefix}: ${value.join(', ')}`);
      return;
    }
    value.forEach((item, index) => lines(item, `${prefix}[${index}]`, out));
    return;
  }
  if (typeof value === 'object') {
    for (const key of Object.keys(value).sort()) lines((value as Record<string, unknown>)[key], `${prefix}.${key}`, out);
    return;
  }
  out.push(`${prefix}: ${String(value)}`);
}

export function profileText(profile: LoadedProfile): string {
  const out: string[] = [];
  const record = profile as unknown as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    if (!HIDDEN.has(key)) lines(record[key], key, out);
  }
  return out.join('\n');
}

/** Saved answers, minus any about a never-draft subject: those must not seed a drafted answer either. */
export function answersText(answers: Record<string, unknown>): string {
  const out: string[] = [];
  for (const key of Object.keys(answers).sort()) {
    if (isGuardedKey(key)) continue;
    const value = answers[key];
    out.push(`${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
  }
  return out.join('\n');
}

const cap = (text: string) => text.length > MAX_SOURCE_CHARS ? text.slice(0, MAX_SOURCE_CHARS) : text;

/** The resume's text when `resume.pdf` is there and readable; otherwise nothing (drafting goes on without it). */
async function resumeText(home: HomePaths): Promise<string | undefined> {
  const file = defaultResumePath(home);
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_PDF_BYTES) return undefined;
  try {
    return (await extractPdfText(await readFile(file))).text;
  } catch {
    return undefined;
  }
}

/** The LinkedIn export files that describe the candidate (not their messages or connections). */
const LINKEDIN_FILES = /^\d+-(Profile|Positions|Education|Skills|Projects|Certifications|Languages|Honors|Volunteering)(_\d+)?\.csv$/i;

/** The newest private copy of the LinkedIn export (`apply import linkedin --copy`), if the candidate kept one. */
async function linkedinText(home: HomePaths): Promise<string | undefined> {
  const root = importsDir(home);
  const copies = (await readdir(root).catch(() => [] as string[])).filter((name) => /^linkedin-[\w-]+$/.test(name)).sort();
  const newest = copies.at(-1);
  if (!newest) return undefined;
  const directory = path.join(root, newest);
  const files = (await readdir(directory).catch(() => [] as string[])).filter((name) => LINKEDIN_FILES.test(name)).sort();
  const parts: string[] = [];
  for (const name of files) {
    const text = await readFile(path.join(directory, name), 'utf8').catch(() => undefined);
    if (text?.trim()) parts.push(`# ${name.replace(/^\d+-/, '')}\n${text.trim()}`);
  }
  return parts.length ? parts.join('\n\n') : undefined;
}

/** Everything the model may ground an answer in: the run's profile (role merged), its answers, the resume and LinkedIn. */
export async function collectSources(home: HomePaths, profile: LoadedProfile, extracted?: string): Promise<Sources> {
  const sources: Sources = {};
  // A valid profile always has a name, so this source is never empty.
  sources.profile = cap(profileText(profile));
  const answerLines = answersText(profile.answers);
  if (answerLines) sources.answers = cap(answerLines);
  const resume = extracted ?? await resumeText(home);
  if (resume?.trim()) sources.resume = cap(resume.trim());
  const linkedin = await linkedinText(home);
  if (linkedin) sources.linkedin = cap(linkedin);
  return sources;
}
