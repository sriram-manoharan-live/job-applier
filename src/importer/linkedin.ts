import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalizeHeader, readRecords } from './csv.ts';
import type { ProfileFacts, Sourced } from './diff.ts';
import { ExportError, MAX_ENTRY_BYTES, readZip, type ExportFile } from './zip.ts';

export interface ImportedPosition {
  title: string;
  company: string;
  location?: string;
  /** `YYYY-MM` (or `YYYY`). */
  start: string;
  /** Absent for a position the candidate still holds. */
  end?: string;
  description?: string;
  /** The source's own words for the position, when it has them (a resume). */
  quote?: string;
}

export interface ImportedSchool { school: string; degree?: string; field?: string; start?: string; end?: string; quote?: string }

export interface ImportedApplication {
  company: string;
  title: string | null;
  /** When the candidate applied (ISO), when the file says. */
  appliedAt?: string;
  /** The LinkedIn posting, without query or fragment. */
  jobUrl: string | null;
}

export interface LinkedInExport {
  profile: { firstName?: string; lastName?: string; summary?: string; location?: string; websites: string[] };
  positions: ImportedPosition[];
  education: ImportedSchool[];
  skills: string[];
  emails: { address: string; primary: boolean }[];
  phones: { number: string; type: string }[];
  applications: ImportedApplication[];
  savedJobs: ImportedApplication[];
  /** The export files the importer knows, by LinkedIn's name, and the ones that were not in this export. */
  files: { found: string[]; missing: string[] };
}

const KINDS = {
  profile: { name: 'Profile', columns: { first: ['firstname'], last: ['lastname'], summary: ['summary'], location: ['geolocation', 'location'], websites: ['websites', 'website'] } },
  positions: { name: 'Positions', columns: { company: ['companyname', 'company'], title: ['title', 'position'], description: ['description'], location: ['location'], start: ['startedon', 'startdate', 'start'], end: ['finishedon', 'enddate', 'end'] } },
  education: { name: 'Education', columns: { school: ['schoolname', 'school'], degree: ['degreename', 'degree'], field: ['fieldofstudy', 'field'], start: ['startdate', 'startedon'], end: ['enddate', 'finishedon'] } },
  skills: { name: 'Skills', columns: { name: ['name', 'skill', 'skillname'] } },
  emailaddresses: { name: 'Email Addresses', columns: { address: ['emailaddress', 'email', 'address'], primary: ['primary'] } },
  phonenumbers: { name: 'PhoneNumbers', columns: { number: ['number', 'phonenumber', 'phone'], type: ['type'] } },
  jobapplications: { name: 'Job Applications', columns: { company: ['companyname', 'company'], title: ['jobtitle', 'title', 'position'], date: ['applicationdate', 'appliedon', 'dateapplied', 'date'], url: ['joburl', 'jobposturl', 'url', 'link'] } },
  savedjobs: { name: 'Saved Jobs', columns: { company: ['companyname', 'company'], title: ['jobtitle', 'title', 'position'], url: ['joburl', 'jobposturl', 'url', 'link'] } },
} as const;

type Kind = keyof typeof KINDS;
type Record_ = Record<string, string>;

/** The value of the first of a field's header spellings that this file has and fills in. */
const pick = (row: Record_, names: readonly string[]): string | undefined =>
  names.map((name) => row[name]).find((value) => value !== undefined && value !== '');

const fieldOf = (kind: Kind, row: Record_, field: string): string | undefined =>
  pick(row, (KINDS[kind].columns as Record<string, readonly string[]>)[field]!);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (value: number): string => String(value).padStart(2, '0');

/** `Jan 2020`, `2020-01-15` or `2020` as `YYYY-MM` / `YYYY`; text that is none of them is kept as written. */
export function monthOf(text: string): string {
  const iso = /^(\d{4})-(\d{2})(?:-\d{2})?/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const named = /^([a-z]{3})[a-z]*\.?,? (\d{4})$/i.exec(text);
  const month = named ? MONTHS.indexOf(named[1]!.toLowerCase()) : -1;
  return named && month >= 0 ? `${named[2]}-${pad(month + 1)}` : text;
}

