// [R48] The driver kit's spec: validation, matching and the field map.
import { describe, expect, it, vi } from 'vitest';
import greenhouse from '../../../src/drivers/greenhouse/index.ts';
import { greenhouseSpec } from '../../../src/drivers/greenhouse/spec.ts';
import { defineDriver, finalMatchers, specMatches } from '../../../src/drivers/kit/define.ts';
import {
  defineSpec, labelKey, specField, specMarker, specTarget, validateSpec, type AtsSpec,
} from '../../../src/drivers/kit/spec.ts';
import { loadDrivers } from '../../../src/drivers/registry.ts';
import { greenhouse as greenhouseMarker } from '../../../src/detect/markers/greenhouse.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';

const spec = (overrides: Record<string, unknown> = {}): AtsSpec => ({
  ats: 'acme',
  name: 'Acme ATS',
  urls: {
    hosts: ['jobs.acme.example'],
    path: /^\/([\w-]+)\/jobs\/(\d+)$/,
    target: (host, [tenant, jobId]) => ({ ats: 'greenhouse', tenant: tenant!, jobId: jobId!, applyUrl: `https://${host}/${tenant!}/jobs/${jobId!}` }),
  },
  markers: { selectors: ['form#acme'], embed: ['iframe#acme'] },
  fields: { labels: { 'Given Name': 'person.firstName' }, automationIds: { emailField: 'contact.email' } },
  pages: { review: ['.acme-review'] },
  buttons: { advance: ['Onward'], final: ['Lodge it'], dangerous: [{ class: 'submit', selector: '#acme-send' }] },
  verificationSenders: ['no-reply@acme.example'],
  accountWall: ['#acme-login'],
  ...overrides,
} as AtsSpec);

const nothing = (): null => null;

describe('[R48] spec validation', () => {
  it('accepts a complete spec, and one without URL rules', () => {
    const good = spec();
    expect(validateSpec(good)).toEqual({ ok: true, spec: good });
    expect(validateSpec(spec({ urls: undefined })).ok).toBe(true);
  });

  it.each([
    ['ats', { ats: 'Acme!' }, 'ats: lower-case letters, digits and dashes'],
    ['name', { name: '  ' }, 'name:'],
    ['hosts', { urls: { hosts: ['Not A Host'], path: /x/, target: nothing } }, 'urls.hosts.0: a lower-case DNS name'],
    ['no hosts', { urls: { hosts: [], path: /x/, target: nothing } }, 'urls.hosts:'],
    ['path', { urls: { hosts: ['a.example'], path: 'x', target: nothing } }, 'urls.path:'],
    ['target', { urls: { hosts: ['a.example'], path: /x/, target: 'nope' } }, 'urls.target: a function'],
    ['markers', { markers: { selectors: [] } }, 'markers.selectors:'],
    ['field path', { fields: { labels: { Email: 'contact email' } } }, 'fields.labels.Email: a dotted profile path'],
    ['submit', { buttons: { dangerous: [{ class: 'sign-in', name: 'Sign in' }] } }, 'buttons.dangerous: at least one submit control'],
    ['empty matcher', { buttons: { dangerous: [{ class: 'submit' }] } }, 'a dangerous action needs a selector, a role or a name'],
    ['both ways', { buttons: { advance: ['Go'], final: ['go'], dangerous: [{ class: 'submit', name: /x/ }] } }, '"Go" is both advance and final'],
    ['question label', { questions: { container: '.q', label: '' } }, 'questions.label:'],
    ['sender', { verificationSenders: ['not an address'] }, 'verificationSenders.0:'],
    // [R49] query rules and accounts.
    ['query name', { urls: { hosts: ['a.example'], path: /x/, query: { 'no spaces': /x/ }, target: nothing } }, 'urls.query'],
    ['query pattern', { urls: { hosts: ['a.example'], path: /x/, query: { id: 'x' }, target: nothing } }, 'urls.query.id:'],
    ['code without verify', { account: { markers: ['#a'], email: '#e', password: '#p', create: '#c', code: '#code' } }, 'a code field needs its verify control'],
    ['account without password or code', { account: { markers: ['#a'], email: '#e', create: '#c' } }, 'an account without a password needs a code field'],
    ['sign-in without password', { account: { markers: ['#a'], email: '#e', create: '#c', signIn: '#s', code: '#k', verify: '#v' } }, 'signing in needs a password field'],
    ['account markers', { account: { markers: [], email: '#e', password: '#p', create: '#c' } }, 'account.markers:'],
    ['selector map', { fields: { selectors: { '#resume': 'not a path!' } } }, 'fields.selectors.#resume: a dotted profile path'],
    // [R49] a host per employer: a rule instead of a list, anchored; one of the two is needed.
    ['host rule', { urls: { hostPattern: /acme\.example/, path: /x/, target: nothing } }, 'urls.hostPattern: anchored with ^ and $'],
    ['host rule half-anchored', { urls: { hostPattern: /^acme\.example/, path: /x/, target: nothing } }, 'urls.hostPattern: anchored'],
    ['hosts or rule', { urls: { path: /x/, target: nothing } }, 'urls: hosts or a hostPattern'],
    ['candidate-only', { candidateOnly: { selectors: [''], labels: 'sign' } }, 'candidateOnly.selectors.0:'],
    // [R49] SuccessFactors: terms that open in a dialog, and a cap on the password's length.
    ['terms Accept without its opener', { account: { markers: ['#a'], email: '#e', password: '#p', create: '#c', consentAccept: '#ok' } }, 'a consent Accept needs the control that opens the terms'],
    ['password cap', { account: { markers: ['#a'], email: '#e', password: '#p', create: '#c', passwordLength: 8 } }, 'account.passwordLength:'],
  ])('names a bad %s', (_what, overrides, message) => {
    const check = validateSpec(spec(overrides));
    expect(check.ok).toBe(false);
    expect((check as { errors: string[] }).errors.join('\n')).toContain(message);
  });

  it('[R49] accepts a question-label rule', () => {
    expect(validateSpec(spec({ questions: { container: '.q', label: '.l' } })).ok).toBe(true);
  });

  it('accepts advance names without final ones', () => {
    expect(validateSpec(spec({ buttons: { advance: ['Onward'], dangerous: [{ class: 'submit', name: /send/i }] } })).ok).toBe(true);
  });

  it('names the whole spec when it is not an object', () => {
    expect(validateSpec(null)).toEqual({ ok: false, errors: [expect.stringMatching(/^spec: /)] });
  });

  it('fails a broken spec as its module loads, naming the driver', () => {
    const good = spec();
    expect(defineSpec(good)).toBe(good);
    expect(() => defineSpec(spec({ markers: { selectors: [] } }))).toThrow(/^Invalid ATS spec acme: markers\.selectors/);
    expect(() => defineSpec({} as AtsSpec)).toThrow(/^Invalid ATS spec undefined/);
  });
});

