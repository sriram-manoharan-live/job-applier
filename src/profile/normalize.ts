export function normalizeQuestionKey(label: string): string {
  return label.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/(?<=[\p{L}\p{N}])['’.]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
