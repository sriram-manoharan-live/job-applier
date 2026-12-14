import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { answersText, collectSources, MAX_SOURCE_CHARS, profileText } from '../../../src/draft/sources.ts';
import { parseProfile } from '../../../src/profile/index.ts';
import { syntheticPdf } from '../../support/pdf.ts';
import { seedDrafting } from './fixture.ts';

describe('[R46] the candidate\'s sources', () => {
  it('lists the profile as path: value lines, without demographics, work authorization, answers or file paths', async () => {
    const { profile } = await seedDrafting();
    const text = profileText(profile);
    expect(text).toContain('experience[0].company: Northwind Example');
    expect(text).toContain('skills: Go, TypeScript, Kubernetes');
    expect(text).toContain('location: Brooklyn, NY');
    expect(text).not.toMatch(/voluntary|workAuthorization|Decline|answers|resumePath|desired salary|quinn@example\.test|555-0177|contact/);
  });

  it('keeps saved answers except those about never-drafted subjects', () => {
    const text = answersText({ 'years of experience': '7', 'what is your gender': 'Decline', languages: ['Go', 'Rust'], remote: true });
    expect(text).toBe('languages: Go, Rust\nremote: true\nyears of experience: 7');
  });

  it('collects profile and answers, and leaves out a resume or LinkedIn export that is not there', async () => {
    const { home, profile } = await seedDrafting();
    const sources = await collectSources(home, profile);
    expect(Object.keys(sources).sort()).toEqual(['answers', 'profile']);
    // A salary answer is a guarded subject too.
    expect(sources.answers).toBe('years of experience: 7');
  });

  it('reads the resume PDF and the newest LinkedIn copy, only the files about the candidate', async () => {
    const { home, profile } = await seedDrafting();
    await writeFile(path.join(home.root, 'resume.pdf'), syntheticPdf([['Quinn Fixture', 'Led the Go platform team']]), { mode: 0o600 });
    const imports = path.join(home.root, 'imports');
    for (const [name, files] of [
      ['linkedin-2026-01-01T00-00-00-000Z', { '01-Profile.csv': 'Headline\nOld headline\n' }],
      ['linkedin-2026-02-01T00-00-00-000Z', { '01-Profile.csv': 'Headline\nPlatform lead\n', '02-messages.csv': 'private\n', '03-Positions.csv': ' \n' }],
    ] as const) {
      await mkdir(path.join(imports, name), { recursive: true, mode: 0o700 });
      for (const [file, text] of Object.entries(files)) await writeFile(path.join(imports, name, file), text, { mode: 0o600 });
    }
    await mkdir(path.join(imports, 'not-linkedin'), { mode: 0o700 });
    const sources = await collectSources(home, profile);
    expect(sources.resume).toContain('Led the Go platform team');
    expect(sources.linkedin).toBe('# Profile.csv\nHeadline\nPlatform lead');
  });

  it('skips a damaged resume and an empty LinkedIn copy, and caps a long source', async () => {
    const { home } = await seedDrafting();
    await writeFile(path.join(home.root, 'resume.pdf'), '%PDF-1.4 broken', { mode: 0o600 });
    // The newest copy holds a "Profile.csv" that is a folder; an older entry is a stray file, not a folder.
    await mkdir(path.join(home.root, 'imports', 'linkedin-2026-03-01T00-00-00-000Z', '01-Profile.csv'), { recursive: true, mode: 0o700 });
    const long = parseProfile({ ...JSON.parse(JSON.stringify((await seedDrafting()).profile)), description: 'y'.repeat(MAX_SOURCE_CHARS * 2), preferredName: '', skills: [], answers: {} }, 'p.json');
    const sources = await collectSources(home, long);
    expect(sources.resume).toBeUndefined();
    expect(sources.linkedin).toBeUndefined();
    expect(sources.answers).toBeUndefined();
    expect(sources.profile).toHaveLength(MAX_SOURCE_CHARS);
    expect(profileText(long)).not.toContain('skills');
    const stray = await seedDrafting();
    await mkdir(path.join(stray.home.root, 'imports'), { mode: 0o700 });
    await writeFile(path.join(stray.home.root, 'imports', 'linkedin-2026-04-01T00-00-00-000Z'), 'not a folder', { mode: 0o600 });
    expect((await collectSources(stray.home, stray.profile)).linkedin).toBeUndefined();
  });
});
