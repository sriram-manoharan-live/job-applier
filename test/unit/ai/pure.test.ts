import { describe, expect, it } from 'vitest';
import { answerSchema, answerShape, toDraftOutput } from '../../../src/ai/answer-schema.ts';
import { BANK_SIZE, questionBank } from '../../../src/ai/bank.ts';
import { unsupportedClaims } from '../../../src/ai/claims.ts';
import { companyKey, isCompanySpecific } from '../../../src/ai/company.ts';
import { neverDraftCategory } from '../../../src/draft/guard.ts';
import type { PendingQuestion } from '../../../src/types.ts';

const q = (label: string, type: PendingQuestion['type'] = 'text', options?: string[]): PendingQuestion =>
  ({ key: label.toLowerCase(), label, type, required: true, ...(options && { options }) });

describe('[R56] answer shape and schema per field type', () => {
  it('maps each field type to the answer the model must give', () => {
    expect(answerShape(q('Tell us about yourself', 'textarea'))).toBe('text');
    expect(answerShape(q('How many years of experience with Go?'))).toBe('number');
    expect(answerShape(q('Team size'))).toBe('number');
    expect(answerShape(q('Pick one', 'radio', ['A', 'B']))).toBe('choice');
    expect(answerShape(q('Pick one', 'select', ['A', 'B']))).toBe('choice');
    expect(answerShape(q('Pick many', 'multiselect', ['A', 'B']))).toBe('choices');
    expect(answerShape(q('Pick many', 'checkbox', ['A', 'B']))).toBe('choices');
    expect(answerShape(q('Agree?', 'checkbox'))).toBe('yes-no');
    expect(answerShape(q('Start date', 'date'))).toBe('date');
    expect(answerShape(q('How many years', 'textarea'))).toBe('text');
  });

  const base = { sources: [], confidence: 'high', needsCandidate: false, reason: '' };
  it('accepts only legal answers for each shape, with every key required', () => {
    expect(answerSchema(q('Pick', 'select', ['A', 'B'])).safeParse({ ...base, answer: 'A' }).success).toBe(true);
    expect(answerSchema(q('Pick', 'select', ['A', 'B'])).safeParse({ ...base, answer: 'C' }).success).toBe(false);
    expect(answerSchema(q('Pick', 'select', ['A', 'B'])).safeParse({ ...base, answer: null }).success).toBe(true);
    expect(answerSchema(q('Pick', 'multiselect', ['A', 'B'])).safeParse({ ...base, answer: ['A', 'B'] }).success).toBe(true);
    expect(answerSchema(q('Pick', 'multiselect', ['A', 'B'])).safeParse({ ...base, answer: ['Z'] }).success).toBe(false);
    expect(answerSchema(q('Agree?', 'checkbox')).safeParse({ ...base, answer: true }).success).toBe(true);
    expect(answerSchema(q('Agree?', 'checkbox')).safeParse({ ...base, answer: 'yes' }).success).toBe(false);
    expect(answerSchema(q('How many years?')).safeParse({ ...base, answer: 7 }).success).toBe(true);
    expect(answerSchema(q('How many years?')).safeParse({ ...base, answer: 'seven' }).success).toBe(false);
    expect(answerSchema(q('Start', 'date')).safeParse({ ...base, answer: '2027-01-04' }).success).toBe(true);
    expect(answerSchema(q('Start', 'date')).safeParse({ ...base, answer: 'next week' }).success).toBe(false);
    expect(answerSchema(q('Bio')).safeParse({ ...base, answer: 'text' }).success).toBe(true);
    expect(answerSchema(q('Bio')).safeParse({ answer: 'text' }).success).toBe(false);
    expect(answerSchema(q('Bio')).safeParse({ ...base, answer: 'text', extra: 1 }).success).toBe(false);
  });

  it('converts a typed answer to the common draft form', () => {
    expect(toDraftOutput(q('Pick', 'select', ['A']), { ...base, answer: 'A' } as never)).toMatchObject({ answer: 'A', option: 'A', needsCandidate: false });
    expect(toDraftOutput(q('Pick', 'multiselect', ['A', 'B']), { ...base, answer: ['A', 'B'] } as never)).toMatchObject({ answer: 'A\nB', option: null });
    expect(toDraftOutput(q('Agree?', 'checkbox'), { ...base, answer: true } as never)).toMatchObject({ answer: 'yes' });
    expect(toDraftOutput(q('Agree?', 'checkbox'), { ...base, answer: false } as never)).toMatchObject({ answer: 'no' });
    expect(toDraftOutput(q('How many?'), { ...base, answer: 7 } as never)).toMatchObject({ answer: '7' });
    expect(toDraftOutput(q('Pick', 'select', ['A']), { ...base, answer: null } as never)).toMatchObject({ answer: '', option: null, needsCandidate: true });
  });
});

