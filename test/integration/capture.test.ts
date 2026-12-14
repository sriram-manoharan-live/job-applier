import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import type { CaptureDeps } from '../../src/capture/index.ts';
import { createCaptureCommand } from '../../src/cli/commands/capture.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { main } from '../../src/cli/main.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

let home: string;
const { newPage } = useFixtureBrowser();
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-capture-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(path.join(home, 'profile.json'), JSON.stringify(syntheticProfile({ dummy: true })), { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

/** Runs `apply capture`; `actions` run on the page before each Enter press, then the loop ends. */
async function capture(pathname: string, actions: ((page: Page) => Promise<unknown>)[] = [], args: string[] = []) {
  const url = `${inject('fixtureOrigin')}${pathname}`;
  let page: Page | undefined;
  const queue = [...actions];
  const deps: Partial<CaptureDeps> = {
    resolve: async () => ({ ats: 'greenhouse', jobId: '1', applyUrl: url }),
    acquireLock: async () => async () => undefined,
    launch: async (options) => {
      const browser = await launchBrowser(options);
      page = browser.context.pages()[0];
      return browser;
    },
    reader: () => ({
      next: async () => {
        const action = queue.shift();
        if (action) await action(page!);
        return !!action;
      },
      close: () => undefined,
    }),
    report: () => undefined,
  };
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const code = await main(
    ['capture', url, '--headless', '--json', '--profile', path.join(home, 'profile.json'), ...args],
    out, err, { registry: { ...commandRegistry, capture: createCaptureCommand(deps) } },
  );
  const text = (mock: typeof out) => mock.write.mock.calls.map(([line]) => line).join('');
  return { code, stdout: text(out), stderr: text(err) };
}

const directory = () => path.join(home, 'captures', '127.0.0.1');
const saved = async () => (await readdir(directory())).sort();
const read = (name: string) => readFile(path.join(directory(), name), 'utf8');

describe('apply capture', () => {
  it('[R48] saves a shareable report of an unknown portal, across its frames, with no values', async () => {
    const run = await capture('/unfamiliar/iframe.html', [], ['--report']);
    expect(run.code, run.stderr).toBe(0);
    expect(await saved()).toEqual(['01-report.json']);
    expect((await stat(path.join(directory(), '01-report.json'))).mode & 0o777).toBe(0o600);
    const report = JSON.parse(await read('01-report.json')) as { frames: { origin: string; fields: { label: string; maps: string }[] }[] };
    expect(report).toMatchObject({ host: '127.0.0.1', detection: 'no known application system', accountWall: false });
    expect(report.frames.map(({ origin }) => new URL(origin).hostname)).toEqual(['127.0.0.1', 'localhost']);
    expect(report.frames[1]!.fields).toContainEqual({ label: 'Email address', kind: 'text', required: true, maps: 'contact.email' });
    expect(run.stderr).toContain('Unknown-portal report saved to');
    expect(run.stderr).toContain('2 frame(s), 5 field(s), 3 mapped to the profile.');
  });

  it('saves the filled generic form with no filled values and no scripts', async () => {
    const run = await capture('/generic/form.html', [async (page) => {
      await page.locator('#fullName').fill('Quillfeather Typed');
      await page.locator('#summary').fill('Distinctive summary text');
      await page.locator('#country').selectOption('ca');
      await page.getByRole('radio', { name: 'Yes' }).check();
      await page.getByRole('checkbox', { name: 'I agree to the example terms' }).check();
      await page.locator('#startMonth').fill('04');
      await page.locator('#startYear').fill('2031');
      await page.locator('#skill').fill('Ru');
      await page.getByRole('option', { name: 'Rust' }).click();
      await page.locator('#languages').fill('Tam');
      await page.getByRole('option', { name: 'Tamil' }).click();
      await page.locator('#location').fill('Spring');
      await page.getByRole('option', { name: 'Springfield, Exampleland' }).click();
      await page.locator('#source').click();
      await page.getByRole('option', { name: 'Employee referral' }).click();
      await page.locator('#resume').setInputFiles({ name: 'quill-resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
      await page.locator('#resume-name:not(:empty)').waitFor();
    }]);
    expect(run.code, run.stderr).toBe(0);
    expect(await saved()).toEqual(['01-form.frame-1.html', '01-form.html']);
    expect((await stat(path.join(directory(), '01-form.html'))).mode & 0o777).toBe(0o600);
    const html = await read('01-form.html');
    // Option lists are the page's choices, not filled values; a fixture needs them.
    const outsideLists = html.replace(/<ul [^>]*role="listbox"[^>]*>.*?<\/ul>/gs, '');
    for (const value of ['Quillfeather', 'Distinctive summary', '2031', 'Rust', 'Tamil', 'Springfield', '10.5', 'Employee referral', 'quill-resume']) {
      expect(outsideLists).not.toContain(value);
    }
    expect(html).not.toMatch(/<script|\son\w+=|\schecked|\sselected/i);
    expect(html).toContain('<textarea id="summary" required=""></textarea>');
    expect(html).toContain('<option value="ca">Canada</option>');
    expect(run.stderr).toContain('PII scan: no hits.');
  });

  it('removes scripts, handlers, values and URL query strings, including in frames and templates', async () => {
    const run = await capture('/generic/capture.html', [], ['--once']);
    expect(run.code, run.stderr).toBe(0);
    expect(await saved()).toEqual(['01-capture.frame-1.html', '01-capture.frame-2.html', '01-capture.html']);
    const html = await read('01-capture.html');
    const documents = html + await read('01-capture.frame-1.html') + await read('01-capture.frame-2.html');
    expect(documents).not.toMatch(/secret|<script|\son\w+=|<input\b[^>]*\svalue=/i);
    for (const kept of ['href="/generic/form.html"', 'id="anchor" href=""', 'href="#"', 'srcset="a.png, b.png 2x"',
      'action="/apply"', 'data-url="https://data.invalid/x"', 'data-href="../next"']) {
      expect(html).toContain(kept);
    }
    expect(documents).toContain('<!-- job-applier capture: embedded document -->');
    expect(html).toContain('<img id="inline-image" alt="">');
    const preview = await newPage();
    const remoteRequests = vi.fn();
    await preview.route('http://**/*', async (route) => {
      remoteRequests(route.request().url());
      await route.abort();
    });
    await preview.setContent(html);
    expect(remoteRequests).not.toHaveBeenCalled();
  });

  it('does not reuse the saved browser session', async () => {
    const browser = await launchBrowser({ headless: true });
    const url = inject('fixtureOrigin');
    try {
      await browser.context.addCookies([{
        name: 'saved_session', value: 'fixture-session-value', url, expires: Math.floor(Date.now() / 1000) + 3600,
      }]);
    } finally {
      await browser.close();
    }
    const run = await capture('/generic/capture.html', [async (page) => {
      expect(await page.context().cookies(url)).toEqual([]);
    }]);
    expect(run.code, run.stderr).toBe(0);
  });

  it('sanitizes independently of page-defined DOM methods', async () => {
    const run = await capture('/generic/capture.html', [(page) => page.evaluate(() => {
      const { document } = globalThis as unknown as { document: { implementation: { createHTMLDocument(): unknown } } };
      document.implementation.createHTMLDocument = () => { throw new Error('page override'); };
    })]);
    expect(run.code, run.stderr).toBe(0);
    expect(await read('01-capture.html')).not.toMatch(/secret|<script/i);
  });

  it('captures the remaining tab after the original page closes', async () => {
    const run = await capture('/generic/capture.html', [async (page) => {
      const replacement = await page.context().newPage();
      await replacement.goto(`${inject('fixtureOrigin')}/generic/iframe-embed.html`);
      await page.close();
    }]);
    expect(run.code, run.stderr).toBe(0);
    expect(await saved()).toEqual(['01-iframe-embed.html']);
  });

  it('flags a planted non-reserved email by file, line and pattern only, and numbers reruns on', async () => {
    await capture('/generic/capture.html', [], ['--once']);
    // Built at runtime so this repository's own PII scan stays clean.
    const planted = ['quill', 'quill.io'].join('@');
    const run = await capture('/generic/capture.html', [(page) => page.evaluate((text) => {
      const { document } = globalThis as unknown as { document: { body: { append(node: string): void } } };
      document.body.append(text);
    }, planted)]);
    expect(run.code, run.stderr).toBe(0);
    expect(await saved()).toContain('02-capture.html');
    expect(run.stderr).toMatch(/127\.0\.0\.1\/02-capture\.html:\d+ {2}email/);
    expect(run.stdout + run.stderr).not.toContain(planted);
  });
});
