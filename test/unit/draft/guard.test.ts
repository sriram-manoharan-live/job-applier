import { describe, expect, it } from 'vitest';
import { isGuardedKey, neverDraftCategory, neverDraftReason } from '../../../src/draft/guard.ts';
import type { PendingQuestion } from '../../../src/types.ts';

const q = (label: string, extra: Partial<PendingQuestion> = {}): PendingQuestion => ({ key: label.toLowerCase(), label, type: 'text', required: true, ...extra });

describe('[R46] questions that are never drafted', () => {
  it.each([
    ['What is your gender?', 'demographic'],
    ['How would you describe your racial/ethnic background?', 'demographic'],
    ['Are you Hispanic or Latino?', 'demographic'],
    ['Sexual orientation', 'demographic'],
    ['Voluntary Self-Identification', 'demographic'],
    ['Do you have a disability?', 'disability'],
    ['Will you require accommodations to interview?', 'disability'],
    ['Are you a protected veteran?', 'veteran'],
    ['Have you served in the military?', 'veteran'],
    ['Are you legally authorized to work in the United States?', 'work-authorization'],
    ['Will you now or in the future require visa sponsorship?', 'work-authorization'],
    ['Have you ever been convicted of a felony?', 'criminal'],
    ['Do you consent to a background check?', 'criminal'],
    ['I certify that the information above is true and complete', 'attestation'],
    ['Electronic signature', 'attestation'],
    ['Type your full legal name', 'attestation'],
    ['I acknowledge the privacy notice', 'attestation'],
    ['What are your salary expectations?', 'salary'],
    ['Desired compensation', 'salary'],
    ['Expected hourly rate', 'salary'],
  ])('%s → %s', (label, category) => {
    expect(neverDraftCategory({ question: q(label) })).toBe(category);
  });

  it('catches a subject named only in the help text or the options, and file uploads', () => {
    expect(neverDraftCategory({ question: q('Optional survey'), help: 'Voluntary EEO information' })).toBe('demographic');
    expect(neverDraftCategory({ question: q('Pick one', { type: 'radio', options: ['I am a protected veteran', 'I am not'] }) })).toBe('veteran');
    expect(neverDraftCategory({ question: q('Cover letter', { type: 'file' }) })).toBe('file');
  });

  it('catches a question the matcher maps to the voluntary or work-authorization sections, however it is worded', () => {
    // "Gender identity" is a voluntary.gender synonym; a sponsorship question is a workAuthorization one.
    expect(neverDraftCategory({ question: { key: 'gender identity', label: 'GI', type: 'text', required: false } })).toBe('demographic');
    expect(neverDraftCategory({ question: { key: 'will you now or in the future require sponsorship', label: 'x', type: 'text', required: false } })).toBe('work-authorization');
  });

  it('lets ordinary questions through', () => {
    for (const label of ['First name', 'Which programming languages do you use?', 'Years of experience with Go', 'Why do you want to work here?', 'Rate your Python', 'Long term goals']) {
      expect(neverDraftCategory({ question: q(label) })).toBeUndefined();
    }
  });

  it('has a reason for every category, and flags saved answers about guarded subjects', () => {
    expect(neverDraftReason('salary')).toContain('Salary');
    expect(neverDraftReason('file')).toContain('file');
    expect(isGuardedKey('what is your gender')).toBe(true);
    expect(isGuardedKey('years of experience')).toBe(false);
  });
});
