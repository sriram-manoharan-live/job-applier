import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** The subset of `paths` that the repo's .gitignore ignores (tracked or not). */
function ignored(paths: readonly string[]): string[] {
  const r = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: ROOT, input: paths.join('\n') });
  return r.stdout.toString('utf8').split('\n').filter((p) => p !== '');
}

describe('.gitignore', () => {
  it('ignores personal data, runtime state, logs, traces and secrets', () => {
    const personal = [
      'profile.json',
      'profile.real.json',
      'resume.pdf',
      'resume.docx',
      'resumes/a.txt',
      'cover.pdf',
      '.env',
      '.env.local',
      '.job-applier/x',
      'applications/a/steps.json',
      'browser/Default/Cookies',
      'captures/a.html',
      'debug/a.txt',
      'user-data-dir/x',
      'steps.log',
      'logs/a.txt',
      'screenshots/a.txt',
      'shot.png',
      'trace-1.zip',
      'traces/a.zip',
      'session.har',
    ];
    expect(ignored(personal)).toEqual(personal);
  });

  it('keeps source, schema and synthetic test files trackable', () => {
    expect(
      ignored([
        '.env.example',
        'src/fill/resume.ts',
        'src/profile/resume.ts',
        'src/profile/profile.json',
        'src/profile/profile.schema.json',
        'test/unit/fill/resume.test.ts',
        'test/fixtures/profile.json',
        'docs/resume.md',
        'src/browser/session.ts',
        'src/debug/steps.ts',
      ]),
    ).toEqual([]);
  });
});
