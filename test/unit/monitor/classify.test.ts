import { describe, expect, it } from 'vitest';
import { classify, MAIL_CLASSES, RULES } from '../../../src/monitor/classify.ts';
import { plainText } from '../../../src/monitor/text.ts';

/** One example per rule, matched where the rule looks. */
const EXAMPLES: Record<string, string> = {
  'confirmed.thanks-for-applying': 'Thank you for applying to Acme',
  'confirmed.received': 'We have received your application for Engineer',
  'confirmed.submitted': 'Your application was successfully submitted',
  'confirmed.interest': 'Thanks for your interest in Acme',
  'assessment.assessment': 'Please complete the online assessment',
  'assessment.challenge': 'Your take-home challenge for Acme',
  'assessment.platform': 'Acme has invited you to a HackerRank test',
  'assessment.subject': 'Next step: assessment',
  'interview.invite': 'We would like to invite you to a video interview',
  'interview.schedule': 'Please schedule your phone screen with our team',
  'interview.subject': 'Interviewing with Acme',
  'rejected.not-moving-forward': 'We have decided not to move forward with your application',
  'rejected.other-candidates': 'We have decided to pursue other candidates',
  'rejected.regret': 'We regret to inform you',
  'rejected.filled': 'The position has been filled',
  'rejected.not-selected': 'You have not been selected for this role',
  'offer.letter': 'Your offer letter from Acme',
  'offer.pleased': 'We are pleased to offer you the position',
  'offer.extend': 'We would like to extend you a formal offer',
};