describe('[R48] spec matching', () => {
  it('names a posting by host and path', () => {
    expect(specTarget(spec(), 'jobs.acme.example', '/widgets/jobs/42')).toMatchObject({ tenant: 'widgets', jobId: '42' });
    expect(specTarget(spec(), 'jobs.acme.example', '/widgets')).toBeUndefined();
    expect(specTarget(spec(), 'other.example', '/widgets/jobs/42')).toBeUndefined();
    expect(specTarget(spec({ urls: undefined }), 'jobs.acme.example', '/widgets/jobs/42')).toBeUndefined();
    // [R49] a host rule names every employer's own host.
    const ruled = spec({ urls: { hostPattern: /^careers-[a-z]+\.acme\.example$/, path: /^\/([\w-]+)\/jobs\/(\d+)$/, target: spec().urls!.target } });
    expect(validateSpec(ruled).ok).toBe(true);
    expect(specTarget(ruled, 'careers-widgets.acme.example', '/widgets/jobs/42')).toMatchObject({ jobId: '42' });
    expect(specTarget(ruled, 'jobs.acme.example', '/widgets/jobs/42')).toBeUndefined();
  });

  it('matches only public URLs of its postings, with or without a trailing slash', () => {
    expect(specMatches(spec(), 'https://jobs.acme.example/widgets/jobs/42/')).toBe(true);
    expect(specMatches(spec(), new URL('https://jobs.acme.example/widgets'))).toBe(false);
    expect(specMatches(spec(), 'https://jobs.acme.example:8443/widgets/jobs/42')).toBe(false);
  });

  it('gives the detector its marker, with or without an embed slot', () => {
    expect(specMarker(spec())).toEqual({ name: 'Acme ATS', selectors: ['form#acme'], embed: ['iframe#acme'] });
    expect(specMarker(spec({ markers: { selectors: ['form#acme'] } }))).toEqual({ name: 'Acme ATS', selectors: ['form#acme'] });
  });

  it('maps a field by automation id first, then by label in any case and spacing', () => {
    expect(specField(spec(), { automationId: 'emailField', label: 'Given name' })).toBe('contact.email');
    expect(specField(spec(), { automationId: 'other', label: '  given   NAME:' })).toBe('person.firstName');
    expect(specField(spec(), { label: 'Surname' })).toBeUndefined();
    expect(specField(spec(), {})).toBeUndefined();
    expect(specField({}, { label: 'Given name', automationId: 'emailField' })).toBeUndefined();
    expect(labelKey(' E-mail  Address* ')).toBe('e mail address');
  });
});

