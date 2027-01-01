import { defaultHttpClient, type HttpClient } from '../net/index.ts';
import type { AtsTarget, JobHints } from '../types.ts';
import { ashbyEndpoint, ashbyHints } from './ashby.ts';
import { leverEndpoint, leverHints } from './lever.ts';
import { greenhouseEndpoint, greenhouseHints } from './greenhouse.ts';
import { smartrecruitersEndpoint, smartrecruitersHints } from './smartrecruiters.ts';
import { workdayEndpoint, workdayHints } from './workday.ts';

const providers = {
  ashby: { endpoint: ashbyEndpoint, hints: ashbyHints },
  greenhouse: { endpoint: greenhouseEndpoint, hints: greenhouseHints },
  workday: { endpoint: workdayEndpoint, hints: workdayHints },
  jobvite: undefined,
  lever: { endpoint: leverEndpoint, hints: leverHints },
  smartrecruiters: { endpoint: smartrecruitersEndpoint, hints: smartrecruitersHints },
  icims: undefined,
  bamboohr: undefined,
  rippling: undefined,
  recruitee: undefined,
  teamtailor: undefined,
  generic: undefined,
  // No public posting API for these (R49): the page is the only source.
  ukg: undefined,
  adp: undefined,
  workable: undefined,
  paylocity: undefined,
  dayforce: undefined,
  successfactors: undefined,
  // Nor for the SMB and staffing pack (R54).
  zohorecruit: undefined,
  manatal: undefined,
  comeet: undefined,
  freshteam: undefined,
  paycom: undefined,
  paycor: undefined,
  clearcompany: undefined,
  applicantpro: undefined,
  bullhorn: undefined,
  ceipal: undefined,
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
      // A 429 means unknown. The client still holds the host back for later requests.
      retry429: false,
      signal: AbortSignal.timeout(5_000),
      // Workday payloads don't name their career site, so only the requested path can be trusted.
      followRedirect: (next) =>
        next.origin === endpoint.origin && (target.ats !== 'workday' || next.pathname === endpoint.pathname),
    });
    if (!response.ok) return unknown;
    return provider.hints(await response.json(), target) ?? unknown;
  } catch {
    return unknown;
  }
}
