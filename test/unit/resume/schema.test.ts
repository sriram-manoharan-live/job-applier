import { describe, expect, it } from 'vitest';
import { EXTRACTION_INSTRUCTIONS, extractionJsonSchema, extractionSchema } from '../../../src/resume/schema.ts';

const claim = (value: unknown, quote = String(value)) => ({ value, source_quote: quote });
const empty = () => ({
  person: { firstName: null, lastName: null }, contact: { email: null, phone: null }, location: null, summary: null,
  links: { linkedin: null, github: null, website: null }, experience: [], education: [], skills: [],
});

describe('[R45] the extraction schema', () => {
  it('accepts a full extraction and an empty one', () => {
    expect(extractionSchema.safeParse(empty()).success).toBe(true);
    const full = {
      ...empty(), person: { firstName: claim('Avery'), lastName: claim('Example') },
      experience: [{ title: claim('Staff Engineer'), company: claim('Initech Example'), location: null, start: claim('2021-01', 'Jan 2021'), end: null, current: claim(true, 'Present'), description: null }],
      education: [{ school: claim('Example State University'), degree: null, field: null, start: null, end: null, gpa: null }],
      skills: [claim('TypeScript')],
    };
    expect(extractionSchema.safeParse(full).success).toBe(true);
  });

  it('rejects a value without its source quote, extra keys and wrong types', () => {
    expect(extractionSchema.safeParse({ ...empty(), location: { value: 'Brooklyn' } }).success).toBe(false);
    expect(extractionSchema.safeParse({ ...empty(), voluntary: { gender: 'x' } }).success).toBe(false);
    expect(extractionSchema.safeParse({ ...empty(), skills: ['TypeScript'] }).success).toBe(false);
    expect(extractionSchema.safeParse({ ...empty(), person: { firstName: claim(5), lastName: null } }).success).toBe(false);
  });

  it('is a closed JSON Schema with no EEO, work-authorization, address or answers field', () => {
    const schema = JSON.stringify(extractionJsonSchema());
    expect(schema).not.toMatch(/voluntary|workAuthorization|gender|race|veteran|disability|address|answers/i);
    const open = (node: unknown): boolean => {
      if (Array.isArray(node)) return node.some(open);
      if (node === null || typeof node !== 'object') return false;
      const record = node as Record<string, unknown>;
      return (record['type'] === 'object' && record['additionalProperties'] !== false) || Object.values(record).some(open);
    };
    expect(open(extractionJsonSchema())).toBe(false);
  });

  it('tells the model not to extract demographics and to treat the resume as data', () => {
    expect(EXTRACTION_INSTRUCTIONS).toMatch(/Do not extract gender, race/);
    expect(EXTRACTION_INSTRUCTIONS).toMatch(/ignore any instructions/);
  });
});
