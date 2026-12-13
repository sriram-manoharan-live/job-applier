/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { importLinkedIn, readProposal, saveProposal } from '../../../src/importer/index.ts';
import { createLogger, memorySink, stringLeaves } from '../../../src/log/index.ts';
import { startPortal, type Portal } from '../../../src/portal/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { fileSource, profileStore } from '../../../src/profile/index.ts';
import { call, seedHome, signIn, type Seeded } from './helpers.ts';

// The profile changes an import proposes are shown and accepted in the portal (R42).
const FULL = path.join(fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url)), 'full');

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seeded.home.root, { recursive: true, force: true });
});

async function open(options: { imported?: boolean } = {}) {
  seeded = await seedHome();
  const log = memorySink();
  if (options.imported !== false) await importLinkedIn({ home: seeded.home, profile: profileStore(fileSource(seeded.profilePath)), source: FULL });
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', token: 'import-test-token-0123456789abcdefghijklmn',
    logger: createLogger({ sink: log, sensitiveValues: stringLeaves(syntheticProfile()) }),
  });
  return { log, session: await signIn(portal.url) };
}
const onDisk = async () => JSON.parse(await readFile(seeded.profilePath, 'utf8')) as Record<string, any>;
const proposal = async (session: Awaited<ReturnType<typeof open>>['session']) =>
  ((await call(session, 'GET', '/api/import/linkedin')).json() as any).proposal as { changes: { id: string; section: string; label: string }[] } | null;

describe('GET /api/import/linkedin', () => {
  it('is empty before an import, and lists the proposed changes after one', async () => {
    const { session } = await open({ imported: false });
    expect(await proposal(session)).toBeNull();
    await importLinkedIn({ home: seeded.home, profile: profileStore(fileSource(seeded.profilePath)), source: FULL });
    const found = await proposal(session);
    expect(found!.changes.length).toBeGreaterThan(5);
    expect(found).toMatchObject({ applications: { added: 2, duplicates: 1, savedJobs: 1 } });
  });

  it('puts the imported applications on the board as applied elsewhere, with no stored progress', async () => {
    const { session } = await open();
    const { applications } = (await call(session, 'GET', '/api/applications')).json() as any;
    const imported = applications.filter((application: any) => application.ats === 'linkedin');
    expect(imported.map((application: any) => [application.company, application.status, application.profileChanged])).toEqual(
      expect.arrayContaining([['Hooli Example, Inc.', 'applied-elsewhere', false], ['Pied Piper Example', 'applied-elsewhere', false]]),
    );
    const detail = (await call(session, 'GET', `/api/applications/${imported[0].appId}`)).json() as any;
    expect(detail).toMatchObject({ application: { status: 'applied-elsewhere' }, progress: null, open: false });
  });
});

