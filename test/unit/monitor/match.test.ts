import { describe, expect, it } from 'vitest';
import {
  companyDomains, matchApplication, registrableDomain, senderAddress, type MatchCandidate, type MatchSettings,
} from '../../../src/monitor/match.ts';

const id = (n: number) => String(n).repeat(64).slice(0, 64);
const settings: MatchSettings = { atsSenderDomains: ['greenhouse-mail.io', 'myworkday.com', 'ashbyhq.com'], companyDomains: {} };

const acme: MatchCandidate = {
  appId: id(1), ats: 'greenhouse', company: 'Acme-Corp', title: 'Backend Engineer',
  jobUrl: 'https://job-boards.greenhouse.io/acmecorp/jobs/4012345', status: 'submitted', jobId: '4012345',
};
const globex: MatchCandidate = {
  appId: id(2), ats: 'workday', company: 'globex', title: null,
  jobUrl: 'https://globex.wd5.myworkdayjobs.com/External/job/R-77881', status: 'confirmed', jobId: 'R-77881',
};
const initech: MatchCandidate = {
  appId: id(3), ats: 'ashby', company: 'initech', title: 'Data Analyst', jobUrl: 'https://careers.initech.co.uk/jobs/9', status: 'submitted',
};
const all = [acme, globex, initech];

describe('helpers', () => {
  it('takes the bare address even from Name <address>', () => {
    expect(senderAddress('Acme Recruiting <No-Reply@Greenhouse-Mail.io>')).toBe('no-reply@greenhouse-mail.io');
    expect(senderAddress(' a@b.example ')).toBe('a@b.example');
  });

  it('finds registrable domains, two-letter country second levels included', () => {
    expect(registrableDomain('careers.acme.com')).toBe('acme.com');
    expect(registrableDomain('careers.initech.co.uk')).toBe('initech.co.uk');
    expect(registrableDomain('acme.io')).toBe('acme.io');
    expect(registrableDomain('co.uk')).toBe('co.uk');
    // Short names on country or short TLDs are the name itself, not a second level.
    expect(registrableDomain('jobs.fly.io')).toBe('fly.io');
    expect(registrableDomain('careers.sap.de')).toBe('sap.de');
    expect(registrableDomain('careers.acme.com.au')).toBe('acme.com.au');
  });

  it('derives employer domains from job URLs not on ATS hosts, plus configured ones', () => {
    expect(companyDomains(acme, settings)).toEqual([]);
    expect(companyDomains(globex, settings)).toEqual([]);
    expect(companyDomains(initech, settings)).toEqual(['initech.co.uk']);
    expect(companyDomains({ ...acme, jobUrl: null }, { ...settings, companyDomains: { 'ACME corp': ['acme.example'] } })).toEqual(['acme.example']);
    expect(companyDomains({ ...acme, jobUrl: 'https://mail.greenhouse-mail.io/x' }, settings)).toEqual([]);
    expect(companyDomains({ ...acme, jobUrl: 'http://localhost/x' }, settings)).toEqual([]);
  });
});

