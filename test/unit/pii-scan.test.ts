import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { formatHits, loadDummyProfileValues, scanFiles } from '../../src/hygiene/pii.ts';
import { loadAllowlist, trackedFiles } from '../../src/hygiene/scan-cli.ts';

/**
 * R27 gate: no PII-like content in test/fixtures/** or any tracked text file. A failure names
 * file:line and the pattern, never the matched text.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

async function fixtureFiles(): Promise<string[]> {
  const entries = await readdir(path.join(ROOT, 'test/fixtures'), { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(ROOT, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
}

describe('PII scan over the repo', () => {
  it('finds nothing in test/fixtures/** or tracked text files', async () => {
    const paths = [...new Set([...(await fixtureFiles()), ...(await trackedFiles(ROOT))])];
    const hits = await scanFiles(paths, {
      root: ROOT,
      extraValues: await loadDummyProfileValues(),
      allow: await loadAllowlist(ROOT),
    });
    expect(formatHits(hits)).toBe('');
  });
});
