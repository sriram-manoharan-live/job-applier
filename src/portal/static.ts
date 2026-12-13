import { readFile } from 'node:fs/promises';

const PUBLIC = new URL('./public/', import.meta.url);

/** Every asset the portal serves. The request path only selects an entry: it never becomes a file path. */
export const ASSETS: Readonly<Record<string, { file: string; type: string }>> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/api.js': { file: 'api.js', type: 'text/javascript; charset=utf-8' },
  '/applications.js': { file: 'applications.js', type: 'text/javascript; charset=utf-8' },
  '/profile.js': { file: 'profile.js', type: 'text/javascript; charset=utf-8' },
  '/profile-form.js': { file: 'profile-form.js', type: 'text/javascript; charset=utf-8' },
  '/answers.js': { file: 'answers.js', type: 'text/javascript; charset=utf-8' },
};

export async function readAsset(pathname: string): Promise<{ body: Buffer; type: string } | undefined> {
  const asset = Object.hasOwn(ASSETS, pathname) ? ASSETS[pathname]! : undefined;
  if (!asset) return undefined;
  return { body: await readFile(new URL(asset.file, PUBLIC)), type: asset.type };
}