const clock = (hour: string | undefined, minute: string | undefined, meridiem: string | undefined): [number, number] => {
  const hours = Number(hour ?? 0);
  return [meridiem ? hours % 12 + (/^pm$/i.test(meridiem) ? 12 : 0) : hours, Number(minute ?? 0)];
};

/** A date with or without a time (`2021-03-15`, `3/15/21, 10:05 AM`, `Mar 15, 2021`) as an ISO timestamp. */
export function instantOf(text: string): string | undefined {
  let parts: [number, number, number, number, number] | undefined;
  let found: RegExpExecArray | null;
  if ((found = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(text))) {
    parts = [Number(found[1]), Number(found[2]), Number(found[3]), ...clock(found[4], found[5], undefined)];
  } else if ((found = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?:,? (\d{1,2}):(\d{2})(?::\d{2})? ?([AP]M)?)?/i.exec(text))) {
    const year = Number(found[3]);
    parts = [year < 100 ? 2000 + year : year, Number(found[1]), Number(found[2]), ...clock(found[4], found[5], found[6])];
  } else if ((found = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/i.exec(text))) {
    parts = [Number(found[3]), MONTHS.indexOf(found[1]!.toLowerCase()) + 1, Number(found[2]), 0, 0];
  }
  if (!parts) return undefined;
  const [year, month, day, hour, minute] = parts;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour < 24 && minute < 60;
  return real ? date.toISOString() : undefined;
}

/** A job link without credentials, query or fragment; anything but http(s) is no link. */
export function cleanUrl(text: string | undefined): string | null {
  try {
    const url = new URL(text ?? '');
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.username = ''; url.password = ''; url.search = ''; url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

/** Which export file this is, from its name (`Positions.csv`, `Jobs/Job Applications.csv`, `Positions_1.csv`). */
export function kindOf(fileName: string): Kind | undefined {
  const base = normalizeHeader(path.basename(fileName).replace(/\.csv$/i, '')).replace(/\d+$/, '');
  return Object.hasOwn(KINDS, base) ? base as Kind : undefined;
}

const set = <T extends object>(target: T, values: Partial<Record<keyof T, string | undefined>>): T => {
  for (const [key, value] of Object.entries(values)) if (value !== undefined) (target as Record<string, unknown>)[key] = value;
  return target;
};

/** Everything the export's CSV files say, tolerant of missing files, extra columns and renamed headers. */
export function parseExport(files: readonly ExportFile[]): LinkedInExport {
  const rows = (kind: Kind): Record_[] => files.filter((file) => kindOf(file.name) === kind)
    .flatMap((file) => readRecords(file.text, new Set(Object.values(KINDS[kind].columns).flat())));
  const result: LinkedInExport = {
    profile: { websites: [] }, positions: [], education: [], skills: [], emails: [], phones: [],
    applications: [], savedJobs: [], files: { found: [], missing: [] },
  };
  for (const row of rows('profile')) {
    set(result.profile, {
      firstName: fieldOf('profile', row, 'first'), lastName: fieldOf('profile', row, 'last'),
      summary: fieldOf('profile', row, 'summary'), location: fieldOf('profile', row, 'location'),
    });
    result.profile.websites.push(...(fieldOf('profile', row, 'websites')?.match(/https?:\/\/[^\s\],]+/g) ?? []));
  }
  for (const row of rows('positions')) {
    const company = fieldOf('positions', row, 'company');
    const title = fieldOf('positions', row, 'title');
    const start = fieldOf('positions', row, 'start');
    if (!company || !title || !start) continue;
    const end = fieldOf('positions', row, 'end');
    result.positions.push(set<ImportedPosition>({ title, company, start: monthOf(start) }, {
      location: fieldOf('positions', row, 'location'), description: fieldOf('positions', row, 'description'),
      end: end && monthOf(end),
    }));
  }
  for (const row of rows('education')) {
    const school = fieldOf('education', row, 'school');
    if (!school) continue;
    const start = fieldOf('education', row, 'start');
    const end = fieldOf('education', row, 'end');
    result.education.push(set<ImportedSchool>({ school }, {
      degree: fieldOf('education', row, 'degree'), field: fieldOf('education', row, 'field'),
      start: start && monthOf(start), end: end && monthOf(end),
    }));
  }
  result.skills = rows('skills').flatMap((row) => fieldOf('skills', row, 'name') ?? []);
  result.emails = rows('emailaddresses').flatMap((row) => {
    const address = fieldOf('emailaddresses', row, 'address');
    return address ? [{ address, primary: /^(yes|true)$/i.test(fieldOf('emailaddresses', row, 'primary') ?? '') }] : [];
  });
  result.phones = rows('phonenumbers').flatMap((row) => {
    const number = fieldOf('phonenumbers', row, 'number');
    return number ? [{ number, type: fieldOf('phonenumbers', row, 'type') ?? '' }] : [];
  });
  for (const kind of ['jobapplications', 'savedjobs'] as const) {
    for (const row of rows(kind)) {
      const company = fieldOf(kind, row, 'company');
      if (!company) continue;
      const date = kind === 'jobapplications' ? fieldOf(kind, row, 'date') : undefined;
      const appliedAt = date && instantOf(date);
      const application: ImportedApplication = {
        company, title: fieldOf(kind, row, 'title') ?? null, jobUrl: cleanUrl(fieldOf(kind, row, 'url')),
        ...(appliedAt && { appliedAt }),
      };
      (kind === 'jobapplications' ? result.applications : result.savedJobs).push(application);
    }
  }
  const present = new Set(files.map((file) => kindOf(file.name)));
  for (const [kind, { name }] of Object.entries(KINDS)) (present.has(kind as Kind) ? result.files.found : result.files.missing).push(name);
  return result;
}

const MAX_DEPTH = 2;

async function csvFiles(directory: string, depth: number): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && depth < MAX_DEPTH) found.push(...await csvFiles(file, depth + 1));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.csv')) found.push(file);
  }
  return found;
}