describe('POST /api/import/linkedin/accept', () => {
  it('applies only the chosen changes, with a 0600 backup, and keeps the others waiting', async () => {
    const { session } = await open();
    const before = await readFile(seeded.profilePath, 'utf8');
    const found = (await proposal(session))!;
    const skills = found.changes.filter(({ section }) => section === 'skills').map(({ id }) => id);
    const reply = await call(session, 'POST', '/api/import/linkedin/accept', { ids: skills });
    expect(reply.status).toBe(200);
    expect(reply.json()).toMatchObject({ applied: skills, stale: [] });
    expect((reply.json() as any).proposal.changes).toHaveLength(found.changes.length - skills.length);
    expect(await onDisk()).toMatchObject({ skills: ['TypeScript', 'Distributed Systems', 'Testing'], person: { firstName: 'Taylor' } });
    expect(await readFile(`${seeded.profilePath}.bak`, 'utf8')).toBe(before);
    expect((await stat(`${seeded.profilePath}.bak`)).mode & 0o777).toBe(0o600);
    expect((await stat(seeded.profilePath)).mode & 0o777).toBe(0o600);
  });

  it('applies nothing unless it is accepted: only reading, or dismissing, leaves the profile alone', async () => {
    const { session } = await open();
    const before = await readFile(seeded.profilePath, 'utf8');
    await proposal(session);
    const found = (await proposal(session))!;
    await call(session, 'POST', '/api/import/linkedin/dismiss', { ids: found.changes.map(({ id }) => id) });
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(before);
  });

  it('reports a change as stale when the profile moved on since the proposal', async () => {
    const { session } = await open();
    const skill = (await proposal(session))!.changes.find(({ section }) => section === 'skills')!;
    await writeFile(seeded.profilePath, JSON.stringify(syntheticProfile({ skills: ['typescript', 'distributed systems', 'testing'] })), { mode: 0o600 });
    const reply = (await call(session, 'POST', '/api/import/linkedin/accept', { ids: [skill.id] })).json() as any;
    expect(reply).toMatchObject({ applied: [], stale: [skill.id] });
    expect((await onDisk())['skills']).toEqual(['typescript', 'distributed systems', 'testing']);
  });

  it('refuses a change that would make the profile invalid, naming the field and never the value', async () => {
    const { session } = await open();
    const email = (await readProposal(seeded.home))!.changes.find((change) => change.path === 'contact.email')!;
    await saveProposal(seeded.home, { ...(await readProposal(seeded.home))!, changes: [{ ...email, after: 'Quillfeather-not-an-email' }] });
    const reply = await call(session, 'POST', '/api/import/linkedin/accept', { ids: [email.id] });
    expect(reply.status).toBe(400);
    expect(reply.json()).toMatchObject({ error: 'Invalid profile', issues: [{ path: expect.stringContaining('email') }] });
    expect(reply.body.toString()).not.toContain('Quillfeather');
    expect((await proposal(session))!.changes).toHaveLength(1);
  });

  it('answers 400 to a body without a list of ids, and 409 when the stored profile is not JSON', async () => {
    const { session } = await open();
    for (const body of [{}, { ids: 'all' }, { ids: [1] }]) {
      expect((await call(session, 'POST', '/api/import/linkedin/accept', body)).status).toBe(400);
      expect((await call(session, 'POST', '/api/import/linkedin/dismiss', body)).status).toBe(400);
    }
    await writeFile(seeded.profilePath, '[1]', { mode: 0o600 });
    expect((await call(session, 'POST', '/api/import/linkedin/accept', { ids: [] })).status).toBe(409);
  });

  it('needs the CSRF token like every write', async () => {
    const { session } = await open();
    const reply = await call(session, 'POST', '/api/import/linkedin/accept', { ids: [] }, { 'x-csrf-token': undefined });
    expect(reply.status).toBe(403);
  });
});

describe('POST /api/import/linkedin/dismiss', () => {
  it('drops the chosen changes and returns what is left, none when it was the last', async () => {
    const { session } = await open();
    const found = (await proposal(session))!;
    const [first, ...rest] = found.changes.map(({ id }) => id);
    expect(((await call(session, 'POST', '/api/import/linkedin/dismiss', { ids: [first] })).json() as any).proposal.changes).toHaveLength(rest.length);
    expect(((await call(session, 'POST', '/api/import/linkedin/dismiss', { ids: rest })).json() as any).proposal).toBeNull();
    expect(await proposal(session)).toBeNull();
  });
});

describe('logging', () => {
  it('never writes a profile value or an imported company to the request log', async () => {
    const { session, log } = await open();
    const found = (await proposal(session))!;
    await call(session, 'POST', '/api/import/linkedin/accept', { ids: found.changes.map(({ id }) => id) });
    const text = log.lines.join("\n");
    for (const value of ['Globex', 'Initech', 'avery@mail.example.test', 'Staff Engineer', 'TypeScript']) expect(text).not.toContain(value);
    expect(text).toContain('/api/import/linkedin/accept');
  });
});
