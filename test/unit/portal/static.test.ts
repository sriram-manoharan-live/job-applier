import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ASSETS, readAsset } from '../../../src/portal/static.ts';

const PUBLIC = new URL('../../../src/portal/public/', import.meta.url);

describe('static assets', () => {
  it('serves each allowlisted asset with its type', async () => {
    expect(await readAsset('/')).toMatchObject({ type: 'text/html; charset=utf-8' });
    expect((await readAsset('/app.js'))?.body.toString()).toContain('/api/session');
    expect(await readAsset('/app.css')).toMatchObject({ type: 'text/css; charset=utf-8' });
  });

  it('serves nothing else', async () => {
    for (const path of ['/index.html', '/../package.json', '/app.js/', '/toString', '/__proto__', '/constructor']) {
      expect(await readAsset(path)).toBeUndefined();
    }
  });

  it('every file in public is listed, and none loads anything from another origin', async () => {
    const files = await readdir(PUBLIC);
    expect(files.sort()).toEqual(Object.values(ASSETS).map(({ file }) => file).sort());
    for (const file of files) {
      const text = await readFile(new URL(file, PUBLIC), 'utf8');
      expect(text, file).not.toMatch(/https?:|["'(]\/\/|@import|url\(|<script(?![^>]*src="\/app\.js")/i);
      expect(text, file).not.toMatch(/\bon[a-z]+=|style=/i);
    }
  });
});
