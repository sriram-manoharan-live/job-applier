import type { Profile } from '../../../src/profile/schema.ts';

export function syntheticProfile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    person: { firstName: 'Taylor', lastName: 'Example' },
    contact: { email: 'taylor@example.com', phone: '+1 555-0142' },
    workAuthorization: { authorizedUS: true, requiresSponsorship: false },
    voluntary: { gender: 'Decline', race: 'Decline', hispanicLatino: 'Decline', veteran: 'Decline', disability: 'Decline' },
    ...overrides,
  } satisfies Partial<Profile>;
}
