import { answersQuestion } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import type { MatchTables } from './tables.ts';

/**
 * What a question asks for, read from its wording rather than its exact label (R11). Each intent names one thing
 * the profile holds; a label is matched by patterns over its canonical key (see `canonical.ts`). The table is
 * deterministic and conservative: a label two intents claim is ambiguous and asked, never guessed, and each intent
 * lists what rules it out ("phone interview", "how did you hear about us … LinkedIn").
 */
export type IntentTarget =
  /** A profile field, read with `getProfileValue`. */
  | { path: string }
  /** A saved answer the candidate gave once for every employer, under one of these keys. */
  | { answers: readonly string[] };

export interface Intent {
  name: string;
  /** Every pattern must match the canonical key. */
  all: readonly RegExp[];
  /** No pattern may match. */
  none?: readonly RegExp[];
  /** Longer labels are free-text questions that only mention the thing. */
  maxWords?: number;
  /** The target for this wording; `undefined` when the label names something the profile does not hold. */
  target: (key: string, profile: Profile, tables: MatchTables) => IntentTarget | undefined;
}

const fixed = (target: IntentTarget) => (): IntentTarget => target;

/** "Are you based in …?", "Do you have a LinkedIn?": a yes/no question, not a request for the value itself. */
const yesNo = /^(are|do|does|will|would|can|could|have|has|is) you\b/;

/** Questions about how the candidate found the job, or why they want it: a site's name there is not their profile. */
const aboutTheJob = /\b(hear|heard|find|found|source|referr\w*|why|how did|learn about)\b/;

/** The country classes a label names, by a member long enough not to be an ordinary word ("in", "no", "us"). */
function countriesIn(key: string, tables: MatchTables): ReadonlySet<string>[] {
  const padded = ` ${key} `;
  return tables.optionClasses.filter((c) => c.kind === 'country' &&
    [...c.members].some((member) => (member.length >= 4 || member === 'uk') && padded.includes(` ${member} `)))
    .map((c) => c.members);
}

const isUnitedStates = (members: ReadonlySet<string>) => members.has('united states');

/**
 * A per-country work-authorization field: `authorizedUS` for the United States, else a key the candidate added
 * under `workAuthorization` that spells one of the country's names (`authorizedIndia`, `authorizedUK`). A label
 * that names no country is taken as the default one (the United States); one that names two is not answered.
 */
function byCountry(base: 'authorized' | 'requiresSponsorship', usPath: string) {
  return (key: string, profile: Profile, tables: MatchTables): IntentTarget | undefined => {
    const named = countriesIn(key, tables);
    if (named.length > 1) return undefined;
    const [country] = named;
    // "the country this role is in": which one is not said, so it is not assumed.
    if (country === undefined && /\b(country|countries|location|region|where)\b/.test(key)) return undefined;
    if (country === undefined || isUnitedStates(country)) return { path: usPath };
    const prefix = base === 'authorized' ? 'authorized' : 'requires sponsorship';
    const own = Object.keys(profile.workAuthorization).find((field) =>
      [...country].some((member) => answersQuestion(field, `${prefix} ${member}`)));
    return own === undefined ? undefined : { path: `workAuthorization.${own}` };
  };
}

