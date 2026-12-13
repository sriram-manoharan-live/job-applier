import type { ProfileFacts, Sourced } from '../importer/diff.ts';
import type { ImportedPosition, ImportedSchool } from '../importer/linkedin.ts';
import type { Extraction } from './schema.ts';

/** How many values of each section were left out because the resume's own text does not back them. Never the values. */
export type Dropped = Record<string, number>;

export interface Verified { facts: ProfileFacts; dropped: Dropped; total: number }

/** Text as compared: ligatures and width variants folded, invisible characters gone, dashes/quotes/space/case flattened. */
export function normalizeForQuote(value: string): string {
  return value.normalize('NFKC')
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

interface Claim<T> { value: T; source_quote: string }

/**
 * Keeps only what the resume's text backs. A claim survives when its quote is in the text; for a `verbatim` field the
 * value must also be inside that quote, so a real quote cannot vouch for an invented value.
 */
export function verifyExtraction(extraction: Extraction, resumeText: string): Verified {
  const haystack = normalizeForQuote(resumeText);
  const dropped: Dropped = {};
  let total = 0;
  const fail = (section: string): undefined => { dropped[section] = (dropped[section] ?? 0) + 1; return undefined; };
  const backed = (claim: Claim<unknown> | null | undefined, section: string, verbatim: boolean): Sourced | undefined => {
    if (claim === null || claim === undefined) return undefined;
    total += 1;
    const quote = normalizeForQuote(claim.source_quote);
    const value = typeof claim.value === 'string' ? claim.value.trim() : String(claim.value);
    const ok = quote.length >= 2 && haystack.includes(quote)
      && (!verbatim || (normalizeForQuote(value).length > 0 && quote.includes(normalizeForQuote(value))));
    return ok && value ? { value, quote: claim.source_quote.trim() } : fail(section);
  };
  const joined = (...parts: (Sourced | undefined)[]): string => [...new Set(parts.flatMap((part) => (part?.quote ? [part.quote] : [])))].join(' … ');

  const positions: ImportedPosition[] = [];
  for (const item of extraction.experience) {
    const title = backed(item.title, 'experience', true);
    const company = backed(item.company, 'experience', true);
    const start = backed(item.start, 'experience', false);
    const current = backed(item.current, 'experience', false);
    const end = backed(item.end, 'experience', false);
    const where = backed(item.location, 'experience', true);
    const description = backed(item.description, 'experience', true);
    if (!title || !company || !start) continue;
    const stillHeld = current?.value === 'true';
    const endValue = stillHeld ? undefined : end?.value;
    positions.push({
      title: title.value, company: company.value, start: start.value,
      ...(endValue && { end: endValue }), ...(where && { location: where.value }), ...(description && { description: description.value }),
      quote: joined(title, company, start, endValue ? end : current, where, description),
    });
  }
  const education: ImportedSchool[] = [];
  for (const item of extraction.education) {
    const school = backed(item.school, 'education', true);
    const [degree, field, start, end] = [backed(item.degree, 'education', true), backed(item.field, 'education', true), backed(item.start, 'education', false), backed(item.end, 'education', false)];
    backed(item.gpa, 'education', false);
    if (!school) continue;
    education.push({
      school: school.value, ...(degree && { degree: degree.value }), ...(field && { field: field.value }),
      ...(start && { start: start.value }), ...(end && { end: end.value }), quote: joined(school, degree, field, start, end),
    });
  }
  const skills = extraction.skills.flatMap((skill) => backed(skill, 'skills', true) ?? []);
  const facts: ProfileFacts = {
    firstName: backed(extraction.person.firstName, 'person', true), lastName: backed(extraction.person.lastName, 'person', true),
    email: backed(extraction.contact.email, 'contact', true), phone: backed(extraction.contact.phone, 'contact', false),
    location: backed(extraction.location, 'location', true), summary: backed(extraction.summary, 'person', true),
    links: {
      linkedin: backed(extraction.links.linkedin, 'links', true), github: backed(extraction.links.github, 'links', true),
      website: backed(extraction.links.website, 'links', true),
    },
    positions, education, skills,
  };
  return { facts, dropped, total };
}
