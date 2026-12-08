import { readFile as fsReadFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveHomeRoot } from '../home/layout.ts';

/**
 * PII-like content scanner (R27). Reused by `apply capture` (R30).
 *
 * A hit carries the file, the line and the pattern name and nothing else: there is deliberately no
 * field for the matched text, so no caller can print it by accident.
 */
export type PiiPattern = 'email' | 'phone' | 'ssn' | 'street-address' | 'profile-value' | 'too-large-to-scan';

/** Patterns found by reading a file's text; `too-large-to-scan` is a file-level result. */
type TextPattern = Exclude<PiiPattern, 'too-large-to-scan'>;

export type PiiHit = { file: string; line: number; pattern: PiiPattern };

export type AllowEntry = { glob: RegExp; line: number | null; pattern: PiiPattern };

const PATTERNS: readonly PiiPattern[] = [
  'email',
  'phone',
  'ssn',
  'street-address',
  'profile-value',
  'too-large-to-scan',
];

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MIN_PROFILE_VALUE_LENGTH = 4;

// The separator may be percent- or HTML-encoded, as in captured form bodies and HAR files.
const AT = String.raw`(?:@|%40|&#0*64;|&commat;)`;
const AT_HINT = /@|%40|&#0*64;|&commat;/i;
const EMAIL = new RegExp(String.raw`[A-Za-z0-9._%+-]+${AT}((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})`, 'gi');
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org'];
const RESERVED_TLDS = ['test', 'example', 'invalid', 'localhost'];

// 10-digit NANP numbers need a separator or parentheses; 7-digit ones need the dash; E.164 needs
// the +1. A NANP exchange never starts with 0 or 1, which keeps ranges like 100-2000 out.
const PHONE_FULL =
  /(?<![\w.])(?:\+?1[ .-]?)?(?:\([2-9]\d{2}\)[ .-]?|[2-9]\d{2}[ .-])([2-9]\d{2})[ .-](\d{4})(?![\w-])/g;
const PHONE_LOCAL = /(?<![\w.-])([2-9]\d{2})-(\d{4})(?![\w-])/g;
const PHONE_E164 = /(?<![\w+])\+1[2-9]\d{2}([2-9]\d{2})(\d{4})(?!\d)/g;
const SSN = /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/;
// House number, 1-4 name words (Capitalised, UPPER, ordinal like 5th, or a lone N/S/E/W), a street type.
const STREET_WORD = String.raw`(?:[A-Z][a-z]+|[A-Z]{2,}|\d{1,3}(?:st|nd|rd|th)|[NSEW])\.?`;
const STREET_TYPE =
  'Street|Avenue|Road|Boulevard|Lane|Drive|Court|Place|Way|Terrace|Parkway|St|Ave|Rd|Blvd|Ln|Dr|Ct|Pl|Pkwy';
const STREET = new RegExp(
  String.raw`\b\d{1,6}\s+(?:${STREET_WORD}\s+){1,4}(?:${STREET_TYPE}|${STREET_TYPE.toUpperCase()})\b`,
);

function isReservedDomain(domain: string): boolean {
  const d = domain.toLowerCase();
  const tld = d.slice(d.lastIndexOf('.') + 1);
  if (RESERVED_TLDS.includes(tld)) return true;
  return RESERVED_DOMAINS.some((r) => d === r || d.endsWith(`.${r}`));
}

function hasEmail(line: string): boolean {
  if (!AT_HINT.test(line)) return false; // also keeps long minified lines out of the regex
  for (const m of line.matchAll(EMAIL)) {
    if (!isReservedDomain(m[1] as string)) return true;
  }
  return false;
}

function isReservedLine(exchange: string, lineNumber: string): boolean {
  return exchange === '555' && lineNumber >= '0100' && lineNumber <= '0199';
}

function hasPhone(line: string): boolean {
  return [PHONE_FULL, PHONE_LOCAL, PHONE_E164].some((re) =>
    [...line.matchAll(re)].some((m) => !isReservedLine(m[1] as string, m[2] as string)),
  );
}

/** True for a Node "file not found" error. */
export function isEnoent(e: unknown): boolean {
  return (e as NodeJS.ErrnoException).code === 'ENOENT';
}

