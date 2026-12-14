import { normalizeForQuote } from '../resume/verify.ts';

/**
 * The claim checker (R56): an answer may only state facts found in the candidate's own sources. It pulls the checkable
 * claims out of the answer's text (numbers and years of experience, degrees, named things such as employers, schools
 * and products, technical skills) and returns the ones the sources do not back. Strict on purpose: a claim it cannot
 * find means the candidate is asked instead.
 */

/** Degree families: "MSc" in an answer is backed by "Master of Science" in the resume. */
const DEGREES: readonly [string, RegExp][] = [
  ['doctorate', /\b(ph\.? ?d|doctorate|doctoral|d\.? ?phil)\b/i],
  ['master', /(\bmaster'?s?\b|\bm\.? ?sc\b|\bm\.s\.|\bm\.? ?eng\b|\bmba\b|\bm\.a\.)/i],
  ['bachelor', /(\bbachelor'?s?\b|\bb\.? ?sc\b|\bb\.s\.|\bb\.? ?eng\b|\bb\.? ?tech\b|\bb\.a\.)/i],
  ['associate', /\bassociate'?s? degree\b/i],
];

/** Technical skills written in lower case that the capitalized-word rule would miss. */
const SKILLS = [
  'python', 'java', 'javascript', 'typescript', 'golang', 'rust', 'ruby', 'kotlin', 'swift', 'scala', 'haskell', 'elixir',
  'php', 'perl', 'sql', 'nosql', 'postgres', 'postgresql', 'mysql', 'mongodb', 'redis', 'kafka', 'spark', 'hadoop',
  'kubernetes', 'docker', 'terraform', 'ansible', 'aws', 'gcp', 'azure', 'react', 'angular', 'vue', 'svelte', 'django',
  'flask', 'rails', 'spring', 'graphql', 'grpc', 'tensorflow', 'pytorch', 'linux', 'snowflake', 'airflow', 'dbt',
  'elasticsearch', 'cassandra', 'dynamodb', 'jenkins', 'figma', 'tableau', 'salesforce', 'excel', 'matlab',
];

/** Capitalized words that are not claims about the candidate. */
const COMMON = new Set([
  'i', 'i\'m', 'i\'ve', 'i\'d', 'i\'ll', 'my', 'me', 'we', 'our', 'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to',
  'for', 'of', 'with', 'as', 'by', 'from', 'yes', 'no', 'not', 'this', 'that', 'these', 'those', 'it', 'its', 'he', 'she',
  'they', 'you', 'your', 'have', 'has', 'had', 'am', 'is', 'are', 'was', 'were', 'be', 'been', 'over', 'about', 'across',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november',
  'december', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'currently', 'previously',
  'most', 'recently', 'since', 'during', 'while', 'when', 'where', 'what', 'which', 'who', 'why', 'how', 'all', 'both',
  'each', 'every', 'some', 'many', 'several', 'more', 'less', 'none', 'n/a', 'na', 'open', 'remote', 'hybrid', 'onsite',
]);

const word = (text: string) => text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#]+$/gu, '');

export interface ClaimCheck {
  /** The answer's text, as it would be filled. */
  answer: string;
  /** The candidate's sources, as the model saw them. */
  sources: readonly string[];
  /** Words the question itself supplies (its label, options, the company): saying them back claims nothing. */
  allowed?: readonly string[];
  now?: Date;
}

/** Every distinct number in a text, as written. */
const numbersIn = (text: string) => new Set(text.match(/\d+(?:\.\d+)?/g) ?? []);

/** From the earliest year a source names to now: the most experience the sources could account for. */
function yearSpan(haystack: string, now: Date): number {
  const years = [...haystack.matchAll(/\b(19[5-9]\d|20\d\d)\b/g)].map((match) => Number(match[1]));
  return years.length ? now.getUTCFullYear() - Math.min(...years) : 0;
}

/** The answer's claims that the sources do not back. Empty means the answer may be used. */
export function unsupportedClaims({ answer, sources, allowed = [], now = new Date() }: ClaimCheck): string[] {
  const haystack = normalizeForQuote(sources.join('\n'));
  const given = normalizeForQuote(allowed.join('\n'));
  const backed = (term: string) => {
    const needle = normalizeForQuote(term);
    return haystack.includes(needle) || given.includes(needle);
  };
  const missing = new Set<string>();

  const known = numbersIn(`${haystack}\n${given}`);
  const span = yearSpan(haystack, now);
  for (const match of answer.matchAll(/(\d+(?:\.\d+)?)(\+)?(\s*(?:years?|yrs?)\b)?/gi)) {
    const value = match[1]!;
    if (known.has(value)) continue;
    // "N years of experience" is also backed by the dates themselves: no more years than the sources span.
    if (match[3] && Number(value) <= span) continue;
    missing.add(value);
  }

  for (const [family, pattern] of DEGREES) {
    if (pattern.test(answer) && !pattern.test(haystack) && !pattern.test(given)) missing.add(family);
  }

  // Named things: a capitalized word that does not start a sentence, or a word with a technical shape (C++, C#, Node.js).
  const sentences = answer.split(/(?<=[.!?:;\n])\s+/);
  for (const sentence of sentences) {
    const words = sentence.split(/\s+/).filter(Boolean);
    words.forEach((raw, index) => {
      const term = word(raw);
      if (!term || COMMON.has(term.toLowerCase())) return;
      const technical = /[+#]|\.\w/.test(term) || SKILLS.includes(term.toLowerCase());
      const named = index > 0 && /^\p{Lu}/u.test(term) && !/^\d/.test(term);
      if ((technical || named) && !backed(term)) missing.add(term);
    });
  }
  return [...missing];
}
