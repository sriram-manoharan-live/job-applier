import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const PUBLIC = new URL('./public/', import.meta.url);

const JAVASCRIPT = 'text/javascript; charset=utf-8';

/**
 * Every asset the portal serves. The request path only selects an entry: it never becomes a file path. The page's
 * scripts are written in erasable TypeScript and served as JavaScript with the types stripped: no build step.
 */
export const ASSETS: Readonly<Record<string, { file: string; type: string; strip?: true }>> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.ts': { file: 'app.ts', type: JAVASCRIPT, strip: true },
  '/view.ts': { file: 'view.ts', type: JAVASCRIPT, strip: true },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/api.js': { file: 'api.js', type: 'text/javascript; charset=utf-8' },
  '/pending.js': { file: 'pending.js', type: 'text/javascript; charset=utf-8' },
  '/profile.js': { file: 'profile.js', type: 'text/javascript; charset=utf-8' },
  '/profile-form.js': { file: 'profile-form.js', type: 'text/javascript; charset=utf-8' },
  '/import.js': { file: 'import.js', type: 'text/javascript; charset=utf-8' },
  '/drafts.js': { file: 'drafts.js', type: 'text/javascript; charset=utf-8' },
  '/answers.js': { file: 'answers.js', type: 'text/javascript; charset=utf-8' },
  '/apply.js': { file: 'apply.js', type: 'text/javascript; charset=utf-8' },
  '/ai-review.js': { file: 'ai-review.js', type: 'text/javascript; charset=utf-8' },
  '/assist.js': { file: 'assist.js', type: 'text/javascript; charset=utf-8' },
  '/running.js': { file: 'running.js', type: 'text/javascript; charset=utf-8' },
};

export async function readAsset(pathname: string): Promise<{ body: Buffer; type: string } | undefined> {
  const asset = Object.hasOwn(ASSETS, pathname) ? ASSETS[pathname]! : undefined;
  if (!asset) return undefined;
  const source = await readFile(new URL(asset.file, PUBLIC));
  // Stripping a few kilobytes takes well under a millisecond: no cache to keep in step with the files.
  const body = asset.strip ? Buffer.from(stripTypeScriptTypes(source.toString('utf8'), { mode: 'strip' })) : source;
  return { body, type: asset.type };
}
