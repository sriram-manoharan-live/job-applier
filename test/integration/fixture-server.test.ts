import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer } from '../support/fixture-server.ts';
import type { FixtureServer } from '../support/fixture-server.ts';

describe('fixture server', () => {
  let server: FixtureServer;
  beforeAll(async () => {
    server = await startFixtureServer();
  });
  afterEach(() => server.reset());
  afterAll(() => server.close());

  it('serves fixtures on two different origins', async () => {
    expect(server.altOrigin).not.toBe(server.origin);
    for (const url of [server.url('/generic/form.html'), server.altUrl('/generic/form.html')]) {
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
      expect(await response.text()).toContain(`src="${server.altOrigin}/generic/iframe-embed.html"`);
    }
    const script = await fetch(server.url('/generic/shims/model.js'));
    expect(script.headers.get('content-type')).toContain('text/javascript');
  });

  it('returns 404 for missing files and for paths outside the fixture root', async () => {
    expect((await fetch(server.url('/generic/nope.html'))).status).toBe(404);
    expect((await fetch(`${server.origin}/..%2f..%2fpackage.json`))).toHaveProperty('status', 404);
    expect((await fetch(`${server.origin}/%E0%A4%A`)).status).toBe(404);
  });

  it('redirects', async () => {
    server.redirect('/jobs/1', '/generic/form.html', 301);
    const response = await fetch(server.url('/jobs/1'), { redirect: 'manual' });
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('/generic/form.html');
  });

  it('injects 429 for a limited number of requests, then serves the file', async () => {
    server.inject('/generic/form.html', { status: 429, headers: { 'retry-after': '2' }, times: 1 });
    const first = await fetch(server.url('/generic/form.html'));
    expect(first.status).toBe(429);
    expect(first.headers.get('retry-after')).toBe('2');
    expect((await fetch(server.url('/generic/form.html'))).status).toBe(200);
  });

  it('injects a cf-mitigated challenge response', async () => {
    server.inject(/^\/guarded/, { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: 'blocked' });
    const response = await fetch(server.url('/guarded/page'));
    expect(response.status).toBe(403);
    expect(response.headers.get('cf-mitigated')).toBe('challenge');
    expect(await response.text()).toBe('blocked');
  });

  it('runs custom routes with the request body and can remove them', async () => {
    const remove = server.route('POST', '/echo', (_req, res, { body }) => {
      res.end(body);
    });
    const response = await fetch(server.url('/echo'), { method: 'POST', body: 'hello' });
    expect(await response.text()).toBe('hello');
    remove();
    expect((await fetch(server.url('/echo'), { method: 'POST', body: 'hello' })).status).toBe(405);
  });

  it('answers 500 when a route handler throws', async () => {
    server.route('GET', '/boom', () => {
      throw new Error('boom');
    });
    expect((await fetch(server.url('/boom'))).status).toBe(500);
  });

  it('records uploaded file metadata and rejects non-multipart bodies', async () => {
    const form = new FormData();
    form.append('note', 'not a file');
    form.append('resume', new File(['hello'], 'resume.txt', { type: 'text/plain' }));
    expect((await fetch(server.url('/upload'), { method: 'POST', body: form })).status).toBe(200);
    expect(server.uploads).toEqual([
      { field: 'resume', filename: 'resume.txt', contentType: 'text/plain', size: 5 },
    ]);
    expect((await fetch(server.url('/upload'), { method: 'POST', body: 'x' })).status).toBe(400);
  });

  it('logs requests and forgets everything on reset', async () => {
    server.redirect('/old', '/new');
    await fetch(server.altUrl('/old'), { redirect: 'manual' });
    expect(server.requests).toEqual([
      { method: 'GET', host: new URL(server.altOrigin).host, path: '/old' },
    ]);
    server.reset();
    expect(server.requests).toEqual([]);
    expect((await fetch(server.url('/old'))).status).toBe(404);
  });
});
