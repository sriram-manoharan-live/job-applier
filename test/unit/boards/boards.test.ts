import { describe, expect, it } from 'vitest';
import {
  BOARD_MAIL_DOMAINS, BOARD_NAMES, BOARDS, boardOf, canonicalJobUrl, isBoardLogin, isBoardName,
} from '../../../src/boards/index.ts';

describe('[R52] job boards', () => {
  it.each([
    ['https://www.indeed.com/viewjob?jk=1', 'indeed'],
    ['https://uk.indeed.com/viewjob?jk=1', 'indeed'],
    ['https://indeed.co.uk/viewjob?jk=1', 'indeed'],
    ['https://www.linkedin.com/jobs/view/1', 'linkedin'],
    ['http://LINKEDIN.com./jobs/view/1', 'linkedin'],
    ['https://www.ziprecruiter.com/c/x/Job/y', 'ziprecruiter'],
    ['https://www.glassdoor.co.uk/job-listing/x.htm', 'glassdoor'],
    ['https://www.dice.com/job-detail/x', 'dice'],
    ['https://wellfound.com/jobs/1', 'wellfound'],
    ['https://angel.co/jobs/1', 'wellfound'],
    ['https://www.monster.com/job-openings/engineer-1', 'monster'],
    ['https://www.careerbuilder.com/job/J1', 'careerbuilder'],
    ['https://www.simplyhired.com/job/abc', 'simplyhired'],
    ['https://app.joinhandshake.com/stu/jobs/1', 'handshake'],
    ['https://www.usajobs.gov/job/123', 'usajobs'],
    ['https://www.adzuna.com/details/1', 'adzuna'],
    ['https://jooble.org/desc/1', 'jooble'],
    ['https://remoteok.com/remote-jobs/x-1', 'remoteok'],
    ['https://weworkremotely.com/remote-jobs/x', 'weworkremotely'],
  ])('%s is on %s', (url, board) => {
    expect(boardOf(url)).toBe(board);
    expect(boardOf(new URL(url))).toBe(board);
  });

  it.each([
    'https://notindeed.com/viewjob', 'https://indeed.com.example.test/', 'https://jobs.ashbyhq.com/x/y', 'ftp://indeed.com/x', 'not a url',
  ])('%s is on no board', (url) => {
    expect(boardOf(url)).toBeUndefined();
  });

  it('knows each board by name, with a label, hosts and mail domains', () => {
    for (const name of BOARD_NAMES) {
      expect(isBoardName(name)).toBe(true);
      expect(BOARDS[name]).toMatchObject({ name, label: expect.any(String) });
      expect(BOARDS[name].hosts.length).toBeGreaterThan(0);
      for (const domain of BOARDS[name].mailDomains) expect(BOARD_MAIL_DOMAINS).toContain(domain);
    }
    expect(isBoardName('greenhouse')).toBe(false);
    expect(isBoardName(undefined)).toBe(false);
    expect(new Set(BOARD_MAIL_DOMAINS).size).toBe(BOARD_MAIL_DOMAINS.length);
  });

  it.each([
    ['https://www.linkedin.com/login', true],
    ['https://www.linkedin.com/authwall?trk=x', true],
    ['https://secure.indeed.com/account/login?dest=x', true],
    ['https://www.glassdoor.com/profile/login', true],
    ['https://www.linkedin.com/uas/login', true],
    ['https://www.linkedin.com/jobs/view/1', false],
    ['https://www.indeed.com/viewjob?jk=login', false],
    ['https://example.test/login', false],
  ])('%s is a board sign-in page: %s', (url, expected) => {
    expect(isBoardLogin(new URL(url))).toBe(expected);
  });

  it('keeps the posting ID parameters of a job link and drops tracking, fragments and credentials', () => {
    const credentialed = new URL('http://www.indeed.com/viewjob?from=serp&jk=abc&vjk=def#x');
    credentialed.username = 'someone';
    credentialed.password = 'secret';
    expect(canonicalJobUrl(credentialed.href)).toBe('https://www.indeed.com/viewjob?jk=abc&vjk=def');
    expect(canonicalJobUrl(new URL('https://www.linkedin.com/jobs/view/123/?trackingId=x&refId=y'))).toBe('https://www.linkedin.com/jobs/view/123/');
    expect(canonicalJobUrl('https://www.glassdoor.com/job-listing/x.htm?jl=9&src=GD')).toBe('https://www.glassdoor.com/job-listing/x.htm?jl=9');
  });
});
