import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanUrl, instantOf, kindOf, monthOf, parseExport, readExport } from '../../../src/importer/linkedin.ts';
import { ExportError, MAX_ENTRY_BYTES } from '../../../src/importer/zip.ts';
import { buildZip, zipOfDirectory } from '../../support/zip.ts';

const FIXTURES = fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url));
const file = (name: string, text: string) => ({ name, text });

describe('file names', () => {
  it.each([
    ['Positions.csv', 'positions'], ['Jobs/Job Applications.csv', 'jobapplications'], ['Saved Jobs_1.csv', 'savedjobs'],
    ['PhoneNumbers.csv', 'phonenumbers'], ['Phone Numbers.csv', 'phonenumbers'], ['Email Addresses.csv', 'emailaddresses'],
    ['Connections.csv', undefined], ['Profile.CSV', 'profile'],
  ])('%s is %s', (name, kind) => expect(kindOf(name)).toBe(kind));
});

describe('dates', () => {
  it.each([
    ['Jan 2020', '2020-01'], ['September 2018', '2018-09'], ['2019-07-15', '2019-07'], ['2015', '2015'],
    ['Foo 2020', 'Foo 2020'], ['present', 'present'],
  ])('month of %s is %s', (text, month) => expect(monthOf(text)).toBe(month));

  it.each([
    ['3/15/21, 10:05 AM', '2021-03-15T10:05:00.000Z'], ['3/15/2021 1:30 PM', '2021-03-15T13:30:00.000Z'],
    ['12/01/2021 12:00 AM', '2021-12-01T00:00:00.000Z'], ['12/1/21', '2021-12-01T00:00:00.000Z'],
    ['2021-04-02 09:00:00 UTC', '2021-04-02T09:00:00.000Z'], ['2021-04-02T23:59:10Z', '2021-04-02T23:59:00.000Z'],
    ['2021-04-02', '2021-04-02T00:00:00.000Z'], ['Mar 15, 2021', '2021-03-15T00:00:00.000Z'],
    ['September 3 2020', '2020-09-03T00:00:00.000Z'],
    ['2021-13-01', undefined], ['2/31/2021', undefined], ['Foo 5, 2020', undefined], ['3/15/21 25:00', undefined],
    ['yesterday', undefined], ['', undefined],
  ])('instant of %s is %s', (text, iso) => expect(instantOf(text)).toBe(iso));
});

describe('job links', () => {
  it('drops credentials, query and fragment, and anything that is not an http(s) link', () => {
    expect(cleanUrl('https://user:pw@www.linkedin.example.test/jobs/view/1/?trackingId=a#top')).toBe('https://www.linkedin.example.test/jobs/view/1/');
    expect(cleanUrl('ftp://example.test/job')).toBeNull();
    expect(cleanUrl('not a link')).toBeNull();
    expect(cleanUrl(undefined)).toBeNull();
  });
});

