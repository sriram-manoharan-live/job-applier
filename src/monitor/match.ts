import { BOARDS, BOARD_NAMES } from '../boards/index.ts';
import { senderInDomain } from '../email/provider.ts';
import { escapeRegExp } from '../log/redact.ts';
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
  /**
   * `verified`: the provider confirmed the sender (DMARC/SPF). `named`: the subject names the application (company,
   * title or job ID), so the link does not rest on the sender's domain alone.
   */
  | { kind: 'matched'; appId: string; verified: boolean; named: boolean }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'unmatched'; reason: 'no-match' | 'unverified-sender' };

/** Each ATS's own sending domains, so its mail counts a little towards applications made through it. */
export const ATS_SENDER_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  greenhouse: ['greenhouse-mail.io', 'greenhouse.io'],
  ashby: ['ashbyhq.com'],
  workday: ['myworkday.com', 'workday.com'],
  jobvite: ['jobvite.com'],
  smartrecruiters: ['smartrecruiters.com'],
  // R52: a job board's mail counts towards applications made on it, like an ATS's (never as the employer's own).
  ...Object.fromEntries(BOARD_NAMES.map((name) => [name, BOARDS[name].mailDomains])),
};

/** Hosts that serve postings for many employers: a job URL on one says nothing about the employer's domain. */
const ATS_JOB_HOSTS = [
  'greenhouse.io', 'ashbyhq.com', 'myworkdayjobs.com', 'myworkdaysite.com', 'workday.com', 'jobvite.com', 'lever.co',
  'smartrecruiters.com', 'icims.com', 'workable.com', 'bamboohr.com', 'recruitee.com', 'teamtailor.com',
  // Job boards: a posting on one says nothing about the employer's own domain (R52).
  ...BOARD_NAMES.flatMap((name) => [...BOARDS[name].hosts, ...BOARDS[name].mailDomains]),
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

/** Second-level labels that country domains sell under (`co.uk`, `com.au`): the name is one label further left. */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ac', 'edu', 'gov', 'gob', 'mil', 'ne', 'or', 'go', 'ltd', 'plc', 'sch', 'nic']);

/** `careers.acme.co.uk` → `acme.co.uk`, `jobs.fly.io` → `fly.io`; good enough for employer domains, which only add to a score. */
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split('.');
  const [second, top] = labels.slice(-2) as [string, string];
  const keep = top.length === 2 && SECOND_LEVEL.has(second) && labels.length > 2 ? 3 : 2;
  return labels.slice(-keep).join('.');
}

/** A damaged stored URL counts as no URL: it must not stop the pass for every other application. */
function hostOf(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** The employer's own mail domains: configured ones, and the job URL's when it is not on an ATS host. */
export function companyDomains(candidate: MatchCandidate, settings: MatchSettings): string[] {
  const name = joined(candidate.company);
  const configured = Object.entries(settings.companyDomains).filter(([company]) => joined(company) === name).flatMap(([, domains]) => domains);
  const host = hostOf(candidate.jobUrl);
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


interface Score {
  total: number;
  /** The part of the total the subject gave. */
  named: number;
  /**
   * The sender is the employer's own: one of its domains, or its Workday tenant. A shared ATS domain is not: any of
   * the ATS's customers can send from it.
   */
  own: boolean;
}

function score(candidate: MatchCandidate, address: string, subject: readonly string[], rawSubject: string, settings: MatchSettings): Score {
  const company = joined(candidate.company);
  // An application whose company is unknown falls back to the ATS's name, which names every employer on it.
  const nameable = company.length >= 3 && !GENERIC.has(company) && company !== joined(candidate.ats);
  const local = joined(address.slice(0, address.lastIndexOf('@')));
  let total = 0;
  let named = 0;
  let own = false;
  if (companyDomains(candidate, settings).some((known) => senderInDomain(address, known))) {
    total += SCORES.companyDomain;
    own = true;
  }
  if (nameable && containsPhrase(subject, candidate.company)) named += SCORES.companyInSubject;
  const fromAts = (ATS_SENDER_DOMAINS[candidate.ats] ?? []).some((known) => senderInDomain(address, known));
  if (fromAts) total += SCORES.ats;
  // Workday writes from `<tenant>@myworkday.com`.
  if (fromAts && candidate.ats === 'workday' && nameable && local === company) {
    total += SCORES.companyAsSender;
    own = true;
  }
  if (candidate.title && joined(candidate.title).length >= 4 && containsPhrase(subject, candidate.title)) named += SCORES.title;
  const { jobId } = candidate;
  if (jobId && jobId.length >= 4 && new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(jobId)}(?![\\p{L}\\p{N}])`, 'iu').test(rawSubject)) {
    named += SCORES.jobId;
  }
  return { total: total + named, named, own };
}

/**
 * The application a message belongs to: one clear best score of at least `MATCH_SCORE`, ahead of the next by
 * `MATCH_MARGIN`. Close calls are ambiguous; a sender the provider verified as someone else is never matched. A
 * match is verified only when the provider verified the sender and the sender is the matched application's employer
 * (its own domain or Workday tenant), so the caller can hold back final moves on anything else.
 */
export function matchApplication(message: MatchMessage, candidates: readonly MatchCandidate[], settings: MatchSettings): MatchResult {
  const address = senderAddress(message.sender);
  if (message.authenticatedSender !== undefined && senderAddress(message.authenticatedSender) !== address) {
    return { kind: 'unmatched', reason: 'unverified-sender' };
  }
  const subject = words(message.subject);
  const ranked = candidates
    .map((candidate) => {
      const { total, named, own } = score(candidate, address, subject, message.subject, settings);
      return { appId: candidate.appId, score: total, named: named > 0, own };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  const [best, next] = ranked;
  if (best && best.score >= MATCH_SCORE && (!next || best.score - next.score >= MATCH_MARGIN)) {
    return {
      kind: 'matched', appId: best.appId, named: best.named,
      // A verified sender on a shared ATS domain proves only the ATS: any of its customers, even one on the same ATS
      // as this application, could have written. Only the employer's own domain or tenant counts.
      verified: message.authenticatedSender !== undefined && best.own,
    };
  }
  const close = ranked.filter((entry) => entry.score >= MATCH_SCORE - 1).slice(0, MAX_CANDIDATES);
  return close.length > 0
    ? { kind: 'ambiguous', candidates: close.map((entry) => entry.appId) }
    : { kind: 'unmatched', reason: 'no-match' };
}
