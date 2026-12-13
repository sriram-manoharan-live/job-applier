import { describe, expect, it } from 'vitest';
import { normalizeHeader, parseCsv, readRecords } from '../../../src/importer/csv.ts';

describe('parseCsv', () => {
  it('reads plain rows with LF, CRLF and a final row without a line break', () => {
    expect(parseCsv('a,b\n1,2\r\n3,4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']]);
  });

  it('reads quoted cells with commas, doubled quotes and line breaks inside', () => {
    expect(parseCsv('a,b\n"x, y","say ""hi"""\n"two\nlines",z\n')).toEqual([
      ['a', 'b'], ['x, y', 'say "hi"'], ['two\nlines', 'z'],
    ]);
  });

  it('drops a byte-order mark and keeps empty cells, including a quoted empty one and a lone CR', () => {
    expect(parseCsv('﻿a,,c\n"",1,\r2,3,4')).toEqual([['a', '', 'c'], ['', '1', ''], ['2', '3', '4']]);
  });

  it('ignores blank lines and an empty file', () => {
    expect(parseCsv('a\n\n\nb\n')).toEqual([['a'], ['b']]);
    expect(parseCsv('')).toEqual([]);
  });
});

describe('readRecords', () => {
  const known = new Set(['companyname', 'title']);

  it('keys records by normalized header and trims cells', () => {
    expect(readRecords('Company Name , TITLE\n Acme , Dev \n', known)).toEqual([{ companyname: 'Acme', title: 'Dev' }]);
  });

  it('skips notes above the header and rows with nothing in them, and pads short rows', () => {
    const text = 'Notes:\n"When exporting, some fields may be missing"\n\nCompany_Name,Title\nAcme\n , \nGlobex,Lead\n';
    expect(readRecords(text, known)).toEqual([{ companyname: 'Acme', title: '' }, { companyname: 'Globex', title: 'Lead' }]);
  });

  it('has no records for a file without any known column', () => {
    expect(readRecords('x,y\n1,2\n', known)).toEqual([]);
  });

  it('normalizes headers', () => {
    expect(normalizeHeader('Started On')).toBe('startedon');
    expect(normalizeHeader('job-url')).toBe('joburl');
  });
});
