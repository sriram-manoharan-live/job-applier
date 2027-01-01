/**
 * The local mock ATS (R32). Serves Greenhouse-, Ashby-, Jobvite-, Workday-, Lever-, SmartRecruiters-, iCIMS-, UKG-, ADP-, Paylocity- and
 * Dayforce- and SuccessFactors-style apply flows, and the SMB and staffing pack's (R54: Zoho Recruit, Manatal, Comeet, Freshteam,
 * Paycom, Paycor, ClearCompany, ApplicantPro, Bullhorn, CEIPAL), built from
 * the sanitized fixtures, with working Submit, Create Account, Sign In and verification-code endpoints.
 * It listens on 127.0.0.1 only, records what it receives in memory (field keys, never values) and mails
 * each verification code to the candidate's own mailbox through `orca gmail`.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMockAtsGrant, type MockAtsGrant } from '../../src/browser/mock-ats.ts';
import { resolveInside } from '../support/fixture-server.ts';
import { codeBody, sendCode } from './mail.ts';

const FIXTURES = fileURLToPath(new URL('../fixtures', import.meta.url));
const OVERLAY = fileURLToPath(new URL('./public/mock.js', import.meta.url));
const MAX_BODY = 64 * 1024;
const MAX_TRIES = 3;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
};
export const MOCK_ATSES = ['greenhouse', 'ashby', 'jobvite', 'workday', 'lever', 'smartrecruiters', 'icims', 'bamboohr', 'rippling', 'recruitee', 'teamtailor', 'ukg', 'adp', 'paylocity', 'dayforce', 'workable', 'successfactors',
  'zohorecruit', 'manatal', 'comeet', 'freshteam', 'paycom', 'paycor', 'clearcompany', 'applicantpro', 'bullhorn', 'ceipal'] as const;
export type MockAts = typeof MOCK_ATSES[number];
type FlowKind = 'submit' | 'create-account';

export interface Submission { ats: MockAts; jobId: string; fields: string[]; at: string }
export interface AccountEvent { ats: MockAts; kind: 'created' | 'sign-in'; at: string }

interface Flow { ats: MockAts; kind: FlowKind; jobId: string; fields: string[]; code: string; tries: number }

export interface MockAtsServer {
  origin: string;
  port: number;
  /** The capability the engine needs to act on this server, and on nothing else. */
  grant: MockAtsGrant;
  url(pathname: string): string;
  submissions: Submission[];
  accounts: AccountEvent[];
  /** How many codes were mailed; the codes themselves are never exposed. */
  codesSent: number;
  /** Whether `text` carries a code this server issued, or the code email's wording (R32: reports hold neither). */
  leaks(text: string): boolean;
  close(): Promise<void>;
}

export interface MockAtsOptions {
  /** The `orca` executable: the real one, or a fake for offline runs. */
  orca: string;
  /** The candidate's own address: the code goes from it, to it. */
  mailbox: string;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'too large');
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Answered below.
  }
  throw new HttpError(400, 'expected a JSON object');
}

const isAts = (value: unknown): value is MockAts => MOCK_ATSES.includes(value as MockAts);
const keys = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string').map((key) => key.slice(0, 100)).slice(0, 200) : [];
const json = (res: ServerResponse, status: number, value: unknown): void => {
  res.writeHead(status, { 'content-type': TYPES['.json']!, 'cache-control': 'no-store' }).end(JSON.stringify(value));
};