/** The CSV files of an export given as a ZIP or as the unzipped folder, read in place. */
export async function readExport(source: string): Promise<ExportFile[]> {
  const info = await stat(source).catch(() => undefined);
  if (!info) throw new ExportError('That export was not found');
  if (info.isFile()) return readZip(await readFile(source));
  const files: ExportFile[] = [];
  for (const file of await csvFiles(source, 0)) {
    if (kindOf(file) === undefined) continue;
    if ((await stat(file)).size > MAX_ENTRY_BYTES) throw new ExportError('A file in this export is larger than a LinkedIn export should have');
    files.push({ name: path.relative(source, file), text: await readFile(file, 'utf8') });
  }
  return files;
}

const sourced = (value: string | undefined): Sourced | undefined => (value ? { value } : undefined);

/** The websites that are not GitHub (the first one), and the GitHub profile, from the export's `Websites` column. */
function linksOf(urls: readonly string[]): { website?: string; github?: string } {
  const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, '');
  const isGithub = (url: string) => hostOf(url) === 'github.com';
  const website = urls.find((url) => !isGithub(url));
  const github = urls.find(isGithub);
  return { ...(website && { website }), ...(github && { github }) };
}

/** What the export says about the candidate, for the profile diff. */
export function factsFromExport(exported: LinkedInExport): ProfileFacts {
  const { profile: own, emails, phones } = exported;
  const links = linksOf(own.websites);
  return {
    firstName: sourced(own.firstName), lastName: sourced(own.lastName),
    email: sourced((emails.find((email) => email.primary) ?? emails[0])?.address),
    phone: sourced((phones.find((phone) => /mobile/i.test(phone.type)) ?? phones[0])?.number),
    location: sourced(own.location), summary: sourced(own.summary),
    links: { website: sourced(links.website), github: sourced(links.github) },
    positions: exported.positions, education: exported.education, skills: exported.skills.map((name) => ({ value: name })),
  };
}