export const intents: readonly Intent[] = [
  {
    name: 'email',
    all: [/\be ?mail\b/],
    none: [yesNo, /\b(update|updates|newsletter|subscribe|opt|consent|marketing|notif\w*|receive|alternate|alternative|secondary|send|sent|reference|referrer|referral|referred|refer|friends?|colleagues?|coworkers?|emergency|supervisor|recruiter|manager)\b/],
    maxWords: 10,
    target: fixed({ path: 'contact.email' }),
  },
  {
    name: 'phone',
    all: [/\b(phone|mobile|cell|cellphone|telephone)\b/],
    none: [yesNo, /\b(interview|screen|screening|call|type|device|extension|ext|reference|referrer|referral|referred|refer|friends?|colleagues?|coworkers?|emergency|supervisor|recruiter|manager|text|sms|consent|receive|alternate|alternative|secondary)\b/],
    maxWords: 10,
    target: fixed({ path: 'contact.phone' }),
  },
  {
    name: 'linkedin',
    all: [/\blinked ?in\b/],
    none: [yesNo, aboutTheJob],
    maxWords: 8,
    target: fixed({ path: 'links.linkedin' }),
  },
  {
    name: 'github',
    all: [/\bgit ?hub\b/],
    none: [yesNo, aboutTheJob, /\b(contribution|contributions|repo|repository|project)\b/],
    maxWords: 8,
    target: fixed({ path: 'links.github' }),
  },
  {
    name: 'website',
    all: [/\b(website|portfolio|personal site|personal url|personal page|homepage|blog)\b/],
    none: [yesNo, aboutTheJob, /\b(our|company|linked ?in|git ?hub)\b/],
    maxWords: 8,
    target: fixed({ path: 'links.website' }),
  },
  {
    name: 'location',
    all: [/\b(location|located|based|city of residence|where do you (currently )?live|where you (currently )?live)\b/],
    none: [yesNo, /\b(reloc\w*|commute|office|willing|open to|prefer\w*|remote|hybrid|applying|interested|which|work from|onsite|on site|job|role|position)\b/],
    maxWords: 8,
    target: fixed({ path: 'location' }),
  },
  {
    name: 'work authorization',
    all: [/\b(authori[sz]ed|eligible|legally (able|permitted|allowed)|permitted|right to work|legal right)\b/, /\bwork\b/],
    none: [/\bsponsor\w*/],
    target: byCountry('authorized', 'workAuthorization.authorizedUS'),
  },
  {
    name: 'sponsorship',
    all: [/\bsponsor(ship)?\b/, /\b(require|requires|required|requiring|need|needs|needed)\b/],
    target: byCountry('requiresSponsorship', 'workAuthorization.requiresSponsorship'),
  },
  {
    name: 'current company',
    all: [/\b(current|present) (company|employer|organization|organisation)\b/],
    none: [yesNo],
    maxWords: 8,
    target: fixed({ path: 'currentJob.company' }),
  },
  {
    name: 'current title',
    all: [/\b(current|present) (job )?(title|role|position)\b/],
    none: [yesNo],
    maxWords: 8,
    target: fixed({ path: 'currentJob.title' }),
  },
  {
    name: 'years of experience',
    all: [/^(how many )?(total |overall |professional |relevant )?years of (total |professional |relevant |work |industry )?experience( do you have)?$/],
    target: fixed({ answers: ['years of experience'] }),
  },
  {
    name: 'notice period',
    all: [/\bnotice period\b/],
    maxWords: 10,
    target: fixed({ answers: ['notice period'] }),
  },
  {
    name: 'start date',
    all: [/\b(earliest (possible )?start|start date|when (can|could) you start|available to start|availability to start|date available)\b/],
    maxWords: 10,
    target: fixed({ answers: ['earliest start date', 'start date'] }),
  },
  {
    name: 'relocation',
    all: [/\breloc\w*/],
    maxWords: 14,
    target: fixed({ answers: ['willing to relocate'] }),
  },
  {
    name: 'salary',
    all: [/\b(salary|compensation|pay)\b/, /\b(expect\w*|desired|requirement|requirements|range|target)\b/],
    maxWords: 12,
    target: fixed({ answers: ['salary expectations'] }),
  },
  {
    name: 'on-site',
    all: [/\b(commute|in office|in the office|on site|onsite|in person|hybrid)\b/, /\b(able|willing|can you|comfortable|ok|okay|open)\b/],
    none: [/\breloc\w*/],
    target: fixed({ answers: ['able to work on site'] }),
  },
];

/** The intents whose patterns a canonical key fits. */
export function intentsFor(key: string, table: readonly Intent[] = intents): Intent[] {
  const words = key.split(' ').length;
  return table.filter(({ all, none = [], maxWords = Infinity }) =>
    words <= maxWords && all.every((pattern) => pattern.test(key)) && !none.some((pattern) => pattern.test(key)));
}
