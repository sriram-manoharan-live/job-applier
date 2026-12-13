import type { Profile } from './schema.ts';

/**
 * A profile for trying things out. `dummy: true` makes every run with it dry-run, whatever the flags (R3), and
 * every value is reserved or fictional: an `.example.test` address, a 555-01xx number, no real place.
 */
export const DUMMY_PROFILE = Object.freeze({
  schemaVersion: 1,
  dummy: true,
  person: { firstName: 'Dummy', lastName: 'Candidate' },
  preferredName: 'Dee',
  contact: { email: 'dummy.candidate@example.test', phone: '+1 212 555-0100' },
  phoneType: 'Mobile',
  address: { line1: 'PO Box 100', city: 'Testville', state: 'NY', postalCode: '00000', country: 'United States' },
  links: { linkedin: 'https://linkedin.example.test/in/dummy', github: 'https://github.example.test/dummy' },
  workAuthorization: { authorizedUS: true, requiresSponsorship: false },
  experience: [{
    title: 'Software Engineer', company: 'Example Corp', location: 'Testville', start: '2020-01', current: true,
    description: 'Builds synthetic things for tests.',
  }],
  education: [{ school: 'Example University', degree: 'BS', field: 'Computer Science', start: '2015', end: '2019' }],
  skills: ['TypeScript', 'Testing'],
  voluntary: {
    gender: 'Decline to self-identify', race: 'Decline to self-identify', hispanicLatino: 'Decline to self-identify',
    veteran: 'I am not a protected veteran', disability: 'I do not wish to answer',
  },
  answers: {},
} satisfies Partial<Profile>);
