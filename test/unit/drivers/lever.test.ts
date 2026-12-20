// [R49] Lever as data: URL rules, markers, field map, dangerous controls, senders and the postings API.
import { describe, expect, it } from 'vitest';
import lever from '../../../src/drivers/lever/index.ts';
import { leverSpec } from '../../../src/drivers/lever/spec.ts';
import { specField, specMarker, specTarget, validateSpec } from '../../../src/drivers/kit/spec.ts';
import { specMatches } from '../../../src/drivers/kit/define.ts';
import { loadDriver } from '../../../src/drivers/registry.ts';
import { lever as leverMarker } from '../../../src/detect/markers/lever.ts';
import { markers } from '../../../src/detect/markers/index.ts';
import { getJobHints } from '../../../src/metadata/index.ts';
import { leverEndpoint, leverHints } from '../../../src/metadata/lever.ts';
import { detectDestinationAts } from '../../../src/resolve/destination-ats.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';
import type { AtsTarget } from '../../../src/types.ts';
import type { HttpClient } from '../../../src/net/index.ts';

const id = '58db3f8e-b108-47d1-9e6e-87a1712497cd';
const apply = `https://jobs.lever.co/acme/${id}/apply`;

describe('[R49] Lever URL rules', () => {
  it('validates as a spec', () => {
    expect(validateSpec(leverSpec).ok).toBe(true);
  });

  it.each([
    [`https://jobs.lever.co/acme/${id}`],
    [`https://jobs.lever.co/acme/${id}/`],
    [`https://jobs.lever.co/acme/${id}/apply`],
    [`https://jobs.lever.co/acme/${id}/apply?lever-source=LinkedIn&utm_source=x`],
    [`https://jobs.lever.co/acme/${id.toUpperCase()}`],
  ])('names the posting in %s and always opens /apply', (url) => {
    expect(parseAtsUrl(url)).toEqual({ ats: 'lever', boardToken: 'acme', jobId: id, applyUrl: apply });
  });

  it('knows the EU host', () => {
    expect(parseAtsUrl(`https://jobs.eu.lever.co/acme/${id}`)).toEqual({
      ats: 'lever', boardToken: 'acme', jobId: id, applyUrl: `https://jobs.eu.lever.co/acme/${id}/apply`,
    });
  });

  it.each([
    ['https://jobs.lever.co/acme'],
    ['https://jobs.lever.co/acme/not-a-uuid'],
    [`https://jobs.lever.co/acme/${id}/apply/extra`],
    [`https://jobs.lever.co/acme/${id}/other`],
    [`https://www.lever.co/acme/${id}`],
    [`https://jobs.lever.co.evil.example/acme/${id}`],
    [`https://example.com/acme/${id}`],
    [`http://jobs.lever.co:8080/acme/${id}`],
  ])('does not take %s for a posting', (url) => {
    expect(parseAtsUrl(url)).toBeUndefined();
  });

  it('resolves a posting to the driver; only other Lever pages stay a recognised destination', () => {
    expect(parseAtsUrl(apply)?.ats).toBe('lever');
    expect(detectDestinationAts(new URL('https://jobs.lever.co/acme'))).toBe('lever');
    expect(specTarget(leverSpec, 'jobs.lever.co', `/acme/${id}`)).toMatchObject({ ats: 'lever' });
    expect(specMatches(leverSpec, apply)).toBe(true);
    expect(specMatches(leverSpec, 'https://jobs.lever.co/acme')).toBe(false);
  });
});

