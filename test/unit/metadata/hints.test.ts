import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { getJobHints } from '../../../src/metadata/index.ts';
import { createHttpClient, type HttpClient } from '../../../src/net/index.ts';
import type { AtsTarget } from '../../../src/types.ts';

const greenhouse: AtsTarget = {
  ats: 'greenhouse', boardToken: 'ordergroove', jobId: '8752556002',
  applyUrl: 'https://job-boards.greenhouse.io/ordergroove/jobs/8752556002',
};
const ashby: AtsTarget = {
  ats: 'ashby', boardToken: 'lyzr', jobId: '4eebecc9-5d3c-4033-b0c3-bd0624abb272',
  applyUrl: 'https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272/application',
};
const workday: AtsTarget = {
  ats: 'workday', tenant: 'workday', jobId: 'JR-0112177',
  applyUrl: 'https://workday.wd5.myworkdayjobs.com/en-US/Workday/job/USA-NY-Remote/Principal-Software-Development-Engineer_JR-0112177/apply/autofillWithResume',
};
const greenhouseUrl = 'https://boards-api.greenhouse.io/v1/boards/ordergroove/jobs/8752556002?questions=true';
const ashbyUrl = 'https://api.ashbyhq.com/posting-api/job-board/lyzr';
const workdayUrl = 'https://workday.wd5.myworkdayjobs.com/wday/cxs/workday/Workday/job/USA-NY-Remote/Principal-Software-Development-Engineer_JR-0112177';
const liveWorkday: AtsTarget = {
  ats: 'workday', tenant: 'workday', jobId: 'JR-0110727',
  applyUrl: 'https://workday.wd5.myworkdayjobs.com/Workday/job/Ireland-Dublin/Software-Development-Engineer_JR-0110727/apply',
};
const liveWorkdayUrl = 'https://workday.wd5.myworkdayjobs.com/wday/cxs/workday/Workday/job/Ireland-Dublin/Software-Development-Engineer_JR-0110727';
const unavailable = { open: 'unknown', expectedQuestions: [] };
const open = { open: true, expectedQuestions: [] };

function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`../../fixtures/metadata/${name}.json`, import.meta.url), 'utf8'));
}

