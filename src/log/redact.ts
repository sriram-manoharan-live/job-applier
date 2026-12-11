export const REDACTED = "[REDACTED]";

/**
 * Sensitive values shorter than this are not scrubbed from free text: one- and two-letter values
 * ("Y", "NY") are not identifying on their own and would blank unrelated words.
 */
export const MIN_SENSITIVE_LENGTH = 3;
const MAX_NAME_WORDS = 3;
const MIN_NAME_PART_LENGTH = 4;

/** Every string leaf of a JSON-like value (objects, arrays, nested). Cycle-safe. */
export function stringLeaves(value: unknown): string[] {
  const out: string[] = [];
  const seen = new WeakSet<object>();
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      out.push(v);
    } else if (typeof v === "object" && v !== null) {
      if (seen.has(v)) return;
      seen.add(v);
      for (const child of Object.values(v)) walk(child);
    }
  };
  walk(value);
  return out;
}

export const escapeRegExp = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Every pattern is anchored by a lookbehind so a long run without a match is scanned once,
// not once per start position (the unanchored form was quadratic on long messages).
const EMAIL =
  /(?<![\p{L}\p{N}_.+-])(?<![\p{L}\p{N}_.+-]')[\p{L}\p{N}_.+-]+(?:'[\p{L}\p{N}_.+-]+)*@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
// [\w-] boundaries keep pieces of UUIDs and other identifiers intact.
const SSN = /(?<![\w-])\d{3}[- ]?\d{2}[- ]?\d{4}(?![\w-])/g;
// International: +CC then 2-4 separated groups (e.g. +44 20 7946 0958). Bounded, so linear.
const PHONE_INTL = /(?<![\w+-])\+\d{1,3}(?:[\s.-]\d{2,5}){2,4}(?![\w-])/g;
const PHONE =
  /(?<![\w+-])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?![\w-])|(?<![\w-])\d{3}-\d{4}(?![\w-])/g;

// Separated forms only, for URL paths: plain digit runs there are job IDs and must survive.
const SSN_SEPARATED = /(?<![\w-])\d{3}[- ]\d{2}[- ]\d{4}(?![\w-])/g;
const PHONE_SEPARATED =
  /(?<![\w+-])(?:\+?\d{1,3}[\s.-])?(?:\(\d{3}\)\s?\d{3}[\s.-]\d{4}|\d{3}[\s.-]\d{3}[\s.-]\d{4})(?![\w-])/g;

export interface Redactor {
  /** Free text: sensitive values plus email, phone and SSN-like patterns. */
  text(s: string): string;
  /**
   * URL paths: sensitive values, emails, and only the separated forms of SSN and phone numbers.
   * Bare digit runs would destroy numeric job IDs, which make the logged URL useful for debugging.
   */
  path(s: string): string;
  /** Adds values learned after creation (a loaded profile, a password, a verification code). */
  add(values: string | Iterable<string>): void;
}

/** A bare string is one value, not an iterable of characters (each too short to scrub). */
const asValues = (v: string | Iterable<string>): Iterable<string> =>
  typeof v === "string" ? [v] : v;

const PHONE_LIKE = /^[\d\s().+-]+$/;
const MIN_PHONE_DIGITS = 7;

/**
 * One alternative per value. Phone-like values match their digits in any formatting, bounded by
 * non-digits. Other values are bounded by non-letters only, so "eyes" never matches "Yes" but
 * "Zebulon123" does; their words may be joined by whitespace, '+', '.', '_', '-' or nothing.
 */
function valueSource(v: string): string {
  const digits = v.replace(/\D/g, "");
  if (PHONE_LIKE.test(v) && digits.length >= MIN_PHONE_DIGITS) {
    // The country code is optional both ways, so +1 212 555 0142 and 2125550142 are one number.
    const national = digits.slice(-10);
    const cc = digits.length > 10 ? digits.slice(0, -10) : "1";
    const gap = "[\\s().+-]*";
    const spread = (d: string): string => d.split("").join(gap);
    return `(?<!\\d)(?:\\+?${gap}${spread(cc)}${gap})?${spread(national)}(?!\\d)`;
  }
  // Purely numeric values (years, postcodes) must not match inside longer numbers such as job IDs.
  if (/^\d+$/.test(v)) return `(?<![\\p{L}\\p{N}])${v}(?![\\p{L}\\p{N}])`;
  // A JSON-escaped newline or tab ("\\n") in a logged string counts as whitespace too.
  const words = v
    .split(/\s+/)
    .map(escapeRegExp)
    .join("(?:[\\s+._-]|\\\\[nrt])*");
  return `(?<!\\p{L})${words}(?!\\p{L})`;
}

/** Builds a redactor for the given sensitive values and the generic PII patterns. */
export function createRedactor(
  sensitive: string | Iterable<string> = [],
): Redactor {
  const values = new Set<string>();
  let valuePattern: RegExp | undefined;

  const add = (more: string | Iterable<string>): void => {
    for (const s of asValues(more)) {
      const v = s.normalize("NFC").trim();
      if (v.length >= MIN_SENSITIVE_LENGTH) values.add(v);
      // Short names and titles also appear reordered or in part ("Quillfeather, Zebulon").
      const parts = v.split(/[\s,]+/).filter(Boolean);
      if (parts.length > 1 && parts.length <= MAX_NAME_WORDS) {
        for (const w of parts)
          if (w.length >= MIN_NAME_PART_LENGTH && /^\p{L}+$/u.test(w))
            values.add(w);
      }
    }
    const sorted = [...values].sort((a, b) => b.length - a.length);
    valuePattern =
      sorted.length === 0
        ? undefined
        : new RegExp(sorted.map(valueSource).join("|"), "giu");
  };
  add(sensitive);

  const scrubValues = (s: string): string => {
    const n = s.normalize("NFC");
    return valuePattern ? n.replace(valuePattern, REDACTED) : n;
  };

  return {
    text: (s) =>
      scrubValues(s)
        .replace(EMAIL, REDACTED)
        .replace(SSN, REDACTED)
        .replace(PHONE, REDACTED)
        .replace(PHONE_INTL, REDACTED),
    path: (s) =>
      scrubValues(s)
        .replace(EMAIL, REDACTED)
        .replace(SSN_SEPARATED, REDACTED)
        .replace(PHONE_SEPARATED, REDACTED),
    add,
  };
}
