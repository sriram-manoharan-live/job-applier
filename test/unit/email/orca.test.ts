import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createOrcaGmailClient } from "../../../src/email/orca.ts";

const fakeOrca = resolve("test/fixtures/orca/fake-orca");

describe("createOrcaGmailClient", () => {
  it("searches and reads through the injected executable", async () => {
    const client = createOrcaGmailClient(fakeOrca);
    const refs = await client.search("from:(verify@ats.example) newer_than:1d");
    expect(refs).toEqual(["gmail:msg:synthetic-1"]);
    expect(await client.read(refs[0] ?? "")).toEqual({
      ref: "gmail:msg:synthetic-1",
      sender: "verify@ats.example",
      subject: "Your sign-in code",
      receivedAt: "2026-12-09T12:00:00.000Z",
      body: "Your verification code is: 482691",
    });
  });

  it("returns empty results for malformed JSON and missing message fields", async () => {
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
    const calls: Array<{ executable: string; args: readonly string[]; shell?: boolean }> = [];
    const fakeExec = ((executable: string, args: readonly string[], options: { shell?: boolean }, callback: (error: Error | null, stdout: string) => void) => {
      calls.push({ executable, args, shell: options.shell });
      callback(null, outputs.shift() ?? "not json");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("from:(verify@ats.example) newer_than:1d")).toEqual([
      "gmail:msg:id",
      "gmail:msg:ref",
    ]);
    expect(await client.read("gmail:msg:id")).toEqual({
      ref: "gmail:msg:id",
      sender: "verify@ats.example",
      subject: "Code",
      receivedAt: "2026-12-09T12:00:00Z",
      body: "Your verification code is: 482691",
    });
    expect(calls).toEqual([
      {
        executable: "fake-orca",
        args: ["gmail", "search", "from:(verify@ats.example) newer_than:1d", "--json"],
        shell: undefined,
      },
      {
        executable: "fake-orca",
        args: ["gmail", "read", "gmail:msg:id", "--json"],
        shell: undefined,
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
    expect(await client.read("ref")).toBeUndefined();
  });

  it("reads the first nested message and ignores malformed rows", async () => {
    const outputs = [
      '{"messages":[{"id":"gmail:msg:one"}, "invalid"]}',
      '{"result":{"messages":[{"from":"verify@ats.example","subject":"Code","internalDate":"2026-12-09T12:00:00Z","snippet":"text"}]}}',
    ];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual(["gmail:msg:one"]);
    expect(await client.read("ref")).toEqual({
      ref: "ref",
      sender: "verify@ats.example",
      subject: "Code",
      receivedAt: "2026-12-09T12:00:00Z",
      body: "text",
    });
  });

  it("supports messages as search rows and returns undefined for an empty read", async () => {
    const outputs = [
      '{"messages":[{"ref":"gmail:msg:message"}]}',
      '{"messages":[]}',
    ];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual(["gmail:msg:message"]);
    expect(await client.read("gmail:msg:message")).toBeUndefined();
  });

  it("returns an empty list for a valid search response without rows", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual([]);
  });
});