function mockClient(response: Response) {
  const get = vi.fn<HttpClient['get']>().mockImplementation(async (url) => ({
    response, finalUrl: String(url), hops: [String(url)],
  }));
  return { get, request: vi.fn<HttpClient['request']>() };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('extracts saved Greenhouse question labels and requests questions from the job endpoint', async () => {
  const client = mockClient(Response.json(fixture('greenhouse-ordergroove')));
  const hints = await getJobHints(greenhouse, client);
  expect(hints.open).toBe(true);
  expect(hints.expectedQuestions.map(({ label }) => label)).toEqual([
    'First Name', 'Last Name', 'Preferred First Name', 'Email', 'Phone', 'Resume/CV',
    'Cover Letter', 'LinkedIn Profile', 'Website', 'Longitude', 'Latitude', 'Location',
  ]);
  expect(hints.expectedQuestions).toContainEqual({ label: 'Location', required: true, source: 'location_questions' });
  const [url, options] = client.get.mock.calls[0]!;
  expect(String(url)).toBe(greenhouseUrl);
  expect(options).toMatchObject({ headers: { accept: 'application/json' }, publicOnly: true, retry429: false });
  expect(options?.followRedirect?.(new URL(greenhouseUrl))).toBe(true);
  expect(options?.followRedirect?.(new URL('https://example.org'))).toBe(false);
});

it('keeps compliance and demographic labels in their source groups', async () => {
  const client = mockClient(Response.json({
    id: Number(greenhouse.jobId),
    questions: [],
    compliance: [{ type: 'eeoc', questions: [{ label: 'Compliance question', required: true }] }],
    demographic_questions: { questions: [{ label: 'Demographic question', required: false }] },
  }));
  expect(await getJobHints(greenhouse, client)).toEqual({
    open: true,
    expectedQuestions: [
      { label: 'Compliance question', required: true, source: 'compliance' },
      { label: 'Demographic question', required: false, source: 'demographic_questions' },
    ],
  });
});

it('confirms the listed Ashby job from the saved board response', async () => {
  const client = mockClient(Response.json(fixture('ashby-lyzr')));
  expect(await getJobHints(ashby, client)).toEqual(open);
  expect(String(client.get.mock.calls[0]![0])).toBe(ashbyUrl);
});

it.each([
  ['https://example.org', true],
  [ashby.applyUrl.replace('/lyzr/', '/different/'), true],
  [ashby.applyUrl.replace(ashby.jobId, 'another-job'), true],
  [ashby.applyUrl, false],
])('treats an unconfirmed Ashby match (%s, listed=%s) as unknown', async (jobUrl, isListed) => {
  const client = mockClient(Response.json({ jobs: [{ jobUrl, isListed }] }));
  expect(await getJobHints(ashby, client)).toEqual(unavailable);
});

it('derives the Workday CXS path and reads the saved response', async () => {
  const client = mockClient(Response.json(fixture('workday-live')));
  expect(await getJobHints(liveWorkday, client)).toEqual({
    ...open, includeResumeParsing: true, questionnaireId: 'ec1d4a8375ea10003bbcdcbfb5da0000',
  });
  expect(String(client.get.mock.calls[0]![0])).toBe(liveWorkdayUrl);
});

it('strips the locale and application suffix from the Workday path', async () => {
  const client = mockClient(new Response(null, { status: 404 }));
  await getJobHints(workday, client);
  expect(String(client.get.mock.calls[0]![0])).toBe(workdayUrl);
});

it.each([
  ['another career site', liveWorkdayUrl.replace('/workday/Workday/', '/workday/Other/')],
  ['another posting', liveWorkdayUrl.replace('Software-Development-Engineer', 'Other-Job')],
])('does not follow a Workday redirect to %s', async (_name, location) => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
    .mockResolvedValue(Response.json({ jobPostingInfo: { jobReqId: liveWorkday.jobId, canApply: false } }));
  expect(await getJobHints(liveWorkday, createHttpClient({ fetch }))).toEqual(unavailable);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('returns unknown on a 429 without retrying', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValue(Response.json(fixture('greenhouse-ordergroove')));
  expect(await getJobHints(greenhouse, createHttpClient({ fetch }))).toEqual(unavailable);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('reports explicit Workday closure with optional hints absent', async () => {
  const client = mockClient(Response.json({ jobPostingInfo: { canApply: false } }));
  const closed = mockClient(Response.json({
    jobPostingInfo: { jobReqId: workday.jobId, canApply: false },
  }));
  expect(await getJobHints(workday, closed)).toEqual({ open: false, expectedQuestions: [] });
  expect(await getJobHints(workday, client)).toEqual(unavailable);
});

it('returns unknown for the saved Workday error response', async () => {
  const payload = fixture('workday-job-6-unavailable');
  const client = mockClient(Response.json(payload, { status: payload.httpStatus }));
  expect(await getJobHints(workday, client)).toEqual(unavailable);
});

it.each([
  [greenhouse, () => new Response('invalid JSON')],
  [greenhouse, () => Response.json({ id: Number(greenhouse.jobId), questions: [{ label: 1 }] })],
  [greenhouse, () => Response.json({ id: 123, questions: [] })],
  [ashby, () => Response.json({ jobs: {} })],
  [workday, () => Response.json({ jobPostingInfo: { jobReqId: workday.jobId, canApply: 'false' } })],
  [workday, () => Response.json({ jobPostingInfo: { jobReqId: 'OTHER', canApply: false } })],
])('returns unknown for malformed or mismatched $0.ats metadata', async (target, reply) => {
  expect(await getJobHints(target, mockClient(reply()))).toEqual(unavailable);
});

it.each([
  { ...greenhouse, boardToken: undefined },
  { ...greenhouse, boardToken: '../bad' },
  { ...greenhouse, jobId: 'bad' },
  { ...ashby, boardToken: undefined },
  { ...ashby, boardToken: '../bad' },
  { ...ashby, jobId: '../bad' },
  { ...workday, applyUrl: 'invalid' },
  { ...workday, applyUrl: 'https://example.org/' },
  { ...workday, tenant: 'wrong' },
  { ...workday, jobId: 'wrong' },
  { ...greenhouse, ats: 'jobvite' as const },
])('skips requests for invalid or unsupported targets', async (target) => {
  const client = mockClient(new Response());
  expect(await getJobHints(target as AtsTarget, client)).toEqual(unavailable);
  expect(client.get).not.toHaveBeenCalled();
});

it.each([
  () => Promise.reject(new Error('connection reset')),
  () => Promise.resolve(new Response(null, { status: 403, headers: { 'cf-mitigated': 'challenge' } })),
  ])('returns unknown for transport errors and challenges', async (fetch) => {
  const client = createHttpClient({ fetch });
  expect(await getJobHints(greenhouse, client)).toEqual(unavailable);
});

it('spaces concurrent same-host metadata requests by at least two seconds', async () => {
  vi.useFakeTimers({ now: 0 });
  const starts: number[] = [];
  const fetch = vi.fn(async () => {
    starts.push(Date.now());
    return Response.json(fixture('greenhouse-ordergroove'));
  });
  vi.stubGlobal('fetch', fetch);
  const requests = Promise.all([getJobHints(greenhouse), getJobHints(greenhouse)]);
  await vi.advanceTimersByTimeAsync(1999);
  expect(starts).toEqual([0]);
  await vi.advanceTimersByTimeAsync(1);
  expect(starts).toEqual([0, 2000]);
  expect((await requests).map((hints) => hints.open)).toEqual([true, true]);
});