export type ScanOptions = {
  file: string;
  /** Values that must never appear (e.g. the dummy profile's). Matched case-insensitively. */
  extraValues?: readonly string[];
  allow?: readonly AllowEntry[];
};

export function scanText(text: string, opts: ScanOptions): PiiHit[] {
  const values = (opts.extraValues ?? [])
    // A value with no letter (a postal code, a bare number) would match unrelated numbers.
    .filter((v) => v.length >= MIN_PROFILE_VALUE_LENGTH && /\p{L}/u.test(v))
    .map((v) => v.toLowerCase());
  // A phone-like value (no letter, 7+ digits) matches as a standalone digit run, however it is written.
  // Reserved 555-01xx numbers are fictional by definition, so a dummy profile using one is not a leak.
  const digitValues = (opts.extraValues ?? [])
    .map(digitsOf)
    .filter((d) => d.length >= MIN_DIGIT_VALUE && !/^\d{3}5550[1]\d{2}$/.test(d));
  const allow = (opts.allow ?? []).filter((a) => a.glob.test(opts.file));
  const hits: PiiHit[] = [];
  text.split(/\r?\n/).forEach((content, index) => {
    const line = index + 1;
    const lower = content.toLowerCase();
    const found: Record<TextPattern, boolean> = {
      email: hasEmail(content),
      phone: hasPhone(content),
      ssn: SSN.test(content),
      'street-address': STREET.test(content),
      'profile-value':
        values.some((v) => containsStandalone(lower, v)) ||
        (digitValues.length > 0 && digitValues.some((d) => hasDigitRun(content, d))),
    };
    for (const [pattern, isFound] of Object.entries(found) as [TextPattern, boolean][]) {
      if (!isFound) continue;
      if (allow.some((a) => a.pattern === pattern && (a.line === null || a.line === line))) continue;
      hits.push({ file: opts.file, line, pattern });
    }
  });
  return hits;
}

const MIN_DIGIT_VALUE = 7;

/** Digits only, without a leading US country code, so +1 (415)... equals 415... */
function nationalDigits(d: string): string {
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}

function digitsOf(v: string): string {
  return /\p{L}/u.test(v) ? '' : nationalDigits(v.replace(/\D/g, ''));
}

/** True when `digits` is one of the line's digit runs, ignoring separators between digits. */
function hasDigitRun(line: string, digits: string): boolean {
  return line
    .replace(/(?<=\d)[\s().-]+(?=\d)/g, '')
    .split(/\D+/)
    .some((run) => nationalDigits(run) === digits);
}

/** True when `needle` occurs in `haystack` not glued to other letters or digits (so not inside a hash). */
function containsStandalone(haystack: string, needle: string): boolean {
  const isWord = (c: string | undefined): boolean => c !== undefined && /[a-z0-9]/.test(c);
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    if (!isWord(haystack[at - 1]) && !isWord(haystack[at + needle.length])) return true;
  }
  return false;
}

