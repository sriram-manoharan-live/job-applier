/** `apply capture` (R30): sanitized DOM snapshots for fixture authoring. It never clicks or types. */
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { BrowserContext, Page } from 'playwright';
import { launchBrowser } from '../browser/launcher.ts';
import type { CommandOutcome } from '../cli/commands/types.ts';
import { waitForClose } from '../engine/hold.ts';
import { hostBusy, resolveUrl } from '../engine/run.ts';
import { writeFileAtomic } from '../home/atomic.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../home/layout.ts';
import { formatHits, profileValues, scanText, type PiiHit } from '../hygiene/pii.ts';
import { isDryRun, type LoadedProfile } from '../profile/index.ts';
import { resolve } from '../resolve/index.ts';
import { acquireApplicationLock, ApplicationLockBusy, type ReleaseLock } from '../state/index.ts';
import type { RunMode } from '../types.ts';
import { snapshotFrame } from './page-scripts/snapshot.ts';

export interface CaptureOptions {
  headless: boolean;
  once: boolean;
  profile: LoadedProfile;
}

/** `next` resolves true to capture again, false to finish. */
export interface EnterReader {
  next(): Promise<boolean>;
  close(): void;
}

export interface CaptureDeps {
  resolve: typeof resolve;
  acquireLock: (hostname: string, mode: RunMode) => Promise<ReleaseLock>;
  launch: typeof launchBrowser;
  home: () => Promise<HomePaths>;
  waitForClose: typeof waitForClose;
  reader: () => EnterReader;
  /** Capture progress and retry messages. */
  report: (line: string) => void;
}

const prompt = 'Press Enter to capture this page, or q then Enter (Ctrl-D) to finish.\n';

export function enterReader(
  input: NodeJS.ReadableStream = process.stdin,
  output: { write(text: string): unknown } = process.stderr,
): EnterReader {
  const lines = createInterface({ input });
  const iterator = lines[Symbol.asyncIterator]();
  return {
    async next() {
      output.write(prompt);
      const { done, value } = await iterator.next();
      return !done && String(value).trim().toLowerCase() !== 'q';
    },
    close: () => lines.close(),
  };
}

const defaults: CaptureDeps = {
  resolve, waitForClose,
  acquireLock: acquireApplicationLock,
  launch: launchBrowser,
  home: () => ensureHome(resolveHomeRoot()),
  reader: () => enterReader(),
  report: (line) => { process.stderr.write(`${line}\n`); },
};

const refused = 'capture runs only with the dummy profile (dry-run). ' +
  'Pass --profile with a profile that has "dummy": true.';
const ended = 'The browser was closed or the run was interrupted before anything was captured.';

const messageOf = (error: unknown) => error instanceof Error ? error.message : 'unexpected capture error';
const failure = (message: string): CommandOutcome => ({ kind: 'error', step: 'capture', message });

/** The last path segment as a file-name part. */
export function slugOf(address: string): string {
  const segment = URL.parse(address)?.pathname.split('/').filter(Boolean).at(-1) ?? '';
  const slug = segment.toLowerCase().replace(/\.html?$/, '').replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  return slug.replace(/^-+|-+$/g, '') || 'page';
}

/** Numbering carries on after earlier captures, so a rerun never overwrites one. */
export function nextNumber(names: readonly string[]): number {
  let highest = 0;
  for (const name of names) {
    highest = Math.max(highest, Number(/^(\d+)-/.exec(name)?.[1] ?? 0));
  }
  return highest + 1;
}

interface Session {
  deps: CaptureDeps;
  root: string;
  host: string;
  values: string[];
  files: string[];
  hits: PiiHit[];
}

async function readDocuments(session: Session, page: Page): Promise<string[]> {
  const main = page.mainFrame();
  const documents = [await snapshotFrame(main)];
  for (const frame of page.frames()) {
    if (frame === main || ['', 'about:blank'].includes(frame.url())) continue;
    // A frame that navigated or detached mid-capture is left out rather than losing the page.
    const html = await snapshotFrame(frame).catch(() => undefined);
    if (html === undefined) session.deps.report('Skipped a frame that could not be read.');
    else documents.push(html);
  }
  return documents;
}

