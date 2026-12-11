import { describe, expect, it } from 'vitest';
import jobvite from '../../../src/drivers/jobvite/index.ts';
import { resumeLabel } from '../../../src/drivers/jobvite/selectors.ts';
import { jobviteSynonyms, jobviteTables } from '../../../src/drivers/jobvite/synonyms.ts';
import { matchQuestion } from '../../../src/fill/match/index.ts';
import { parseProfile } from '../../../src/profile/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const profile = parseProfile(syntheticProfile({
  address: { line1: 'Suite 9', city: 'Springfield', state: 'NY', postalCode: '10001', country: 'US' },
}), '/tmp/profile.json');

describe('Jobvite driver', () => {
  it('recognizes hosted Jobvite URLs only', () => {
    expect(jobvite.ats).toBe('jobvite');
    expect(jobvite.matches(new URL('https://jobs.jobvite.com/opentrons/job/abc/apply'))).toBe(true);
    expect(jobvite.matches(new URL('https://careers.example.org/?p=job/abc/apply'))).toBe(false);
  });

  it('declares the send control as a submit action', () => {
    expect(jobvite.dangerousActions).toEqual([expect.objectContaining({ class: 'submit', role: 'button' })]);
    const name = jobvite.dangerousActions[0]!.name as RegExp;
    expect(['Send Application', 'Submit', 'Apply now for Opentrons'].every((text) => name.test(text))).toBe(true);
    expect(name.test('Save and continue')).toBe(false);
  });

  it('takes the resume upload by its label in any common wording', () => {
    for (const label of ['Resume', 'Résumé/CV', 'Upload your CV', 'Curriculum Vitae']) expect(resumeLabel.test(label), label).toBe(true);
    for (const label of ['Cover Letter', 'Resumed work after a break', 'Portfolio']) expect(resumeLabel.test(label), label).toBe(false);
  });

  it('maps each added wording to exactly one profile path', () => {
    for (const { path, labels } of jobviteSynonyms) {
      for (const label of labels) {
        expect(matchQuestion(label, profile, jobviteTables), label).not.toMatchObject({ kind: 'ambiguous' });
      }
      expect(path).toMatch(/^[a-zA-Z0-9.]+$/);
    }
    expect(matchQuestion('Address', profile, jobviteTables)).toEqual({ kind: 'path', path: 'address.line1' });
  });
});
