import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// [R52] Never any automation on a job board: the assisted-mode code imports no browser automation, and the board
// pages are fetched (once, without cookies) only by the resolver.
const FILES = [
  'src/boards/index.ts', 'src/assist/mode.ts', 'src/assist/fields.ts', 'src/cli/commands/assist.ts', 'src/portal/assist.ts', 'src/portal/public/assist.js',
];
const AUTOMATION = /from\s+['"](?:playwright[^'"]*|[^'"]*\/(?:browser|engine|drivers|fill|capture)\/[^'"]*)['"]|import\(\s*['"][^'"]*(?:playwright|\/engine\/|\/browser\/)/;

describe('[R52] no automation on job boards', () => {
  it.each(FILES)('%s imports no browser automation and stores no board session', (file) => {
    const source = readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
    expect(source).not.toMatch(AUTOMATION);
    // Credentials in a link are only ever removed (`url.password = ''`), never kept.
    expect(source).not.toMatch(/cookie|storageState|password(?! = '')/i);
  });

  it('opens the posting with the operating system, never a driven browser', () => {
    const source = readFileSync(new URL('../../../src/cli/commands/assist.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/import \{ openUrl \} from '\.\/portal\.ts'/);
    expect(source).not.toMatch(/launch|newPage|goto/);
  });
});