describe('parseExport', () => {
  it('reads every file of the synthetic export', async () => {
    const exported = parseExport(await readExport(path.join(FIXTURES, 'full')));
    expect(exported.profile).toEqual({
      firstName: 'Avery', lastName: 'Example', summary: 'Builds fictional platforms for tests.', location: 'Testville, Nowhere',
      websites: ['https://avery.example.test', 'https://github.com/avery-example'],
    });
    expect(exported.positions).toEqual([
      { title: 'Staff Engineer', company: 'Globex Example Corp', location: 'Testville, Nowhere', start: '2021-03', description: 'Leads the fictional platform team.' },
      { title: 'Software Engineer', company: 'Initech Example LLC', location: 'Testville', start: '2017-06', end: '2021-02', description: 'Wrote fictional services.' },
    ]);
    expect(exported.education).toEqual([{ school: 'Example State University', degree: 'BS Computer Science', start: '2013', end: '2017' }]);
    expect(exported.skills).toEqual(['TypeScript', 'Distributed Systems', 'Testing']);
    expect(exported.emails).toEqual([{ address: 'avery.old@mail.example.test', primary: false }, { address: 'avery@mail.example.test', primary: true }]);
    expect(exported.phones).toEqual([{ number: '+1 212 555-0142', type: 'Mobile' }]);
    expect(exported.applications).toEqual([
      { company: 'Hooli Example, Inc.', title: 'Backend Engineer', jobUrl: 'https://www.linkedin.com/jobs/view/1000001/', appliedAt: '2021-03-15T10:05:00.000Z' },
      { company: 'Pied Piper Example', title: 'Platform Engineer', jobUrl: 'https://www.linkedin.com/jobs/view/1000002/', appliedAt: '2021-04-02T09:00:00.000Z' },
      { company: 'Hooli Example', title: 'Backend Engineer', jobUrl: 'https://www.linkedin.com/jobs/view/1000003/', appliedAt: '2021-04-20T13:30:00.000Z' },
    ]);
    expect(exported.savedJobs).toEqual([{ company: 'Umbrella Example', title: 'Data Engineer', jobUrl: 'https://www.linkedin.com/jobs/view/1000009/' }]);
    expect(exported.files.missing).toEqual([]);
  });

  it('gives the same result for the ZIP and the folder', async () => {
    const directory = path.join(FIXTURES, 'full');
    const zipped = path.join(await mkdtemp(path.join(tmpdir(), 'ja-zip-')), 'export.zip');
    await writeFile(zipped, await zipOfDirectory(directory));
    expect(parseExport(await readExport(zipped))).toEqual(parseExport(await readExport(directory)));
    await rm(path.dirname(zipped), { recursive: true });
  });

  it('tolerates missing files and reports them', async () => {
    const exported = parseExport(await readExport(path.join(FIXTURES, 'minimal')));
    expect(exported.positions).toHaveLength(1);
    expect(exported.files).toEqual({
      found: ['Positions'],
      missing: ['Profile', 'Education', 'Skills', 'Email Addresses', 'PhoneNumbers', 'Job Applications', 'Saved Jobs'],
    });
    expect(parseExport([])).toMatchObject({ positions: [], applications: [], skills: [], profile: { websites: [] } });
  });

  it('accepts renamed columns, notes above the header, BOM, CRLF and numbered files', () => {
    const exported = parseExport([
      file('Positions.csv', '﻿Notes:\r\n"Some fields may be missing"\r\n\r\nCompany,Position,Start Date,End Date,Location\r\nAcme,Dev,2019-02-03,present,Remote\r\n'),
      file('Positions_1.csv', 'Company Name,Title,Started On\nBeta,Lead,2023\n'),
      file('Education.csv', 'School,Degree,Field of Study,Started On,Finished On\nTest College,BA,History,2010,2014\n'),
      file('Skills.csv', 'Skill\nGo\n'),
      file('Email Addresses.csv', 'Email,Primary\nonly@mail.example.test,true\n'),
      file('PhoneNumbers.csv', 'Phone Number\n+1 212 555-0143\n'),
      file('Jobs/Job Applications.csv', 'Date Applied,Company,Position,Link\n"Mar 3, 2022",Gamma,Analyst,http://jobs.example.test/1?x=1\n'),
      file('Profile.csv', 'First Name,Last Name,Location,Website\nPat,Sample,Nowhere,https://pat.example.test/\n'),
    ]);
    expect(exported.positions).toEqual([
      { title: 'Dev', company: 'Acme', location: 'Remote', start: '2019-02', end: 'present' },
      { title: 'Lead', company: 'Beta', start: '2023' },
    ]);
    expect(exported.education).toEqual([{ school: 'Test College', degree: 'BA', field: 'History', start: '2010', end: '2014' }]);
    expect(exported.skills).toEqual(['Go']);
    expect(exported.emails).toEqual([{ address: 'only@mail.example.test', primary: true }]);
    expect(exported.phones).toEqual([{ number: '+1 212 555-0143', type: '' }]);
    expect(exported.applications).toEqual([{ company: 'Gamma', title: 'Analyst', jobUrl: 'http://jobs.example.test/1', appliedAt: '2022-03-03T00:00:00.000Z' }]);
    expect(exported.profile).toEqual({ firstName: 'Pat', lastName: 'Sample', location: 'Nowhere', websites: ['https://pat.example.test/'] });
  });

  it('skips rows without what a record needs and keeps unreadable dates out', () => {
    const exported = parseExport([
      file('Positions.csv', 'Company Name,Title,Started On\n,Dev,2020\nAcme,,2020\nAcme,Dev,\nAcme,Dev,2020\n'),
      file('Education.csv', 'School Name,Degree Name\n,BA\nTest College,\n'),
      file('Email Addresses.csv', 'Email Address,Primary\n,Yes\na@mail.example.test,\n'),
      file('PhoneNumbers.csv', 'Number,Type\n,Mobile\n'),
      file('Job Applications.csv', 'Company Name,Job Title,Application Date,Job Url\n,Dev,2020-01-01,\nDelta,,not a date,javascript:alert(1)\n'),
      file('Saved Jobs.csv', 'Company Name\nEpsilon\n'),
      file('Skills.csv', 'Name,Endorsements\n,3\nGo,\n'),
      file('Profile.csv', 'First Name,Websites\nPat,none\nSam,\n'),
    ]);
    expect(exported.skills).toEqual(['Go']);
    expect(exported.profile.websites).toEqual([]);
    expect(exported.positions).toEqual([{ title: 'Dev', company: 'Acme', start: '2020' }]);
    expect(exported.education).toEqual([{ school: 'Test College' }]);
    expect(exported.emails).toEqual([{ address: 'a@mail.example.test', primary: false }]);
    expect(exported.phones).toEqual([]);
    expect(exported.applications).toEqual([{ company: 'Delta', title: null, jobUrl: null }]);
    expect(exported.savedJobs).toEqual([{ company: 'Epsilon', title: null, jobUrl: null }]);
  });
});

