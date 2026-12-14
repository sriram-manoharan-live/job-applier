import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { resolveUrl, type EngineDeps } from '../../src/engine/run.ts';
import { createHttpClient } from '../../src/net/index.ts';
import { resolve } from '../../src/resolve/index.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const boardFixture = (name: string) => readFile(new URL(`../fixtures/resolve/boards/${name}.html`, import.meta.url), 'utf8');
const greenhouseFixture = (name: string) => readFile(new URL(`../fixtures/greenhouse/${name}`, import.meta.url), 'utf8');

const dice = 'https://www.dice.com/job-detail/0a1b2c3d-1111';
const jobs = {
  indeed: 'https://www.indeed.com/viewjob?jk=abc123',
  glassdoor: 'https://www.glassdoor.com/job-listing/engineer-acme-JV_IC123.htm?jl=1009',
  ziprecruiter: 'https://www.ziprecruiter.com/c/Acme/Job/Engineer',
  dice,
  builtin: 'https://builtin.com/job/staff-engineer/123456',
  wttj: 'https://www.welcometothejungle.com/en/companies/acme/jobs/staff-engineer_new-york',
} as const;

/** Public board pages and the employer pages they lead to, all served offline. */
function offlineClient(routes: Record<string, () => Response | Promise<Response>>) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const route = routes[String(input)];
    if (!route) throw new Error(`Unexpected request to ${String(input)}`);
    return await route();
  });
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
  return { fetch, client: createHttpClient({ fetch, clock }) };
}

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-board-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  await writeFile(path.join(home, 'profile.json'), JSON.stringify(syntheticProfile({
    dummy: true,
    person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
    contact: { email: 'zeb@quill.example', phone: '+1 212 555-0199' },
    links: { linkedin: 'https://linkedin.example/in/zeb' },
    location: 'Shelbyville, Exampleland',
    resume: 'resume.pdf',
    answers: { 'why do you want to work here': 'Synthetic enthusiasm.' },
  })), { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function deps(client: ReturnType<typeof createHttpClient>): Partial<EngineDeps> {
  return {
    resolve: vi.fn<EngineDeps['resolve']>(async (input) => await resolve(input, client)),
    getJobHints: vi.fn<EngineDeps['getJobHints']>(async () => ({ open: 'unknown', expectedQuestions: [] })),
    detect,
    loadDriver: vi.fn<EngineDeps['loadDriver']>((ats) => loadDriver(ats)),
    acquireLock: vi.fn<EngineDeps['acquireLock']>(async () => async () => undefined),
  };
}

async function cli(until: 'resolve' | 'review', engine: Partial<EngineDeps>, url: string) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const input = new PassThrough();
  input.end();
  const registry = { ...commandRegistry, apply: createRunCommand(until, engine) };
  const code = await main([url, '--json', '--headless', '--profile', path.join(home, 'profile.json')], out, err,
    { registry, io: { input, isTTY: false } });
  const stdout = out.write.mock.calls.map(([text]) => text).join('');
  return { code, stdout, result: JSON.parse(stdout) as Record<string, unknown> };
}

describe('[R50] board links through the engine', () => {
  const external = (board: keyof typeof jobs) => async () => new Response(await boardFixture(`${board}-external`));
  const employer = {
    'https://www.indeed.com/applystart?jk=abc123': () => Response.redirect('https://boards.greenhouse.io/acme/jobs/9?utm_source=indeed'),
    'https://careers.acme.example/jobs?gh_jid=8752556002': async () => new Response(await readFile(new URL('../fixtures/resolve/greenhouse.html', import.meta.url), 'utf8')),
    'https://opentrons.com/about/jobs?p=job/ohFaBfwr/apply': async () => new Response(await readFile(new URL('../fixtures/resolve/jobvite.html', import.meta.url), 'utf8')),
  };

  it.each([
    ['indeed', { ats: 'greenhouse', jobId: '9' }],
    ['glassdoor', { ats: 'ashby', jobId: '4eebecc9-5d3c-4033-b0c3-bd0624abb272' }],
    ['ziprecruiter', { ats: 'workday', jobId: 'JR-0112177' }],
    ['dice', { ats: 'greenhouse', jobId: '8752556002' }],
    ['builtin', { ats: 'jobvite', jobId: 'ohFaBfwr' }],
    ['wttj', { ats: 'ashby', jobId: '4eebecc9-5d3c-4033-b0c3-bd0624abb272' }],
  ] as const)('%s external-apply link resolves to %o', async (board, resolved) => {
    const canonical: Record<string, string> = { indeed: jobs.indeed, glassdoor: jobs.glassdoor, ziprecruiter: jobs.ziprecruiter, dice, builtin: jobs.builtin, wttj: jobs.wttj };
    const { client } = offlineClient({ [canonical[board]!]: external(board), ...employer });
    const url = jobs[board] + (board === 'dice' ? '?utm_campaign=x' : '');
    const outcome = await resolveUrl(url, deps(client) as Pick<EngineDeps, 'resolve'>);
    expect(outcome).toMatchObject({ ats: resolved.ats, jobId: resolved.jobId });
    const run = await cli('resolve', deps(client), url);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'resolve' });
  });

  it.each(Object.keys(jobs) as (keyof typeof jobs)[])('%s in-board apply exits 20 with login-required', async (board) => {
    const { client, fetch } = offlineClient({ [jobs[board]]: async () => new Response(await boardFixture(`${board}-inboard`)) });
    const run = await cli('resolve', deps(client), jobs[board]);
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ status: 'blocked', step: 'resolve', blocked: { reason: 'login-required' } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('Wellfound exits 20 without any network request', async () => {
    const { client, fetch } = offlineClient({});
    const run = await cli('resolve', deps(client), 'https://wellfound.com/jobs/3456789-staff-engineer');
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ blocked: { reason: 'login-required' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a challenge page exits 20 as a challenge', async () => {
    const { client } = offlineClient({ [dice]: () => new Response('', { status: 429 }) });
    const run = await cli('resolve', deps(client), dice);
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ blocked: { reason: 'challenge' } });
  });

  it('an employer on a system without a driver exits unsupported and names it, without the query string', async () => {
    const { client } = offlineClient({
      [dice]: async () => new Response(await boardFixture('board-lever')),
      'https://jobs.lever.co/acme/1111': () => new Response('<html></html>'),
    });
    const outcome = await resolveUrl(dice, deps(client) as Pick<EngineDeps, 'resolve'>);
    expect(outcome).toMatchObject({ kind: 'unsupported', step: 'resolve' });
    const { message } = outcome as { message: string };
    expect(message).toContain('lever');
    expect(message).toContain('https://jobs.lever.co/acme/1111');
    expect(message).not.toContain('lever-source');
    expect((await cli('resolve', deps(client), dice)).code).toBe(30);
  });

  it('[R50] unsupported outcomes name the destination only when the board gave one, and say employer site when its system is unknown', async () => {
    const stub = (result: Awaited<ReturnType<EngineDeps['resolve']>>) => ({ resolve: async () => result }) as Pick<EngineDeps, 'resolve'>;
    const unknown = await resolveUrl(dice, stub({ kind: 'unsupported', destination: { url: 'https://careers.acme.example/jobs/1?utm_source=dice' } }));
    expect(unknown).toMatchObject({ kind: 'unsupported', step: 'resolve' });
    const { message } = unknown as { message: string };
    expect(message).toContain('an employer site');
    expect(message).toContain('careers.acme.example/jobs/1');
    expect(message).not.toContain('utm_source');
    const bare = await resolveUrl(dice, stub({ kind: 'unsupported' }));
    expect(bare).toEqual({ kind: 'unsupported', step: 'resolve', message: 'This URL is not a supported job application.' });
  });

  it('a Dice link reaches the employer page, then the hosted Greenhouse form, and fills it to review', async () => {
    const origin = inject('fixtureOrigin');
    const company = await greenhouseFixture('company.html');
    const { client } = offlineClient({
      [dice]: async () => new Response('<a class="external-apply" href="https://careers.acme.example/jobs?gh_jid=1&amp;utm_source=dice">Apply</a>'),
      'https://careers.acme.example/jobs?gh_jid=1': () => new Response(company),
    });
    const engine = {
      ...deps(client),
      launch: vi.fn<EngineDeps['launch']>(async (options) => {
        const browser = await launchBrowser(options);
        await browser.context.route('https://job-boards.greenhouse.io/**', async (route) => {
          const { pathname } = new URL(route.request().url());
          const mapped = pathname === '/acme/jobs/1' ? '/greenhouse/hosted.html'
            : pathname.endsWith('/shims/greenhouse.js') ? '/greenhouse/shims/greenhouse.js' : pathname;
          await route.fulfill({ response: await route.fetch({ url: origin + mapped }) });
        });
        return browser;
      }),
    };
    const run = await cli('review', engine, dice);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
  });
});