describe('[R56] claim checker: only facts in the candidate\'s sources', () => {
  const sources = ['experience[0].company: Northwind Example\nskills: Go, TypeScript, Kubernetes\nstart: 2019-03', 'B.S. Computer Science, Example State University, 2013 - 2017'];
  const now = new Date('2026-12-13T00:00:00Z');
  const check = (answer: string, allowed: string[] = []) => unsupportedClaims({ answer, sources, allowed, now });

  it('passes an answer that names only what the sources say', () => {
    expect(check('I build Go and TypeScript services at Northwind Example.')).toEqual([]);
    expect(check('I have a B.S. in Computer Science.')).toEqual([]);
    expect(check('About 7 years of experience.')).toEqual([]);
    expect(check('Yes')).toEqual([]);
  });

  it('rejects invented employers, skills, degrees and numbers', () => {
    expect(check('I worked at Hooli Example on search.')).toContain('Hooli');
    expect(check('I am an expert in rust and kafka.')).toEqual(expect.arrayContaining(['rust', 'kafka']));
    expect(check('Deep experience with C++.')).toContain('C++');
    expect(check('I hold a PhD in physics.')).toContain('doctorate');
    expect(check('I have an MBA.')).toContain('master');
    expect(check('I led a team of 40 engineers.')).toContain('40');
    // More years than the sources' dates can account for (2013 to 2026 is 13).
    expect(check('I have 25 years of experience.')).toContain('25');
  });

  it('lets the question\'s own words through, never the job description', () => {
    expect(check('I would love to join Acme because of its platform work.', ['Acme'])).toEqual([]);
    expect(check('I would love to join Acme.')).toContain('Acme');
    expect(check('I hold a PhD.', ['Do you have a PhD?'])).toEqual([]);
  });

  it('ignores sentence-initial words and common words', () => {
    expect(check('Currently I lead the platform team. Most recently I shipped Kubernetes upgrades.')).toEqual([]);
  });
  it('defaults the clock', () => {
    expect(unsupportedClaims({ answer: 'Go', sources })).toEqual([]);
    expect(unsupportedClaims({ answer: '3 years', sources: ['no dates here'] })).toEqual(['3']);
  });
});

describe('[R56] question bank', () => {
  it('holds about 80 common questions, with one per listed skill, never a never-draft one', () => {
    const skills = Array.from({ length: 40 }, (_, index) => `Skill ${index}`);
    const bank = questionBank(['Go', 'go', ' ', ...skills]);
    expect(bank).toHaveLength(BANK_SIZE);
    expect(bank.filter(({ label }) => label.includes('with Go?'))).toHaveLength(1);
    expect(new Set(bank.map(({ key }) => key)).size).toBe(bank.length);
    for (const question of bank) {
      expect(question.key).toBe(question.key.toLowerCase());
      expect(question.required).toBe(false);
      expect(neverDraftCategory({ question })).toBeUndefined();
    }
    expect(questionBank([]).length).toBeLessThan(BANK_SIZE);
  });
});

describe('[R56] company-specific questions', () => {
  it('recognizes a question about this employer and keys it without the name', () => {
    expect(isCompanySpecific('Why do you want to work at Acme?', 'acme')).toBe(true);
    expect(isCompanySpecific('What excites you about joining?', 'acme')).toBe(true);
    expect(isCompanySpecific('What excites you about this field?', 'acme')).toBe(false);
    expect(isCompanySpecific('What excites you about working at our team?', 'acme')).toBe(true);
    expect(isCompanySpecific('Why us?', 'acme')).toBe(true);
    expect(isCompanySpecific('Have you used Acme products?', 'Acme')).toBe(true);
    expect(isCompanySpecific('Do you know Go?', 'go')).toBe(false);
    expect(isCompanySpecific('How many years of experience?', 'acme')).toBe(false);
    expect(companyKey('Why do you want to work at Acme?', 'acme')).toBe('why do you want to work at company');
    expect(companyKey('Why do you want to work at Globex?', 'globex')).toBe(companyKey('Why do you want to work at Acme?', 'acme'));
    expect(companyKey('Why us?', '')).toBe('why us');
  });
});
