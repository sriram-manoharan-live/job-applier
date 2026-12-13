import { readFile, realpath } from 'node:fs/promises';
import { parseProfile } from './load.ts';
import { normalizeQuestionKey } from './normalize.ts';
import { writeProfile } from './save.ts';
import { AnswerValueSchema } from './schema.ts';

export async function saveAnswer(profilePath: string, key: string, value: unknown): Promise<void> {
  const parsedValue = AnswerValueSchema.safeParse(value);
  if (!parsedValue.success) throw new Error('invalid answer value');
  const normalized = normalizeQuestionKey(key);
  if (!normalized) throw new Error('answer key is empty');
  const real = await realpath(profilePath);
  const source = await readFile(real, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(source) as unknown;
  } catch {
    throw new Error(`Invalid profile ${real}: not valid JSON`);
  }
  parseProfile(raw, real);
  const record = raw as Record<string, unknown>;
  if (record['answers'] === undefined) record['answers'] = {};
  (record['answers'] as Record<string, unknown>)[normalized] = parsedValue.data;
  await writeProfile(real, raw);
}
