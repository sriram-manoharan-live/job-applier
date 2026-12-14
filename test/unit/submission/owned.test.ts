import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configPath, saveOwnedBoard, type OwnedBoard } from '../../../src/config/index.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';
import { fileSource } from '../../../src/profile/source.ts';
import { refusal } from '../../../src/submission/gate.ts';
import { ownedLimitFor, ownedTargetRefusal, type OwnedLimit } from '../../../src/submission/owned.ts';
import type { AtsTarget } from '../../../src/types.ts';
import { stored } from './support.ts';

const binding: OwnedBoard = {
  ats: 'ashby', board: 'my-test-board', jobUrl: 'https://jobs.ashbyhq.com/my-test-board/abc-123', confirmedAt: '2026-12-14T10:00:00.000Z',
};
const limit: OwnedLimit = { binding };
const ashby = (boardToken: string | undefined, extra: Partial<AtsTarget> = {}): AtsTarget =>
  ({ ats: 'ashby', ...(boardToken !== undefined && { boardToken }), jobId: 'abc-123', applyUrl: 'https://jobs.ashbyhq.com/x/abc-123/application', ...extra });

const root = path.resolve(import.meta.dirname, '../../..');

/** The author's six employer test links, as the README lists them. */
async function employerLinks(): Promise<string[]> {
  const text = await readFile(path.join(root, 'README.md'), 'utf8');
  const block = text.slice(text.indexOf('Test links provided by the author:'), text.indexOf('Hard rules'));
  return [...block.matchAll(/^\d+\. (https:\/\/\S+)/gm)].map((match) => match[1]!);
}

describe('ownedTargetRefusal (R33)', () => {
  it('has no opinion about a profile that is not the test identity', () => {
    expect(ownedTargetRefusal(undefined, ashby('anyone'))).toBeUndefined();
  });

  it('allows exactly the bound board, whatever the case of the token', () => {
    expect(ownedTargetRefusal(limit, ashby('my-test-board'))).toBeUndefined();
    expect(ownedTargetRefusal(limit, ashby('My-Test-Board'))).toBeUndefined();
  });

  it('refuses every other board, ATS or missing token, including look-alikes', () => {
    const cases: AtsTarget[] = [
      ashby('other'), ashby('my-test-board-2'), ashby('my-test'), ashby('xmy-test-board'), ashby('my-test-board '), ashby(' my-test-board'),
      ashby('my-test-board.evil'), ashby(undefined), ashby('my-test-board', { ats: 'greenhouse' }),
      { ats: 'workday', tenant: 'my-test-board', jobId: '1', applyUrl: 'https://my-test-board.wd1.myworkdayjobs.com/x/job/y_1/apply' },
      { ats: 'jobvite', tenant: 'my-test-board', jobId: '1', applyUrl: 'https://jobs.jobvite.com/my-test-board/job/1/apply' },
    ];
    for (const target of cases) expect(ownedTargetRefusal(limit, target), JSON.stringify(target)).toMatch(/only acts on the board you bound/);
  });

  it('refuses everything while no board is bound, and says how to bind one', () => {
    expect(ownedTargetRefusal({ binding: undefined }, ashby('my-test-board'))).toMatch(/apply owned bind/);
  });

  it('refuses each of the six employer test links, whatever board is bound', async () => {
    const links = await employerLinks();
    expect(links).toHaveLength(6);
    const targets = links.flatMap((link) => parseAtsUrl(link) ?? []);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) expect(ownedTargetRefusal(limit, target), target.applyUrl).toMatch(/only acts on the board you bound/);
  });
});

describe('the submission gate (R33)', () => {
  const live = (target: AtsTarget) => ({
    profile: {}, mode: 'live' as const, state: stored({ target }), isAlive: () => true,
    confirmation: { company: target.boardToken ?? '', jobId: target.jobId },
  });

  it('refuses the test identity on any other board even when everything else holds', () => {
    const other = ashby('someone-else');
    expect(refusal(live(other))).toBeUndefined();
    expect(refusal({ ...live(other), owned: limit })).toMatch(/only acts on the board you bound/);
  });

  it('lets it through on the bound board, and keeps every other check', () => {
    const own = ashby('my-test-board');
    expect(refusal({ ...live(own), owned: limit })).toBeUndefined();
    expect(refusal({ ...live(own), owned: limit, confirmation: { company: 'x', jobId: 'abc-123' } })).toMatch(/do not match/);
    expect(refusal({ ...live(own), owned: limit, mode: 'dry-run' })).toMatch(/needs --live/);
  });
});

describe('ownedLimitFor', () => {
  let paths: HomePaths;
  beforeEach(async () => { paths = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-owned-limit-'))); });
  afterEach(async () => { await rm(paths.root, { recursive: true, force: true }); });

  it('is absent for an ordinary profile', async () => {
    await saveOwnedBoard(paths.root, binding);
    expect(await ownedLimitFor({}, fileSource(path.join(paths.root, 'profile.json')), paths)).toBeUndefined();
  });

  it('carries the binding from config.json for the test identity', async () => {
    expect(await ownedLimitFor({ testOwned: true }, undefined, paths)).toEqual({ binding: undefined });
    await saveOwnedBoard(paths.root, binding);
    expect(await ownedLimitFor({ testOwned: true }, undefined, paths)).toEqual({ binding });
  });

  it('fails closed when config.json cannot be read', async () => {
    await writeFile(configPath(paths.root), '{ not json');
    expect(await ownedLimitFor({ testOwned: true }, undefined, paths)).toEqual({ binding: undefined });
  });
});
