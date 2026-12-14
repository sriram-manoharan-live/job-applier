import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { LlmError, type LlmProvider, type LlmUsage, type StructuredInput } from '../../../src/llm/provider.ts';
import type { LoadedProfile } from '../../../src/profile/index.ts';
import { loadRole, profilesRoot, splitProfile, writeNewLayer } from '../../../src/profile/roles.ts';
import { roleSource } from '../../../src/profile/source.ts';
import { defaultResumePath } from '../../../src/resume/index.ts';
import { syntheticResume } from '../../support/pdf.ts';
import { syntheticProfile } from '../profile/fixture.ts';

/** A fictional candidate (R56 tests): every value here is synthetic. */
export const PROFILE = syntheticProfile({
  person: { firstName: 'Quinn', lastName: 'Fixture' },
  contact: { email: 'quinn@example.test', phone: '+1 212 555-0177' },
  location: 'Brooklyn, NY',
  experience: [{ title: 'Platform Engineer', company: 'Northwind Example', start: '2019-03', current: true, description: 'Built Go services on Kubernetes and led a team of 6 engineers' }],
  education: [{ school: 'Example State University', degree: 'B.S. Computer Science', end: '2017' }],
  skills: ['Go', 'TypeScript', 'Kubernetes'],
});

export interface RoleSeed {
  home: HomePaths;
  source: { kind: 'role'; home: string; role: string };
  profile: LoadedProfile;
  reload: () => Promise<LoadedProfile>;
}

/** A temp home with a base and a `lead` role (and an empty `ic` role), the synthetic resume, and `answers` in the role. */
export async function seedRole(answers: Record<string, unknown> = {}, options: { resume?: boolean } = {}): Promise<RoleSeed> {
  const home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-ai-')));
  const { base, role } = splitProfile(PROFILE);
  await writeNewLayer(path.join(profilesRoot(home.root), 'base'), base, {});
  await writeNewLayer(path.join(profilesRoot(home.root), 'lead'), { ...role, title: 'Engineering Lead' }, answers);
  await writeNewLayer(path.join(profilesRoot(home.root), 'ic'), { title: 'IC' }, {});
  await writeFile(path.join(profilesRoot(home.root), 'base', 'resume.pdf'), syntheticResume(), { mode: 0o600 });
  if (options.resume !== false) await writeFile(defaultResumePath(home), syntheticResume(), { mode: 0o600 });
  const source = roleSource(home.root, 'lead') as RoleSeed['source'];
  const reload = () => loadRole(home.root, 'lead');
  return { home, source, profile: await reload(), reload };
}

/** What the fake model answers: a value (validated with the call's schema) or an error, by call. */
export type Reply = unknown | ((input: StructuredInput<unknown>) => unknown);

export interface FakeModel extends LlmProvider {
  calls: StructuredInput<unknown>[];
}

/**
 * A fake structured-output model: no network. `replies` answers each call in turn (the last one repeats); a function
 * gets the request. An `Error` is thrown. Outputs go through the call's own schema, as the real providers do.
 */
export function fakeModel(replies: Reply[] | Reply, options: { kind?: LlmProvider['kind']; usage?: LlmUsage } = {}): FakeModel {
  const calls: StructuredInput<unknown>[] = [];
  const list = Array.isArray(replies) ? replies : [replies];
  return {
    label: 'Fake model (test)',
    kind: options.kind ?? 'anthropic',
    calls,
    extractResume: async () => { throw new Error('not used'); },
    draftAnswer: async () => { throw new Error('not used'); },
    async structured<T>(input: StructuredInput<T>) {
      calls.push(input as StructuredInput<unknown>);
      const reply = list[Math.min(calls.length - 1, list.length - 1)];
      const output = typeof reply === 'function' ? (reply as (given: StructuredInput<unknown>) => unknown)(input as StructuredInput<unknown>) : reply;
      if (output instanceof Error) throw output;
      const parsed = input.schema.safeParse(output);
      if (!parsed.success) throw new LlmError('bad-output');
      return { output: parsed.data, ...(options.usage && { usage: options.usage }) };
    },
  };
}

/** A typed answer grounded in one quote. */
export const typed = (answer: unknown, kind: 'profile' | 'answers' | 'resume' | 'linkedin', quote: string, extra: Record<string, unknown> = {}) =>
  ({ answer, confidence: 'high', sources: [{ kind, quote }], needsCandidate: false, reason: 'Stated in your sources', ...extra });

/** The model has nothing to go on. */
export const unknown = (answer: unknown = null) => ({ answer, confidence: 'low', sources: [], needsCandidate: true, reason: 'Not in the sources' });

export const SETTINGS = {
  model: 'claude-opus-5-5', liveEffort: 'medium' as const, setupEffort: 'high' as const,
  maxApplicationCostUsd: 1, maxSetupCostUsd: 5,
};
