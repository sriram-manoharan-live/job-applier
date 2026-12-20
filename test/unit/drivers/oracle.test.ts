import { isVerificationCodePattern } from '../../../src/email/reader.ts';
import { expect, it } from 'vitest';
import taleo from '../../../src/drivers/taleo/index.ts';
import fusion from '../../../src/drivers/fusion/index.ts';
import { specField, specMarker } from '../../../src/drivers/kit/spec.ts';
import { classifyButton } from '../../../src/engine/walker/buttons.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';
import { markers } from '../../../src/detect/markers/index.ts';

for (const [driver, url] of [
  [taleo, 'https://acme.taleo.net/careersection/2/jobdetail.ftl?job=123'],
  [fusion, 'https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/123'],
] as const) {
  it('[R49] resolves only ' + driver.ats + ' postings and classifies controls', () => {
    const target = parseAtsUrl(url);
    expect(target).toMatchObject({ ats: driver.ats, tenant: 'acme', jobId: '123' });
    expect(driver.matches(new URL(target!.applyUrl))).toBe(true);
    expect(parseAtsUrl(url.replace('123', ''))).toBeUndefined();
    expect(parseAtsUrl(url.replace('acme.', 'acme.invalid/'))).toBeUndefined();
    expect(markers[driver === taleo ? 'taleo' : 'fusion']).toEqual(specMarker(driver.spec));
    expect(specField(driver.spec, { label: 'Given Name' })).toBe('person.firstName');
    expect(classifyButton('Sign and Submit', driver.spec.buttons)).toBe('final');
    expect(driver.dangerousActions.map(action => action.class)).toEqual(expect.arrayContaining(['submit', 'send-verification', 'create-account']));
    expect(isVerificationCodePattern(driver.verificationEmail!.codePattern)).toBe(true);
    expect(driver.verificationSenders).toHaveLength(1);
  });
}
