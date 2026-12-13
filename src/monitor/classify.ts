/**
 * Deterministic mail classification (R41): fixed rule tables over the subject and the first 2 KB of plain text.
 * No model sees the mail, so its text can only ever match or not match these patterns. Every pattern is a plain
 * alternation of literals with bounded optional words (no nested quantifiers), so matching is linear in the input.
 */

export const MAIL_CLASSES = ['confirmed', 'assessment', 'interview', 'rejected', 'offer', 'other'] as const;
export type MailClass = (typeof MAIL_CLASSES)[number];
export type StageClass = Exclude<MailClass, 'other'>;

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

const GLOBAL = new Map(RULES.map((rule) => [rule, new RegExp(rule.pattern.source, 'g')]));

function unconditional(rule: Rule, input: string): boolean {
  if (!rule.pattern.test(input)) return false;
  for (const found of input.matchAll(GLOBAL.get(rule) as RegExp)) {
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