describe('[R48] drivers from specs', () => {
  it('builds an AtsDriver the registry accepts, refusing the spec final names', async () => {
    const submit = vi.fn();
    const verificationEmail = { codePattern: /code (\w+)/ };
    const driver = defineDriver(spec(), { submitApplication: submit, verificationEmail });
    expect(driver).toMatchObject({ ats: 'acme', verificationSenders: ['no-reply@acme.example'], submitApplication: submit, verificationEmail });
    expect(driver.matches(new URL('https://jobs.acme.example/widgets/jobs/42'))).toBe(true);
    expect(driver.dangerousActions).toEqual([
      { class: 'submit', selector: '#acme-send' }, { class: 'submit', name: /^\s*Lodge it\s*$/i },
    ]);
    expect(finalMatchers(spec({ buttons: { dangerous: [{ class: 'submit', name: 'x' }] } }))).toEqual([]);
    expect((finalMatchers(spec({ buttons: { final: ['Send (now)'], dangerous: [] } }))[0]!.name as RegExp).test(' send (NOW) ')).toBe(true);
    const plain = defineDriver(spec());
    expect(plain).not.toHaveProperty('submitApplication');
    expect(plain).not.toHaveProperty('verificationEmail');
  });

  it('takes hooks in place of the spec rules', async () => {
    const steps = vi.fn();
    const driver = defineDriver(spec(), { matches: () => true, confirm: async () => true, steps });
    expect(driver.matches(new URL('https://anything.example/'))).toBe(true);
    await expect(driver.confirm(undefined as never)).resolves.toBe(true);
    expect(driver.steps).toBe(steps);
  });

  it('refuses a broken spec', () => {
    expect(() => defineDriver(spec({ buttons: { dangerous: [] } }))).toThrow('at least one submit control');
  });

  it('ships Greenhouse and the generic driver on the kit, both valid', async () => {
    const drivers = await loadDrivers();
    expect(drivers.get('greenhouse')).toBe(greenhouse);
    expect(drivers.get('generic')).toMatchObject({ ats: 'generic' });
    expect(validateSpec(greenhouseSpec)).toMatchObject({ ok: true });
    expect((greenhouse as { spec?: unknown }).spec).toBe(greenhouseSpec);
  });

  it('keeps one source for Greenhouse URLs and markers: the spec', () => {
    expect(greenhouseMarker).toEqual(specMarker(greenhouseSpec));
    expect(parseAtsUrl('https://job-boards.greenhouse.io/acme/jobs/123/')).toEqual(
      { ats: 'greenhouse', boardToken: 'acme', jobId: '123', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/123' });
    expect(greenhouse.matches(new URL('https://boards.greenhouse.io/acme/jobs/123'))).toBe(true);
    expect(greenhouse.matches(new URL('https://boards.greenhouse.io/acme/jobs/abc'))).toBe(false);
  });
});

describe('[R49] query rules', () => {
  const rules = spec({
    urls: {
      hosts: ['jobs.acme.example'], path: /^\/apply$/, query: { job: /\d+/g, site: /[a-z]+/i },
      target: (host: string, _groups: readonly string[], params: URLSearchParams) =>
        ({ ats: 'greenhouse', jobId: params.get('job')!, applyUrl: `https://${host}/apply?job=${params.get('job')!}` }),
    },
  });

  it('needs every named parameter, each matching in full', () => {
    expect(specTarget(rules, 'jobs.acme.example', '/apply', new URLSearchParams('job=12&site=Main'))).toMatchObject({ jobId: '12' });
    expect(specTarget(rules, 'jobs.acme.example', '/apply', new URLSearchParams('job=12'))).toBeUndefined();
    expect(specTarget(rules, 'jobs.acme.example', '/apply', new URLSearchParams('job=12a&site=main'))).toBeUndefined();
    // A global flag does not carry state from one test to the next.
    expect(specTarget(rules, 'jobs.acme.example', '/apply', new URLSearchParams('job=13&site=main'))).toMatchObject({ jobId: '13' });
    expect(specTarget(rules, 'jobs.acme.example', '/apply')).toBeUndefined();
    expect(specMatches(rules, 'https://jobs.acme.example/apply?job=7&site=x')).toBe(true);
  });

  it('accepts a complete account', () => {
    expect(validateSpec(spec({
      account: { hosts: ['signin.acme.example'], markers: ['#a'], guest: '#g', toCreate: '#t', email: '#e', password: '#p', verifyPassword: '#vp',
        fields: { '#first': 'person.firstName' }, consent: '#terms', signIn: '#s', create: '#c', code: '#k', verify: '#v' },
      start: ['#apply'], dismiss: ['#reject'], candidateOnly: { selectors: ['#sign'], always: true },
    })).ok).toBe(true);
  });
});
