// [R48] The unknown-portal report: structure only, never a value.
import { describe, expect, it } from 'vitest';
import { buildReport, describeReport, detectionOf, mapsTo, redacted, type FrameRead } from '../../../src/capture/report.ts';
import { buildSynonymIndex, defaultTables } from '../../../src/fill/match/index.ts';

const frame = (overrides: Partial<FrameRead> = {}): FrameRead => ({
  url: 'https://careers.example.com/apply?token=abc',
  fields: [
    { index: 0, label: 'First name', kind: 'text', required: true },
    { index: 1, label: 'Favourite colour', kind: 'select', required: false, options: ['Red'] },
    { index: 2, label: '', kind: 'custom', required: false },
  ],
  buttons: ['Next', 'Submit application', 'Help'],
  indicator: 'Step 1 of 3',
  wall: false,
  ...overrides,
});

describe('[R48] unknown-portal report', () => {
  it('describes the form by label, kind and profile mapping, and the buttons by their walker class', () => {
    const report = buildReport('careers.example.com', 'no known application system', [frame()], []);
    expect(report).toEqual({
      report: 'job-applier unknown-portal report', version: 1, host: 'careers.example.com',
      detection: 'no known application system', accountWall: false,
      frames: [{
        origin: 'https://careers.example.com', stepIndicator: 'Step 1 of 3',
        fields: [
          { label: 'First name', kind: 'text', required: true, maps: 'person.firstName' },
          { label: 'Favourite colour', kind: 'select', required: false, maps: 'unknown' },
          { label: '', kind: 'custom', required: false, maps: 'unknown' },
        ],
        buttons: [{ name: 'Next', class: 'advance' }, { name: 'Submit application', class: 'final' }, { name: 'Help', class: 'other' }],
      }],
    });
    // The query (which can carry a token) never reaches the report.
    expect(JSON.stringify(report)).not.toContain('token');
  });

  it('redacts a label, button or step text that holds one of the profile values', () => {
    const report = buildReport('careers.example.com', 'x', [frame({
      fields: [{ index: 0, label: 'Is Taylor Example your legal name?', kind: 'radio', required: true }],
      buttons: ['Continue as taylor@example.com'],
      indicator: 'Welcome back, Taylor Example',
      wall: true,
      url: 'not a url',
    })], ['Taylor Example', 'taylor@example.com']);
    expect(report.accountWall).toBe(true);
    expect(report.frames[0]).toMatchObject({
      origin: 'unknown', stepIndicator: redacted,
      fields: [{ label: redacted }], buttons: [{ name: redacted, class: 'ambiguous' }],
    });
    expect(JSON.stringify(report)).not.toMatch(/Taylor|taylor@/);
  });

  it('marks a label the synonyms map two ways as ambiguous', () => {
    const tables = { ...defaultTables, synonyms: buildSynonymIndex([{ path: 'person.firstName', labels: ['Name'] }, { path: 'person.lastName', labels: ['Name'] }]) };
    expect(mapsTo('Name', tables)).toBe('ambiguous');
    expect(mapsTo('Email')).toBe('contact.email');
  });

  it('names the detection verdict without its frames', () => {
    expect(detectionOf({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: {} as never })).toBe('greenhouse (page)');
    expect(detectionOf({ kind: 'mismatch', domAts: ['ashby', 'jobvite'], detail: '' })).toBe('mismatch: ashby, jobvite');
    expect(detectionOf({ kind: 'unsupported', detail: 'none' })).toBe('no known application system');
  });

  it('tells the person where it is and that it is safe to share', () => {
    const plain = describeReport(buildReport('careers.example.com', 'no known application system', [frame()], []), '/home/captures/r.json');
    expect(plain).toBe([
      'Unknown-portal report saved to /home/captures/r.json',
      '  careers.example.com: no known application system; 1 frame(s), 3 field(s), 1 mapped to the profile.',
      '  It holds labels and buttons, never values. Share it so a driver can be added for this portal.',
    ].join('\n'));
    const walled = describeReport(buildReport('h.example', 'x', [frame({ wall: true, fields: [] })], []), 'f');
    expect(walled).toContain('0 field(s), 0 mapped to the profile; an account wall is showing.');
  });
});
