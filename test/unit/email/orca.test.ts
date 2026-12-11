import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createOrcaGmailClient } from "../../../src/email/orca.ts";

const fakeOrca = resolve("test/fixtures/orca/fake-orca");

describe("createOrcaGmailClient", () => {
  it("searches and reads through the injected executable", async () => {
    const client = createOrcaGmailClient(fakeOrca);
    expect(client.partialMessagesFor?.("missing")).toEqual([]);
    const refs = await client.search("from:(verify@ats.example) newer_than:1d");
    expect(refs).toEqual(["gmail:thread:synthetic-1"]);
    expect(await client.read(refs[0] ?? "")).toEqual([{
      ref: "gmail:thread:synthetic-1",
      sender: "verify@ats.example",
      subject: "Your sign-in code",
      receivedAt: "2026-12-09T12:00:00.000Z",
      body: "Your verification code is: 482691",
      subjectIsExact: false,
      authenticatedSender: "verify@ats.example",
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
      '{"messages":[{"from":"verify@ats.example","subject":"Code","date":"2026-12-09T12:00:00Z","internalDate":"2026-12-09T12:00:00Z","text":"Your verification code is: 482691"}]}',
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
      complete: false,
      subjectIsExact: true,
    }]);
    expect(calls).toEqual([
      {
        executable: "fake-orca",
        args: ["gmail", "search", "from:(verify@ats.example) newer_than:1d", "--limit", "50", "--json"],
        shell: undefined,
        timeout: 14_000,
      },
      {
        executable: "fake-orca",
        args: ["gmail", "read", "gmail:msg:id", "--json"],
        shell: undefined,
        timeout: 14_000,
      },
    ]);
  });

  it("returns empty data for invalid JSON and incomplete records", async () => {
    const outputs = ["not json", "not json", "{}"];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual([]);
    expect(await client.read("ref")).toEqual([]);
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
      complete: false,
      subjectIsExact: true,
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

  it("preserves message-scoped sender authentication and link metadata", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ messages: [{
        from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Continue here:",
        authenticatedSender: "verify@ats.example", links: [
          { text: "Verify", href: "https://ats.example/verify" },
          { url: "https://ats.example/continue" },
          { href: "https://ats.example/approve" },
          "https://ats.example/plain",
          {}, 4,
        ],
      }] }));
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec).read("gmail:msg:metadata")).toMatchObject([{
      authenticatedSender: "verify@ats.example",
      links: [
        { url: "https://ats.example/verify", text: "Verify" },
        { url: "https://ats.example/continue" },
        { url: "https://ats.example/approve" },
        { url: "https://ats.example/plain" },
      ],
    }]);
  });

  it("does not treat text fallback plus structured links as a complete body", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ messages: [{
        from: "verify@ats.example", at: "2026-12-09T12:00:00Z",
        text: "Your verification code is: 482691", links: [{ url: "https://ats.example/verify" }],
      }] }));
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec).read("gmail:msg:fallback"))
      .toMatchObject([{ complete: false, body: "Your verification code is: 482691" }]);
  });

  it("replaces a partial row with a later complete duplicate", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ messages: [
        { ref: "gmail:msg:dup", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", snippet: "Your verification" },
        { ref: "gmail:msg:dup", from: "verify@ats.example", authenticatedSender: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Your verification code is: 123456" },
      ] }));
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec).read("gmail:thread:dup")).toMatchObject([{
      ref: "gmail:msg:dup",
      body: "Your verification code is: 123456",
      authenticatedSender: "verify@ats.example",
    }]);
  });

  it("normalizes Orca timestamps in ISO, epoch-seconds, and epoch-milliseconds form", async () => {
    const rows = [
      { ref: "msg-1", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "text" },
      { ref: "msg-2", from: "verify@ats.example", subject: "Code", at: 1_796_817_600, body: "text" },
      { ref: "msg-3", from: "verify@ats.example", subject: "Code", internalDate: "1796817600000", body: "text" },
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

  it("rejects a bare address before a display-name mailbox and prefers receipt time", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ subject: "Code", messages: [
        { ref: "msg-1", from: "other@ats.example, Support <verify@ats.example>", at: "2026-12-09T12:00:00Z", body: "Your verification code is: 482691" },
        { ref: "msg-2", from: "verify@ats.example", subject: "Code", date: "2026-12-09T12:00:00Z", internalDate: "2026-12-08T12:00:00Z", body: "text" },
      ] }));
    }) as unknown as typeof execFile;
    const messages = await createOrcaGmailClient("fake-orca", fakeExec).read("thread");
    expect(messages[0]?.sender).toBe("other@ats.example, Support <verify@ats.example>");
    expect(messages[1]?.receivedAt).toBe("2026-12-08T12:00:00.000Z");
  });

  it("follows search pages and thread offsets", async () => {
    const outputs = [
      '{"threads":[{"ref":"thread:first"}],"nextPageToken":"page-2"}',
      '{"threads":[{"ref":"thread:second"}],"nextPageToken":"page-2"}',
      '{"subject":"Code","messages":[{"ref":"message:1","from":"verify@ats.example","at":"2026-12-09T12:00:00Z","body":"older message"}],"nextOffset":20}',
      '{"subject":"Code","messages":[{"ref":"message:2","from":"verify@ats.example","at":"2026-12-09T12:00:00Z","body":"Your verification code is: 482691"}],"nextOffset":20}',
    ];
    const argsSeen: string[][] = [];
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      argsSeen.push([...args]);
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query")).toEqual(["thread:first", "thread:second"]);
    expect(await client.read("thread:first")).toMatchObject([
      { ref: "message:1", body: "older message" },
      { ref: "message:2", body: "Your verification code is: 482691" },
    ]);
    expect(argsSeen[1]).toContain("page-2");
    expect(argsSeen[3]).toContain("20");
  });

  it("uses an index fallback and keeps a complete body over a later partial duplicate", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ subject: "Code", messages: [
        { ref: "", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Complete body" },
        { ref: "thread:0", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "fragment", part: { from: 1, to: 8, of: 20 } },
      ] }));
    }) as unknown as typeof execFile;
    const messages = await createOrcaGmailClient("fake-orca", fakeExec).read("thread");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.body).toBe("Complete body");
  });

  it("preserves each message without an individual ref", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ subject: "Thread", messages: [
        { from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "Your verification code is: 482691" },
        { from: "verify@ats.example", subject: "Reply", at: "2026-12-09T12:00:01Z", body: "A later unrelated reply" },
      ] }));
    }) as unknown as typeof execFile;
    const messages = await createOrcaGmailClient("fake-orca", fakeExec).read("thread");
    expect(messages.map(({ subject }) => subject)).toEqual(["Code", "Reply"]);
  });

  it("preserves code messages without a subject", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ messages: [
        { ref: "message:no-subject", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Your verification code is: 482691" },
      ] }));
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec).read("thread")).toMatchObject([
      { subject: "", body: "Your verification code is: 482691" },
    ]);
  });

  it("assembles contiguous body fragments across read offsets", async () => {
    const body = "Your verification code is: 482691";
    const split = 12;
    const outputs = [
      JSON.stringify({ subject: "Thread", messages: [{ ref: "message:fragment", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: body.slice(0, split), part: { from: 0, to: split, of: body.length } }], nextOffset: 20 }),
      JSON.stringify({ subject: "Thread", messages: [{ ref: "message:fragment", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: body.slice(split), part: { from: String(split), to: String(body.length), of: String(body.length) } }] }),
    ];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec).read("thread")).toMatchObject([{
      body, complete: true,
    }]);
  });

  it("ignores inconsistent and noncontiguous fragments", async () => {
    const body = "Your code is here";
    const outputs = [
      JSON.stringify({ subject: "Thread", messages: [
        { ref: "mismatch", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: body.slice(0, 4), part: { from: 0, to: 4, of: body.length } },
      ], nextOffset: 10 }),
      JSON.stringify({ subject: "Thread", messages: [
        { ref: "mismatch", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: body.slice(4, 8), part: { from: 4, to: 8, of: body.length + 1 } },
      ] }),
      JSON.stringify({ subject: "Thread", messages: [
        { ref: "gap", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: body.slice(0, 4), part: { from: 0, to: 4, of: body.length } },
        { ref: "gap", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: body.slice(5), part: { from: 5, to: body.length, of: body.length } },
        { ref: "invalid", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "bad", part: { from: 2, to: 1, of: 3 } },
      ] }),
      JSON.stringify({ subject: "Thread", messages: [
        { from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: body.slice(0, 4), part: { from: 0, to: 4, of: body.length } },
        { from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: body.slice(4), part: { from: 4, to: body.length, of: body.length } },
      ] }),
    ];
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, outputs.shift() ?? "{}");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.read("mismatch")).toEqual([]);
    expect(await client.read("gap")).toEqual([]);
    expect(await client.read("unref")).toEqual([]);
  });

  it("skips object-valued fragment coordinates without dropping valid messages", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ subject: "Thread", messages: [
        { ref: "bad-fragment", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "bad", part: { from: {}, to: 3, of: 3 } },
        { ref: "valid", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "Your verification code is: 482691" },
      ] }));
    }) as unknown as typeof execFile;
    const messages = await createOrcaGmailClient("fake-orca", fakeExec).read("thread");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.body).toContain("482691");
  });

  it("does not replace a complete message with a later partial duplicate", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ subject: "Thread", messages: [
        { ref: "shared", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "Complete" },
        { ref: "shared", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "fragment", snippet: "fragment" },
      ] }));
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec).read("thread")).toMatchObject([
      { body: "Complete" },
    ]);
  });

  it("stops pagination when the operation deadline expires", async () => {
    let firstPageReturned = false;
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      firstPageReturned = true;
      callback(null, '{"threads":[{"ref":"thread:one"}],"nextPageToken":"page-2"}');
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec, () => firstPageReturned ? 2 : 0).search("query", 1)).toEqual([
      "thread:one",
    ]);
  });

  it("keeps first-page refs when a later search page fails", async () => {
    let call = 0;
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      call += 1;
      if (call === 1) callback(null, '{"threads":[{"ref":"thread:first"}],"nextPageToken":"page-2"}');
      else callback(new Error("later page failed"), "");
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec).search("query")).toEqual([
      "thread:first",
    ]);
  });

  it("refreshes page one and resumes saved search pagination", async () => {
    let call = 0;
    const argsSeen: string[][] = [];
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      argsSeen.push([...args]);
      call += 1;
      if (call === 1) callback(null, JSON.stringify({
        threads: [{ ref: "thread:first" }], nextPageToken: "page-old",
      }));
      else if (call === 2) callback(new Error("page temporarily unavailable"), "");
      else if (call === 3) callback(null, JSON.stringify({
        threads: [{ ref: "thread:new" }], nextPageToken: "page-new",
      }));
      else callback(null, JSON.stringify({ threads: [{ ref: "thread:later" }] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query", 100)).toEqual(["thread:first"]);
    expect(await client.search("query", 100)).toEqual(["thread:new", "thread:later"]);
    expect(argsSeen[0]).not.toContain("--page");
    expect(argsSeen[2]).not.toContain("--page");
    expect(argsSeen[3]).toContain("--page");
    expect(argsSeen[3]).toContain("page-old");
  });

  it("returns first-page refs with a read reserve when the next search page stalls", async () => {
    let current = 0;
    let call = 0;
    const fakeExec = ((_: string, __: readonly string[], options: { timeout?: number }, callback: (error: Error | null, stdout: string) => void) => {
      call += 1;
      if (call === 1) callback(null, JSON.stringify({
        threads: [{ ref: "thread:first" }], nextPageToken: "page-2",
      }));
      else {
        current += options.timeout ?? 0;
        callback(new Error("second page timeout"), "");
      }
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec, () => current);
    expect(await client.search("query", 100)).toEqual(["thread:first"]);
    expect(current).toBeLessThan(100);
    expect(call).toBe(2);
  });

  it("skips a continuation page when only the read reserve remains", async () => {
    let current = 0;
    let calls = 0;
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      calls += 1;
      current = 80;
      callback(null, '{"threads":[{"ref":"thread:first"}],"nextPageToken":"page-2"}');
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec, () => current).search("query", 100))
      .toEqual(["thread:first"]);
    expect(calls).toBe(1);
  });

  it("marks an empty top-level subject exact for a message-scoped read", async () => {
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      callback(null, JSON.stringify({ ref: "gmail:msg:empty", subject: "", messages: [{
        from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Continue here:",
        links: [{ text: "Continue here:", href: "https://ats.example/verify" }],
      }] }));
    }) as unknown as typeof execFile;
    expect(await createOrcaGmailClient("fake-orca", fakeExec).read("gmail:msg:empty"))
      .toMatchObject([{ subject: "", subjectIsExact: true }]);
  });

  it("discards an Orca-rejected token and resumes from the refreshed token", async () => {
    let call = 0;
    const argsSeen: string[][] = [];
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      argsSeen.push([...args]);
      call += 1;
      if (call === 1) callback(null, JSON.stringify({ threads: [{ ref: "first" }], nextPageToken: "expired" }));
      else if (call === 2) callback(new Error("invalid page token"), "");
      else if (call === 3) callback(null, JSON.stringify({ threads: [{ ref: "new" }], nextPageToken: "fresh" }));
      else callback(null, JSON.stringify({ threads: [{ ref: "later" }] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    expect(await client.search("query", 100)).toEqual(["first"]);
    expect(await client.search("query", 100)).toEqual(["new", "later"]);
    expect(argsSeen[3]).toContain("--page");
    expect(argsSeen[3]).toContain("fresh");
  });

  it("signals a failed later read page while preserving complete messages", async () => {
    let call = 0;
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      call += 1;
      if (call === 1) callback(null, JSON.stringify({ subject: "Code", messages: [
        { ref: "message:code", from: "verify@ats.example", subject: "Code", at: "2026-12-09T12:00:00Z", body: "Your verification code is: 482691" },
      ], nextOffset: 20 }));
      else callback(new Error("later read page failed"), "");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    let thrown: unknown;
    try {
      await client.read("thread");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ name: "OrcaReadError", ref: "thread" });
    expect(client.partialMessagesFor?.("thread")).toMatchObject([{ body: "Your verification code is: 482691" }]);
    expect(Object.getOwnPropertyNames(thrown)).not.toContain("partialMessages");
    expect(JSON.stringify(thrown)).not.toContain("Your verification code is: 482691");
  });

  it("resumes a failed read at the saved offset and preserves earlier rows", async () => {
    const argsSeen: string[][] = [];
    let call = 0;
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      argsSeen.push([...args]);
      call += 1;
      if (call === 1) callback(null, JSON.stringify({ messages: [
        { ref: "message:first", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "First page" },
      ], nextOffset: 20 }));
      else if (call === 2) callback(new Error("later page failed"), "");
      else callback(null, JSON.stringify({ messages: [
        { ref: "message:second", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Later page code" },
      ] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    await expect(client.read("thread", 100)).rejects.toMatchObject({ name: "OrcaReadError" });
    expect(await client.read("thread", 100)).toMatchObject([
      { ref: "message:first", body: "First page" },
      { ref: "message:second", body: "Later page code" },
    ]);
    expect(argsSeen[2]).toContain("--offset");
    expect(argsSeen[2]).toContain("20");
  });

  it("restarts the first read page after Orca rejects a saved offset", async () => {
    const argsSeen: string[][] = [];
    let call = 0;
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      argsSeen.push([...args]);
      call += 1;
      if (call === 1) callback(null, JSON.stringify({ messages: [
        { ref: "message:first", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "First page" },
      ], nextOffset: 20 }));
      else if (call === 2) callback(new Error("invalid offset"), "");
      else callback(null, JSON.stringify({ messages: [
        { ref: "message:new", from: "verify@ats.example", at: "2026-12-09T12:00:01Z", body: "New first page code" },
      ] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    await expect(client.read("thread", 100)).rejects.toMatchObject({ name: "OrcaReadError" });
    expect(await client.read("thread", 100)).toMatchObject([
      { ref: "message:first", body: "First page" },
      { ref: "message:new", body: "New first page code" },
    ]);
    expect(argsSeen[1]).toContain("20");
    expect(argsSeen[2]).not.toContain("--offset");
  });

  it("isolates continuation cursors between overlapping read scopes", async () => {
    let call = 0;
    const argsSeen: string[][] = [];
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      argsSeen.push([...args]);
      call += 1;
      if (call === 1) callback(null, JSON.stringify({ messages: [
        { ref: "first", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "First" },
      ], nextOffset: 20 }));
      else if (call === 2) callback(new Error("page failure"), "");
      else callback(null, JSON.stringify({ messages: [
        { ref: "second", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Second" },
      ] }));
    }) as unknown as typeof execFile;
    const root = createOrcaGmailClient("fake-orca", fakeExec);
    const firstPoll = root.createReadScope?.();
    const secondPoll = root.createReadScope?.();
    expect(firstPoll).toBeDefined();
    expect(secondPoll).toBeDefined();
    await expect(firstPoll?.read("thread", 100)).rejects.toMatchObject({ name: "OrcaReadError" });
    secondPoll?.clearReadState?.();
    expect(await firstPoll?.read("thread", 100)).toMatchObject([{ body: "First" }, { body: "Second" }]);
    expect(argsSeen[2]).toContain("--offset");
    expect(argsSeen[2]).toContain("20");
  });

  it("retains fragment state when the first page has no complete messages", async () => {
    const body = "Your verification code: 482691";
    const split = 12;
    let call = 0;
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      call += 1;
      if (call === 1) callback(null, JSON.stringify({ messages: [{
        ref: "message:fragment", from: "verify@ats.example", at: "2026-12-09T12:00:00Z",
        body: body.slice(0, split), part: { from: 0, to: split, of: body.length },
      }], nextOffset: 20 }));
      else if (call === 2) callback(new Error("later page failed"), "");
      else callback(null, JSON.stringify({ messages: [{
        ref: "message:fragment", from: "verify@ats.example", at: "2026-12-09T12:00:00Z",
        body: body.slice(split), part: { from: split, to: body.length, of: body.length },
      }] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    await expect(client.read("thread", 100)).rejects.toMatchObject({ name: "OrcaReadError", ref: "thread" });
    expect(client.partialMessagesFor?.("thread")).toEqual([]);
    expect(await client.read("thread", 100)).toMatchObject([{ body, complete: true }]);
  });

  it("signals malformed later pages and retains the resume position", async () => {
    let call = 0;
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      call += 1;
      if (call === 1) callback(null, JSON.stringify({ messages: [
        { ref: "message:first", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Private body" },
      ], nextOffset: 20 }));
      else if (call === 2) callback(null, "not-json");
      else callback(null, JSON.stringify({ messages: [
        { ref: "message:second", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Recovered" },
      ] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    let thrown: unknown;
    try {
      await client.read("thread", 100);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ name: "OrcaReadError", ref: "thread" });
    expect(client.partialMessagesFor?.("thread")).toMatchObject([{ body: "Private body" }]);
    expect(JSON.stringify(thrown)).not.toContain("Private body");
    expect(await client.read("thread", 100)).toMatchObject([{ body: "Private body" }, { body: "Recovered" }]);
  });

  it("retains the cursor when a successful page exhausts the read budget", async () => {
    let current = 0;
    let call = 0;
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      call += 1;
      if (call === 1) {
        current = 101;
        callback(null, JSON.stringify({ messages: [
          { ref: "message:first", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "First" },
        ], nextOffset: 20 }));
      } else callback(null, JSON.stringify({ messages: [
        { ref: "message:later", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Later code" },
      ] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec, () => current);
    await expect(client.read("thread", 100)).rejects.toMatchObject({ name: "OrcaReadError" });
    expect(await client.read("thread", 100)).toMatchObject([
      { body: "First" }, { body: "Later code" },
    ]);
  });

  it("does not restore continuation state after poll cleanup", async () => {
    let calls = 0;
    let finishLaterPage: ((error: Error | null, stdout: string) => void) | undefined;
    const argsSeen: string[][] = [];
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      calls += 1;
      argsSeen.push([...args]);
      if (calls === 1) callback(null, JSON.stringify({ messages: [
        { ref: "message:first", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "First" },
      ], nextOffset: 20 }));
      else if (calls === 2) finishLaterPage = callback;
      else callback(null, JSON.stringify({ messages: [
        { ref: "message:restart", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Restarted" },
      ] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    const pending = client.read("thread", 1_000);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(2);
    client.clearReadState?.();
    finishLaterPage?.(null, "not-json");
    await expect(pending).rejects.toMatchObject({ name: "OrcaReadError" });
    expect(await client.read("thread", 1_000)).toMatchObject([{ body: "Restarted" }]);
    expect(argsSeen[2]).not.toContain("--offset");
  });

  it("does not save an exhausted cursor after poll cleanup", async () => {
    let current = 0;
    let calls = 0;
    const argsSeen: string[][] = [];
    const fakeExec = ((_: string, args: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      calls += 1;
      argsSeen.push([...args]);
      if (calls === 1) {
        current = 101;
        callback(null, JSON.stringify({ messages: [
          { ref: "message:first", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "First" },
        ], nextOffset: 20 }));
      } else callback(null, JSON.stringify({ messages: [
        { ref: "message:restart", from: "verify@ats.example", at: "2026-12-09T12:00:00Z", body: "Restarted" },
      ] }));
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec, () => current);
    const pending = client.read("thread", 100);
    client.clearReadState?.();
    await expect(pending).rejects.toMatchObject({ name: "OrcaReadError" });
    expect(await client.read("thread", 100)).toMatchObject([{ body: "Restarted" }]);
    expect(argsSeen[1]).not.toContain("--offset");
  });

  it("reports malformed pagination even before collecting a complete message", async () => {
    let call = 0;
    const fakeExec = ((_: string, __: readonly string[], ___: object, callback: (error: Error | null, stdout: string) => void) => {
      call += 1;
      callback(null, call === 1
        ? JSON.stringify({ messages: [], nextOffset: 20 })
        : "not-json");
    }) as unknown as typeof execFile;
    const client = createOrcaGmailClient("fake-orca", fakeExec);
    await expect(client.read("thread", 100)).rejects.toMatchObject({ name: "OrcaReadError", ref: "thread" });
    expect(client.partialMessagesFor?.("thread")).toEqual([]);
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
    expect(timeouts).toEqual([1, 14_000]);
  });
});