describe('[R49] Lever markers, field map and controls', () => {
  it('is the registered detector marker, from the spec, with its embed slots', () => {
    expect(markers.lever).toBe(leverMarker);
    expect(leverMarker).toEqual(specMarker(leverSpec));
    expect(leverMarker.name).toBe('Lever');
    expect(leverMarker.selectors.join(' ')).toContain('.application-question');
    expect(leverMarker.embed).toContain('#lever-jobs-container');
  });

  it.each([
    ['Full name', 'person.fullName'], ['full  NAME', 'person.fullName'], ['Email', 'contact.email'], ['Phone', 'contact.phone'],
    ['Current location', 'location'], ['Current company', 'experience.0.company'], ['LinkedIn URL', 'links.linkedin'],
    ['Github URL', 'links.github'], ['GitHub URL', 'links.github'], ['Other Website URL', 'links.website'],
    ['Portfolio URL', 'links.website'], ['Are you eligible to work in the United States?', 'workAuthorization.authorizedUS'],
  ])('maps the "%s" field to %s', (label, path) => {
    expect(specField(leverSpec, { label })).toBe(path);
  });

  it('leaves custom questions to label matching', () => {
    expect(specField(leverSpec, { label: 'Why do you want to join us?' })).toBeUndefined();
  });

  it('reads a custom question\'s text from its .application-label', () => {
    expect(leverSpec.questions).toEqual({ container: '.application-question', label: '.application-label' });
  });

  it('refuses the Submit application button and the hidden real submit, and has no other submit', () => {
    const dangerous = lever.dangerousActions;
    expect(dangerous.every(({ class: kind }) => kind === 'submit')).toBe(true);
    const names = dangerous.flatMap(({ name }) => name ? [name] : []);
    expect(names.some((name) => name instanceof RegExp && name.test('Submit application'))).toBe(true);
    expect(names.some((name) => name instanceof RegExp && name.test('Next'))).toBe(false);
    expect(dangerous.map(({ selector }) => selector).filter(Boolean)).toEqual([
      'form#application-form #btn-submit', 'form#application-form #hcaptchaSubmitBtn',
    ]);
  });

  it('has an email allowlist of its own (R22) and loads through the registry', async () => {
    expect(lever.verificationSenders).toEqual(['no-reply@lever.example', 'no-reply@hire.lever.example']);
    expect(await loadDriver('lever')).toBeDefined();
    expect(lever.ats).toBe('lever');
  });
});

describe('[R49] Lever postings API (R8)', () => {
  const target = (overrides: Partial<AtsTarget> = {}): AtsTarget =>
    ({ ats: 'lever', boardToken: 'acme', jobId: id, applyUrl: apply, ...overrides });

  it('asks api.lever.co, or api.eu.lever.co for the EU host', () => {
    expect(leverEndpoint(target())?.href).toBe(`https://api.lever.co/v0/postings/acme/${id}`);
    expect(leverEndpoint(target({ applyUrl: `https://jobs.eu.lever.co/acme/${id}/apply` }))?.href)
      .toBe(`https://api.eu.lever.co/v0/postings/acme/${id}`);
  });

  it.each([[{ boardToken: undefined }], [{ boardToken: 'a/b' }], [{ jobId: 'nope' }]])('builds no request for %j', (overrides) => {
    expect(leverEndpoint(target(overrides as Partial<AtsTarget>))).toBeUndefined();
  });

  it('reads a found posting as open, with no expected questions, and ignores another posting', () => {
    expect(leverHints({ id, text: 'Support Engineer' }, target())).toEqual({ open: true, expectedQuestions: [] });
    expect(leverHints({ id: id.toUpperCase() }, target())).toEqual({ open: true, expectedQuestions: [] });
    expect(leverHints({ id: '00000000-0000-4000-8000-000000000000' }, target())).toBeUndefined();
    expect(() => leverHints({ nothing: true }, target())).toThrow();
  });

  const client = (response: { ok: boolean; json(): Promise<unknown> }, seen: URL[] = []): HttpClient => ({
    get: async (url: URL) => { seen.push(url); return { response, finalUrl: url }; },
  }) as unknown as HttpClient;

  it('goes through getJobHints: open on a found posting, unknown on a 404 or a bad body', async () => {
    const seen: URL[] = [];
    expect(await getJobHints(target(), client({ ok: true, json: async () => ({ id }) }, seen))).toEqual({ open: true, expectedQuestions: [] });
    expect(seen[0]?.hostname).toBe('api.lever.co');
    expect(await getJobHints(target(), client({ ok: false, json: async () => ({}) }))).toEqual({ open: 'unknown', expectedQuestions: [] });
    expect(await getJobHints(target(), client({ ok: true, json: async () => ({ other: 1 }) }))).toEqual({ open: 'unknown', expectedQuestions: [] });
  });
});
