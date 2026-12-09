import { describe, expect, it, vi } from "vitest";
import { readVerificationCodeFor } from "../../../src/email/policy.ts";
import type { OrcaGmailClient } from "../../../src/email/orca.ts";

const policy = {
  senders: ["verify@ats.example"],
  codePattern: /^Your verification code is: (\d{6})$/,
};
const trigger = Date.parse("2026-12-09T11:59:00Z");

describe("readVerificationCodeFor", () => {
  it("returns ask-candidate for an unconfigured ATS/employer pair without searching", async () => {
    const client: OrcaGmailClient = {
      search: vi.fn(async () => []),
      read: vi.fn(async () => []),
    };
    expect(await readVerificationCodeFor("ashby", "unknown-co", {}, trigger, { client })).toEqual({ kind: "ask-candidate" });
    expect(client.search).not.toHaveBeenCalled();
  });

  it("resolves policy pairs without case sensitivity and delegates polling", async () => {
    const client: OrcaGmailClient = {
      search: vi.fn(async () => ["message"]),
      read: vi.fn(async () => [{
        ref: "message", sender: "verify@ats.example", authenticatedSender: "verify@ats.example",
        subject: "Code", receivedAt: "2026-12-09T12:00:00Z", body: "Your verification code is: 123456",
      }]),
    };
    expect(await readVerificationCodeFor("Ashby", "Example Co", { "ashby:example co": policy }, trigger, { client })).toEqual({ kind: "code", code: "123456" });
    expect(client.search).toHaveBeenCalledWith("from:(verify@ats.example) newer_than:1d", 5_000, expect.any(AbortSignal));
  });
});
