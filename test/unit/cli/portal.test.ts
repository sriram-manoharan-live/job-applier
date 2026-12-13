import { rm } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createPortalCommand, openUrl, portalCommand, untilSignal } from '../../../src/cli/commands/portal.ts';
import { main } from '../../../src/cli/main.ts';
import { send, seedHome, type Seeded } from '../portal/helpers.ts';

let seeded: Seeded | undefined;
afterEach(async () => {
  if (seeded) await rm(seeded.home.root, { recursive: true, force: true });
  seeded = undefined;
});

async function apply(argv: string[], deps: Parameters<typeof createPortalCommand>[0]) {
  seeded = await seedHome();
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const home = seeded.home;
  const code = await main([...argv, '--profile', seeded.profilePath], out, err, {
    start: async () => undefined,
    registry: { ...commandRegistry, portal: createPortalCommand({ home: async () => home, ...deps }) },
  });
  return { code, stderr: err.write.mock.calls.map(([text]) => text as string).join('') };
}

describe('apply portal', () => {
  it('starts the portal, prints and opens its link, and stops it on interrupt', async () => {
    let stop!: () => void;
    const opened: string[] = [];
    let url = '';
    const run = apply(['portal'], {
      open: async (link) => {
        opened.push(link);
        url = link;
      },
      stopped: () => new Promise<void>((resolve) => { stop = resolve; }),
    });
    await vi.waitFor(() => expect(url).not.toBe(''), { timeout: 30_000 });
    const { port } = new URL(url);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]{43}$/);
    expect((await send(Number(port), { path: '/api/applications' })).status).toBe(401);
    stop();
    const { code, stderr } = await run;
    expect(code).toBe(0);
    expect(opened).toEqual([url]);
    expect(stderr).toContain(`Portal running at ${url}`);
    // The request log goes to stderr and names the route, never the token.
    expect(stderr).toContain('GET unmatched 401');
    await expect(send(Number(port), { path: '/' })).rejects.toThrow();
  });

  it('does not open a browser with --no-open, and says so when one cannot be opened', async () => {
    const open = vi.fn(async () => undefined);
    const quiet = await apply(['portal', '--no-open'], { open, stopped: async () => undefined });
    expect(quiet.code).toBe(0);
    expect(open).not.toHaveBeenCalled();
    await rm(seeded!.home.root, { recursive: true, force: true });
    const failing = await apply(['portal'], { open: async () => { throw new Error('no display'); }, stopped: async () => undefined });
    expect(failing.stderr).toContain('Could not open a browser: open the address above.');
  });

  it('passes --headless on to the portal', async () => {
    const start = vi.fn(async () => ({ url: 'http://127.0.0.1:1/?token=t', origin: '', port: 1, close: async () => undefined }));
    await apply(['portal', '--no-open', '--headless'], { start, stopped: async () => undefined });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ headless: true, mode: 'dry-run' }));
  });

  it('is registered, and refuses arguments and --no-open elsewhere', async () => {
    expect(commandRegistry.portal).toBe(portalCommand);
    expect((await apply(['portal', 'extra'], {})).stderr).toContain('portal does not accept positional arguments');
    await rm(seeded!.home.root, { recursive: true, force: true });
    expect((await apply(['list', '--no-open'], {})).stderr).toContain('--no-open is only valid with portal');
  });
});

describe('defaults', () => {
  it('serves the home JOB_APPLIER_HOME names', async () => {
    seeded = await seedHome();
    vi.stubEnv('JOB_APPLIER_HOME', seeded.home.root);
    const start = vi.fn(async () => ({ url: 'http://127.0.0.1:1/?token=t', origin: '', port: 1, close: async () => undefined }));
    const out = { write: vi.fn() };
    const err = { write: vi.fn() };
    try {
      await main(['portal', '--no-open', '--profile', seeded.profilePath], out, err, {
        start: async () => undefined,
        registry: { ...commandRegistry, portal: createPortalCommand({ start, stopped: async () => undefined }) },
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ home: expect.objectContaining({ root: seeded.home.root }) }));
  });
});

describe('openUrl', () => {
  it('opens the link with the platform opener, the URL as one argument', async () => {
    const exec = vi.fn(async () => undefined);
    await openUrl('http://127.0.0.1:1/?token=a;b', 'darwin', exec);
    await openUrl('http://127.0.0.1:1/', 'linux', exec);
    expect(exec.mock.calls).toEqual([['open', ['http://127.0.0.1:1/?token=a;b']], ['xdg-open', ['http://127.0.0.1:1/']]]);
    await expect(openUrl('x', 'win32', exec)).rejects.toThrow('cannot open a browser on win32');
  });

});

describe('untilSignal', () => {
  it('settles on the first interrupt and stops listening', async () => {
    const before = process.listenerCount('SIGHUP');
    const waiting = untilSignal();
    expect(process.listenerCount('SIGHUP')).toBe(before + 1);
    process.emit('SIGHUP', 'SIGHUP');
    await waiting;
    expect(process.listenerCount('SIGHUP')).toBe(before);
  });
});