describe('matchApplication', () => {
  it('matches ATS mail by company name in the subject', () => {
    expect(matchApplication({ sender: 'no-reply@us.greenhouse-mail.io', subject: 'Thank you for applying to Acme Corp' }, all, settings))
      .toMatchObject({ kind: 'matched', appId: acme.appId });
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', subject: 'Update from AcmeCorp' }, all, settings))
      .toMatchObject({ kind: 'matched', appId: acme.appId });
  });

  it('matches Workday mail by the tenant it is sent from', () => {
    expect(matchApplication({ sender: 'globex@myworkday.com', subject: 'Your application' }, all, settings))
      .toMatchObject({ kind: 'matched', appId: globex.appId });
  });

  it('matches by requisition ID and by the employer domain', () => {
    expect(matchApplication({ sender: 'talent@globex-mail.example', subject: 'About R-77881' }, all, settings))
      .toMatchObject({ kind: 'matched', appId: globex.appId });
    expect(matchApplication({ sender: 'jane@initech.co.uk', subject: 'Quick chat?' }, all, settings))
      .toMatchObject({ kind: 'matched', appId: initech.appId });
  });

  it('tells two applications at the same employer apart by title, or leaves it ambiguous', () => {
    const second = { ...acme, appId: id(4), title: 'Frontend Engineer', jobId: '4019999' };
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', subject: 'Acme Corp: Backend Engineer' }, [...all, second], settings))
      .toMatchObject({ kind: 'matched', appId: acme.appId });
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', subject: 'Thank you for applying to Acme Corp' }, [...all, second], settings))
      .toEqual({ kind: 'ambiguous', candidates: [acme.appId, second.appId] });
  });

  it('leaves mail that names no one it knows unmatched', () => {
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', subject: 'Thank you for applying' }, all, settings))
      .toEqual({ kind: 'unmatched', reason: 'no-match' });
    expect(matchApplication({ sender: 'x@unknown.example', subject: 'Hello' }, [], settings))
      .toEqual({ kind: 'unmatched', reason: 'no-match' });
  });

  it('ignores display names entirely', () => {
    expect(matchApplication({ sender: '"Acme Corp Recruiting" <hr@evil.example>', subject: 'Your offer' }, all, settings))
      .toEqual({ kind: 'unmatched', reason: 'no-match' });
  });

  it('never matches a sender the provider verified as someone else', () => {
    expect(matchApplication({ sender: 'globex@myworkday.com', authenticatedSender: 'attacker@evil.example', subject: 'Globex' }, all, settings))
      .toEqual({ kind: 'unmatched', reason: 'unverified-sender' });
    expect(matchApplication({ sender: 'globex@myworkday.com', authenticatedSender: 'Globex <GLOBEX@myworkday.com>', subject: 'x' }, all, settings))
      .toMatchObject({ kind: 'matched', appId: globex.appId });
  });

  it('says whether the sender was verified and whether the subject names the application', () => {
    expect(matchApplication({ sender: 'globex@myworkday.com', authenticatedSender: 'globex@myworkday.com', subject: 'An update' }, all, settings))
      .toEqual({ kind: 'matched', appId: globex.appId, verified: true, named: false });
    expect(matchApplication({ sender: 'talent@initech.co.uk', subject: 'Data Analyst interview' }, all, settings))
      .toEqual({ kind: 'matched', appId: initech.appId, verified: false, named: true });
  });

  it('does not call a verified sender on another ATS verified for an application it only names', () => {
    const subject = 'Acme-Corp Backend Engineer: we regret to inform you';
    expect(matchApplication({ sender: 'x@myworkday.com', authenticatedSender: 'x@myworkday.com', subject }, all, settings))
      .toEqual({ kind: 'matched', appId: acme.appId, verified: false, named: true });
  });

  it('does not call a verified shared ATS domain verified even on the ATS the application used', () => {
    // Any Greenhouse customer can send from greenhouse-mail.io and name Acme in the subject.
    const subject = 'Acme-Corp Backend Engineer: we regret to inform you';
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', authenticatedSender: 'no-reply@greenhouse-mail.io', subject }, all, settings))
      .toEqual({ kind: 'matched', appId: acme.appId, verified: false, named: true });
  });

  it('calls a verified sender verified on the employer\'s own domain or Workday tenant', () => {
    const own = { ...settings, companyDomains: { 'Acme-Corp': ['acme.example'] } };
    expect(matchApplication({ sender: 'talent@acme.example', authenticatedSender: 'talent@acme.example', subject: 'An update' }, all, own))
      .toEqual({ kind: 'matched', appId: acme.appId, verified: true, named: false });
    expect(matchApplication({ sender: 'globex@myworkday.com', authenticatedSender: 'globex@myworkday.com', subject: 'An update' }, all, settings))
      .toEqual({ kind: 'matched', appId: globex.appId, verified: true, named: false });
  });

  it('does not count a company name that is only the ATS standing in for an unknown employer', () => {
    const unknown = { ...acme, appId: id(6), company: 'greenhouse', title: null, jobId: undefined };
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', subject: 'Greenhouse: thank you for applying' }, [unknown], settings))
      .toEqual({ kind: 'unmatched', reason: 'no-match' });
  });

  it('does not count generic or very short company names, short titles or short job IDs', () => {
    const generic = { ...acme, appId: id(5), company: 'jobs', title: 'QA', jobId: '12' };
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', subject: 'jobs QA 12' }, [generic], settings))
      .toEqual({ kind: 'unmatched', reason: 'no-match' });
    const short = { ...generic, company: 'ab' };
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', subject: 'ab' }, [short], settings))
      .toEqual({ kind: 'unmatched', reason: 'no-match' });
  });

  it('gives no ATS credit for an ATS it has no sending domains for', () => {
    const lever = { ...acme, appId: id(6), ats: 'lever' };
    expect(matchApplication({ sender: 'no-reply@hire.lever.co', subject: 'Acme Corp' }, [lever], settings))
      .toEqual({ kind: 'ambiguous', candidates: [lever.appId] });
  });

  it('does not treat a company name inside a longer word as a mention', () => {
    expect(matchApplication({ sender: 'no-reply@greenhouse-mail.io', subject: 'Acme Corporation news' }, [acme], settings))
      .toEqual({ kind: 'unmatched', reason: 'no-match' });
  });

  it('takes a sender named like the company as the employer only on Workday', () => {
    const greenhouse = { ...acme, company: 'acme' };
    const result = matchApplication({ sender: 'acme@greenhouse-mail.io', authenticatedSender: 'acme@greenhouse-mail.io', subject: 'Acme update' }, [greenhouse], settings);
    expect(result).toMatchObject({ kind: 'matched', verified: false });
    expect(matchApplication({ sender: 'globex@myworkday.com', authenticatedSender: 'globex@myworkday.com', subject: 'An update' }, [globex], settings))
      .toMatchObject({ kind: 'matched', verified: true });
  });
});
