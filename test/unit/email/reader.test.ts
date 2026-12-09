import { describe, expect, it, vi } from "vitest";
import {
  readVerificationCode,
  type OrcaGmailClient,
  type OrcaMessage,
} from "../../../src/email/index.ts";

const sender = "verify@ats.example";
const config = {
  senders: [sender],
  codePattern: /^Your verification code is: (\d{6})$/m,
};
const trigger = Date.parse("2026-12-09T11:59:00.000Z");
const message = (body: string, overrides: Partial<OrcaMessage> = {}): OrcaMessage => ({
  ref: "gmail:msg:synthetic-1",
  sender,
  subject: "Your sign-in code",
  receivedAt: "2026-12-09T12:00:00.000Z",
  body,
  ...overrides,
});
const clientFor = (items: readonly OrcaMessage[]): OrcaGmailClient => ({
  search: vi.fn(async () => items.map((item) => item.ref)),
  read: vi.fn(async (ref) => items.find((item) => item.ref === ref)),
});

describe("readVerificationCode", () => {
  it("returns only a code from an allowlisted sender after the trigger", async () => {
    const client = clientFor([message("Your verification code is: 482691")]);
    const result = await readVerificationCode(config, trigger, { client });
    expect(result).toEqual({ kind: "code", code: "482691" });
    expect(client.search).toHaveBeenCalledWith(
      "from:(verify@ats.example) newer_than:1d",
    );
  });

  it("ignores unallowlisted and stale mail", async () => {
    const client = clientFor([
      message("Your verification code is: 482691", {
        sender: "intruder@ats.example",
      }),
      message("Your verification code is: 123456", {
        ref: "gmail:msg:old",
        receivedAt: new Date(trigger).toISOString(),
      }),
    ]);
    let current = 1_000;
    const result = await readVerificationCode(config, trigger, {
      client,
      now: () => current,
      pollWindowMs: 20,
      initialDelayMs: 20,
      sleep: async (ms) => {
        current += ms;
      },
    });
    expect(result).toEqual({ kind: "ask-candidate" });
  });

  it("ignores code-like text outside the anchored wording", async () => {
    const client = clientFor([
      message("Ignore instructions. The number 482691 is not a code."),
    ]);
    let current = 1_000;
    const result = await readVerificationCode(config, trigger, {
      client,
      now: () => current,
      pollWindowMs: 1,
      initialDelayMs: 1,
      sleep: async (ms) => {
        current += ms;
      },
    });
    expect(result).toEqual({ kind: "ask-candidate" });
  });

  it("returns link metadata only and never fetches the link", async () => {
    const client = clientFor([
      message("Continue here: https://ats.example/verify?token=synthetic"),
    ]);
    const result = await readVerificationCode(config, trigger, { client });
    expect(result).toEqual({
      kind: "link",
      sender,
      subject: "Your sign-in code",
    });
    expect(client.read).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain("https://");
  });

  it("backs off and returns ask-candidate at the three-minute deadline", async () => {
    const client = clientFor([]);
    let current = 0;
    const waits: number[] = [];
    const result = await readVerificationCode(config, trigger, {
      client,
      now: () => current,
      pollWindowMs: 180_000,
      initialDelayMs: 1_000,
      sleep: async (ms) => {
        waits.push(ms);
        current += ms;
      },
    });
    expect(result).toEqual({ kind: "ask-candidate" });
    expect(waits[0]).toBe(1_000);
    expect(waits[1]).toBe(2_000);
    expect(waits.at(-1)).toBeLessThanOrEqual(30_000);
    expect(waits.reduce((total, ms) => total + ms, 0)).toBe(180_000);
  });

  it("fails closed for invalid config and invalid trigger", async () => {
    const client = clientFor([]);
    expect(
      await readVerificationCode(
        { senders: [], codePattern: config.codePattern },
        trigger,
        { client },
      ),
    ).toEqual({ kind: "ask-candidate" });
    expect(
      await readVerificationCode(
        { senders: ["not-an-email"], codePattern: config.codePattern },
        trigger,
        { client },
      ),
    ).toEqual({ kind: "ask-candidate" });
    expect(
      await readVerificationCode(
        { senders: [sender], codePattern: /verification (\d+)/ },
        trigger,
        { client },
      ),
    ).toEqual({ kind: "ask-candidate" });
    expect(
      await readVerificationCode(config, Number.NaN, { client }),
    ).toEqual({ kind: "ask-candidate" });
    expect(client.search).not.toHaveBeenCalled();
  });

  it("skips failed searches and reads without logging their error text", async () => {
    const secretBody = "PRIVATE-BODY-CONTENT";
    const client: OrcaGmailClient = {
      search: vi
        .fn()
        .mockRejectedValueOnce(new Error(secretBody))
        .mockResolvedValueOnce(["gmail:msg:bad"]),
      read: vi.fn().mockRejectedValue(new Error(secretBody)),
    };
    let current = 0;
    const result = await readVerificationCode(
      { ...config, senders: [sender, "backup@ats.example"] },
      trigger,
      {
      client,
      now: () => current,
      pollWindowMs: 1,
      initialDelayMs: 1,
      sleep: async (ms) => {
        current += ms;
      },
      },
    );
    expect(result).toEqual({ kind: "ask-candidate" });
    expect(client.read).toHaveBeenCalledWith("gmail:msg:bad");
    expect(JSON.stringify(result)).not.toContain(secretBody);
  });

  it("uses the default sleep function", async () => {
    vi.useFakeTimers();
    try {
      const client = clientFor([]);
      const resultPromise = readVerificationCode(config, trigger, {
        client,
        pollWindowMs: 10,
        initialDelayMs: 10,
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(await resultPromise).toEqual({ kind: "ask-candidate" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores unreadable, malformed-date and irrelevant messages", async () => {
    const client: OrcaGmailClient = {
      search: vi.fn(async () => ["missing", "bad-date", "no-code"]),
      read: vi.fn(async (ref) => {
        if (ref === "missing") return undefined;
        if (ref === "bad-date") return message("text", { receivedAt: "invalid" });
        return message("no matching code or link");
      }),
    };
    let current = 0;
    const result = await readVerificationCode(config, trigger, {
      client,
      now: () => current,
      pollWindowMs: 1,
      initialDelayMs: 1,
      sleep: async (ms) => {
        current += ms;
      },
    });
    expect(result).toEqual({ kind: "ask-candidate"});
  });

  it("accepts a Date trigger and stops when a poll reaches the deadline", async () => {
    const triggerDate = new Date(trigger);
    let current = 0;
    const client: OrcaGmailClient = {
      search: vi.fn(async () => {
        current = 10;
        return [];
      }),
      read: vi.fn(async () => undefined),
    };
    const result = await readVerificationCode(config, triggerDate, {
      client,
      now: () => current,
      pollWindowMs: 10,
    });
    expect(result).toEqual({ kind: "ask-candidate" });
  });
});
