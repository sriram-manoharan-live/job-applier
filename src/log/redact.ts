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

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const SSN = /(?<!\d)\d{3}[- ]?\d{2}[- ]?\d{4}(?!\d)/g;
const PHONE =
  /(?<![\w])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?!\d)|(?<!\d)\d{3}-\d{4}(?!\d)/g;

/** Builds a function that scrubs the given sensitive values and generic PII patterns from text. */
export function createRedactor(sensitive: Iterable<string>): (text: string) => string {
  const values = [...new Set([...sensitive].map((s) => s.trim()))]
    .filter((s) => s.length >= MIN_SENSITIVE_LENGTH)
    .sort((a, b) => b.length - a.length);
  const valuePattern =
    values.length === 0
      ? undefined
      : new RegExp(
          values.map((s) => s.split(/\s+/).map(escapeRegExp).join('\\s+')).join('|'),
          'gi',
        );
  return (text) => {
    const scrubbed = valuePattern ? text.replace(valuePattern, REDACTED) : text;
    return scrubbed.replace(EMAIL, REDACTED).replace(SSN, REDACTED).replace(PHONE, REDACTED);
  };
}
