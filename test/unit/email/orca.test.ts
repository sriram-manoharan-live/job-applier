import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createOrcaGmailClient } from "../../../src/email/orca.ts";

const fakeOrca = resolve("test/fixtures/orca/fake-orca");

describe("createOrcaGmailClient", () => {
  it("searches and reads through the injected executable", async () => {
    const client = createOrcaGmailClient(fakeOrca);
    const refs = await client.search("from:(verify@ats.example) newer_than:1d");
    expect(refs).toEqual(["gmail:thread:synthetic-1"]);
    expect(await client.read(refs[0] ?? "")).toEqual([{
      ref: "gmail:thread:synthetic-1",
      sender: "verify@ats.example",
      subject: "Your sign-in code",
      receivedAt: "2026-12-09T12:00:00.000Z",
      body: "Your verification code is: 482691",
    }]);
    await expect(client.search("wrong-query")).rejects.toThrow(
      "Orca Gmail command failed",
    );
    await expect(client.read("gmail:thread:wrong")).rejects.toThrow(
      "Orca Gmail command failed",
    );
  });

  it("rejects process failures with a generic error", async () => {
    const malformed = createOrcaGmailClient("/does/not/exist");
    await expect(malformed.search("query")).rejects.toThrow(
      "Orca Gmail command failed",
    );
    await expect(malformed.read("ref")).rejects.toThrow(
      "Orca Gmail command failed",
    );
  });

  it("passes a distinct argument vector to execFile and normalizes JSON shapes", async () => {
    const outputs = [
      '{"threads":[{}, {"id":"gmail:msg:id"}, {"ref":"gmail:msg:ref"}]}',
      '{"messages":[{"from":"verify@ats.example","subject":"Code","date":"2026-12-09T12:00:00Z","text":"Your verification code is: 482691"}]}',
    ];
    const calls: Array<{ executable: string; args: readonly string[]; shell?: boolean; timeout?: number }> = [];
    const fakeExec = ((executable: string, args: readonly string[], options: { shell?: boolean; timeout?: number }, callback: (error: Error | null, stdout: string) => void) => {
      calls.push({ executable, args, shell: options.shell, timeout: options.timeout });
      callback(null, outputs.shift() ?? "not json");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("from:(verify@ats.example) newer_than:1d")).toEqual([
      "gmail:msg:id",
      "gmail:msg:ref",
    ]);
    expect(await client.read("gmail:msg:id")).toEqual([{
      ref: "gmail:msg:id",
      sender: "verify@ats.example",
      subject: "Code",
      receivedAt: "2026-12-09T12:00:00.000Z",
      body: "Your verification code is: 482691",
    }]);
    expect(calls).toEqual([
      {
        executable: "fake-orca",
        args: ["gmail", "search", "from:(verify@ats.example) newer_than:1d", "--json"],
        shell: undefined,
        timeout: 15_000,
      },
      {
        executable: "fake-orca",
        args: ["gmail", "read", "gmail:msg:id", "--json"],
        shell: undefined,
        timeout: 15_000,
      },
    ]);
  });

  it("returns empty data for invalid JSON and incomplete records", async () => {
    const outputs = ["not json", "{}"];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual([]);
    expect(await client.read("ref")).toEqual([]);
  });

  it("reads the first nested message and ignores malformed rows", async () => {
    const outputs = [
      '{"messages":[{"id":"gmail:msg:one"}, "invalid"]}',
      '{"result":{"messages":["invalid",{"from":"verify@ats.example","subject":"Code","internalDate":"2026-12-09T12:00:00Z","snippet":"text"}]}}',
    ];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual(["gmail:msg:one"]);
    expect(await client.read("ref")).toEqual([{
      ref: "ref",
      sender: "verify@ats.example",
      subject: "Code",
      receivedAt: "2026-12-09T12:00:00.000Z",
      body: "text",
    }]);
  });

  it("supports messages as search rows and returns an empty array for an empty read", async () => {
    const outputs = [
      '{"messages":[{"ref":"gmail:msg:message"}]}',
      '{"messages":[]}',
    ];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual(["gmail:msg:message"]);
    expect(await client.read("gmail:msg:message")).toEqual([]);
  });

  it("returns an empty list for a valid search response without rows", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual([]);
  });

  it("normalizes a display-name sender to the configured email address", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, '{"ref":"gmail:thread:synthetic","subject":"Code","messages":[{"from":"ATS Support <verify@ats.example>","at":"2026-12-09T12:00:00Z","body":"Your verification code is: 482691"}]}');
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.read("gmail:msg:formatted")).toMatchObject([{
      sender: "verify@ats.example",
      receivedAt: "2026-12-09T12:00:00.000Z",
    }]);
  });

  it("normalizes Orca timestamps in ISO, epoch-seconds, and epoch-milliseconds form", async () => {
    const rows = [
      { from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "text" },
      { from: "verify@ats.example", subject: "Code", at: 1_796_817_600, body: "text" },
      { from: "verify@ats.example", subject: "Code", internalDate: "1796817600000", body: "text" },
      { from: "verify@ats.example", subject: "Code", at: 1e99, body: "invalid epoch" },
      { from: "verify@ats.example", subject: "Code", at: "not a timestamp", body: "invalid date" },
    ];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ subject: "Code", messages: rows }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    const messages = await client.read("gmail:thread:timestamps");
    expect(messages).toHaveLength(3);
    expect(messages[0]?.receivedAt).toBe("2026-12-09T12:00:00.000Z");
    expect(messages[1]?.receivedAt).toBe("2026-12-09T12:00:00.000Z");
    expect(messages[2]?.receivedAt).toBe("2026-12-09T12:00:00.000Z");
  });

  it("does not leak process error details for failed or timed-out commands", async () => {
    const diagnostics = "PRIVATE-ORCA-DETAIL";
    const failures = [
      Object.assign(new Error("command failed"), {
        code: "EFAIL",
        stderr: diagnostics,
      }),
      Object.assign(new Error("command timed out"), {
        code: "ETIMEDOUT",
        killed: true,
        stderr: diagnostics,
      }),
    ];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(failures.shift() ?? null, diagnostics);
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    const searchError = await client.search("query").then(
      () => undefined,
      (error: Error) => error,
    );
    const readError = await client.read("ref").then(
      () => undefined,
      (error: Error) => error,
    );
    expect(searchError?.message).toBe("Orca Gmail command failed");
    expect(readError?.message).toBe("Orca Gmail command failed");
    expect(JSON.stringify([searchError, readError])).not.toContain(diagnostics);
  });

  it("does not choose an allowlisted address from a multi-address sender string", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, '{"subject":"Code","messages":[{"from":"Support <verify@ats.example>, Attacker <evil@ats.example>","at":"2026-12-09T12:00:00Z","body":"Your verification code is: 482691"}]}');
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.read("gmail:thread:multiple-senders")).toMatchObject([
      { sender: "Support <verify@ats.example>, Attacker <evil@ats.example>" },
    ]);
  });

  it("clamps an invalid or oversized command timeout", async () => {
    const timeouts: number[] = [];
    const fakeExec = ((_: string, __: readonly string[], options: { timeout?: number }, callback: (error: Error | null, stdout: string) => void) => {
      timeouts.push(options.timeout ?? 0);
      callback(null, '{"threads":[]}');
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    await client.search("query", -5);
    await client.search("query", 30_000);
    expect(timeouts).toEqual([1, 15_000]);
  });
});