describe('readExport', () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'ja-export-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it('says when the export is not there', async () => {
    await expect(readExport(path.join(directory, 'missing.zip'))).rejects.toThrow(new ExportError('That export was not found'));
  });

  it('reads a ZIP by path and refuses a file that is not one', async () => {
    const zip = path.join(directory, 'export.zip');
    await writeFile(zip, buildZip([{ name: 'Skills.csv', data: 'Name\nGo\n' }]));
    expect(await readExport(zip)).toEqual([{ name: 'Skills.csv', text: 'Name\nGo\n' }]);
    await writeFile(path.join(directory, 'notes.txt'), 'hello');
    await expect(readExport(path.join(directory, 'notes.txt'))).rejects.toThrow(/not a ZIP/);
  });

  it('reads a folder two levels deep and only the files it knows', async () => {
    await mkdir(path.join(directory, 'a', 'b', 'c'), { recursive: true });
    await writeFile(path.join(directory, 'Skills.csv'), 'Name\nGo\n');
    await writeFile(path.join(directory, 'a', 'Positions.csv'), 'Company Name,Title,Started On\nAcme,Dev,2020\n');
    await writeFile(path.join(directory, 'a', 'b', 'Education.csv'), 'School Name\nTest College\n');
    await writeFile(path.join(directory, 'a', 'b', 'c', 'Profile.csv'), 'First Name\nToo deep\n');
    await writeFile(path.join(directory, 'Connections.csv'), 'First Name\nIgnored\n');
    await writeFile(path.join(directory, 'readme.txt'), 'ignored');
    await symlink(path.join(directory, 'Skills.csv'), path.join(directory, 'Linked.csv'));
    const names = (await readExport(directory)).map(({ name }) => name).sort();
    expect(names).toEqual(['Skills.csv', path.join('a', 'Positions.csv'), path.join('a', 'b', 'Education.csv')]);
  });

  it('refuses a file larger than an export should have', async () => {
    const big = path.join(directory, 'Skills.csv');
    await writeFile(big, '');
    await truncate(big, MAX_ENTRY_BYTES + 1);
    await expect(readExport(directory)).rejects.toThrow(/larger than/);
  });
});