async function save(session: Session, documents: string[], slug: string): Promise<void> {
  const directory = path.join(session.root, session.host);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const number = String(nextNumber(await readdir(directory))).padStart(2, '0');
  const stem = `${number}-${slug}`;
  for (const [index, html] of documents.entries()) {
    const name = index ? `${stem}.frame-${index}.html` : `${stem}.html`;
    const file = path.join(session.host, name);
    const target = path.join(directory, name);
    await writeFileAtomic(target, html);
    session.files.push(target);
    session.hits.push(...scanText(html, { file, extraValues: session.values }));
    session.deps.report(`Saved ${file}`);
  }
}

function summary(session: Session): string {
  const lines = session.files.length
    ? [`Captured ${session.files.length} file(s):`, ...session.files.map((file) => `  ${file}`)]
    : ['Nothing was captured.'];
  if (session.hits.length) {
    lines.push('PII scan hits (fix before committing a fixture):', formatHits(session.hits));
  } else if (session.files.length) lines.push('PII scan: no hits.');
  return lines.join('\n');
}

async function browse(
  session: Session, options: CaptureOptions, context: BrowserContext, page: Page, url: string,
): Promise<CommandOutcome> {
  let over = false;
  const closed = session.deps.waitForClose(context, page).then(() => { over = true; return false as const; });
  const unlessClosed = <T>(work: Promise<T>) => Promise.race([work, closed]);
  await unlessClosed(page.goto(url));
  // Single-page applications render after `load`; a busy page is captured as it is.
  await unlessClosed(page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined));
  // The candidate may have been moved to a new tab by the page.
  const captureCurrent = async () => {
    const current = context.pages().at(-1) ?? page;
    const slug = slugOf(current.url());
    const documents = await unlessClosed(readDocuments(session, current));
    // Once local writes start, finish reporting them before releasing the host lock.
    if (documents) await save(session, documents, slug);
  };
  if (options.once) {
    try {
      if (!over) await captureCurrent();
    } catch (error) {
      const message = messageOf(error);
      // A frame write can fail after the main document has already been saved and scanned.
      return failure(session.files.length ? `${message}\n${summary(session)}` : message);
    }
  } else if (!over) {
    const reader = session.deps.reader();
    try {
      while (!over && await unlessClosed(reader.next())) {
        try {
          await captureCurrent();
        } catch {
          // The page may have been navigating; the candidate can press Enter again.
          session.deps.report('Capture failed. Press Enter to try again.');
        }
      }
    } finally {
      reader.close();
    }
  }
  if (over && !session.files.length) return failure(ended);
  return { kind: 'review', step: 'capture', message: summary(session) };
}

export async function capture(
  url: string, options: CaptureOptions, overrides: Partial<CaptureDeps> = {},
): Promise<CommandOutcome> {
  // Checked before anything touches the network: real-profile pages must never become fixtures.
  if (!isDryRun(options.profile)) return failure(refused);
  const deps = { ...defaults, ...overrides };
  const target = await resolveUrl(url, deps);
  if ('kind' in target) return target;
  const host = new URL(target.applyUrl).hostname;
  let release: ReleaseLock;
  try {
    release = await deps.acquireLock(host, 'dry-run');
  } catch (error) {
    if (!(error instanceof ApplicationLockBusy)) throw error;
    return failure(hostBusy);
  }
  let browser: Awaited<ReturnType<CaptureDeps['launch']>> | undefined;
  let outcome: CommandOutcome;
  try {
    const { captures } = await deps.home();
    const session: Session = {
      deps, root: captures, host,
      values: profileValues(options.profile), files: [], hits: [],
    };
    browser = await deps.launch({ headless: options.headless, handleSignals: false, temporaryProfile: true });
    const page = browser.context.pages()[0] ?? await browser.context.newPage();
    outcome = await browse(session, options, browser.context, page, target.applyUrl);
  } catch (error) {
    outcome = failure(messageOf(error));
  }
  try {
    try {
      await browser?.close();
    } finally {
      await release();
    }
  } catch (error) {
    outcome.message = [outcome.message, `Cleanup failed: ${messageOf(error)}`].filter(Boolean).join('\n');
  }
  return outcome;
}
