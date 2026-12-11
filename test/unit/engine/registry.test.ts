import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadDriver, loadDrivers } from '../../../src/drivers/registry.ts';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'ja-drivers-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const source = (ats: string, extra = '') => `export default { ats: '${ats}', matches: () => true, confirm: async () => true,
  steps: async function* () {}, dangerousActions: [], verificationSenders: []${extra} };\n`;

async function driver(name: string, contents?: string): Promise<void> {
  await mkdir(path.join(root, name));
  if (contents !== undefined) await writeFile(path.join(root, name, 'index.ts'), contents);
}

it('discovers each directory with an entry point, without a central list', async () => {
  await driver('greenhouse', source('greenhouse'));
  await driver('ashby', source('ashby'));
  await driver('workday');
  await writeFile(path.join(root, 'registry.ts'), '');
  expect([...(await loadDrivers(root)).keys()].sort()).toEqual(['ashby', 'greenhouse']);
});

it('loads the shipped drivers directory by default', async () => {
  await expect(loadDrivers()).resolves.toBeInstanceOf(Map);
});

it('loads one driver by name, without importing the others', async () => {
  await driver('greenhouse', source('greenhouse'));
  await driver('ashby', 'export default null;\n');
  await expect(loadDriver('greenhouse', root)).resolves.toMatchObject({ ats: 'greenhouse' });
  await expect(loadDriver('workday', root)).resolves.toBeUndefined();
});

it.each([
  ['a wrong name', source('ashby')],
  ['no default export', 'export const driver = 1;\n'],
  ['a null export', 'export default null;\n'],
  ['a missing method', source('greenhouse', ', steps: 1')],
  ['a missing list', source('greenhouse', ', verificationSenders: 1')],
])('rejects a driver with %s', async (_why, contents) => {
  await driver('greenhouse', contents);
  await expect(loadDrivers(root)).rejects.toThrow('Invalid driver: greenhouse');
});
