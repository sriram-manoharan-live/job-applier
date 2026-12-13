import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ASSETS, readAsset } from '../../../src/portal/static.ts';

const PUBLIC = new URL('../../../src/portal/public/', import.meta.url);
/** Files in public that are not served: the browser code's own type-check settings. */
const NOT_SERVED = ['tsconfig.json'];

describe('static assets', () => {
  it('serves each allowlisted asset with its type', async () => {
    expect(await readAsset('/')).toMatchObject({ type: 'text/html; charset=utf-8' });
    expect((await readAsset('/api.js'))?.body.toString()).toContain('/api/session');
    expect(await readAsset('/import.js')).toMatchObject({ type: 'text/javascript; charset=utf-8' });
    expect((await readAsset('/import.js'))?.body.toString()).toContain('/api/import/linkedin');
    expect(await readAsset('/app.css')).toMatchObject({ type: 'text/css; charset=utf-8' });
    for (const script of ['/app.ts', '/view.ts']) {
      expect(await readAsset(script)).toMatchObject({ type: 'text/javascript; charset=utf-8' });
    }
    expect((await readAsset('/app.ts'))?.body.toString()).toContain('/api/session');
  });

  it('serves the TypeScript with its types stripped, as a module the browser can parse', async () => {
    for (const script of ['/app.ts', '/view.ts']) {
      const source = await readFile(new URL(ASSETS[script]!.file, PUBLIC), 'utf8');
      const body = (await readAsset(script))!.body.toString();
      expect(source).toMatch(/: string\b/);
      expect(body).not.toMatch(/: string\b|\binterface\b|^import type/m);
      // Stripping replaces types with spaces, so line and column numbers in the browser match the source.
      expect(body.split('\n')).toHaveLength(source.split('\n').length);
      const directory = await mkdtemp(path.join(tmpdir(), 'ja-asset-'));
      try {
        const file = path.join(directory, 'asset.mjs');
        await writeFile(file, body);
        const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
        expect(checked.status, `${script}: ${checked.stderr}`).toBe(0);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it('serves nothing else', async () => {
    for (const path of ['/index.html', '/app.js', '/tsconfig.json', '/../package.json', '/app.ts/', '/toString', '/__proto__', '/constructor']) {
      expect(await readAsset(path)).toBeUndefined();
    }
  });

  it('every file in public is listed, and none loads anything from another origin or writes markup', async () => {
    const files = (await readdir(PUBLIC)).filter((file) => !NOT_SERVED.includes(file));
    expect(files.sort()).toEqual(Object.values(ASSETS).map(({ file }) => file).sort());
    for (const file of files) {
      const text = await readFile(new URL(file, PUBLIC), 'utf8');
      expect(text, file).not.toMatch(/https?:\/\/|["'(]\/\/|@import|<script(?![^>]*src="\/app\.ts")/i);
      expect(text, file).not.toMatch(/\burl\(/); // CSS url(); case-sensitive so `new URL(` in a script passes
      expect(text, file).not.toMatch(/\bon[a-z]+=|style=/i);
      // Values from the API are untrusted: the page builds nodes and sets text, never HTML.
      expect(text, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
    }
  });
});
