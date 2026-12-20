import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { HomePaths } from '../home/layout.ts';
import { proposeProfileDiff } from '../importer/diff.ts';
import { saveProposal, type Proposal } from '../importer/store.ts';
import { LlmError, type LlmProvider } from '../llm/provider.ts';
import type { ProfileStore } from '../profile/index.ts';
import { extractPdfText, MAX_PDF_BYTES, ResumeError } from './pdf.ts';
import { EXTRACTION_INSTRUCTIONS, extractionJsonSchema, extractionSchema } from './schema.ts';
import { verifyExtraction, type Dropped } from './verify.ts';

export { ResumeError } from './pdf.ts';

/** Where `apply import resume` and the portal look for the resume when no path is given. */
export const defaultResumePath = (home: HomePaths): string => path.join(home.root, 'resume.pdf');

export interface ResumeImportOptions {
  home: HomePaths;
  /** The profile the changes are proposed against. */
  profile: ProfileStore;
  /** The resume PDF. */
  path: string;
  provider: LlmProvider;
  now?: () => Date;
}

export interface ResumeImportResult {
  proposal: Proposal;
  /** Values the model gave that the resume's own text does not back, by section. */
  dropped: Dropped;
}

async function readResume(file: string): Promise<Buffer> {
  // The path is not echoed: it can hold the candidate's name.
  const info = await lstat(file).catch(() => {
    throw new ResumeError('The resume file was not found');
  });
  if (!info.isFile()) throw new ResumeError('The resume must be a regular file');
  if (info.size > MAX_PDF_BYTES) throw new ResumeError(`The resume is larger than ${MAX_PDF_BYTES / 1024 / 1024} MiB`);
  return readFile(file);
}

export async function prepareResume(file: string) {
  const bytes = await readResume(file);
  const { text } = await extractPdfText(bytes);
  return { text, bytes };
}

export async function extractFacts({ text, bytes }: Awaited<ReturnType<typeof prepareResume>>, provider: LlmProvider) {
  const answer = await provider.extractResume({ pdf: bytes, text, jsonSchema: extractionJsonSchema(), instructions: EXTRACTION_INSTRUCTIONS });
  const parsed = extractionSchema.safeParse(answer);
  if (!parsed.success) throw new LlmError('bad-output');
  return { text, ...verifyExtraction(parsed.data, text) };
}

/**
 * Reads the candidate's resume (R45): the text is extracted locally, a model reads it into structured values each with a
 * source quote, and only values whose quote is in the resume are kept. The result is a proposal of profile changes that
 * waits in `imports/` until the candidate accepts it: nothing is written to the profile here.
 */
export async function importResume(options: ResumeImportOptions): Promise<ResumeImportResult> {
  const { home, profile, provider, now = () => new Date() } = options;
  const { facts, dropped } = await extractFacts(await prepareResume(options.path), provider);
  const proposal: Proposal = {
    source: 'resume',
    createdAt: now().toISOString(),
    changes: proposeProfileDiff(await profile.read(), facts),
    files: { found: ['resume.pdf'], missing: [] },
    dropped,
  };
  await saveProposal(home, proposal);
  return { proposal, dropped };
}
