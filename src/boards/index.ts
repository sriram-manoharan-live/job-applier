/**
 * Job boards whose own apply flow ("Apply with Indeed", "Easy Apply", "1-Click Apply") lives inside the board (R52).
 * Their terms forbid bots, so the tool never drives these pages: it only recognises them, so the candidate can apply
 * there themselves with the answer panel's help. Pure data and host matching: nothing here touches a browser.
 */

export const BOARD_NAMES = ['indeed', 'linkedin', 'ziprecruiter', 'glassdoor', 'dice', 'wellfound'] as const;
export type BoardName = (typeof BOARD_NAMES)[number];

export interface Board {
  name: BoardName;
  label: string;
  /** Registrable domains whose hosts (and their subdomains) serve the board's job pages. */
  hosts: readonly string[];
  /** Domains the board sends application mail from. */
  mailDomains: readonly string[];
}

export const BOARDS: Readonly<Record<BoardName, Board>> = {
  indeed: { name: 'indeed', label: 'Indeed', hosts: ['indeed.com', 'indeed.co.uk', 'indeed.ca', 'indeed.de', 'indeed.fr', 'indeed.com.au'], mailDomains: ['indeed.com', 'indeedemail.com'] },
  linkedin: { name: 'linkedin', label: 'LinkedIn', hosts: ['linkedin.com'], mailDomains: ['linkedin.com'] },
  ziprecruiter: { name: 'ziprecruiter', label: 'ZipRecruiter', hosts: ['ziprecruiter.com', 'ziprecruiter.co.uk'], mailDomains: ['ziprecruiter.com'] },
  glassdoor: { name: 'glassdoor', label: 'Glassdoor', hosts: ['glassdoor.com', 'glassdoor.co.uk', 'glassdoor.ca'], mailDomains: ['glassdoor.com'] },
  dice: { name: 'dice', label: 'Dice', hosts: ['dice.com'], mailDomains: ['dice.com'] },
  wellfound: { name: 'wellfound', label: 'Wellfound', hosts: ['wellfound.com', 'angel.co'], mailDomains: ['wellfound.com', 'angel.co'] },
};

/** A posting the candidate can apply to inside a board with the tool's help (R52): job data only. */
export interface AssistOffer {
  board: BoardName;
  jobUrl: string;
  title?: string;
  company?: string;
}

export const isBoardName = (value: unknown): value is BoardName => BOARD_NAMES.includes(value as BoardName);

const inDomain = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/** The board a URL is on, by host alone. */
export function boardOf(input: string | URL): BoardName | undefined {
  const url = URL.parse(String(input));
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return BOARD_NAMES.find((name) => BOARDS[name].hosts.some((domain) => inDomain(host, domain)));
}

/** A board's sign-in pages: a redirect there means the posting needs the candidate's own board session. */
export function isBoardLogin(url: URL): boolean {
  return boardOf(url) !== undefined && /\/(?:login|signin|sign-in|uas\/login|account\/login|authwall|checkpoint)(?:\/|$)/i.test(url.pathname);
}

/** Every board's mail domains, for the monitor's search. */
export const BOARD_MAIL_DOMAINS: readonly string[] = [...new Set(BOARD_NAMES.flatMap((name) => BOARDS[name].mailDomains))];

/** Query parameters that name the posting itself (Indeed `jk`, Glassdoor `jl`, LinkedIn `currentJobId`). */
const JOB_PARAMS = ['jk', 'vjk', 'jl', 'currentJobId', 'jobId', 'jobid'];

/** The job link the tracker keeps: the posting's own ID parameters only (no tracking), no fragment, no credentials. */
export function canonicalJobUrl(input: string | URL): string {
  const url = new URL(String(input));
  const kept = JOB_PARAMS.flatMap((name) => {
    const value = url.searchParams.get(name);
    return value ? [[name, value] as [string, string]] : [];
  });
  url.username = '';
  url.password = '';
  url.search = new URLSearchParams(kept).toString();
  url.hash = '';
  url.protocol = 'https:';
  return url.href;
}
