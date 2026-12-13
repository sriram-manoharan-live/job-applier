import { readFile, realpath } from 'node:fs/promises';
import { parseProfile } from './load.ts';
import { normalizeQuestionKey } from './normalize.ts';
import { readRoleFiles, writeRoleFiles, type AnswerBank } from './roles.ts';
import { writeProfile } from './save.ts';
import { AnswerValueSchema } from './schema.ts';
import { isRoleIndependent } from './scope.ts';
import type { ProfileSource } from './source.ts';

/**
 * Where a role's answer to this question is saved: where it is already stored (the role first), else the base for a
 * question that does not depend on the role (contact, authorization, demographics), else the role.
 */
export function answerLayer(key: string, roleAnswers: AnswerBank, baseAnswers: AnswerBank): 'role' | 'base' {
  if (Object.hasOwn(roleAnswers, key)) return 'role';
  if (Object.hasOwn(baseAnswers, key)) return 'base';
  return isRoleIndependent(key) ? 'base' : 'role';
}

/** Saves one answer under its normalized key: in the profile file, or in the role's or the base's `answers.json`. */
export async function saveAnswer(source: ProfileSource | string, key: string, value: unknown): Promise<void> {
  const parsedValue = AnswerValueSchema.safeParse(value);
  if (!parsedValue.success) throw new Error('invalid answer value');
  const normalized = normalizeQuestionKey(key);
  if (!normalized) throw new Error('answer key is empty');
  if (typeof source !== 'string' && source.kind === 'role') {
    const { roleAnswers, baseAnswers } = await readRoleFiles(source.home, source.role);
    if (answerLayer(normalized, roleAnswers, baseAnswers) === 'base') {
      await writeRoleFiles(source.home, source.role, { baseAnswers: { ...baseAnswers, [normalized]: parsedValue.data } });
    } else {
      await writeRoleFiles(source.home, source.role, { roleAnswers: { ...roleAnswers, [normalized]: parsedValue.data } });
    }
    return;
  }
  const real = await realpath(typeof source === 'string' ? source : source.path);
  const text = await readFile(real, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Invalid profile ${real}: not valid JSON`);
  }
  parseProfile(raw, real);
  const record = raw as Record<string, unknown>;
  if (record['answers'] === undefined) record['answers'] = {};
  (record['answers'] as Record<string, unknown>)[normalized] = parsedValue.data;
  await writeProfile(real, raw);
}
