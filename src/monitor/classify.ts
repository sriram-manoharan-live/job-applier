/**
 * Deterministic mail classification (R41): fixed rule tables over the subject and the first 2 KB of plain text.
 * No model sees the mail, so its text can only ever match or not match these patterns. Every pattern is a plain
 * alternation of literals with bounded optional words (no nested quantifiers), so matching is linear in the input.
 */

import type { BoardName } from '../boards/index.ts';

/** `viewed` (R52): a job board says the employer opened the application. News for the timeline, never a move. */
export const MAIL_CLASSES = ['confirmed', 'assessment', 'interview', 'rejected', 'offer', 'viewed', 'other'] as const;
export type MailClass = (typeof MAIL_CLASSES)[number];
export type StageClass = Exclude<MailClass, 'other' | 'viewed'>;

export interface Rule {
  id: string;
  class: StageClass;
  /** Where the rule looks: the subject, the body text, or both. */
  in: 'subject' | 'text' | 'both';
  pattern: RegExp;
}

/** Inputs are lower-cased and normalised by `text.ts` before matching. */
export const RULES: readonly Rule[] = [
  { id: 'confirmed.thanks-for-applying', class: 'confirmed', in: 'both', pattern: /\bthank(?:s| you) for (?:your )?appl(?:ying|ication)\b/ },
  { id: 'confirmed.received', class: 'confirmed', in: 'both', pattern: /\b(?:we(?: have|'ve)? received your (?:job )?application|application (?:has been |was )?received|received your (?:job )?application)\b/ },
  { id: 'confirmed.submitted', class: 'confirmed', in: 'both', pattern: /\b(?:your )?application (?:has been |was )?(?:successfully )?submitted\b/ },
  { id: 'confirmed.interest', class: 'confirmed', in: 'subject', pattern: /\bthank(?:s| you) for (?:your )?interest in\b/ },

  { id: 'assessment.assessment', class: 'assessment', in: 'both', pattern: /\b(?:(?:online|technical|coding|skills?) assessment|complete (?:the|an|your|this|our) (?:online |technical |coding )?assessment|assessment invitation|invitation to (?:complete )?(?:an? |the )?(?:online )?assessment)\b/ },
  { id: 'assessment.challenge', class: 'assessment', in: 'both', pattern: /\b(?:coding|take-?home|technical) (?:challenge|exercise|test)\b/ },
  { id: 'assessment.platform', class: 'assessment', in: 'both', pattern: /\b(?:hackerrank|codesignal|codility|testgorilla|coderpad screen)\b/ },
  { id: 'assessment.subject', class: 'assessment', in: 'subject', pattern: /\bassessment\b/ },

  { id: 'interview.invite', class: 'interview', in: 'both', pattern: /\b(?:invite you to (?:an? |the )?(?:(?:phone|video|virtual|onsite|on-site|technical|final) )?interview|interview invitation|invitation to (?:an? )?interview)\b/ },
  { id: 'interview.schedule', class: 'interview', in: 'both', pattern: /\b(?:schedule|book|set up|arrange) (?:an?|your|the) (?:(?:phone|video|virtual|onsite|on-site|technical|final|first|second) )?(?:interview|screening call|phone screen)\b/ },
  { id: 'interview.subject', class: 'interview', in: 'subject', pattern: /\binterview(?:s|ing)?\b/ },

  { id: 'rejected.not-moving-forward', class: 'rejected', in: 'both', pattern: /\b(?:not (?:to )?(?:be )?(?:moving|move|proceed|proceeding) forward|will not be (?:moving|proceeding) (?:forward|further|with)|won't be (?:moving|proceeding) (?:forward|further|with))\b/ },
  { id: 'rejected.other-candidates', class: 'rejected', in: 'both', pattern: /\b(?:pursue|pursuing|proceed with|move forward with|moving forward with|go with|selected) (?:other|another|a different) (?:candidates?|applicants?)\b/ },
  { id: 'rejected.regret', class: 'rejected', in: 'both', pattern: /\bregret to inform\b/ },
  { id: 'rejected.filled', class: 'rejected', in: 'both', pattern: /\b(?:position (?:has been|was) (?:filled|closed)|(?:role|position|job|requisition) is no longer (?:open|available))\b/ },
  { id: 'rejected.not-selected', class: 'rejected', in: 'both', pattern: /\b(?:(?:have|has|were|was) not been selected|not selected (?:for|to))\b/ },

  { id: 'offer.letter', class: 'offer', in: 'both', pattern: /\b(?:offer letter|offer of employment)\b/ },
  { id: 'offer.pleased', class: 'offer', in: 'both', pattern: /\bpleased to (?:extend (?:you )?an? (?:formal |job )?offer|offer you (?:the|a|this) (?:position|role|job))\b/ },
  { id: 'offer.extend', class: 'offer', in: 'both', pattern: /\bextend(?:ing)? (?:you )?an? (?:formal |verbal |written |job )?offer\b/ },
];

/** When a message hits several classes, the one proposed to the candidate: the most consequential. */
const PRIORITY: readonly StageClass[] = ['rejected', 'offer', 'interview', 'assessment', 'confirmed'];

export interface Classification {
  class: MailClass;
  /** The rule that decided it; undefined for `other`. */
  rule?: string;
  /** Not sure enough to apply: the candidate confirms it. */
  ambiguous: boolean;
}

/** A phrase under a condition ("if we decide not to move forward…", "if selected, we will schedule an interview") is boilerplate, not news. */
const CONDITIONAL = /\b(?:if|should|unless|in case|in the event|whether|until)\b/;
const CONDITION_WINDOW = 60;
/** Words a real rejection carries next to its phrase, so one that also thanks you for applying still counts. */
const DECIDED = /\b(?:unfortunately|regret|sorry|decided|decision|after (?:careful )?(?:review|consideration))\b/;

const GLOBAL = new Map<Rule | BoardRule, RegExp>();
/** The rule's pattern with the `g` flag, made once per rule. */
const global = (rule: Rule | BoardRule): RegExp => {
  let found = GLOBAL.get(rule);
  if (!found) GLOBAL.set(rule, found = new RegExp(rule.pattern.source, 'g'));
  return found;
};

function unconditional(rule: Rule | BoardRule, input: string): boolean {
  if (!rule.pattern.test(input)) return false;
  for (const found of input.matchAll(global(rule))) {
    const before = input.slice(Math.max(0, found.index - CONDITION_WINDOW), found.index);
    const clause = before.slice(Math.max(before.lastIndexOf('.'), before.lastIndexOf(';')) + 1);
    if (!CONDITIONAL.test(clause)) return true;
  }
  return false;
}

function hits(input: string, where: 'subject' | 'text'): Map<StageClass, string> {
  const found = new Map<StageClass, string>();
  for (const rule of RULES) {
    if ((rule.in === where || rule.in === 'both') && !found.has(rule.class) && unconditional(rule, input)) {
      found.set(rule.class, rule.id);
    }
  }
  return found;
}

const only = (found: Map<StageClass, string>): [StageClass, string] | undefined =>
  found.size === 1 ? [...found][0] : undefined;

/**
 * The class of a message. The subject decides when it names exactly one class and the body neither rejects nor
 * offers something else; otherwise every class found is weighed together. A
 * rejection that says it was decided wins over a confirmation (rejections thank you for applying); one that does
 * not is ambiguous. Anything else that names several classes, and an offer only the body mentions, is ambiguous:
 * proposed to the candidate, never applied. Conditional rejection phrases ("if we do not move forward") never count.
 */
export function classify(subject: string, text: string): Classification {
  const lowerSubject = subject.toLowerCase();
  const lowerText = text.toLowerCase();
  const inSubject = hits(lowerSubject, 'subject');
  const inText = hits(lowerText, 'text');
  const rejection = inSubject.get('rejected') ?? inText.get('rejected');
  const confirmation = inSubject.has('confirmed') || inText.has('confirmed');
  const decided = rejection !== undefined && DECIDED.test(`${lowerSubject} ${lowerText}`);
  if (rejection && (decided || !confirmation)) {
    inSubject.delete('confirmed');
    inText.delete('confirmed');
  }
  const fromSubject = only(inSubject);
  // A body that rejects or offers overrules nothing silently: "Your interview with Acme… we will not be moving forward".
  // A bare confirmation subject also gives way to a body that asks for the next step ("Please complete the assessment").
  const otherStages = [...inText.keys()].filter((found) => found !== fromSubject?.[0]
    && (found === 'rejected' || found === 'offer' || (fromSubject?.[0] === 'confirmed' && (found === 'assessment' || found === 'interview'))));
  if (fromSubject && otherStages.length === 0) return { class: fromSubject[0], rule: fromSubject[1], ambiguous: false };
  const all = new Map([...inText, ...inSubject]);
  if (all.size === 0) return { class: 'other', ambiguous: false };
  const proposed = PRIORITY.find((candidate) => all.has(candidate))!;
  const ambiguous = all.size > 1 || proposed === 'offer';
  return { class: proposed, rule: all.get(proposed)!, ambiguous };
}

export interface BoardRule {
  id: string;
  class: StageClass | 'viewed';
  in: 'subject' | 'text' | 'both';
  pattern: RegExp;
}

const viewed = (board: BoardName): BoardRule => ({
  id: `${board}.viewed`, class: 'viewed', in: 'both',
  pattern: /\b(?:your application (?:was|has been) (?:viewed|opened|seen)|(?:employer|recruiter|hiring manager|company) (?:has )?viewed your application|viewed your application)\b/,
});

/**
 * R52: each job board's own application mail, applied only to mail from that board's domains. They say what the
 * generic rules miss (LinkedIn's "Your application was sent to Acme", Indeed's "Indeed Application: …") and add
 * `viewed` (checked first: a "viewed" mail often repeats what was applied to). Same pattern discipline as `RULES`: literal alternations with bounded optional words.
 */
export const BOARD_RULES: Readonly<Record<BoardName, readonly BoardRule[]>> = {
  indeed: [
    viewed('indeed'),
    { id: 'indeed.application', class: 'confirmed', in: 'subject', pattern: /\bindeed application:/ },
    { id: 'indeed.submitted', class: 'confirmed', in: 'both', pattern: /\b(?:application submitted|your application has been sent|you applied (?:to|for))\b/ },
    { id: 'indeed.interview', class: 'interview', in: 'both', pattern: /\b(?:wants to interview you|interview request|requested an interview)\b/ },
  ],
  linkedin: [
    viewed('linkedin'),
    { id: 'linkedin.sent', class: 'confirmed', in: 'both', pattern: /\byour application was sent to\b/ },
  ],
  ziprecruiter: [
    viewed('ziprecruiter'),
    { id: 'ziprecruiter.applied', class: 'confirmed', in: 'both', pattern: /\b(?:you(?:'ve)? applied (?:to|for)|application (?:sent|delivered) to|your application (?:to|for) [\w&.,' -]{1,80} (?:was|has been) (?:sent|delivered))\b/ },
    { id: 'ziprecruiter.interested', class: 'interview', in: 'both', pattern: /\b(?:is interested in you|wants to (?:interview|talk to) you)\b/ },
  ],
  glassdoor: [
    viewed('glassdoor'),
    { id: 'glassdoor.applied', class: 'confirmed', in: 'both', pattern: /\b(?:you applied (?:to|for)|application (?:sent|submitted) (?:to|for)|your application (?:has been|was) (?:sent|submitted))\b/ },
  ],
  dice: [
    viewed('dice'),
    { id: 'dice.profile-viewed', class: 'viewed', in: 'both', pattern: /\b(?:recruiter|employer) viewed your (?:profile|application)\b/ },
    { id: 'dice.applied', class: 'confirmed', in: 'both', pattern: /\b(?:you applied (?:to|for)|application (?:sent|submitted|received) (?:to|for)|your application (?:has been|was) (?:sent|submitted))\b/ },
  ],
  wellfound: [
    viewed('wellfound'),
    { id: 'wellfound.applied', class: 'confirmed', in: 'both', pattern: /\b(?:you applied to|application sent to|your application to [\w&.,' -]{1,80} (?:was|has been) sent)\b/ },
    { id: 'wellfound.intro', class: 'interview', in: 'both', pattern: /\b(?:wants to (?:chat|talk|interview|connect) with you|requested an intro(?:duction)?)\b/ },
  ],
  // R53 boards: assisted mode only; their mail is not read yet, so the generic rules decide.
  monster: [], careerbuilder: [], simplyhired: [], handshake: [], usajobs: [], adzuna: [], jooble: [], remoteok: [], weworkremotely: [],
};

/**
 * A job board's mail (R52). The generic rules still decide anything consequential they find (a rejection, an offer,
 * an interview or an assessment); otherwise the board's own rules say whether it confirms the application, invites
 * an interview, or reports it viewed. Conditional phrases never count, as for every rule.
 */
export function classifyBoardMail(board: BoardName, subject: string, text: string): Classification {
  const generic = classify(subject, text);
  if (generic.class !== 'other' && generic.class !== 'confirmed') return generic;
  const inputs = { subject: subject.toLowerCase(), text: text.toLowerCase() };
  for (const rule of BOARD_RULES[board]) {
    const where = rule.in === 'both' ? [inputs.subject, inputs.text] : [inputs[rule.in]];
    if (where.some((input) => unconditional(rule, input))) return { class: rule.class, rule: rule.id, ambiguous: false };
  }
  return generic;
}
