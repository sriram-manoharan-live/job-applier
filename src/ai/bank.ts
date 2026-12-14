import { normalizeQuestionKey } from '../profile/normalize.ts';
import type { PendingQuestion } from '../types.ts';

/**
 * The common application questions the setup wizard pre-answers for a role (R56). Each is phrased the way forms ask
 * it, and saved under its normalized label: the matcher finds a form's question by that key, so an answer saved here
 * fills the next form without another model call. Never-draft subjects (demographics, authorization, salary, …) are
 * left out here and would be skipped by the guard anyway.
 */
const YES_NO = ['Yes', 'No'];

type BankEntry = Omit<PendingQuestion, 'key' | 'required'>;

const FIXED: readonly BankEntry[] = [
  { label: 'How many years of professional experience do you have?', type: 'text' },
  { label: 'How many years of experience do you have in this field?', type: 'text' },
  { label: 'How many years of management experience do you have?', type: 'text' },
  { label: 'How many years of leadership experience do you have?', type: 'text' },
  { label: 'Have you managed people directly?', type: 'radio', options: YES_NO },
  { label: 'What is the largest team you have led?', type: 'text' },
  { label: 'How many direct reports have you had?', type: 'text' },
  { label: 'Describe your leadership style', type: 'textarea' },
  { label: 'Describe your management experience', type: 'textarea' },
  { label: 'Why are you interested in this kind of role?', type: 'textarea' },
  { label: 'What are you looking for in your next role?', type: 'textarea' },
  { label: 'Tell us about yourself', type: 'textarea' },
  { label: 'Briefly describe your professional background', type: 'textarea' },
  { label: 'What are your greatest professional strengths?', type: 'textarea' },
  { label: 'Describe a project you are proud of', type: 'textarea' },
  { label: 'Describe a technically challenging problem you solved', type: 'textarea' },
  { label: 'Describe a time you led a project from start to finish', type: 'textarea' },
  { label: 'Describe a time you mentored someone', type: 'textarea' },
  { label: 'Describe a time you handled a conflict on your team', type: 'textarea' },
  { label: 'Describe your experience with cross-functional collaboration', type: 'textarea' },
  { label: 'Describe your experience with system design', type: 'textarea' },
  { label: 'Describe your experience with distributed systems', type: 'textarea' },
  { label: 'Describe your experience with cloud infrastructure', type: 'textarea' },
  { label: 'Describe your experience with hiring and interviewing', type: 'textarea' },
  { label: 'Describe your experience with agile or scrum', type: 'textarea' },
  { label: 'Describe your experience with code review and engineering standards', type: 'textarea' },
  { label: 'Describe your experience with on-call and incident response', type: 'textarea' },
  { label: 'Describe your experience with product strategy', type: 'textarea' },
  { label: 'Describe your experience working with stakeholders', type: 'textarea' },
  { label: 'What is your preferred technology stack?', type: 'text' },
  { label: 'What programming languages are you proficient in?', type: 'text' },
  { label: 'Which cloud platforms have you used?', type: 'text' },
  { label: 'What is your current job title?', type: 'text' },
  { label: 'Who is your current employer?', type: 'text' },
  { label: 'What is your highest level of education?', type: 'select', options: ['High school', 'Associate degree', "Bachelor's degree", "Master's degree", 'Doctorate', 'Other'] },
  { label: 'What did you study?', type: 'text' },
  { label: 'Which school did you attend?', type: 'text' },
  { label: 'Do you have a bachelor\'s degree?', type: 'radio', options: YES_NO },
  { label: 'Do you have a master\'s degree?', type: 'radio', options: YES_NO },
  { label: 'List any professional certifications', type: 'text' },
  { label: 'What languages do you speak?', type: 'text' },
  { label: 'What is your notice period?', type: 'text' },
  { label: 'When can you start?', type: 'text' },
  { label: 'Are you currently employed?', type: 'radio', options: YES_NO },
  { label: 'Are you willing to relocate?', type: 'radio', options: YES_NO },
  { label: 'What is your preferred work arrangement?', type: 'select', options: ['Remote', 'Hybrid', 'On-site', 'Flexible'] },
  { label: 'Are you open to working on-site?', type: 'radio', options: YES_NO },
  { label: 'Are you willing to travel?', type: 'radio', options: YES_NO },
  { label: 'Are you open to on-call rotations?', type: 'radio', options: YES_NO },
  { label: 'Are you comfortable working across time zones?', type: 'radio', options: YES_NO },
  { label: 'What is your preferred work location?', type: 'text' },
  { label: 'Have you worked at a startup?', type: 'radio', options: YES_NO },
  { label: 'Have you worked in a remote team?', type: 'radio', options: YES_NO },
  { label: 'Do you have experience with people management?', type: 'radio', options: YES_NO },
  { label: 'Do you have experience building teams from scratch?', type: 'radio', options: YES_NO },
  { label: 'Do you have experience with public speaking or writing?', type: 'radio', options: YES_NO },
  { label: 'Do you have open source contributions?', type: 'radio', options: YES_NO },
  { label: 'Link to your portfolio or work samples', type: 'text' },
  { label: 'How did you hear about us?', type: 'text' },
  { label: 'Anything else you would like us to know?', type: 'textarea' },
];

/** About the size of the bank the ticket asks for: fixed questions plus one per skill up to this total. */
export const BANK_SIZE = 80;

const entry = (question: BankEntry): PendingQuestion => ({ ...question, key: normalizeQuestionKey(question.label), required: false });

/**
 * The bank for one role: the fixed questions, then "years with <skill>" for each skill the candidate lists (role
 * skills first, then the rest), up to `BANK_SIZE`. Duplicate skills (any case) are asked once.
 */
export function questionBank(skills: readonly string[]): PendingQuestion[] {
  const bank = FIXED.map(entry);
  const seen = new Set<string>();
  for (const skill of skills) {
    if (bank.length >= BANK_SIZE) break;
    const name = skill.replace(/\s+/g, ' ').trim().slice(0, 60);
    const key = normalizeQuestionKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    bank.push(entry({ label: `How many years of experience do you have with ${name}?`, type: 'text' }));
  }
  return bank;
}
