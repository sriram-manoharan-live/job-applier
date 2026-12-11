import { defaultHttpClient, type HttpClient } from '../net/index.ts';
import type { AtsTarget, JobHints } from '../types.ts';
import { ashbyEndpoint, ashbyHints } from './ashby.ts';
import { greenhouseEndpoint, greenhouseHints } from './greenhouse.ts';
import { workdayEndpoint, workdayHints } from './workday.ts';

const providers = {
  ashby: { endpoint: ashbyEndpoint, hints: ashbyHints },
  greenhouse: { endpoint: greenhouseEndpoint, hints: greenhouseHints },
  workday: { endpoint: workdayEndpoint, hints: workdayHints },
  jobvite: undefined,
};

export async function getJobHints(target: AtsTarget, client: HttpClient = defaultHttpClient()): Promise<JobHints> {
  const unknown: JobHints = { open: 'unknown', expectedQuestions: [] };
  try {
    const provider = providers[target.ats];
    if (!provider) return unknown;
    const endpoint = provider.endpoint(target);
    if (!endpoint) return unknown;

    const { response } = await client.get(endpoint, {
      headers: { accept: 'application/json' },
      publicOnly: true,
      retry429: false,
      signal: AbortSignal.timeout(5_000),
      followRedirect: (next) => next.origin === endpoint.origin,
    });
    if (!response.ok) return unknown;
    return provider.hints(await response.json(), target) ?? unknown;
  } catch {
    return unknown;
  }
}
