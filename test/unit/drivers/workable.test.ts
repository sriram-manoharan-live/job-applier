import { describe, expect, it } from 'vitest';
import { markers } from '../../../src/detect/markers/index.ts';
import driver from '../../../src/drivers/workable/index.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';

describe('[R49] Workable', () => {
  const job = 'https://apply.workable.com/mock-co/j/aBC1234567';
  it.each(['', '/', '/apply', '/apply/?ref=board'])('canonicalizes the posting%s', suffix => {
    expect(parseAtsUrl(job + suffix)).toEqual({
      ats: 'workable', boardToken: 'mock-co', tenant: 'mock-co', jobId: 'aBC1234567', applyUrl: job + '/apply/',
    });
  });
  it.each([job + '/other', job.replace('.com', '.com.example'), job.replace('/j/', '/jobs/')])('rejects %s', url => {
    expect(driver.matches(new URL(url))).toBe(false);
  });
  it('registers application markers, mappings and guarded controls', () => {
    expect(markers.workable.selectors).toEqual(driver.spec.markers.selectors);
    expect(driver.spec.fields?.labels).toMatchObject({ 'First name': 'person.firstName', Email: 'contact.email' });
    expect(driver.dangerousActions.map(action => action.class)).toEqual(expect.arrayContaining([
      'submit', 'create-account', 'send-verification', 'sign-in',
    ]));
    expect(driver.verificationSenders).toContain('no-reply@workable.example');
  });
});
