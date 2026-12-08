export const REDACTED = '[REDACTED]';

/**
 * Sensitive values shorter than this are not scrubbed from free text: one- and two-letter values
 * ("Y", "NY") are not identifying on their own and would blank unrelated words.
 */
export const MIN_SENSITIVE_LENGTH = 3;

/** Every string leaf of a JSON-like value (objects, arrays, nested). Cycle-safe. */
export function stringLeaves(value: unknown): string[] {
  const out: string[] = [];
  const seen = new WeakSet<object>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      out.push(v);
    } else if (typeof v === 'object' && v !== null) {
      if (seen.has(v)) return;
      seen.add(v);
      for (const child of Object.values(v)) walk(child);
    }
  };
  walk(value);
  return out;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Every pattern is anchored by a lookbehind so a long run without a match is scanned once,
// not once per start position (the unanchored form was quadratic on long messages).
const EMAIL = /(?<![\w.+-])[\w.+-]+(?:'[\w.+-]+)*@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
// [\w-] boundaries keep pieces of UUIDs and other identifiers intact.
const SSN = /(?<![\w-])\d{3}[- ]?\d{2}[- ]?\d{4}(?![\w-])/g;
const PHONE =
  /(?<![\w+-])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?![\w-])|(?<![\w-])\d{3}-\d{4}(?![\w-])/g;

export interface Redactor {
  /** Free text: sensitive values plus email, phone and SSN-like patterns. */
  text(s: string): string;
  /**
   * URL paths: sensitive values and emails only. Phone/SSN patterns would destroy numeric job IDs,
   * which are what make the logged URL useful for debugging.
   */
  path(s: string): string;
  /** Adds values learned after creation (a loaded profile, a password, a verification code). */
  add(values: string | Iterable<string>): void;
}

/** A bare string is one value, not an iterable of characters (each too short to scrub). */
const asValues = (v: string | Iterable<string>): Iterable<string> =>
  typeof v === 'string' ? [v] : v;

const PHONE_LIKE = /^[\d\s().+-]+$/;
const MIN_PHONE_DIGITS = 7;

/**
 * One alternative per value. Phone-like values match their digits in any formatting, bounded by
 * non-digits. Other values are bounded by non-letters only, so "eyes" never matches "Yes" but
 * "Zebulon123" does; their words may be joined by whitespace, '+', '.', '_', '-' or nothing.
 */
function valueSource(v: string): string {
  const digits = v.replace(/\D/g, '');
  if (PHONE_LIKE.test(v) && digits.length >= MIN_PHONE_DIGITS) {
    return `(?<!\\d)${digits.split('').join('[\\s().+-]*')}(?!\\d)`;
  }
  const words = v.split(/\s+/).map(escapeRegExp).join('[\\s+._-]*');
  return `(?<!\\p{L})${words}(?!\\p{L})`;
}

/** Builds a redactor for the given sensitive values and the generic PII patterns. */
export function createRedactor(sensitive: string | Iterable<string> = []): Redactor {
  const values = new Set<string>();
  let valuePattern: RegExp | undefined;

  const add = (more: string | Iterable<string>): void => {
    for (const s of asValues(more)) {
      const v = s.normalize('NFC').trim();
      if (v.length >= MIN_SENSITIVE_LENGTH) values.add(v);
    }
    const sorted = [...values].sort((a, b) => b.length - a.length);
    valuePattern =
      sorted.length === 0 ? undefined : new RegExp(sorted.map(valueSource).join('|'), 'giu');
  };
  add(sensitive);

  const scrubValues = (s: string): string => {
    const n = s.normalize('NFC');
    return valuePattern ? n.replace(valuePattern, REDACTED) : n;
  };

  return {
    text: (s) =>
      scrubValues(s).replace(EMAIL, REDACTED).replace(SSN, REDACTED).replace(PHONE, REDACTED),
    path: (s) => scrubValues(s).replace(EMAIL, REDACTED),
    add,
  };
}
