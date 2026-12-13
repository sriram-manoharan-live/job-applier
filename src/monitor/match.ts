import { senderInDomain } from '../email/provider.ts';
import type { Status } from '../tracker/index.ts';

/**
 * Which tracked application a message is about (R41). Only the sender's address and the subject are used; the
 * display name is ignored entirely, since anyone can write any name there. A link is made only when one
 * application clearly scores best; anything closer is left to the candidate.
 */

export interface MatchCandidate {
  appId: string;
  ats: string;
  company: string;
  title: string | null;
  jobUrl: string | null;
  status: Status;
  /** The ATS's job or requisition ID, when the stored application still has it. */
  jobId?: string;
}

export interface MatchSettings {
  atsSenderDomains: readonly string[];
  /** Company name (as tracked) to its recruiters' domains. */
  companyDomains: Readonly<Record<string, readonly string[]>>;
}

export interface MatchMessage {
  sender: string;
  subject: string;
  authenticatedSender?: string;
}

export type MatchResult =
  | { kind: 'matched'; appId: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'unmatched'; reason: 'no-match' | 'unverified-sender' };

/** Each ATS's own sending domains, so its mail counts a little towards applications made through it. */
export const ATS_SENDER_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  greenhouse: ['greenhouse-mail.io', 'greenhouse.io'],
  ashby: ['ashbyhq.com'],
  workday: ['myworkday.com', 'workday.com'],
  jobvite: ['jobvite.com'],
};

/** Hosts that serve postings for many employers: a job URL on one says nothing about the employer's domain. */
const ATS_JOB_HOSTS = [
  'greenhouse.io', 'ashbyhq.com', 'myworkdayjobs.com', 'myworkdaysite.com', 'workday.com', 'jobvite.com', 'lever.co',
  'smartrecruiters.com', 'icims.com', 'workable.com', 'bamboohr.com', 'recruitee.com', 'teamtailor.com',
];
/** Host labels and company fallbacks that name no one in particular. */
const GENERIC = new Set(['jobs', 'job', 'careers', 'career', 'apply', 'boards', 'board', 'www', 'hire', 'hiring', 'talent', 'recruiting']);
const MAX_PHRASE_WORDS = 6;
const MAX_CANDIDATES = 5;
export const MATCH_SCORE = 3;
const MATCH_MARGIN = 2;
const SCORES = { companyDomain: 3, companyInSubject: 2, companyAsSender: 2, ats: 1, title: 2, jobId: 3 } as const;

const words = (text: string): string[] => text.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const joined = (text: string): string => words(text).join('');

/** The bare address of a sender, even when a provider handed over `Name <address>`. */
export function senderAddress(sender: string): string {
  const angle = /<([^<>]*)>\s*$/.exec(sender);
  return (angle ? angle[1]! : sender).trim().toLowerCase();
}

/** `careers.acme.co.uk` → `acme.co.uk`; good enough for employer domains, which only add to a score. */
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split('.');
  const [second, top] = labels.slice(-2) as [string, string];
  const keep = top.length === 2 && second.length <= 3 && labels.length > 2 ? 3 : 2;
  return labels.slice(-keep).join('.');
}

/** The employer's own mail domains: configured ones, and the job URL's when it is not on an ATS host. */
export function companyDomains(candidate: MatchCandidate, settings: MatchSettings): string[] {
  const name = joined(candidate.company);
  const configured = Object.entries(settings.companyDomains).filter(([company]) => joined(company) === name).flatMap(([, domains]) => domains);
  const host = candidate.jobUrl ? new URL(candidate.jobUrl).hostname : '';
  const ats = [...ATS_JOB_HOSTS, ...settings.atsSenderDomains];
  const derived = host.includes('.') && !ats.some((domain) => host === domain || host.endsWith(`.${domain}`))
    ? [registrableDomain(host)]
    : [];
  return [...new Set([...configured, ...derived])];
}

/** The phrase's words appear in a row, also run together (`Acme Corp`, `AcmeCorp`, `acme-corp`). */
function containsPhrase(haystack: readonly string[], phrase: string): boolean {
  const target = joined(phrase);
  for (let start = 0; start < haystack.length; start += 1) {
    let run = '';
    for (let end = start; end < Math.min(haystack.length, start + MAX_PHRASE_WORDS); end += 1) {
      run += haystack[end];
      if (run === target) return true;
      if (run.length >= target.length) break;
    }
  }
  return false;
}

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function score(candidate: MatchCandidate, address: string, subject: readonly string[], rawSubject: string, settings: MatchSettings): number {
  const company = joined(candidate.company);
  const nameable = company.length >= 3 && !GENERIC.has(company);
  const domain = address.slice(address.lastIndexOf('@') + 1);
  const local = joined(address.slice(0, address.lastIndexOf('@')));
  let total = 0;
  if (companyDomains(candidate, settings).some((known) => senderInDomain(address, known))) total += SCORES.companyDomain;
  if (nameable && containsPhrase(subject, candidate.company)) total += SCORES.companyInSubject;
  const fromAts = (ATS_SENDER_DOMAINS[candidate.ats] ?? []).some((known) => domain === known || domain.endsWith(`.${known}`));
  if (fromAts) total += SCORES.ats;
  // Workday writes from `<tenant>@myworkday.com`.
  if (fromAts && nameable && local === company) total += SCORES.companyAsSender;
  if (candidate.title && joined(candidate.title).length >= 4 && containsPhrase(subject, candidate.title)) total += SCORES.title;
  const { jobId } = candidate;
  if (jobId && jobId.length >= 4 && new RegExp(`(?<![\\p{L}\\p{N}])${escape(jobId)}(?![\\p{L}\\p{N}])`, 'iu').test(rawSubject)) {
    total += SCORES.jobId;
  }
  return total;
}

/**
 * The application a message belongs to: one clear best score of at least `MATCH_SCORE`, ahead of the next by
 * `MATCH_MARGIN`. Close calls are ambiguous; a sender the provider verified as someone else is never matched.
 */
export function matchApplication(message: MatchMessage, candidates: readonly MatchCandidate[], settings: MatchSettings): MatchResult {
  const address = senderAddress(message.sender);
  if (message.authenticatedSender !== undefined && senderAddress(message.authenticatedSender) !== address) {
    return { kind: 'unmatched', reason: 'unverified-sender' };
  }
  const subject = words(message.subject);
  const ranked = candidates
    .map((candidate) => ({ appId: candidate.appId, score: score(candidate, address, subject, message.subject, settings) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  const [best, next] = ranked;
  if (best && best.score >= MATCH_SCORE && (!next || best.score - next.score >= MATCH_MARGIN)) {
    return { kind: 'matched', appId: best.appId };
  }
  const close = ranked.filter((entry) => entry.score >= MATCH_SCORE - 1).slice(0, MAX_CANDIDATES);
  return close.length > 0
    ? { kind: 'ambiguous', candidates: close.map((entry) => entry.appId) }
    : { kind: 'unmatched', reason: 'no-match' };
}
