import { describe, expect, it } from 'vitest';
import type { Extraction } from '../../../src/resume/schema.ts';
import { normalizeForQuote, verifyExtraction } from '../../../src/resume/verify.ts';

const TEXT = [
  'Avery Example', 'avery.example@example.test | 212-555-0188 | Brooklyn, NY', 'github.com/avery-example',
  'Platform engineer who builds reliable backend systems.',
  'Staff Engineer, Initech Example - Jan 2021 to Present', 'Built the billing pipeline.',
  'Software Engineer, Globex Example - Jun 2017 to Dec 2020',
  'B.S. Computer Science, Example State University, 2013 - 2017', 'Skills: TypeScript, Distributed Systems',
].join('\n');

const c = <T extends string | boolean>(value: T, quote = String(value)) => ({ value, source_quote: quote });
const base = (): Extraction => ({
  person: { firstName: null, lastName: null }, contact: { email: null, phone: null }, location: null, summary: null,
  links: { linkedin: null, github: null, website: null }, experience: [], education: [], skills: [],
});
const job = (over: Partial<Extraction['experience'][number]> = {}): Extraction['experience'][number] => ({
  title: c('Staff Engineer'), company: c('Initech Example'), location: null, start: c('2021-01', 'Jan 2021'), end: null,
  current: c(true, 'Present'), description: null, ...over,
});

describe('[R45] normalizeForQuote', () => {
  it('folds ligatures, dashes, quotes, invisible characters, whitespace and case', () => {
    expect(normalizeForQuote('Office  –  “Lead” Eng­​ineer’s\n\tNotes')).toBe('office - "lead" engineer\'s notes');
    expect(normalizeForQuote('ﬁnance−team')).toBe('finance-team');
  });
});

