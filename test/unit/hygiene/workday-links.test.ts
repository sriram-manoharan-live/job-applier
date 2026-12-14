import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanText } from '../../../src/hygiene/pii.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const readme = () => readFile(path.join(root, 'README.md'), 'utf8');
const reportPath = path.join(root, '.sf/qa/SRI-96.md');
const report = () => readFile(reportPath, 'utf8');

// The author's two postings that closed; SRI-96 replaced them.
const closed = ['JR-0111903', 'JR-0112177'];

async function testLinks(): Promise<Map<number, string>> {
  const text = await readme();
  const block = text.slice(text.indexOf('Test links provided by the author:'), text.indexOf('Hard rules'));
  return new Map([...block.matchAll(/^(\d+)\. (https:\/\/\S+)/gm)].map((m) => [Number(m[1]), m[2]!]));
}

describe('live QA links 5 and 6 (SRI-96)', () => {
  it('keeps the six numbered links', async () => {
    expect([...(await testLinks()).keys()]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('are public Workday postings on two different tenants, not the closed ones, with no query string', async () => {
    const links = await testLinks();
    const targets = [5, 6].map((n) => {
      const url = links.get(n)!;
      expect(new URL(url).hostname, `link ${n}`).toMatch(/\.myworkdayjobs\.com$/);
      expect(new URL(url).search, `link ${n}`).toBe('');
      for (const id of closed) expect(url).not.toContain(id);
      const target = parseAtsUrl(url);
      expect(target, `link ${n} resolves`).toMatchObject({ ats: 'workday' });
      return target!;
    });
    expect(new Set(targets.map((target) => target.tenant)).size).toBe(2);
    expect(targets.map((target) => target.jobId)).toEqual(['JR2018162', 'JR371465']);
  });

  it('is recorded as a replacement, with the closed postings named', async () => {
    const text = await readme();
    expect(text).toMatch(/replace the author's two Workday postings/);
    expect(text).toContain('SRI-96');
  });
});

describe('SRI-96 live QA record', () => {
  it('has no PII-like content', async () => {
    expect(scanText(await report(), { file: reportPath })).toEqual([]);
  });

  it('records links 5 and 6 at their pinned expected status, exit code and a consistent verdict', async () => {
    const text = await report();
    const rows = text.slice(0, text.indexOf('## What the first run'))
      .split('\n')
      .filter((line) => /^\|\s*[56]\s*\|/.test(line))
      .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
    expect(rows.map((row) => row[0])).toEqual(['5', '6']);
    for (const [n, , expected, actual, exit, evidence, verdict] of rows) {
      expect(expected, `link ${n}`).toBe('blocked:account-required');
      expect(actual).toMatch(/^blocked:account-required/);
      expect(exit).toBe('20');
      expect(evidence).toMatch(/^`~\/\.job-applier\/applications\/[0-9a-f]{64}\/`$/);
      expect(verdict).toBe('PASS');
    }
    expect(new Set(rows.map((row) => row[5])).size).toBe(2);
  });

  it('ties the open gap to a follow-up ticket and states every acceptance criterion', async () => {
    const text = await report();
    expect(text.slice(text.indexOf('## Gaps'), text.indexOf('## Acceptance'))).toMatch(/SRI-\d+/);
    for (const ac of ['AC1', 'AC2', 'AC3', 'AC4']) {
      expect(text).toMatch(new RegExp(`^- ${ac} .*: (met|partially met|not met)`, 'm'));
    }
    expect(text).not.toMatch(/https?:\/\/\S*\?/);
  });
});
