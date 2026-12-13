import type { Extraction } from '../../../src/resume/schema.ts';

const c = <T extends string | boolean>(value: T, quote = String(value)) => ({ value, source_quote: quote });

/** What a model might return for the synthetic resume: mostly right, with a few fabricated values. */
export function fakeExtraction(over: Partial<Extraction> = {}): Extraction {
  return {
    person: { firstName: c('Avery', 'Avery Example'), lastName: c('Example', 'Avery Example') },
    contact: { email: c('avery.example@example.test'), phone: c('212-555-0188') },
    location: c('Brooklyn, NY'), summary: null,
    links: { linkedin: c('linkedin.com/in/invented-avery'), github: c('github.com/avery-example'), website: null },
    experience: [
      { title: c('Staff Engineer'), company: c('Initech Example'), location: null, start: c('2021-01', 'Jan 2021'), end: null, current: c(true, 'Present'), description: null },
      { title: c('Principal Engineer', 'Principal Engineer'), company: c('Hooli Example', 'Hooli Example'), location: null, start: c('2015-01', 'Jan 2015'), end: null, current: null, description: null },
    ],
    education: [{ school: c('Example State University'), degree: null, field: null, start: c('2013'), end: c('2017'), gpa: null }],
    skills: [c('TypeScript'), c('Kubernetes'), c('Rust', 'Rust')],
    ...over,
  };
}