describe('[R45] verifyExtraction', () => {
  it('keeps values whose quote is in the resume and whose value is inside the quote', () => {
    const { facts, dropped, total } = verifyExtraction({
      ...base(),
      person: { firstName: c('Avery', 'Avery Example'), lastName: c('Example', 'Avery Example') },
      contact: { email: c('avery.example@example.test'), phone: c('212-555-0188') },
      location: c('Brooklyn, NY'), summary: c('Platform engineer who builds reliable backend systems.'),
      links: { linkedin: null, github: c('github.com/avery-example'), website: null },
      experience: [job({ location: c('Brooklyn, NY'), description: c('Built the billing pipeline.') })],
      education: [{ school: c('Example State University'), degree: c('B.S.', 'B.S. Computer Science'), field: c('Computer Science'), start: c('2013'), end: c('2017'), gpa: null }],
      skills: [c('TypeScript'), c('Distributed Systems')],
    }, TEXT);
    expect(dropped).toEqual({});
    expect(total).toBe(20);
    expect(facts.firstName).toEqual({ value: 'Avery', quote: 'Avery Example' });
    expect(facts.links.github?.value).toBe('github.com/avery-example');
    expect(facts.positions).toEqual([{
      title: 'Staff Engineer', company: 'Initech Example', start: '2021-01', location: 'Brooklyn, NY', description: 'Built the billing pipeline.',
      quote: 'Staff Engineer … Initech Example … Jan 2021 … Present … Brooklyn, NY … Built the billing pipeline.',
    }]);
    expect(facts.education[0]).toMatchObject({ school: 'Example State University', degree: 'B.S.', field: 'Computer Science', start: '2013', end: '2017' });
    expect(facts.skills.map(({ value }) => value)).toEqual(['TypeScript', 'Distributed Systems']);
  });

  it('matches through whitespace, case, dash and ligature differences', () => {
    const { facts, dropped } = verifyExtraction({ ...base(), location: c('brooklyn, ny', 'BROOKLYN,\n  NY'), skills: [c('Distributed Systems', 'distributed systems')] },
      `${TEXT}\nofﬁce`);
    expect(dropped).toEqual({});
    expect(facts.location?.value).toBe('brooklyn, ny');
    expect(facts.skills).toHaveLength(1);
  });

  it('drops a value whose quote is not in the resume, and says only how many by section', () => {
    const { facts, dropped } = verifyExtraction({
      ...base(), contact: { email: c('avery@elsewhere.test', 'avery@elsewhere.test'), phone: c('212-555-0188') },
      skills: [c('Kubernetes', 'Kubernetes'), c('TypeScript')],
    }, TEXT);
    expect(facts.email).toBeUndefined();
    expect(facts.phone?.value).toBe('212-555-0188');
    expect(facts.skills.map(({ value }) => value)).toEqual(['TypeScript']);
    expect(dropped).toEqual({ contact: 1, skills: 1 });
    expect(JSON.stringify(dropped)).not.toMatch(/elsewhere|Kubernetes/);
  });

  it('drops a value that is not inside its own quote, even when the quote is real', () => {
    const { facts, dropped } = verifyExtraction({ ...base(), person: { firstName: c('Jordan', 'Avery Example'), lastName: null }, skills: [c('Rust', 'Skills: TypeScript')] }, TEXT);
    expect(facts.firstName).toBeUndefined();
    expect(facts.skills).toEqual([]);
    expect(dropped).toEqual({ person: 1, skills: 1 });
  });

  it('drops empty values and quotes too short to prove anything', () => {
    const { facts, dropped } = verifyExtraction({ ...base(), location: c('  ', 'Brooklyn, NY'), summary: c('A', 'A'), skills: [c('T', 'T')] }, TEXT);
    expect(facts.location).toBeUndefined();
    expect(facts.summary).toBeUndefined();
    expect(facts.skills).toEqual([]);
    expect(dropped).toEqual({ location: 1, person: 1, skills: 1 });
  });

  it('drops a whole position when a required field fails, but only omits a failing optional field', () => {
    const { facts, dropped } = verifyExtraction({
      ...base(),
      experience: [
        job({ title: c('Principal Engineer', 'Principal Engineer') }),
        job({ company: c('Hooli Example', 'Hooli Example') }),
        job({ start: c('2020-01', 'Jan 2012') }),
        job({ location: c('Austin, TX', 'Austin, TX'), description: c('Led the platform team', 'Led the platform team') }),
      ],
    }, TEXT);
    expect(facts.positions).toHaveLength(1);
    expect(facts.positions[0]).toMatchObject({ title: 'Staff Engineer', company: 'Initech Example' });
    expect(facts.positions[0]).not.toHaveProperty('location');
    expect(facts.positions[0]).not.toHaveProperty('description');
    expect(dropped).toEqual({ experience: 5 });
  });

  it('keeps the end date of a finished position, and ignores it when the position is still held', () => {
    const finished = job({ title: c('Software Engineer'), company: c('Globex Example'), start: c('2017-06', 'Jun 2017'), end: c('2020-12', 'Dec 2020'), current: null });
    const held = job({ end: c('2020-12', 'Dec 2020') });
    const { facts } = verifyExtraction({ ...base(), experience: [finished, held] }, TEXT);
    expect(facts.positions[0]).toMatchObject({ end: '2020-12' });
    expect(facts.positions[0]!.quote).toContain('Dec 2020');
    expect(facts.positions[1]).not.toHaveProperty('end');
  });

  it('treats a position as not current when the model says so, and drops education without a school', () => {
    const notCurrent = job({ current: c(false, 'Present'), end: null });
    const { facts, dropped } = verifyExtraction({
      ...base(), experience: [notCurrent],
      education: [{ school: c('Hooli University', 'Hooli University'), degree: null, field: null, start: null, end: null, gpa: c('4.0', 'GPA 4.0') }],
    }, TEXT);
    expect(facts.positions).toHaveLength(1);
    expect(facts.education).toEqual([]);
    expect(dropped).toEqual({ education: 2 });
  });
});
