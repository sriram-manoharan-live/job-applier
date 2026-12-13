import { describe, expect, it, vi } from 'vitest';
import { createFetchNetworkModule } from '../../../../src/email/outlook/index.ts';

describe('MSAL network module over fetch', () => {
  it('sends GET and POST through fetch and returns lower-case headers and parsed JSON', async () => {
    const fetchImpl = vi.fn(async (...call: [string, RequestInit?]) => call && new Response('{"ok":true}', { status: 201, headers: { 'X-Trace': 'synthetic' } }));
    const network = createFetchNetworkModule(fetchImpl as unknown as typeof fetch);
    expect(await network.sendGetRequestAsync('https://login.microsoftonline.com/x', { headers: { A: '1' } }, 1500.5)).toEqual({
      status: 201, headers: { 'content-type': 'text/plain;charset=UTF-8', 'x-trace': 'synthetic' }, body: { ok: true },
    });
    expect(fetchImpl).toHaveBeenLastCalledWith('https://login.microsoftonline.com/x', expect.objectContaining({ method: 'GET', headers: { A: '1' } }));
    expect(fetchImpl.mock.lastCall![1]).not.toHaveProperty('body');
    await network.sendPostRequestAsync('https://login.microsoftonline.com/y', { body: 'a=b' });
    expect(fetchImpl).toHaveBeenLastCalledWith('https://login.microsoftonline.com/y', expect.objectContaining({ method: 'POST', body: 'a=b', headers: {} }));
    await network.sendPostRequestAsync('https://login.microsoftonline.com/z');
    expect(fetchImpl).toHaveBeenLastCalledWith('https://login.microsoftonline.com/z', expect.objectContaining({ body: '' }));
    await network.sendGetRequestAsync('https://login.microsoftonline.com/w');
  });

  it('turns empty or non-JSON bodies into an empty object', async () => {
    const bodies = ['', 'not json'];
    const network = createFetchNetworkModule((async () => new Response(bodies.shift(), { status: 500 })) as unknown as typeof fetch);
    expect((await network.sendGetRequestAsync('https://x.test')).body).toEqual({});
    expect((await network.sendGetRequestAsync('https://x.test')).body).toEqual({});
  });
});
