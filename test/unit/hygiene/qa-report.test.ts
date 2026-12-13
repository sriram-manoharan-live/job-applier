import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanText } from '../../../src/hygiene/pii.ts';

const reportPath = path.resolve(import.meta.dirname, '../../../.sf/qa/SRI-57.md');
const rows = (text: string): string[][] =>
  text
    .split('\n')
    .filter((line) => /^\| [1-6] \|/.test(line))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));

describe('SRI-57 live QA record', () => {
  it('has no PII-like content (emails, phones, SSNs, addresses)', async () => {
    expect(scanText(await readFile(reportPath, 'utf8'), { file: reportPath })).toEqual([]);
  });

  it('records all six links with a status, an exit code and a verdict', async () => {
    const table = rows(await readFile(reportPath, 'utf8')).filter((row) => row.length === 7);
    expect(table.map((row) => row[0])).toEqual(['1', '2', '3', '4', '5', '6']);
    for (const row of table) {
      expect(row[3]).not.toBe('');
      expect(row[4]).toMatch(/^(0|1|10|20|30)$/);
      expect(row[6]).toMatch(/^(PASS|MISMATCH)$/);
    }
  });

  it('cites local paths only, never copied artefacts or full URLs with queries', async () => {
    const text = await readFile(reportPath, 'utf8');
    const evidence = [...text.matchAll(/`(~\/\.job-applier\/[^`]+)`/g)].map((m) => m[1]);
    expect(evidence.length).toBeGreaterThanOrEqual(5);
    expect(text).not.toMatch(/https?:\/\/\S*\?/);
  });

  it('records zero submit, account-creation and verification matches per steps.log', async () => {
    const text = await readFile(reportPath, 'utf8');
    const safety = text.slice(text.indexOf('## Safety evidence'), text.indexOf('## Gaps'));
    const counts = [...safety.matchAll(/^\| \d \| \d+ \| (\d+) \|$/gm)].map((m) => Number(m[1]));
    expect(counts.length).toBeGreaterThanOrEqual(5);
    expect(counts.every((n) => n === 0)).toBe(true);
  });
});
