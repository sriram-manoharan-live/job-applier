import { expect, it, vi } from 'vitest';
import { guestSpecs } from '../../../src/drivers/guest/specs.ts';
import { specField } from '../../../src/drivers/kit/spec.ts';
import { loadDriver } from '../../../src/drivers/registry.ts';
import { createHttpClient } from '../../../src/net/index.ts';
import { parseAtsUrl, resolve } from '../../../src/resolve/index.ts';

it.each([
  ['bamboohr', 'co.bamboohr.com/careers/42', ''],
  ['recruitee', 'co.recruitee.com/o/design-lead', '/c/new'],
  ['teamtailor', 'co.teamtailor.com/jobs/123-manager', '/applications/new'],
  ['rippling', 'ats.rippling.com/co/jobs/123', '/apply'],
  ['rippling', 'ats.rippling.com/en-CA/co/jobs/123', '/apply'],
])('[R49] %s posting, marker, profile mapping, senders and controls', async (ats, path, suffix) => {
  const spec = guestSpecs.find(entry => entry.ats === ats)!;
  const driver = (await loadDriver(ats))!;
  const url = 'https://' + path;
  expect(parseAtsUrl(url + '/?src=board')).toMatchObject({ ats, applyUrl: url + suffix });
  expect(driver.matches(new URL(url + suffix))).toBe(true);
  expect(driver.matches(new URL(url.replace('.com/', '.com.example/')))).toBe(false);
  expect(driver.matches(new URL(url + '/other'))).toBe(false);
  expect(specField(spec, { label: 'Email *' })).toBe('contact.email');
  expect(specField(spec, { label: 'First name Required' })).toBe('person.firstName');
  expect(spec.candidateOnly.labels.test('I agree to the terms')).toBe(true);
  expect(spec.markers.selectors[0]).toContain('form');
  expect(driver.verificationSenders).toEqual(['no-reply@' + ats + '.example']);
  expect(driver.dangerousActions).toContainEqual({ class: 'submit', selector: spec.submitSelector });
  expect(driver.dangerousActions.map(rule => rule.class)).toEqual(expect.arrayContaining(['create-account', 'send-verification']));
});

it('[R49] custom Teamtailor domains need a career site marker', async () => {
  const url = 'https://careers.example.org/jobs/42-designer';
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response('<body><form></form></body>'))
    .mockResolvedValueOnce(new Response('<body data-controller="other">'))
    .mockResolvedValueOnce(new Response('<body data-controller="careersite--ready">'));
  const client = createHttpClient({ fetch });
  expect(await resolve(url, client)).toEqual({ kind: 'unsupported' });
  expect(await resolve(url, client)).toEqual({ kind: 'unsupported' });
  expect(await resolve(url, client)).toMatchObject({ ats: 'teamtailor', jobId: '42', applyUrl: url + '/applications/new' });
});
