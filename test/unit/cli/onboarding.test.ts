/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
/**
 * First-run onboarding from the CLI (SRI-122): on a fresh home `apply portal` starts, and `apply import` and
 * `apply setup` fill an empty or unfinished role profile. Work authorization and voluntary answers are never imported
 * or drafted; `apply <url>` still refuses until the profile is complete, naming the missing paths and never a value.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROFILE_INSTRUCTIONS } from '../../../src/ai/setup.ts';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createImportCommand } from '../../../src/cli/commands/import.ts';
import { createPortalCommand } from '../../../src/cli/commands/portal.ts';
import { createSetupCommand, noRoleMessage } from '../../../src/cli/commands/setup.ts';
import type { CommandHandler } from '../../../src/cli/commands/types.ts';
import { main, selectSource } from '../../../src/cli/main.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { readProposal } from '../../../src/importer/index.ts';
import type { LlmProvider, StructuredInput } from '../../../src/llm/provider.ts';
import { createRole, profilesRoot, roleSource, setDefaultRole } from '../../../src/profile/index.ts';
import { writeNewLayer } from '../../../src/profile/roles.ts';
import { defaultResumePath } from '../../../src/resume/index.ts';
import { syntheticResume } from '../../support/pdf.ts';
import { fakeModel, unknown } from '../ai/fixture.ts';
import { fakeExtraction } from '../resume/extraction.ts';

const LINKEDIN = path.join(fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url)), 'full');
let home: HomePaths;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-onboarding-cli-')));
});
afterEach(async () => {
  await rm(home.root, { recursive: true, force: true });
});

const layer = (name: string) => path.join(profilesRoot(home.root), name, 'profile.json');
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, any>;

/** Setup's fake model: nothing it can answer, and a resume extraction for the missing sections. */
function model(): ReturnType<typeof fakeModel> {
  const reply = (input: StructuredInput<unknown>) => {
    if (input.prompt.startsWith(PROFILE_INSTRUCTIONS)) return { headline: '', summary: '', skills: [], sources: [], confidence: 'low' };
    const shape = (input.schema as unknown as { shape: Record<string, { shape: { answer: { safeParse: (value: unknown) => { success: boolean } } } }> }).shape;
    return Object.fromEntries(Object.entries(shape).map(([id, field]) => [id, unknown([null, '', []].find((value) => field.shape.answer.safeParse(value).success))]));
  };
  return { ...fakeModel(reply), extractResume: async () => fakeExtraction() };
}

/** `apply <argv> --json` on the test home, with the default role (or `--role`) as the CLI picks it. */
async function apply(argv: string[], registry: Partial<Record<keyof typeof commandRegistry, CommandHandler>> = {}) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const code = await main([...argv, '--json'], out, err, {
    start: async () => undefined,
    source: (request) => selectSource(request, home.root),
    io: { input: new PassThrough(), isTTY: false },
    registry: { ...commandRegistry, ...registry },
  });
  const text = out.write.mock.calls.map(([chunk]) => chunk as string).join('');
  return { code, result: JSON.parse(text) as Record<string, any>, stderr: err.write.mock.calls.map(([chunk]) => chunk as string).join('') };
}

const imports = () => ({ import: createImportCommand({ home: async () => home, provider: () => model() as LlmProvider }) });
const setup = (provider = model()) => ({ setup: createSetupCommand({ home: async () => home, provider: () => provider }) });

function portal() {
  const start = vi.fn(async () => ({ url: 'http://127.0.0.1:1/?token=t', origin: 'http://127.0.0.1:1', port: 1, close: async () => undefined }));
  return { start, handler: createPortalCommand({ home: async () => home, start, open: async () => undefined, stopped: async () => undefined }) };
}

describe('apply portal on a first run', () => {
  it('starts with no role at all and says where to begin, instead of the usage text', async () => {
    const { start, handler } = portal();
    const { code, result, stderr } = await apply(['portal', '--no-open'], { portal: handler });
    expect(code).toBe(0);
    expect(result).toMatchObject({ status: 'review', step: 'portal', mode: 'dry-run' });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ profileSource: roleSource(home.root, 'default'), mode: 'dry-run' }));
    expect(stderr).toContain('No role profile yet: create your first role on the Profile page.');
    expect(stderr).not.toContain('Usage:');
  });

  it('starts with an unfinished role and names the missing sections', async () => {
    await createRole(home.root, 'Platform Lead');
    await setDefaultRole(home.root, 'platform-lead');
    const { handler } = portal();
    const { code, stderr } = await apply(['portal', '--no-open', '--live'], { portal: handler });
    expect(code).toBe(0);
    expect(stderr).toContain('Your profile is not finished (missing: person, contact, workAuthorization, voluntary)');
    expect(stderr).not.toContain('Usage:');
  });
});

