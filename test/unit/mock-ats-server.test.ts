/** The local mock ATS server (R32): loopback only, records keys not values, mails each code and checks it. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockAtsAllows } from '../../src/browser/mock-ats.ts';
import { codeBody, draftRef } from '../mock-ats/mail.ts';
import { startMockAts, type MockAtsServer } from '../mock-ats/server.ts';

const FAKE_ORCA = path.resolve('test/fixtures/orca/fake-orca-mail');
let mock: MockAtsServer;
let mailDir: string;

beforeAll(async () => {
  mailDir = await mkdtemp(path.join(tmpdir(), 'ja-mail-'));
  process.env['FAKE_ORCA_DIR'] = mailDir;
  mock = await startMockAts({ orca: FAKE_ORCA, mailbox: 'me@mail.example' });
});
afterAll(async () => {
  await mock.close();
  delete process.env['FAKE_ORCA_DIR'];
  await rm(mailDir, { recursive: true, force: true });
});
beforeEach(() => {
  mock.submissions.length = 0;
  mock.accounts.length = 0;
});

const post = async (pathname: string, body: unknown, headers: Record<string, string> = {}) => {
  const response = await fetch(mock.url(pathname), {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => undefined) as Record<string, unknown> | undefined };
};
/** The last code the fake Orca sent, as the candidate's mailbox would show it. */
const lastCode = async () => {
  const mail = JSON.parse(await readFile(path.join(mailDir, 'mail.json'), 'utf8')) as { sent: { body: string; subject: string; from: string; to: string }[] };
  const sent = mail.sent.at(-1)!;
  return { ...sent, code: /: ([A-Z0-9]{6})$/.exec(sent.body)![1]! };
};

