import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configPath, DEFAULT_ATS_SENDER_DOMAINS, loadConfig, saveMailProvider, saveOwnedBoard } from '../../../src/config/index.ts';

const DEFAULT_MONITOR = { atsSenderDomains: [...DEFAULT_ATS_SENDER_DOMAINS], intervalMinutes: 10, companyDomains: {} };

const CLIENT_ID = '00000000-0000-4000-8000-000000000067';
let home: string;
beforeEach(async () => { home = await mkdtemp(path.join(tmpdir(), 'ja-config-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const DEFAULT_LLM = { provider: 'anthropic', model: 'claude-opus-5-5', effort: 'high', maxDraftCostUsd: 2, liveAnswers: false, maxSetupCostUsd: 5, maxApplicationCostUsd: 1, setupEffort: 'high', liveEffort: 'medium' };

describe('config.json', () => {
  it('defaults to Gmail when the file or the mail section is missing', async () => {
    expect(await loadConfig(home)).toEqual({ mail: { provider: 'gmail' }, monitor: DEFAULT_MONITOR, llm: DEFAULT_LLM, portal: { maxConcurrent: 3 } });
    await writeFile(configPath(home), '{"other":{"kept":true}}');
    expect(await loadConfig(home)).toEqual({ other: { kept: true }, mail: { provider: 'gmail' }, monitor: DEFAULT_MONITOR, llm: DEFAULT_LLM, portal: { maxConcurrent: 3 } });
    await writeFile(configPath(home), '{"mail":{}}');
    expect((await loadConfig(home)).mail).toEqual({ provider: 'gmail' });
  });

  it('[R45] defaults the resume model to Opus 5.5 at high effort on the Anthropic API, and reads overrides', async () => {
    expect((await loadConfig(home)).llm).toEqual(DEFAULT_LLM);
    await writeFile(configPath(home), JSON.stringify({ llm: { provider: 'claude-code', model: 'claude-sonnet-5-5', effort: 'medium' } }));
    expect((await loadConfig(home)).llm).toEqual({ provider: 'claude-code', model: 'claude-sonnet-5-5', effort: 'medium', maxDraftCostUsd: 2, liveAnswers: false, maxSetupCostUsd: 5, maxApplicationCostUsd: 1, setupEffort: 'high', liveEffort: 'medium' });
    await writeFile(configPath(home), JSON.stringify({ llm: { provider: 'openai', model: 'x y', effort: 'extreme' } }));
    await expect(loadConfig(home)).rejects.toThrow('config.json is invalid at llm.provider, llm.model, llm.effort');
  });

  it('[R46] reads the drafting cost cap and a price override, and rejects bad ones', async () => {
    const pricing = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 };
    await writeFile(configPath(home), JSON.stringify({ llm: { maxDraftCostUsd: 0.5, pricing } }));
    expect((await loadConfig(home)).llm).toMatchObject({ maxDraftCostUsd: 0.5, pricing });
    await writeFile(configPath(home), JSON.stringify({ llm: { maxDraftCostUsd: -1, pricing: { input: 1 } } }));
    await expect(loadConfig(home)).rejects.toThrow('config.json is invalid at llm.maxDraftCostUsd, llm.pricing');
  });

  it('reads the mail monitor settings, lower-casing domains, and rejects unsafe ones', async () => {
    await writeFile(configPath(home), JSON.stringify({
      monitor: { atsSenderDomains: ['Mail.ATS.example'], intervalMinutes: 5, companyDomains: { Acme: ['acme.example'] } },
    }));
    expect((await loadConfig(home)).monitor).toEqual({
      atsSenderDomains: ['mail.ats.example'], intervalMinutes: 5, companyDomains: { Acme: ['acme.example'] },
    });
    await writeFile(configPath(home), JSON.stringify({ monitor: { atsSenderDomains: ['x) OR (y'], intervalMinutes: 0 } }));
    await expect(loadConfig(home)).rejects.toThrow('config.json is invalid at monitor.atsSenderDomains.0, monitor.intervalMinutes');
  });

  it('[SRI-126] runs up to 3 portal applications at once by default, at most 6', async () => {
    await writeFile(configPath(home), JSON.stringify({ portal: { maxConcurrent: 6 } }));
    expect((await loadConfig(home)).portal).toEqual({ maxConcurrent: 6 });
    for (const bad of [0, 7, 2.5]) {
      await writeFile(configPath(home), JSON.stringify({ portal: { maxConcurrent: bad } }));
      await expect(loadConfig(home)).rejects.toThrow('config.json is invalid at portal.maxConcurrent');
    }
  });

  it('reads Outlook settings with the common tenant by default', async () => {
    await writeFile(configPath(home), JSON.stringify({ mail: { provider: 'outlook', outlook: { clientId: CLIENT_ID } } }));
    expect((await loadConfig(home)).mail).toEqual({ provider: 'outlook', outlook: { clientId: CLIENT_ID, tenant: 'common' } });
  });

  it('rejects invalid files with the offending keys only', async () => {
    await writeFile(configPath(home), JSON.stringify({ mail: { provider: 'yahoo', outlook: { clientId: 'not-a-uuid', tenant: '../x' } } }));
    await expect(loadConfig(home)).rejects.toThrow('config.json is invalid at mail.provider, mail.outlook.clientId, mail.outlook.tenant');
    await writeFile(configPath(home), '{not json');
    await expect(loadConfig(home)).rejects.toThrow('config.json is not valid JSON');
  });

  it('reports an unreadable file without its path', async () => {
    await writeFile(configPath(home), '{}');
    await chmod(configPath(home), 0o000);
    try {
      await expect(loadConfig(home)).rejects.toThrow(/^Could not read config.json$/);
    } finally {
      await chmod(configPath(home), 0o600);
    }
  });

  it('saves the provider atomically with mode 0600, keeping other keys', async () => {
    await writeFile(configPath(home), JSON.stringify({ other: 1, mail: { outlook: { clientId: CLIENT_ID, tenant: 'consumers' } } }));
    await saveMailProvider(home, 'outlook');
    expect(JSON.parse(await readFile(configPath(home), 'utf8'))).toEqual({
      other: 1, mail: { provider: 'outlook', outlook: { clientId: CLIENT_ID, tenant: 'consumers' } },
    });
    expect((await stat(configPath(home))).mode & 0o777).toBe(0o600);
    await saveMailProvider(home, 'gmail');
    expect((await loadConfig(home)).mail.provider).toBe('gmail');
  });

  it('keeps unknown nested keys when the provider changes', async () => {
    await writeFile(configPath(home), JSON.stringify({ mail: { note: 'x', outlook: { clientId: CLIENT_ID, extra: [1] } } }));
    await saveMailProvider(home, 'outlook');
    expect(JSON.parse(await readFile(configPath(home), 'utf8'))).toEqual({
      mail: { note: 'x', provider: 'outlook', outlook: { clientId: CLIENT_ID, extra: [1] } },
    });
    await rm(configPath(home));
    await saveMailProvider(home, 'gmail');
    expect(JSON.parse(await readFile(configPath(home), 'utf8'))).toEqual({ mail: { provider: 'gmail' } });
  });
});

describe('ownedBoard (R33)', () => {
  const board = { ats: 'greenhouse', board: 'my-test-board', jobUrl: 'https://boards.greenhouse.io/my-test-board/jobs/1', confirmedAt: '2026-12-14T10:00:00.000Z' } as const;

  it('is absent until bound, then round-trips and keeps every other key', async () => {
    expect((await loadConfig(home)).ownedBoard).toBeUndefined();
    await writeFile(configPath(home), JSON.stringify({ other: { kept: true }, defaultRole: 'swe' }));
    await saveOwnedBoard(home, board);
    expect(await loadConfig(home)).toMatchObject({ other: { kept: true }, defaultRole: 'swe', ownedBoard: board });
    expect(((await stat(configPath(home))).mode & 0o777).toString(8)).toBe('600');
  });

  it('rebinding replaces the old board', async () => {
    await saveOwnedBoard(home, board);
    await saveOwnedBoard(home, { ...board, ats: 'ashby', board: 'second' });
    expect((await loadConfig(home)).ownedBoard).toMatchObject({ ats: 'ashby', board: 'second' });
  });

  it('refuses a binding that is not a lower-case Greenhouse or Ashby board over https', async () => {
    for (const bad of [{ ats: 'workday' }, { board: 'Upper' }, { board: '' }, { board: 'a/b' }, { jobUrl: 'http://boards.greenhouse.io/x/jobs/1' }, { confirmedAt: 'yesterday' }, { extra: 1 }]) {
      await expect(saveOwnedBoard(home, { ...board, ...bad } as never)).rejects.toThrow();
      await writeFile(configPath(home), JSON.stringify({ ownedBoard: { ...board, ...bad } }));
      await expect(loadConfig(home)).rejects.toThrow(/config.json is invalid at ownedBoard/);
    }
  });
});

