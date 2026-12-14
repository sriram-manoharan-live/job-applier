// [R49] SmartRecruiters' public Posting API: whether a posting is still open.
import { describe, expect, it, vi } from 'vitest';
import { getJobHints } from '../../../src/metadata/index.ts';
import { smartrecruitersEndpoint, smartrecruitersHints } from '../../../src/metadata/smartrecruiters.ts';
import type { HttpClient } from '../../../src/net/index.ts';
import type { AtsTarget } from '../../../src/types.ts';

const target: AtsTarget = {
  ats: 'smartrecruiters', boardToken: 'Acme', jobId: '743999912345678',
  applyUrl: 'https://jobs.smartrecruiters.com/Acme/743999912345678',
};

const client = (response: Response) => {
  const get = vi.fn<HttpClient['get']>().mockImplementation(async (url) => ({ response, finalUrl: String(url), hops: [String(url)] }));
  return { get, request: vi.fn<HttpClient['request']>() };
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('[R49] SmartRecruiters posting metadata', () => {
  it('asks the public Posting API for a numeric posting', () => {
    expect(smartrecruitersEndpoint(target)?.href).toBe('https://api.smartrecruiters.com/v1/companies/Acme/postings/743999912345678');
  });

  it.each([
    { ...target, boardToken: undefined },
    { ...target, boardToken: 'a/b' },
    { ...target, jobId: '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b' },
    { ...target, jobId: '12' },
  ])('has no endpoint for %o', (odd) => {
    expect(smartrecruitersEndpoint(odd)).toBeUndefined();
  });

  it('reads an active posting as open, and publishes no questions', async () => {
    const http = client(json({ id: '743999912345678', active: true }));
    expect(await getJobHints(target, http)).toEqual({ open: true, expectedQuestions: [] });
    expect(http.get.mock.calls[0]![0].toString()).toBe('https://api.smartrecruiters.com/v1/companies/Acme/postings/743999912345678');
  });

  it('reads an inactive posting as closed and a missing flag as unknown', () => {
    expect(smartrecruitersHints({ id: '743999912345678', active: false }, target)).toEqual({ open: false, expectedQuestions: [] });
    expect(smartrecruitersHints({ id: '743999912345678' }, target)).toEqual({ open: 'unknown', expectedQuestions: [] });
  });

  it('trusts nothing about another posting, a 404 or a garbled body', async () => {
    const unknown = { open: 'unknown', expectedQuestions: [] };
    expect(smartrecruitersHints({ id: '1' }, target)).toBeUndefined();
    expect(await getJobHints(target, client(json({ id: '1' })))).toEqual(unknown);
    expect(await getJobHints(target, client(json({ message: 'not found' }, 404)))).toEqual(unknown);
    expect(await getJobHints(target, client(json({ nonsense: true })))).toEqual(unknown);
    expect(await getJobHints({ ...target, jobId: '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b' }, client(json({})))).toEqual(unknown);
  });
});