describe('the mock ATS server', () => {
  it('listens on 127.0.0.1 only, and its grant covers that origin alone', () => {
    expect(mock.origin).toBe(`http://127.0.0.1:${mock.port}`);
    expect(mockAtsAllows(mock.grant, mock.url('/job/1/greenhouse/hosted.html'))).toBe(true);
    expect(mockAtsAllows(mock.grant, `http://localhost:${mock.port}/`)).toBe(false);
  });

  it('serves the five flows with the overlay, under /job/<id>/ and from the root, and nothing else', async () => {
    for (const page of ['/job/1/greenhouse/hosted.html', '/job/1/ashby/application.html', '/job/1/jobvite/apply.html', '/job/1/lever/apply.html', '/workday/apply.html']) {
      const response = await fetch(mock.url(page));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<script src="/__mock/mock.js"></script>');
    }
    expect((await fetch(mock.url('/job/1/greenhouse/shims/greenhouse.js'))).status).toBe(200);
    expect((await fetch(mock.url('/__mock/mock.js'))).headers.get('content-type')).toContain('javascript');
    for (const page of ['/resolve/greenhouse.html', '/job/1/greenhouse/../../../package.json', '/job/1/greenhouse/missing.html', '/job/1/workday/', '/job/1/ashby/x.png']) {
      expect((await fetch(mock.url(page))).status).toBe(404);
    }
    expect((await fetch(mock.url('/job/1/greenhouse/hosted.html'), { method: 'PUT' })).status).toBe(405);
  });

  it('acknowledges uploads and fixture beacons without keeping them', async () => {
    expect((await fetch(mock.url('/upload'), { method: 'POST', body: 'file' })).status).toBe(204);
    expect((await fetch(mock.url('/ashby/submit'), { method: 'POST' })).status).toBe(204);
  });

  it('mails a fresh code from the candidate to themselves, and records the submission once the code comes back', async () => {
    const flow = await post('/__mock/flow', { ats: 'greenhouse', kind: 'submit', jobId: '1001', fields: ['first_name', 7, 'email'] });
    expect(flow.status).toBe(200);
    const mail = await lastCode();
    expect(mail).toMatchObject({ from: 'me@mail.example', to: 'me@mail.example', subject: '[job-applier mock] Your verification code' });
    expect(mail.body).toBe(codeBody(mail.code));
    expect(mock.submissions).toEqual([]);
    expect((await post('/__mock/verify', { flow: flow.body!['flow'], code: mail.code })).body).toEqual({ ok: true });
    expect(mock.submissions).toEqual([{ ats: 'greenhouse', jobId: '1001', fields: ['first_name', 'email'], at: expect.any(String) }]);
    // A flow completes once.
    expect((await post('/__mock/verify', { flow: flow.body!['flow'], code: mail.code })).status).toBe(404);
    expect(JSON.stringify(await (await fetch(mock.url('/__mock/submissions'))).json())).not.toContain(mail.code);
  });

  it('tells a report that carries an issued code, or the code email\'s text, from one that does not', async () => {
    const flow = await post('/__mock/flow', { ats: 'ashby', kind: 'submit', jobId: 'a1' });
    expect(flow.status).toBe(200);
    const mail = await lastCode();
    expect(mock.leaks(`{"steps":[{"status":"review"}],"note":"${mail.code}"}`)).toBe(true);
    expect(mock.leaks(`stderr: ${mail.body}`)).toBe(true);
    expect(mock.leaks(codeBody('').trim())).toBe(false);
    expect(mock.leaks('{"steps":[{"status":"review"}],"screenshots":["1-review.png"]}')).toBe(false);
  });

  it.each(['bamboohr', 'recruitee', 'teamtailor', 'rippling'])('[R49] %s mock account requires its mailed code', async ats => {
    const started = await post('/__mock/flow', { ats, kind: 'create-account', jobId: 'guest' });
    expect(started.status).toBe(200);
    const flow = started.body!['flow'];
    expect(mock.accounts).toEqual([]);
    expect((await post('/__mock/verify', { flow, code: (await lastCode()).code })).status).toBe(200);
    expect(mock.accounts).toEqual([{ ats, kind: 'created', at: expect.any(String) }]);
    expect(mock.submissions).toEqual([]);
  });

  it('gives each flow its own code and drops a flow after three wrong ones', async () => {
    const first = await post('/__mock/flow', { ats: 'workday', kind: 'create-account', jobId: 'R1' });
    const one = (await lastCode()).code;
    const second = await post('/__mock/flow', { ats: 'workday', kind: 'create-account', jobId: 'R1' });
    const two = (await lastCode()).code;
    expect(first.body!['flow']).not.toBe(second.body!['flow']);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await post('/__mock/verify', { flow: first.body!['flow'], code: 'WRONG1' })).status).toBe(400);
    }
    expect((await post('/__mock/verify', { flow: first.body!['flow'], code: one })).status).toBe(404);
    expect((await post('/__mock/verify', { flow: second.body!['flow'], code: two })).status).toBe(200);
    expect(mock.accounts.map(({ kind }) => kind)).toEqual(['created']);
    expect(mock.submissions).toEqual([]);
  });

  it('sends no mail for a post from another site or one that is not JSON', async () => {
    const flow = { ats: 'greenhouse', kind: 'submit', jobId: '1001' };
    expect((await post('/__mock/flow', flow, { origin: 'http://evil.example' })).status).toBe(403);
    expect((await post('/__mock/flow', flow, { 'content-type': 'text/plain' })).status).toBe(415);
    const own = await post('/__mock/flow', flow, { origin: new URL(mock.url('/')).origin });
    expect(own.status).toBe(200);
  });

  it('records sign-ins and refuses malformed requests', async () => {
    expect((await post('/__mock/sign-in', { ats: 'workday' })).status).toBe(200);
    expect(mock.accounts.map(({ kind }) => kind)).toEqual(['sign-in']);
    expect((await post('/__mock/sign-in', { ats: 'taleo' })).status).toBe(400);
    expect((await post('/__mock/flow', { ats: 'greenhouse', kind: 'delete', jobId: '1' })).status).toBe(400);
    expect((await post('/__mock/flow', { ats: 'greenhouse', kind: 'submit', jobId: '' })).status).toBe(400);
    expect((await post('/__mock/flow', '[1]')).status).toBe(400);
    expect((await post('/__mock/flow', 'not json')).status).toBe(400);
    expect((await post('/__mock/flow', 'x'.repeat(70 * 1024))).status).toBe(413);
    expect((await post('/__mock/verify', { flow: 42 })).status).toBe(404);
  });

  it('says only which mail command failed, and keeps no flow for an unsent code', async () => {
    const broken = await startMockAts({ orca: path.resolve('test/fixtures/orca/fake-orca'), mailbox: 'me@mail.example' });
    try {
      const response = await fetch(broken.url('/__mock/flow'), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ats: 'ashby', kind: 'submit', jobId: 'a1' }),
      });
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'orca gmail draft failed' });
      expect(broken.codesSent).toBe(0);
    } finally {
      await broken.close();
    }
  });

  it('finds the draft reference anywhere in Orca\'s answer', () => {
    expect(draftRef({ result: { draft: { ref: 'gmail:draft:r-1' } } })).toBe('gmail:draft:r-1');
    expect(draftRef({ result: ['x', { id: 'gmail:draft:r-2' }] })).toBe('gmail:draft:r-2');
    expect(draftRef({ result: { ref: 'gmail:thread:1' } })).toBeUndefined();
    expect(draftRef(null)).toBeUndefined();
    expect(draftRef(3)).toBeUndefined();
  });
});
