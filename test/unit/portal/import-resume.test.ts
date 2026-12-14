/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { resumeOnly } from '../../support/llm.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmSettings } from '../../../src/config/config.ts';
import { readProposal } from '../../../src/importer/index.ts';
import { createLogger, memorySink, stringLeaves } from '../../../src/log/index.ts';
import { LlmError, type LlmProvider } from '../../../src/llm/provider.ts';
import { startPortal, type Portal } from '../../../src/portal/index.ts';
import { fileSource } from '../../../src/profile/index.ts';
import { defaultResumePath } from '../../../src/resume/index.ts';
import { syntheticResume } from '../../support/pdf.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { fakeExtraction } from '../resume/extraction.ts';
import { call, seedHome, signIn, type Seeded } from './helpers.ts';

const FAKE_BIN = fileURLToPath(new URL('../../fixtures/claude/bin', import.meta.url));

// Reading the resume in the portal (R45): the resume is read at its fixed place, changes are only proposed, and the
// candidate accepts them one by one.
let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seeded.home.root, { recursive: true, force: true });
});

interface Open { answer?: () => Promise<unknown>; resume?: boolean; seen?: LlmSettings[]; configured?: boolean }
async function open({ answer = async () => fakeExtraction(), resume = true, seen = [], configured = false }: Open = {}) {
  seeded = await seedHome();
  if (resume) await writeFile(defaultResumePath(seeded.home), syntheticResume());
  const log = memorySink();
  const calls: unknown[] = [];
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', token: 'resume-test-token-0123456789abcdefghijkl',
    logger: createLogger({ sink: log, sensitiveValues: stringLeaves(syntheticProfile()) }),
    ...(!configured && { llm: (settings: LlmSettings): LlmProvider => { seen.push(settings); return { label: 'fake', ...resumeOnly, extractResume: async (input) => { calls.push(input); return answer(); } }; } }),
  });
  return { log, calls, session: await signIn(portal.url) };
}
type Session = Awaited<ReturnType<typeof open>>['session'];
const onDisk = async () => JSON.parse(await readFile(seeded.profilePath, 'utf8')) as Record<string, any>;
const gets = async (session: Session) => (await call(session, 'GET', '/api/import/resume')).json() as any;

