export function normalizeQuestionKey(label: string): string {
  return label.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/(?<=[\p{L}\p{N}])['’.]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const splitCamelCase = (key: string): string =>
  key.replace(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})/gu, ' ');

/**
 * Whether a stored answer key answers the normalized question `key`: the exact key `saveAnswer` writes, or an older
 * spelling (any case or punctuation, camelCase) that normalizes to it. The engine and the portal share this test.
 */
export const answersQuestion = (stored: string, key: string): boolean =>
  stored === key || normalizeQuestionKey(stored) === key || normalizeQuestionKey(splitCamelCase(stored)) === key;