export async function startMockAts({ orca, mailbox }: MockAtsOptions): Promise<MockAtsServer> {
  const flows = new Map<string, Flow>();
  const issued = new Set<string>();
  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (!res.headersSent) json(res, status, { error: error instanceof Error ? error.message : 'failed' });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname.startsWith('/__mock/')) {
      // Only the mock's own pages post here: a JSON body (which another site cannot send without a
      // preflight) and no foreign Origin, so a web page elsewhere cannot make it send mail.
      const from = req.headers.origin;
      if (from !== undefined && from !== origin) throw new HttpError(403, 'foreign origin');
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'expected JSON');
    }
    if (req.method === 'POST' && url.pathname === '/__mock/flow') return startFlow(res, await body(req));
    if (req.method === 'POST' && url.pathname === '/__mock/verify') return verify(res, await body(req));
    if (req.method === 'POST' && url.pathname === '/__mock/sign-in') {
      const ats = (await body(req))['ats'];
      if (!isAts(ats)) throw new HttpError(400, 'unknown ATS');
      mock.accounts.push({ ats, kind: 'sign-in', at: new Date().toISOString() });
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (url.pathname === '/upload' || url.pathname === '/ashby/submit')) {
      // A file upload or a fixture's own beacon: drained and acknowledged, never stored.
      for await (const chunk of req as AsyncIterable<Buffer>) void chunk;
      res.writeHead(204).end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/__mock/submissions') return json(res, 200, mock.submissions);
    if (req.method === 'GET' && url.pathname === '/__mock/mock.js') {
      res.writeHead(200, { 'content-type': TYPES['.js']! }).end(await readFile(OVERLAY));
      return;
    }
    if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
    // Pages live under `/job/<id>/`, as the stored application keeps the path but not the query;
    // fixture scripts also fetch their own files from the root.
    const pathname = /^\/job\/[\w-]{1,64}(\/.*)$/.exec(url.pathname)?.[1] ?? url.pathname;
    const [ats] = pathname.split('/').filter(Boolean);
    // Only the mock flows and the shims they share are served.
    if (!isAts(ats) && ats !== 'generic') throw new HttpError(404, 'not found');
    let file: string;
    try {
      file = await resolveInside(FIXTURES, decodeURIComponent(pathname));
    } catch {
      throw new HttpError(404, 'not found');
    }
    const type = TYPES[path.extname(file)];
    if (!type) throw new HttpError(404, 'not found');
    let content = await readFile(file, 'utf8');
    if (path.extname(file) === '.html' && /<\/body>/i.test(content)) {
      content = content.replace(/<\/body>/i, `<script src="/__mock/mock.js"></script>\n</body>`);
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(content);
  }

  /** Submit or Create Account: a fresh code goes to the candidate's mailbox, and the page asks for it. */
  async function startFlow(res: ServerResponse, request: Record<string, unknown>): Promise<void> {
    const { ats, kind, jobId } = request;
    if (!isAts(ats) || (kind !== 'submit' && kind !== 'create-account') || typeof jobId !== 'string' || !jobId) {
      throw new HttpError(400, 'bad flow');
    }
    const code = Array.from({ length: 6 }, () => '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[randomInt(34)]).join('');
    const id = randomUUID();
    flows.set(id, { ats, kind, jobId: jobId.slice(0, 64), fields: keys(request['fields']), code, tries: 0 });
    try {
      await sendCode(orca, mailbox, code);
    } catch (error) {
      flows.delete(id);
      throw new HttpError(502, (error as Error).message);
    }
    mock.codesSent += 1;
    issued.add(code);
    json(res, 200, { flow: id });
  }

  /** The right code completes the flow once; a few wrong ones are allowed, then the flow is gone. */
  function verify(res: ServerResponse, request: Record<string, unknown>): void {
    const flow = typeof request['flow'] === 'string' ? flows.get(request['flow']) : undefined;
    if (!flow) return json(res, 404, { ok: false });
    if (request['code'] !== flow.code) {
      flow.tries += 1;
      if (flow.tries >= MAX_TRIES) flows.delete(request['flow'] as string);
      return json(res, 400, { ok: false });
    }
    flows.delete(request['flow'] as string);
    const at = new Date().toISOString();
    if (flow.kind === 'submit') mock.submissions.push({ ats: flow.ats, jobId: flow.jobId, fields: flow.fields, at });
    else mock.accounts.push({ ats: flow.ats, kind: 'created', at });
    json(res, 200, { ok: true });
  }

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  if (address.address !== '127.0.0.1') throw new Error('The mock ATS must listen on 127.0.0.1 only');
  const origin = `http://127.0.0.1:${address.port}`;
  const mock: MockAtsServer = {
    origin,
    port: address.port,
    grant: createMockAtsGrant(address.port, mailbox),
    url: (pathname) => new URL(pathname, origin).href,
    submissions: [],
    accounts: [],
    codesSent: 0,
    leaks: (text) => text.includes(codeBody('')) || [...issued].some((code) => text.includes(code)),
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
  return mock;
}
