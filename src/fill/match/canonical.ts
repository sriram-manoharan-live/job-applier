/**
 * A normalized question key with the wording around the question taken off, so that a sentence-style label
 * ("Please provide your phone number", "What is your email address?", "LinkedIn profile (optional)") reads like
 * the plain one ("phone number", "email address", "linkedin profile"). Deterministic: a fixed list of lead-ins
 * and trailing qualifiers, removed until none is left. The input is already `normalizeQuestionKey`'d.
 */
const leadIns: readonly RegExp[] = [
  /^(please|kindly)\s+/,
  /^(could|can|would|will) you (please )?(provide|share|enter|give|list|tell|send)( with)?( us)?( with)?( your)?\s+/,
  /^(provide|enter|share|list|include|give|add|input|type|insert|tell us)( with)?( us)?( with)?\s+/,
  /^(what|which) (is|are)\s+/,
  /^(whats|what s)\s+/,
  /^(your|the)\s+/,
];

const trailers: readonly RegExp[] = [
  /\s+(optional|required|if (applicable|any|available)|please|here|below)$/,
];

/** "in the US", "to the U.S.A.": a word "us" only counts after a preposition, so "tell us" stays as it is. */
const unitedStates = /\b(in|to|within|for|across) (the )?(u s a|u s|usa|us|united states of america|america)\b/g;

export function canonicalQuestionKey(key: string): string {
  let text = key.replace(unitedStates, '$1 the united states');
  for (let changed = true; changed;) {
    changed = false;
    for (const pattern of [...leadIns, ...trailers]) {
      const next = text.replace(pattern, '');
      // A lead-in is never the whole question: "please" alone stays.
      if (next !== text && next.trim() !== '') {
        text = next.trim();
        changed = true;
      }
    }
  }
  return text;
}
