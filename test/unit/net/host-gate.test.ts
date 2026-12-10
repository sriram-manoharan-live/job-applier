import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostGate } from "../../../src/net/index.ts";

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
    const gate = createHostGate({ minIntervalMs: 100 });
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
    const gate = createHostGate({ minIntervalMs: 0 });
    gate.defer("a", 3000);
    gate.defer("a", 1000);
    const run = gate.run("a", async () => Date.now());
    await vi.advanceTimersByTimeAsync(3000);
    await expect(run).resolves.toBe(3000);
  });
});
