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
const resolveFixture = (name: string) => readFile(new URL(`../fixtures/resolve/${name}.html`, import.meta.url), 'utf8');

const ashby = 'https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272';
const greenhouseEmployer = 'https://careers.acme.example/jobs?gh_jid=8752556002';
const jobviteEmployer = 'https://opentrons.com/about/jobs?p=job/ohFaBfwr/apply';
const workdayNy = 'https://workday.wd5.myworkdayjobs.com/Workday/job/USA-NY-Remote/Principal-Software-Development-Engineer_JR-0112177';

const jobs = {
  monster: 'https://www.monster.com/job-openings/software-engineer-new-york-ny--0a1b2c3d-1111',
  careerbuilder: 'https://www.careerbuilder.com/job/J3T0AB6V2K3',
  simplyhired: 'https://www.simplyhired.com/job/AbC123xyz',
  adzuna: 'https://www.adzuna.com/details/4412345678',
  jooble: 'https://jooble.org/desc/-1234567890',
  remoteok: 'https://remoteok.com/remote-jobs/remote-staff-engineer-acme-1234567',
  weworkremotely: 'https://weworkremotely.com/remote-jobs/acme-staff-engineer',
  google: 'https://www.google.com/search?q=staff+engineer+acme&ibp=htl%3Bjobs&htidocid=AbC%3D%3D',
  hn: 'https://news.ycombinator.com/item?id=41425910',
} as const;
type Board = keyof typeof jobs;

const fixtures: Record<Board, string> = {
  monster: 'monster-external', careerbuilder: 'careerbuilder-external', simplyhired: 'simplyhired-external',
  adzuna: 'adzuna-external', jooble: 'jooble-external', remoteok: 'remoteok-external',
  weworkremotely: 'weworkremotely-external', google: 'google-jobs', hn: 'hn-comment',
};

/** Board pages and the employer pages they lead to, all served offline. */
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

const employer: Record<string, () => Response | Promise<Response>> = {
  [`${jobs.monster}/apply`]: () => Response.redirect('https://boards.greenhouse.io/acme/jobs/9?utm_source=monster'),
  [`${jobs.simplyhired}/apply`]: () => Response.redirect(workdayNy),
  'https://www.adzuna.com/land/ad/4412345678': () => Response.redirect(greenhouseEmployer),
  'https://jooble.org/away/-1234567890': () => Response.redirect(jobviteEmployer),
  'https://remoteok.com/l/1234567': () => Response.redirect(ashby),
  [greenhouseEmployer]: async () => new Response(await resolveFixture('greenhouse')),
  [jobviteEmployer]: async () => new Response(await resolveFixture('jobvite')),
};

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-board53-'));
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

describe('[R53] more board links through the engine', () => {
  it.each([
    ['monster', { ats: 'greenhouse', jobId: '9' }],
    ['careerbuilder', { ats: 'ashby', jobId: '4eebecc9-5d3c-4033-b0c3-bd0624abb272' }],
    ['simplyhired', { ats: 'workday', jobId: 'JR-0112177' }],
    ['adzuna', { ats: 'greenhouse', jobId: '8752556002' }],
    ['jooble', { ats: 'jobvite', jobId: 'ohFaBfwr' }],
    ['remoteok', { ats: 'ashby', jobId: '4eebecc9-5d3c-4033-b0c3-bd0624abb272' }],
    ['weworkremotely', { ats: 'greenhouse', jobId: '9' }],
    ['google', { ats: 'greenhouse', jobId: '8752556002' }],
    ['hn', { ats: 'ashby', jobId: '4eebecc9-5d3c-4033-b0c3-bd0624abb272' }],
  ] as const)('%s external-apply link resolves to %o', async (board, resolved) => {
    const { client } = offlineClient({ [jobs[board]]: async () => new Response(await boardFixture(fixtures[board])), ...employer });
    const outcome = await resolveUrl(jobs[board], deps(client) as Pick<EngineDeps, 'resolve'>);
    expect(outcome).toMatchObject(resolved);
    const run = await cli('resolve', deps(client), jobs[board]);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'resolve' });
  });

  it.each(['monster', 'careerbuilder', 'simplyhired', 'adzuna', 'jooble'] as const)(
    '%s in-board apply exits 20 with login-required and offers assisted mode', async (board) => {
      const { client, fetch } = offlineClient({ [jobs[board]]: async () => new Response(await boardFixture(`${board}-inboard`)) });
      const run = await cli('resolve', deps(client), jobs[board]);
      expect(run.code).toBe(20);
      expect(run.result).toMatchObject({
        status: 'blocked', step: 'resolve',
        blocked: { reason: 'login-required', detail: expect.stringContaining('assisted mode') },
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    });

  it.each([
    'https://app.joinhandshake.com/stu/jobs/8812345',
    'https://www.usajobs.gov/job/812345600',
  ])('%s always goes to assisted mode, exits 20 without any network request', async (url) => {
    const { client, fetch } = offlineClient({});
    const run = await cli('resolve', deps(client), url);
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({
      blocked: { reason: 'login-required', detail: expect.stringContaining('assisted mode') },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a Google consent wall exits 20 as a challenge', async () => {
    const { client, fetch } = offlineClient({ [jobs.google]: () => Response.redirect('https://consent.google.com/ml?continue=x') });
    const run = await cli('resolve', deps(client), jobs.google);
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ blocked: { reason: 'challenge' } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a Google link listed only on job boards asks for a link, without following the boards', async () => {
    const { client, fetch } = offlineClient({ [jobs.google]: async () => new Response(await boardFixture('google-boards-only')) });
    const run = await cli('resolve', deps(client), jobs.google);
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ blocked: { reason: 'needs-employer-link' } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a Remote OK link reaches the employer page, then the hosted Greenhouse form, and fills it to review', async () => {
    const origin = inject('fixtureOrigin');
    const company = await readFile(new URL('../fixtures/greenhouse/company.html', import.meta.url), 'utf8');
    const { client } = offlineClient({
      [jobs.remoteok]: async () => new Response(await boardFixture('remoteok-external')),
      'https://remoteok.com/l/1234567': () => Response.redirect('https://careers.acme.example/jobs?gh_jid=1&utm_source=remoteok'),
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
    const run = await cli('review', engine, jobs.remoteok);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
  });
});
