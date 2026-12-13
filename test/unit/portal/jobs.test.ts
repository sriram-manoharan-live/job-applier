import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { CLI, JobRunner } from '../../../src/portal/jobs.ts';
import { fakeChild } from './helpers.ts';

describe('JobRunner', () => {
  it('runs the CLI with this Node and reports the result status once it ends', async () => {
    const { child, finish } = fakeChild();
    const spawn = vi.fn(() => child);
    const done = vi.fn(async () => undefined);
    const runner = new JobRunner({ spawn });
    const job = runner.start('a'.repeat(64), ['resume', 'x'], done);
    expect(spawn).toHaveBeenCalledWith(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'resume', 'x']);
    expect(job).toEqual({ appId: 'a'.repeat(64), kind: 'resume', state: 'running' });
    expect(runner.busy).toBe(true);
    expect(() => runner.start('b', [])).toThrow('Another application is already running');
    child.stdout.write('progress\n');
    finish(0, '{"status":"review","appId":"x"}\n');
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect(runner.current).toEqual({ appId: 'a'.repeat(64), kind: 'resume', state: 'finished', exitCode: 0, status: 'review' });
    expect(runner.busy).toBe(false);
  });

  it('reports a failure without a status when the output is not a result', async () => {
    const { child, finish } = fakeChild();
    const runner = new JobRunner({ command: 'node', prefix: [], spawn: () => child });
    runner.start('a', []);
    finish(null, 'not json');
    expect(runner.current).toEqual({ appId: 'a', kind: 'resume', state: 'finished', exitCode: 1 });
  });

  it('ignores a status that is not a string', () => {
    const { child, finish } = fakeChild();
    const runner = new JobRunner({ spawn: () => child });
    runner.start('a', []);
    finish(1, '{"status":3}\n');
    expect(runner.current).toEqual({ appId: 'a', kind: 'resume', state: 'finished', exitCode: 1 });
  });

  it('keeps the tail of a long output, where the result line is', () => {
    const { child, finish } = fakeChild();
    const runner = new JobRunner({ spawn: () => child });
    runner.start('a', []);
    child.stdout.write('{"status":"early"}\n');
    child.stdout.write(`${'x'.repeat(70 * 1024)}\n`);
    finish(0, '{"status":"review"}\n');
    expect(runner.current).toEqual({ appId: 'a', kind: 'resume', state: 'finished', exitCode: 0, status: 'review' });
  });

  it('stops a running job and waits for its cleanup; stopping when idle does nothing', async () => {
    const { child } = fakeChild();
    await new JobRunner({ spawn: () => child }).stop();
    const runner = new JobRunner({ spawn: () => child });
    const done = vi.fn(async () => undefined);
    runner.start('a', [], done);
    await runner.stop();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(done).toHaveBeenCalledOnce();
    expect(runner.current).toEqual({ appId: 'a', kind: 'resume', state: 'finished', exitCode: 1 });
    await runner.stop();
    expect(child.kill).toHaveBeenCalledOnce();
    // A stopped runner starts nothing more.
    expect(() => runner.start('b', [])).toThrow('The portal is closing');
    expect(runner.current?.appId).toBe('a');
  });

  it('finishes once when the process cannot start, and survives a failing cleanup', async () => {
    const child = Object.assign(new EventEmitter(), { stdout: null, kill: () => true });
    const done = vi.fn(async () => { throw new Error('cleanup'); });
    const runner = new JobRunner({ spawn: () => child });
    runner.start('a', [], done);
    child.emit('error', new Error('ENOENT'));
    child.emit('close', 0);
    expect(runner.current).toMatchObject({ state: 'finished', exitCode: 1 });
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce(), { timeout: 10_000 });
  });

  it('finishes when spawning throws', () => {
    const runner = new JobRunner({ spawn: () => { throw new Error('EAGAIN'); } });
    expect(runner.start('a', [])).toEqual({ appId: 'a', kind: 'resume', state: 'finished', exitCode: 1 });
  });

  it('spawns a real process by default', async () => {
    const runner = new JobRunner({ prefix: ['-e', 'console.log(JSON.stringify({ status: "review" }))'] });
    runner.start('a', []);
    await vi.waitFor(() => expect(runner.current).toMatchObject({ state: 'finished', exitCode: 0, status: 'review' }), { timeout: 10_000 });
  });
});
