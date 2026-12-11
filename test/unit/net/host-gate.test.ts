import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHostGate,
  HostHeldError,
  systemClock,
} from "../../../src/net/index.ts";

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createHostGate", () => {
  it("spaces same-host tasks and leaves other hosts alone", async () => {
    const gate = createHostGate();
    const starts: [string, number][] = [];
    const mark = (host: string) =>
      gate.run(host, async () => void starts.push([host, Date.now()]));
    const all = Promise.all([mark("a"), mark("a"), mark("b"), mark("a")]);
    await vi.advanceTimersByTimeAsync(10_000);
    await all;
    expect(starts).toEqual([
      ["a", 0],
      ["b", 0],
      ["a", 2000],
      ["a", 4000],
    ]);
  });

  it("serializes: the next task waits for the previous one to settle", async () => {
    const gate = createHostGate();
    let release = (): void => {};
    const slow = gate.run(
      "a",
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const next = vi.fn(async () => Date.now());
    const second = gate.run("a", next);
    await vi.advanceTimersByTimeAsync(5000);
    expect(next).not.toHaveBeenCalled();
    release();
    await slow;
    await expect(second).resolves.toBe(5000);
  });

  it("keeps going after a task fails", async () => {
    const gate = createHostGate();
    const failed = expect(
      gate.run("a", () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    const second = gate.run("a", async () => Date.now());
    await vi.advanceTimersByTimeAsync(2000);
    await failed;
    await expect(second).resolves.toBe(2000);
  });

  it("defer holds a host back and never shortens an earlier hold", async () => {
    const gate = createHostGate();
    gate.defer("a", 3000);
    gate.defer("a", 1000);
    const run = gate.run("a", async () => Date.now());
    await vi.advanceTimersByTimeAsync(3000);
    await expect(run).resolves.toBe(3000);
  });

  it("rejects rather than wait past maxWaitMs, leaving the queue usable", async () => {
    const gate = createHostGate();
    gate.defer("a", 5000);
    const task = vi.fn(async () => Date.now());
    await expect(gate.run("a", task, { maxWaitMs: 4999 })).rejects.toEqual(
      expect.objectContaining({
        name: "HostHeldError",
        host: "a",
        waitMs: 5000,
      }),
    );
    expect(task).not.toHaveBeenCalled();
    const ok = gate.run("a", task, { maxWaitMs: 5000 });
    await vi.advanceTimersByTimeAsync(5000);
    await expect(ok).resolves.toBe(5000);
    expect(new HostHeldError("h", 1)).toBeInstanceOf(Error);
  });

  it("drops a task at once when aborted mid-wait, without using a start", async () => {
    const gate = createHostGate();
    gate.defer("a", 10_000);
    const controller = new AbortController();
    const task = vi.fn(async () => Date.now());
    const dropped = gate.run("a", task, { signal: controller.signal });
    const after = gate.run("a", task);
    await vi.advanceTimersByTimeAsync(3000);
    controller.abort(new Error("stop"));
    await expect(dropped).rejects.toThrow("stop");
    expect(Date.now()).toBe(3000);
    await vi.advanceTimersByTimeAsync(7000);
    await expect(after).resolves.toBe(10_000);
    expect(task).toHaveBeenCalledTimes(1);
  });
});

describe("createHostGate limits", () => {
  it.each([0, 1999, NaN, Infinity])(
    "rejects a minimum interval of %s",
    (minIntervalMs) => {
      expect(() => createHostGate({ minIntervalMs })).toThrow(/minIntervalMs/);
    },
  );

  it("does not count ordinary spacing against maxWaitMs", async () => {
    const gate = createHostGate();
    await gate.run("a", async () => undefined);
    const next = gate.run("a", async () => Date.now(), { maxWaitMs: 1000 });
    await vi.advanceTimersByTimeAsync(2000);
    await expect(next).resolves.toBe(2000);
  });

  it("rejects a task aborted behind a running one at once", async () => {
    const gate = createHostGate();
    let release = (): void => {};
    const slow = gate.run(
      "a",
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const controller = new AbortController();
    const task = vi.fn(async () => Date.now());
    const queued = gate.run("a", task, { signal: controller.signal });
    const rejected = expect(queued).rejects.toThrow("gone");
    controller.abort(new Error("gone"));
    await rejected;
    await expect(
      gate.run("a", task, { signal: controller.signal }),
    ).rejects.toThrow("gone");
    release();
    await slow;
    expect(task).not.toHaveBeenCalled();
  });
});

describe("createHostGate long waits", () => {
  it("does not fire early past the timer maximum", async () => {
    const gate = createHostGate();
    gate.defer("a", 3_000_000_000);
    const run = gate.run("a", async () => Date.now());
    await vi.advanceTimersByTimeAsync(3_000_000_000);
    await expect(run).resolves.toBe(3_000_000_000);
  });
});

describe("systemClock.sleep", () => {
  it("resolves after the delay", async () => {
    const signal = new AbortController().signal;
    const slept = systemClock.sleep(500, signal);
    await vi.advanceTimersByTimeAsync(500);
    await expect(slept).resolves.toBeUndefined();
    const bare = systemClock.sleep(0);
    await vi.advanceTimersByTimeAsync(0);
    await expect(bare).resolves.toBeUndefined();
  });

  it("rejects with the reason when aborted, before or during the wait", async () => {
    const controller = new AbortController();
    const during = systemClock.sleep(500, controller.signal);
    controller.abort(new Error("early"));
    await expect(during).rejects.toThrow("early");
    await expect(systemClock.sleep(500, controller.signal)).rejects.toThrow(
      "early",
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