function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === '*' && glob[i + 1] === '*' && glob[i + 2] === '/') {
      source += '(?:.*/)?'; // `a/**/b` also matches `a/b`
      i += 2;
    } else if (c === '*' && glob[i + 1] === '*') {
      source += '.*';
      i++;
    } else if (c === '*') {
      source += '[^/]*';
    } else {
      source += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

/**
 * Parse `.pii-allowlist`: `<path-glob>:<pattern>` or `<path-glob>:<line>:<pattern>`, `#` comments.
 * Entries name a file and a pattern, never a value: a value would put PII in the repo.
 */
export function parseAllowlist(text: string): AllowEntry[] {
  const entries: AllowEntry[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const content = raw.replace(/#.*$/, '').trim();
    if (content === '') return;
    const parts = content.split(':').map((p) => p.trim());
    const pattern = parts[parts.length - 1] as string;
    const lineText = parts.length === 3 ? (parts[1] as string) : null;
    const line = lineText === null ? null : Number(lineText);
    const valid =
      (parts.length === 2 || parts.length === 3) &&
      (PATTERNS as readonly string[]).includes(pattern) &&
      (line === null || (Number.isInteger(line) && line > 0));
    if (!valid) throw new Error(`.pii-allowlist line ${index + 1}: expected <glob>[:<line>]:<pattern>`);
    // `**` or `*` would switch a pattern off for the whole repo; name a path.
    if (/^[*/]*$/.test(parts[0] as string)) throw new Error(`.pii-allowlist line ${index + 1}: glob must name a path`);
    entries.push({ glob: globToRegExp(parts[0] as string), line, pattern: pattern as PiiPattern });
  });
  return entries;
}

// Only fields that identify a person. Generic values (a job title, a country, "Yes") would match
// ordinary prose all over the repo, and so would a dummy surname that is an ordinary word.
const IDENTIFYING_FIELDS: readonly (readonly [string, readonly string[] | null])[] = [
  ['person', ['firstName', 'preferredName']],
  ['contact', ['email', 'phone']],
  ['address', ['line1', 'line2']],
  ['links', null], // every link
];

function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

/** The identifying string values of a parsed profile. */
export function profileValues(json: unknown): string[] {
  const root = asRecord(json);
  const values: unknown[] = [];
  for (const [section, keys] of IDENTIFYING_FIELDS) {
    const obj = asRecord(root[section]);
    values.push(...(keys ?? Object.keys(obj)).map((k) => obj[k]));
  }
  return values.filter((v): v is string => typeof v === 'string');
}

/** Values of `<home>/dummy/profile.json`, or [] when it is absent. Never logs. */
export async function loadDummyProfileValues(
  home: string = resolveHomeRoot(),
  readFile: (p: string) => Promise<string> = (p) => fsReadFile(p, 'utf8'),
): Promise<string[]> {
  let raw: string;
  try {
    raw = await readFile(path.join(home, 'dummy', 'profile.json'));
  } catch (e) {
    if (isEnoent(e)) return [];
    throw e;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // JSON.parse quotes the input in its message; that would print profile text.
    throw new Error('dummy/profile.json is not valid JSON');
  }
  return profileValues(parsed);
}

export function isProbablyText(buf: Uint8Array): boolean {
  return !buf.subarray(0, 8192).includes(0);
}

export type ScanFilesOptions = {
  /** Directory the relative paths are resolved against. */
  root: string;
  readFile?: (p: string) => Promise<Uint8Array>;
  extraValues?: readonly string[];
  allow?: readonly AllowEntry[];
};

/**
 * Scan files by repo-relative path. Binary, missing and directory paths are skipped. A text file too large to
 * scan is reported as `too-large-to-scan` rather than passed silently (allowlist it if intended).
 */
export async function scanFiles(paths: readonly string[], opts: ScanFilesOptions): Promise<PiiHit[]> {
  const read = opts.readFile ?? ((p: string) => fsReadFile(path.resolve(opts.root, p)));
  const hits: PiiHit[] = [];
  for (const file of paths) {
    let buf: Uint8Array;
    try {
      buf = await read(file);
    } catch (e) {
      // Missing (deleted but tracked) or a directory (submodule, link to a folder): nothing to scan.
      if (isEnoent(e) || (e as NodeJS.ErrnoException).code === 'EISDIR') continue;
      throw e;
    }
    if (!isProbablyText(buf)) continue;
    if (buf.length > MAX_FILE_BYTES) {
      const allowed = (opts.allow ?? []).some((a) => a.pattern === 'too-large-to-scan' && a.glob.test(file));
      if (!allowed) hits.push({ file, line: 0, pattern: 'too-large-to-scan' });
      continue;
    }
    const scanOpts: ScanOptions = { file };
    if (opts.extraValues) scanOpts.extraValues = opts.extraValues;
    if (opts.allow) scanOpts.allow = opts.allow;
    hits.push(...scanText(Buffer.from(buf).toString('utf8'), scanOpts));
  }
  return hits;
}

/** `file:line  pattern` per hit. Never includes the matched text. */
export function formatHits(hits: readonly PiiHit[]): string {
  return hits.map((h) => `${h.file}:${h.line}  ${h.pattern}`).join('\n');
}