describe('the model chosen in config.json', () => {
  it('is used when the portal is not given one: headless Claude Code through a fake `claude` on the PATH', async () => {
    vi.stubEnv('PATH', `${FAKE_BIN}${path.delimiter}${process.env['PATH'] ?? ''}`);
    try {
      const { session } = await open({ configured: true });
      await writeFile(path.join(seeded.home.root, 'config.json'), JSON.stringify({ llm: { provider: 'claude-code' } }));
      const reply = await call(session, 'POST', '/api/import/resume', {});
      expect(reply.status).toBe(200);
      expect((reply.json() as any).dropped).toEqual({ skills: 1 });
      expect((reply.json() as any).proposal.changes.map(({ label }: any) => label)).toContain('Add skill: TypeScript');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('GET /api/import/resume', () => {
  it('has no proposal before a read, and says whether a resume is waiting at the fixed place', async () => {
    const { session } = await open();
    expect(await gets(session)).toEqual({ proposal: null, resumeAvailable: true });
    await unlink(defaultResumePath(seeded.home));
    expect(await gets(session)).toEqual({ proposal: null, resumeAvailable: false });
    await symlink(seeded.profilePath, defaultResumePath(seeded.home));
    expect((await gets(session)).resumeAvailable).toBe(true);
  });

  it('only knows the two sources', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/import/other')).status).toBe(404);
    expect((await call(session, 'GET', '/api/import/linkedin')).json()).toMatchObject({ proposal: null, resumeAvailable: true });
  });
});

describe('POST /api/import/resume', () => {
  it('reads the resume with the configured model and proposes changes, applying nothing', async () => {
    const seen: LlmSettings[] = [];
    const { session, calls } = await open({ seen });
    const before = await readFile(seeded.profilePath, 'utf8');
    const reply = await call(session, 'POST', '/api/import/resume', {});
    expect(reply.status).toBe(200);
    const { proposal, dropped } = reply.json() as any;
    expect(dropped).toEqual({ experience: 3, skills: 1, links: 1 });
    expect(proposal).toMatchObject({ source: 'resume', dropped });
    expect(proposal.changes.find(({ label }: any) => label === 'Add skill: Kubernetes').quote).toBe('Kubernetes');
    expect(JSON.stringify(proposal)).not.toMatch(/Hooli|Rust|invented/);
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(before);
    expect(seen).toEqual([{ provider: 'anthropic', model: 'claude-opus-5-5', effort: 'high', maxDraftCostUsd: 2, liveAnswers: false, maxSetupCostUsd: 5, maxApplicationCostUsd: 1, setupEffort: 'high', liveEffort: 'medium' }]);
    expect(calls).toHaveLength(1);
    expect(await readProposal(seeded.home, 'resume')).toEqual(proposal);
    expect(await gets(session)).toMatchObject({ proposal: { source: 'resume' } });
  });

  it('applies only the accepted changes, with a backup, leaving EEO and work authorization alone', async () => {
    const { session } = await open();
    const before = await onDisk();
    const { proposal } = (await call(session, 'POST', '/api/import/resume', {})).json() as any;
    const wanted = proposal.changes.filter(({ label }: any) => /^Add (skill: (Kubernetes|TypeScript)|education)/.test(label)).map(({ id }: any) => id);
    const reply = await call(session, 'POST', '/api/import/resume/accept', { ids: wanted });
    expect(reply.json()).toMatchObject({ applied: wanted, stale: [] });
    const after = await onDisk();
    expect(after.skills).toEqual(['TypeScript', 'Kubernetes']);
    expect(after.education).toHaveLength(1);
    expect(after.experience).toBeUndefined();
    expect(after.person).toEqual(before.person);
    expect(after.voluntary).toEqual(before.voluntary);
    expect(after.workAuthorization).toEqual(before.workAuthorization);
    expect(JSON.parse(await readFile(`${seeded.profilePath}.bak`, 'utf8'))).toEqual(before);
    expect((await stat(`${seeded.profilePath}.bak`)).mode & 0o777).toBe(0o600);
    // The LinkedIn proposal is a separate one and is untouched.
    expect((await call(session, 'GET', '/api/import/linkedin')).json()).toMatchObject({ proposal: null });
  });

  it('dismisses chosen changes without touching the profile', async () => {
    const { session } = await open();
    const before = await readFile(seeded.profilePath, 'utf8');
    const { proposal } = (await call(session, 'POST', '/api/import/resume', {})).json() as any;
    const ids = proposal.changes.map(({ id }: any) => id);
    expect(((await call(session, 'POST', '/api/import/resume/dismiss', { ids })).json() as any).proposal).toBeNull();
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(before);
  });

  it('answers with the fixed message when there is no resume, or it is not a PDF', async () => {
    const { session, calls } = await open({ resume: false });
    const missing = await call(session, 'POST', '/api/import/resume', {});
    expect(missing).toMatchObject({ status: 400 });
    expect(missing.json()).toMatchObject({ error: 'The resume file was not found' });
    await writeFile(defaultResumePath(seeded.home), 'Avery Example, not a pdf');
    const bad = await call(session, 'POST', '/api/import/resume', {});
    expect(bad.status).toBe(400);
    expect(bad.body.toString()).not.toContain('Avery');
    expect(calls).toHaveLength(0);
  });

  it('maps a model failure to 502 with the fixed message, and anything else to a server error', async () => {
    const failing = await open({ answer: async () => { throw new LlmError('rate-limit'); } });
    const reply = await call(failing.session, 'POST', '/api/import/resume', {});
    expect(reply.status).toBe(502);
    expect(reply.json()).toMatchObject({ error: expect.stringContaining('rate limiting') });
    await portal!.close();
    await rm(seeded.home.root, { recursive: true, force: true });
    const broken = await open({ answer: async () => { throw new Error('Avery Example internal detail'); } });
    const crashed = await call(broken.session, 'POST', '/api/import/resume', {});
    expect(crashed.status).toBe(500);
    expect(crashed.body.toString()).not.toContain('Avery');
    // The next read is allowed again after a failure.
    expect((await call(broken.session, 'POST', '/api/import/resume', {})).status).toBe(500);
  });

  it('reads one resume at a time: a second request while one is running is refused', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { session } = await open({ answer: async () => { await gate; return fakeExtraction(); } });
    const first = call(session, 'POST', '/api/import/resume', {});
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await call(session, 'POST', '/api/import/resume', {})).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });

  it('refuses without the CSRF token, and never names a file: the path comes from the portal alone', async () => {
    const { session, calls } = await open();
    expect((await call(session, 'POST', '/api/import/resume', {}, { 'x-csrf-token': undefined })).status).toBe(403);
    await call(session, 'POST', '/api/import/resume', { path: '/etc/passwd' });
    expect(calls).toHaveLength(1);
    expect((calls[0] as any).pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('never writes resume text, a value or a quote to the request log', async () => {
    const { session, log } = await open();
    const { proposal } = (await call(session, 'POST', '/api/import/resume', {})).json() as any;
    await call(session, 'POST', '/api/import/resume/accept', { ids: proposal.changes.map(({ id }: any) => id) });
    const text = log.lines.join('\n');
    for (const value of ['Avery', 'Initech', 'Kubernetes', 'example.test', '555-0188', 'Brooklyn']) expect(text).not.toContain(value);
    expect(text).toContain('POST /api/import/resume 200');
    expect(text).toContain('/api/import/:source/accept');
  });
});
