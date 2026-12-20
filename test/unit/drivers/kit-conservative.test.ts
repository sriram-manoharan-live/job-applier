// [R48] What the conservative fill does with each field: fill only on a high-confidence match (R11).
import { describe, expect, it } from 'vitest';
import { planField } from '../../../src/drivers/kit/conservative.ts';
import type { FieldInfo } from '../../../src/drivers/kit/page-scripts/fields.ts';
import { buildSynonymIndex, defaultTables } from '../../../src/fill/match/index.ts';
import { ProfileSchema, type Profile } from '../../../src/profile/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const profile = (overrides: Record<string, unknown> = {}): Profile => ProfileSchema.parse(syntheticProfile(overrides));
const field = (overrides: Partial<FieldInfo> = {}): FieldInfo => ({ index: 0, label: 'First name', kind: 'text', required: false, ...overrides });

describe('[R48] planField', () => {
  it('fills a field whose label matches one profile value', () => {
    expect(planField(field(), profile())).toEqual({ kind: 'fill', value: 'Taylor' });
  });

  it('prefers the spec map, then the answer saved for this very label', () => {
    const fields = { labels: { 'First name': 'contact.email' } };
    expect(planField(field(), profile(), { fields })).toEqual({ kind: 'fill', value: 'taylor@example.com' });
    expect(planField(field({ label: 'Mother tongue' }), profile({ answers: { 'mother tongue': 'Esperanto' } })))
      .toEqual({ kind: 'fill', value: 'Esperanto' });
    // A spec that maps to an empty profile value is no answer.
    expect(planField(field({ required: true }), profile(), { fields: { labels: { 'First name': 'links.github' } } }))
      .toMatchObject({ kind: 'ask' });
  });

  // [R49] Paylocity's labels are not tied to their inputs: the spec maps them by automation id or selector.
  it('fills an unlabelled field the spec maps, and asks for it by its id when the profile has nothing', () => {
    const fields = { automationIds: { infoGithub: 'links.github', infoFirstName: 'person.firstName' } };
    expect(planField(field({ label: '', automationId: 'infoFirstName' }), profile(), { fields })).toEqual({ kind: 'fill', value: 'Taylor' });
    expect(planField(field({ label: '', automationId: 'infoGithub', required: true }), profile(), { fields }))
      .toEqual({ kind: 'ask', question: { key: 'infoGithub', label: 'infoGithub', type: 'text', required: true } });
    expect(planField(field({ label: '', kind: 'file' }), profile({ resume: 'resume.pdf' }), { selected: 'resume' }))
      .toEqual({ kind: 'fill', value: expect.stringMatching(/resume\.pdf$/) });
    // Two unlabelled fields share the empty label: a mapped one is still its own.
    expect(planField(field({ label: '', automationId: 'infoFirstName' }), profile(), { fields, duplicate: true })).toMatchObject({ kind: 'fill' });
    expect(planField(field({ label: '' }), profile())).toEqual({ kind: 'blank', reason: 'no label' });
  });

  it('[R49] uses the answer saved for a label whose mapped profile value is empty', () => {
    const fields = { labels: { 'Current company': 'experience.0.company' } };
    const asked = field({ label: 'Current company', required: true });
    expect(planField(asked, profile(), { fields })).toMatchObject({ kind: 'ask' });
    expect(planField(asked, profile({ answers: { 'current company': 'Initech Example' } }), { fields }))
      .toEqual({ kind: 'fill', value: 'Initech Example' });
    expect(planField(asked, profile({ experience: [{ title: 'Dev', company: 'Hooli Example', start: '2020-01' }] }), { fields }))
      .toEqual({ kind: 'fill', value: 'Hooli Example' });
  });

  it('reads yes/no, and leaves values it cannot type blank', () => {
    expect(planField(field({ label: 'Are you authorized to work in the United States?', kind: 'radio' }), profile()))
      .toEqual({ kind: 'fill', value: true });
    expect(planField(field({ label: 'Tags' }), profile({ answers: { tags: ['a'] } }))).toEqual({ kind: 'blank', reason: 'no answer' });
  });

  it('ticks or clears a lone checkbox only for a yes or no', () => {
    const fields = { labels: { 'I need sponsorship': 'workAuthorization.requiresSponsorship' } };
    expect(planField(field({ label: 'I need sponsorship', kind: 'checkbox' }), profile(), { fields })).toEqual({ kind: 'fill', value: false });
    expect(planField(field({ kind: 'checkbox' }), profile())).toEqual({ kind: 'blank', reason: 'not a yes or no answer' });
    expect(planField(field({ kind: 'checkbox', required: true }), profile()))
      .toEqual({ kind: 'stop', reason: 'not a yes or no answer: fill it yourself' });
  });

  it('gives the resume only to a resume upload, and only when there is one', () => {
    const withResume = profile({ resume: 'resume.pdf' });
    expect(planField(field({ label: 'Resume', kind: 'file' }), withResume)).toEqual({ kind: 'fill', value: expect.stringMatching(/resume\.pdf$/) });
    const loaded = { ...withResume, resumePath: '/tmp/cv.pdf' } as Profile;
    expect(planField(field({ label: 'CV', kind: 'file' }), loaded)).toEqual({ kind: 'fill', value: '/tmp/cv.pdf' });
    expect(planField(field({ label: 'Cover letter', kind: 'file' }), withResume)).toEqual({ kind: 'blank', reason: 'no answer' });
    expect(planField(field({ label: 'Resume', kind: 'file' }), profile())).toEqual({ kind: 'blank', reason: 'no answer' });
  });

  it.each([
    ['a password field', { kind: 'password' as const }, {}, 'password field'],
    ['a field without a label', { label: '' }, {}, 'no label'],
    ['a label used twice', {}, { duplicate: true }, 'label used by more than one field'],
    ['a custom widget', { kind: 'custom' as const }, {}, 'custom control'],
    ['a multi-choice group', { kind: 'checkboxes' as const }, {}, 'custom control'],
  ])('leaves %s blank, and stops on it when it is required', (_what, overrides, options, reason) => {
    expect(planField(field(overrides), profile(), options)).toEqual({ kind: 'blank', reason });
    expect(planField(field({ ...overrides, required: true }), profile(), options)).toEqual({ kind: 'stop', reason: `${reason}: fill it yourself` });
  });

  it('fills a custom widget a driver hook handles', () => {
    expect(planField(field({ kind: 'custom' }), profile(), { widget: true })).toEqual({ kind: 'fill', value: 'Taylor' });
  });

  it('never guesses between two profile values that fit one label', () => {
    const tables = { ...defaultTables, synonyms: buildSynonymIndex([{ path: 'person.firstName', labels: ['Name'] }, { path: 'person.lastName', labels: ['Name'] }]) };
    expect(planField(field({ label: 'Name' }), profile(), { tables })).toEqual({ kind: 'blank', reason: 'more than one profile value fits' });
    expect(planField(field({ label: 'Name', required: true }), profile(), { tables })).toMatchObject({ kind: 'stop' });
    // The candidate's own answer for that very label settles it.
    expect(planField(field({ label: 'Name' }), profile({ answers: { name: 'Tay' } }), { tables })).toEqual({ kind: 'fill', value: 'Tay' });
  });

  it('leaves an optional unknown blank and asks for a required one, with its choices', () => {
    expect(planField(field({ label: 'Referral code' }), profile())).toEqual({ kind: 'blank', reason: 'no answer' });
    expect(planField(field({ label: 'Shirt size', kind: 'select', required: true, options: ['S', 'M'] }), profile())).toEqual({
      kind: 'ask', question: { key: 'Shirt size', label: 'Shirt size', type: 'select', required: true, options: ['S', 'M'] },
    });
    expect(planField(field({ label: 'Notice', required: true, options: [] }), profile())).toEqual({
      kind: 'ask', question: { key: 'Notice', label: 'Notice', type: 'text', required: true },
    });
  });
});
