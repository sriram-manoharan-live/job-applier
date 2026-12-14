import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseProfile, type LoadedProfile } from '../../../src/profile/index.ts';
import { fileSource } from '../../../src/profile/source.ts';
import type { PendingQuestion } from '../../../src/types.ts';
import { seedHome, type Seeded } from '../portal/helpers.ts';
import { syntheticProfile } from '../profile/fixture.ts';

/** A fictional candidate: every value here is synthetic. */
export const PROFILE = syntheticProfile({
  person: { firstName: 'Quinn', lastName: 'Fixture' },
  contact: { email: 'quinn@example.test', phone: '+1 212 555-0177' },
  location: 'Brooklyn, NY',
  experience: [{ title: 'Platform Engineer', company: 'Northwind Example', start: '2019-03', current: true, description: 'Built Go services on Kubernetes' }],
  skills: ['Go', 'TypeScript', 'Kubernetes'],
  answers: { 'years of experience': '7', 'what is your gender': 'Decline', 'desired salary': '150000' },
});

export const Q = {
  languages: { key: 'which programming languages do you use', label: 'Which programming languages do you use?', type: 'text', required: true },
  kubernetes: { key: 'do you have kubernetes experience', label: 'Do you have Kubernetes experience?', type: 'select', options: ['Yes', 'No'], required: true },
  gender: { key: 'what is your gender', label: 'What is your gender?', type: 'select', options: ['Male', 'Female', 'Decline'], required: false },
  salary: { key: 'what are your salary expectations', label: 'What are your salary expectations?', type: 'text', required: true },
  why: { key: 'why do you want to work here', label: 'Why do you want to work here?', type: 'textarea', required: false },
} satisfies Record<string, PendingQuestion>;

export const QUESTIONS: PendingQuestion[] = [Q.languages, Q.kubernetes, Q.gender, Q.salary, Q.why];

export interface DraftSeed extends Seeded {
  profile: LoadedProfile;
  source: ReturnType<typeof fileSource>;
}

/** A temp home with the fictional profile and one application waiting on `questions`. */
export async function seedDrafting(questions: PendingQuestion[] = QUESTIONS, profile: Record<string, unknown> = PROFILE): Promise<DraftSeed> {
  const seeded = await seedHome(questions);
  await writeFile(seeded.profilePath, JSON.stringify(profile), { mode: 0o600 });
  return { ...seeded, profile: parseProfile(profile, path.basename(seeded.profilePath)), source: fileSource(seeded.profilePath) };
}
