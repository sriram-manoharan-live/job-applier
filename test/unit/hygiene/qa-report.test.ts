import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanText } from '../../../src/hygiene/pii.ts';

const reportPath = path.resolve(import.meta.dirname, '../../../.sf/qa/SRI-57.md');
const read = (): Promise<string> => readFile(reportPath, 'utf8');

const section = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  const to = text.indexOf(end);
  expect(from, `missing heading ${start}`).toBeGreaterThanOrEqual(0);
  expect(to, `missing heading ${end}`).toBeGreaterThan(from);
  return text.slice(from, to);
};

interface ResultRow { n: string; expected: string; actual: string; exit: string; evidence: string; verdict: string }

const resultRows = (text: string): ResultRow[] =>
  text
    .slice(0, text.indexOf('## Challenge record'))
    .split('\n')
    .filter((line) => /^\|\s*\d+\s*\|/.test(line))
    .map((line) => {
      const [n = '', , expected = '', actual = '', exit = '', evidence = '', verdict = ''] = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim());
      return { n, expected, actual, exit, evidence, verdict };
    });

// Expected outcomes are pinned here, not read from the report, so editing the report cannot lower the bar.
const expectedStatus: Record<string, string> = {
  1: 'review',
  2: 'review',
  3: 'review',
  4: 'blocked:login-required',
  5: 'blocked:account-required',
  6: 'blocked:account-required',
};
const expectedExit: Record<string, string> = { review: '0', 'blocked:login-required': '20', 'blocked:account-required': '20' };

const appPath =/`~\/\.job-applier\/applications\/[0-9a-f]{64}\/`/;

describe('SRI-57 live QA record', () => {
  it('has no PII-like content (emails, phones, SSNs, addresses)', async () => {
    expect(scanText(await read(), { file: reportPath })).toEqual([]);
  });

  it('records all six links with a status, an exit code and a consistent verdict', async () => {
    const table = resultRows(await read());
    expect(table.map((row) => row.n)).toEqual(['1', '2', '3', '4', '5', '6']);
    for (const { n, expected, actual, exit, verdict } of table) {
      expect(expected, `link ${n} expected status`).toBe(expectedStatus[n]);
      expect(actual).not.toBe('');
      expect(exit).toMatch(/^(0|1|10|20|30)$/);
      expect(verdict).toMatch(/^(PASS|MISMATCH)$/);
      expect(verdict === 'PASS').toBe(actual.startsWith(expected));
      if (verdict === 'PASS') expect(exit).toBe(expectedExit[expected]);
    }
  });

  it('ties every mismatch to a follow-up ticket in the gaps section', async () => {
    const text = await read();
    const gaps = section(text, '## Gaps', '## Acceptance criteria status');
    const items = gaps.split('\n- ').slice(1);
    const mismatches = resultRows(text).filter((row) => row.verdict === 'MISMATCH').map((row) => row.n);
    for (const n of mismatches) {
      const item = items.find((entry) => new RegExp(`^Links? (?:\\d+ and )?${n}\\b`).test(entry));
      expect(item, `no gap entry for link ${n}`).toMatch(/SRI-\d+/);
    }
  });

  it('cites local application folders only, never copied artefacts or full URLs with queries', async () => {
    const text = await read();
    const evidence = resultRows(text).map((row) => row.evidence);
    const paths = evidence.filter((cell) => appPath.test(cell));
    expect(paths).toHaveLength(5);
    expect(new Set(paths).size).toBe(paths.length);
    for (const cell of paths) expect(cell).toMatch(/^`~\/\.job-applier\/applications\/[0-9a-f]{64}\/`$/);
    for (const cell of evidence.filter((c) => !appPath.test(c))) expect(cell).not.toMatch(/https?:|\//);
    expect(text).not.toMatch(/https?:\/\/\S*\?/);
  });

  it('records zero safety-grep matches for exactly the links that have a steps.log', async () => {
    const text = await read();
    const safety = section(text, '## Safety evidence', '## Gaps');
    const counted = [...safety.matchAll(/^\|\s*(\d+)\s*\|\s*\d+\s*\|\s*(\d+)\s*\|\s*$/gm)];
    const rows = resultRows(text);
    const withLog = rows.filter((row) => appPath.test(row.evidence)).map((row) => row.n);
    const withoutLog = rows.filter((row) => !appPath.test(row.evidence)).map((row) => row.n);
    expect(counted.map((m) => m[1])).toEqual(withLog);
    expect(counted.every((m) => m[2] === '0')).toBe(true);
    for (const n of withoutLog) expect(safety).toContain(`Link ${n} has no log`);
  });

  it('states the status of every acceptance criterion', async () => {
    const status = section(await read(), '## Acceptance criteria status', '## Checks');
    for (const ac of ['AC1', 'AC2', 'AC3', 'AC4']) {
      expect(status).toMatch(new RegExp(`^- ${ac} .*: (met|partially met|not met)`, 'm'));
    }
  });
});
