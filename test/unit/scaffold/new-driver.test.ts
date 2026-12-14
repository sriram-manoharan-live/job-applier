// [R48] `apply new-driver <name>`: the scaffold, its refusals and the CLI around it.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newDriverCommand } from '../../../src/cli/commands/new-driver.ts';
import { main } from '../../../src/cli/main.ts';
import { invalidName, repoRoot, scaffoldDriver, templates } from '../../../src/scaffold/new-driver.ts';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'ja-scaffold-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const expected = [
  'src/drivers/acme-hire/spec.ts', 'src/drivers/acme-hire/index.ts', 'test/fixtures/acme-hire/apply.html',
  'test/mock-ats/flows/acme-hire.json', 'test/unit/drivers/acme-hire.test.ts', 'test/integration/acme-hire.test.ts',
];

describe('[R48] new-driver scaffold', () => {
  it('lives in this checkout', async () => {
    expect(await readFile(path.join(repoRoot, 'package.json'), 'utf8')).toContain('"name": "job-applier"');
  });

  it.each([['A'], ['Acme'], ['1acme'], ['acme_hire'], ['a'.repeat(32)]])('refuses the name %s', (name) => {
    expect(invalidName(name)).toMatch(/lower-case letters/);
  });

  it.each([['kit'], ['generic'], ['registry'], ['submit']])('refuses the reserved name %s', (name) => {
    expect(invalidName(name)).toBe(`"${name}" is reserved`);
  });

  it('writes the spec, driver, fixture, mock flow stub and tests, and says what is left', async () => {
    const { files, next } = await scaffoldDriver('acme-hire', root);
    expect(files).toEqual(expected);
    for (const file of files) expect(await readFile(path.join(root, file), 'utf8')).toBe(templates('acme-hire')[file]);
    const spec = await readFile(path.join(root, expected[0]!), 'utf8');
    expect(spec).toContain('export const acmeHireSpec = defineSpec({');
    expect(spec).toContain("hosts: ['jobs.acme-hire.example']");
    expect(await readFile(path.join(root, expected[1]!), 'utf8')).toContain('export default defineDriver(acmeHireSpec);');
    expect(JSON.parse(await readFile(path.join(root, expected[3]!), 'utf8'))).toMatchObject({ ats: 'acme-hire', submit: '#acme-hire-submit' });
    expect(await readFile(path.join(root, expected[5]!), 'utf8')).toContain("openFixture('/acme-hire/apply.html')");
    expect(next.join('\n')).toMatch(/DetectableAts[\s\S]*specTarget\(acmeHireSpec[\s\S]*capture --report[\s\S]*mock-ats\/flows\/acme-hire\.json/);
  });

  it('never overwrites: an existing driver directory or any of its files', async () => {
    await mkdir(path.join(root, 'src', 'drivers', 'acme-hire'), { recursive: true });
    await expect(scaffoldDriver('acme-hire', root)).rejects.toThrow('src/drivers/acme-hire already exists');
    await rm(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(root, 'test', 'fixtures', 'acme-hire'), { recursive: true });
    await writeFile(path.join(root, 'test', 'fixtures', 'acme-hire', 'apply.html'), 'mine');
    await expect(scaffoldDriver('acme-hire', root)).rejects.toThrow('Not overwriting: test/fixtures/acme-hire/apply.html');
    expect(await readFile(path.join(root, 'test', 'fixtures', 'acme-hire', 'apply.html'), 'utf8')).toBe('mine');
    await expect(scaffoldDriver('Bad', root)).rejects.toThrow(/lower-case/);
  });

  it('runs as a command, reporting what it made or why not', async () => {
    const made = await newDriverCommand(['acme-hire'], root);
    expect(made).toMatchObject({ kind: 'review', step: 'new-driver', message: expect.stringContaining('  src/drivers/acme-hire/spec.ts') });
    expect(made.message).toContain('Next:\n  - Add');
    expect(await newDriverCommand(['acme-hire'], root)).toEqual({ kind: 'error', step: 'new-driver', message: 'src/drivers/acme-hire already exists' });
  });
});

describe('[R48] apply new-driver on the command line', () => {
  const io = () => ({ out: { write: vi.fn() }, err: { write: vi.fn() } });
  const start = async () => undefined;

  it('scaffolds without loading a profile', async () => {
    const { out, err } = io();
    const command = vi.fn(async () => ({ kind: 'review' as const, step: 'new-driver', message: 'Created' }));
    const load = vi.fn();
    expect(await main(['new-driver', 'acme-hire'], out, err, { start, load, newDriverCommand: command })).toBe(0);
    expect(command).toHaveBeenCalledWith(['acme-hire']);
    expect(load).not.toHaveBeenCalled();
    expect(err.write).toHaveBeenCalledWith('Created\n');
  });

  it.each([
    [['new-driver'], 'new-driver requires exactly one driver name'],
    [['new-driver', 'a', 'b'], 'new-driver requires exactly one driver name'],
    [['new-driver', 'acme', '--profile', 'p.json'], 'new-driver does not use a profile'],
    [['new-driver', 'acme', '--role', 'eng'], 'new-driver does not use a profile'],
    [['detect', 'https://example.com/', '--report'], '--report is only valid with capture'],
  ])('refuses %j', async (argv, message) => {
    const { out, err } = io();
    expect(await main(argv, out, err, { start })).toBe(1);
    expect(err.write.mock.calls.join('')).toContain(message);
  });

  it('runs the real command, which refuses a bad name before writing anything', async () => {
    const { out, err } = io();
    expect(await main(['new-driver', 'Bad_Name', '--json'], out, err, { start })).toBe(1);
    expect(err.write.mock.calls.join('')).toContain('lower-case letters');
  });

  it('lists new-driver and capture --report in the help', async () => {
    const { out, err } = io();
    await main(['--help'], out, err, { start });
    expect(out.write.mock.calls.join('')).toMatch(/new-driver <name>[\s\S]*--report|--report[\s\S]*new-driver <name>/);
  });
});