describe('apply import and setup on an empty profile', () => {
  it('without the role, tell the exact commands to create it', async () => {
    for (const argv of [['import', 'resume'], ['import', 'linkedin', LINKEDIN], ['setup', '--yes'], ['import', 'resume', '--role', 'lead']]) {
      const { code, result, stderr } = await apply(argv, { ...imports(), ...setup() });
      expect(code).toBe(1);
      expect(result.status).toBe('error');
      expect(stderr).toContain(argv.includes('lead') ? noRoleMessage('lead') : noRoleMessage('default'));
      expect(stderr).not.toContain('Usage:');
    }
    expect(noRoleMessage('lead')).toContain('`apply profile create lead`');
    // Pruning needs no profile at all.
    expect((await apply(['import', 'prune'], imports())).code).toBe(0);
  });

  it('import resume fills the base sections it can read, never work authorization or voluntary answers', async () => {
    await createRole(home.root, 'Platform Lead');
    await writeFile(path.join(home.root, 'cv.pdf'), syntheticResume());
    const { code, result, stderr } = await apply(['import', 'resume', path.join(home.root, 'cv.pdf'), '--role', 'platform-lead', '--accept', 'all'], imports());
    expect(code).toBe(0);
    const sections = new Set(result.imported.applied.map((id: string) => id.split(':')[0]));
    expect(result.imported.applied.length).toBeGreaterThan(0);
    const base = await json(layer('base'));
    expect(base).toMatchObject({ person: { firstName: 'Avery', lastName: 'Example' }, contact: { email: 'avery.example@example.test' } });
    expect(base['education']).toHaveLength(1);
    const role = await json(layer('platform-lead'));
    // Only what the resume's own text backs: the fabricated position was left out.
    expect(role['experience']).toEqual([expect.objectContaining({ company: 'Initech Example' })]);
    expect(role['skills']).toEqual(expect.arrayContaining(['TypeScript']));
    for (const stored of [base, role]) {
      expect(stored).not.toHaveProperty('workAuthorization');
      expect(stored).not.toHaveProperty('voluntary');
    }
    expect([...sections].join()).not.toMatch(/workAuthorization|voluntary/);
    expect(stderr).toContain('Still to fill in before you can apply: workAuthorization, voluntary.');
    expect(stderr).toContain('never imported');
  });

  it('import linkedin fills an empty role, and says when the profile is complete', async () => {
    await createRole(home.root, 'Default');
    const { code, stderr } = await apply(['import', 'linkedin', LINKEDIN, '--accept', 'all', '--no-applications'], imports());
    expect(code).toBe(0);
    const base = await json(layer('base'));
    expect(base['person']).toBeDefined();
    expect(base).not.toHaveProperty('workAuthorization');
    expect(stderr).toMatch(/Still to fill in before you can apply: .*workAuthorization, voluntary/);
    // The candidate answers the rest themselves; an import that fills the last section reports the profile complete.
    await writeFile(layer('base'), JSON.stringify({
      ...base, contact: undefined, workAuthorization: { authorizedUS: true, requiresSponsorship: false },
      voluntary: { gender: 'Decline', race: 'Decline', hispanicLatino: 'Decline', veteran: 'Decline', disability: 'Decline' },
    }));
    await writeFile(defaultResumePath(home), syntheticResume());
    const last = await apply(['import', 'resume', '--accept', 'all'], imports());
    expect(last.stderr).toContain('Your profile is complete: you can apply now.');
    expect((await json(layer('base')))['contact']).toEqual({ email: 'avery.example@example.test', phone: '212-555-0188' });
  });

  it('setup proposes the missing sections from the resume and leaves work authorization and EEO to the candidate', async () => {
    await createRole(home.root, 'Default');
    await writeFile(defaultResumePath(home), syntheticResume());
    const provider = model();
    const { code, stderr } = await apply(['setup', '--yes'], setup(provider));
    expect(code).toBe(0);
    expect(stderr).toContain('Your profile is not finished (missing: person, contact, workAuthorization, voluntary).');
    expect(stderr).toMatch(/\d+ profile change\(s\) proposed from your resume/);
    expect(stderr).toContain('Still to fill in before you can apply: person, contact, workAuthorization, voluntary');
    const proposal = await readProposal(home, 'resume');
    expect(proposal!.changes.map(({ section }) => section)).toEqual(expect.arrayContaining(['person', 'contact', 'experience', 'skills']));
    expect(proposal!.changes.some(({ path: where }) => /workAuthorization|voluntary/.test(where))).toBe(false);
    // No question about authorization, sponsorship or demographics went to the model.
    const asked = provider.calls.map(({ prompt }) => prompt).join('\n');
    expect(asked).not.toMatch(/sponsorship|authorized to work|gender|veteran|disability|hispanic/i);
  });

  it('setup without a resume says how to fill the missing sections', async () => {
    await createRole(home.root, 'Default');
    const provider = model();
    const { stderr } = await apply(['setup', '--yes'], setup(provider));
    expect(stderr).toContain('Import your resume or LinkedIn export to propose the missing details.');
    expect(await readProposal(home, 'resume')).toBeUndefined();
  });
});

describe('apply <url> before the profile is complete', () => {
  it('refuses, naming the missing paths and where to fill them, without a value or the usage text', async () => {
    await createRole(home.root, 'Default');
    await writeNewLayer(path.dirname(layer('base')), { person: { firstName: 'Avery-SECRET', lastName: 'Example' } }, {});
    const run = vi.fn();
    const { code, result, stderr } = await apply(['https://jobs.example/1'], { apply: run });
    expect(code).toBe(1);
    expect(result.status).toBe('error');
    expect(run).not.toHaveBeenCalled();
    expect(stderr).toContain('base/profile.json contact: required');
    expect(stderr).toContain('Finish your profile first: contact, workAuthorization, voluntary still missing.');
    expect(stderr).toContain('`apply portal`');
    expect(stderr).not.toContain('SECRET');
    expect(stderr).not.toContain('Usage:');
  });

  it('with no role at all, points at creating one', async () => {
    const { code, stderr } = await apply(['https://jobs.example/1'], { apply: vi.fn() });
    expect(code).toBe(1);
    expect(stderr).toContain('No role profile "default"');
    expect(stderr).toContain('`apply portal`');
    expect(stderr).not.toContain('Usage:');
  });
});