describe('rule table', () => {
  it('has one example per rule, ids are unique and every class but other has rules', () => {
    expect(new Set(RULES.map((rule) => rule.id)).size).toBe(RULES.length);
    expect(Object.keys(EXAMPLES).sort()).toEqual(RULES.map((rule) => rule.id).sort());
    // `viewed` comes only from a job board's own mail (R52): see BOARD_RULES.
    expect(new Set(RULES.map((rule) => rule.class))).toEqual(new Set(MAIL_CLASSES.filter((name) => name !== 'other' && name !== 'viewed')));
  });

  it.each(RULES.map((rule) => [rule.id, rule] as const))('%s classifies its example', (_id, rule) => {
    const example = EXAMPLES[rule.id]!;
    const result = rule.in === 'text' ? classify('', example) : classify(example, '');
    expect(result).toEqual({ class: rule.class, rule: rule.id, ambiguous: false });
    if (rule.in === 'both' && rule.class !== 'offer') {
      expect(classify('Update', example)).toEqual({ class: rule.class, rule: rule.id, ambiguous: false });
    }
  });

  it('subject-only rules never fire on the body', () => {
    expect(classify('Update', 'We look forward to the interview and the assessment, thanks for your interest in us').class).toBe('other');
  });

  it('runs in linear time on hostile input', () => {
    const hostile = [
      'thank you for '.repeat(8000), 'not to be '.repeat(10000), 'a'.repeat(100_000), 'pleased to extend you a '.repeat(5000),
      `${'schedule an '.repeat(9000)}x`,
    ];
    const started = performance.now();
    for (const text of hostile) classify(text, text);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('classify', () => {
  it('returns other when nothing matches', () => {
    expect(classify('Newsletter: life at Acme', 'Read about our culture.')).toEqual({ class: 'other', ambiguous: false });
  });

  it('lets a clear subject decide over a body that mentions other stages', () => {
    expect(classify('Thank you for applying to Acme', 'If selected, we will reach out to schedule an interview.'))
      .toEqual({ class: 'confirmed', rule: 'confirmed.thanks-for-applying', ambiguous: false });
    expect(classify('Interview invitation', 'Before that, complete the coding challenge.'))
      .toEqual({ class: 'interview', rule: 'interview.invite', ambiguous: false });
  });

  it('lets a rejection win over a thank-you, in the subject or the body', () => {
    expect(classify('Thank you for applying to Acme', 'Unfortunately we have decided to pursue other candidates.'))
      .toEqual({ class: 'rejected', rule: 'rejected.other-candidates', ambiguous: false });
    expect(classify('Your application', 'Thank you for applying. We regret to inform you the role is no longer open.'))
      .toEqual({ class: 'rejected', rule: 'rejected.regret', ambiguous: false });
  });

  it('marks messages naming several stages, or an offer only the body names, as ambiguous', () => {
    expect(classify('Interview and assessment', '')).toEqual({ class: 'interview', rule: 'interview.subject', ambiguous: true });
    expect(classify('Update on your application', 'Please complete the online assessment, then schedule an interview.'))
      .toEqual({ class: 'interview', rule: 'interview.schedule', ambiguous: true });
    expect(classify('Update', 'We are pleased to offer you the role.')).toEqual({ class: 'offer', rule: 'offer.pleased', ambiguous: true });
    expect(classify('Offer letter', '')).toEqual({ class: 'offer', rule: 'offer.letter', ambiguous: false });
  });

  it('does not read a conditional rejection in a confirmation as a rejection', () => {
    expect(classify('Thank you for applying to Acme', 'If we decide not to move forward, we will let you know.'))
      .toEqual({ class: 'confirmed', rule: 'confirmed.thanks-for-applying', ambiguous: false });
    expect(classify('Thank you for applying to Acme', 'If you have not been selected within 4 weeks, the role has moved on.'))
      .toEqual({ class: 'confirmed', rule: 'confirmed.thanks-for-applying', ambiguous: false });
    expect(classify('Your application', 'Should we not move forward, we will keep your details.')).toEqual({ class: 'other', ambiguous: false });
    // A condition in an earlier sentence does not excuse a later decision.
    expect(classify('Your application', 'If you have questions, reply. We will not be moving forward.').class).toBe('rejected');
  });

  it('asks about a rejection phrase next to a thank-you that says nothing was decided', () => {
    expect(classify('Thank you for applying to Acme', 'Our team will not be proceeding with interviews this week.'))
      .toEqual({ class: 'rejected', rule: 'rejected.not-moving-forward', ambiguous: true });
  });

  it('does not let a one-stage subject hide a rejection or an offer in the body', () => {
    expect(classify('Your interview with Acme', 'After the interview, we will not be moving forward.'))
      .toEqual({ class: 'rejected', rule: 'rejected.not-moving-forward', ambiguous: true });
    expect(classify('Update on your assessment', 'We regret to inform you we are pursuing other candidates.'))
      .toEqual({ class: 'rejected', rule: 'rejected.other-candidates', ambiguous: true });
    expect(classify('Final interview feedback', 'We are pleased to offer you the role.'))
      .toEqual({ class: 'offer', rule: 'offer.pleased', ambiguous: true });
  });

  it('recognises contractions written with a typographic apostrophe', () => {
    expect(classify('Your application to Acme', plainText('Unfortunately, we won\u2019t be moving forward with your application.')).class).toBe('rejected');
    expect(classify('Acme', plainText('We&rsquo;ve received your application.')).class).toBe('confirmed');
  });

  it('ignores case', () => {
    expect(classify('INTERVIEW INVITATION', '').class).toBe('interview');
  });

  it('does not read an office move or a bare "will not be moving" as a rejection', () => {
    expect(classify('Office news', 'We will not be moving offices this year.')).toEqual({ class: 'other', ambiguous: false });
    expect(classify('Update', 'Unfortunately we will not be moving forward with your application.'))
      .toMatchObject({ class: 'rejected', rule: 'rejected.not-moving-forward' });
  });

  it('asks when a confirmation subject comes with a body that asks for the next step', () => {
    expect(classify('Thank you for applying to Acme', 'Please complete the online assessment within 7 days.'))
      .toMatchObject({ class: 'assessment', ambiguous: true });
    expect(classify('Thank you for applying to Acme', 'We would like to invite you to a video interview.'))
      .toMatchObject({ class: 'interview', ambiguous: true });
  });
});
