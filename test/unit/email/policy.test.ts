import { describe, expect, it, vi } from "vitest";
import {
  loadVerificationEmailPolicies,
  parseVerificationEmailPolicies,
  readVerificationCodeFor,
  readVerificationCodeForConfiguredPair,
} from "../../../src/email/policy.ts";
import type { MailProvider } from "../../../src/email/provider.ts";

const policy = {
  senders: ["verify@ats.example"],
  codePattern: /^Your verification code is: (\d{6})$/,
};
const trigger = Date.parse("2026-12-09T11:59:00Z");

describe("readVerificationCodeFor", () => {
  it("returns ask-candidate for an unconfigured ATS/employer pair without searching", async () => {
    const client: MailProvider = {
      id: "gmail",
      search: vi.fn(async () => []),
      read: vi.fn(async () => []),
    };
    expect(await readVerificationCodeFor("ashby", "unknown-co", {}, trigger, { client })).toEqual({ kind: "ask-candidate" });
    expect(client.search).not.toHaveBeenCalled();
  });

  it("resolves policy pairs without case sensitivity and delegates polling", async () => {
    const client: MailProvider = {
      id: "gmail",
      search: vi.fn(async () => ["message"]),
      read: vi.fn(async () => [{
        ref: "message", sender: "verify@ats.example", authenticatedSender: "verify@ats.example",
        subject: "Code", receivedAt: "2026-12-09T12:00:00Z", body: "Your verification code is: 123456",
      }]),
    };
    expect(await readVerificationCodeFor("Ashby", "Example Co", { "ashby:example co": policy }, trigger, { client })).toEqual({ kind: "code", code: "123456" });
    expect(client.search).toHaveBeenCalledWith({ senders: ["verify@ats.example"], since: expect.any(Number) }, 5_000, expect.any(AbortSignal));
  });

  it("loads validated configured policies and leaves unknown pairs fail-closed", async () => {
    const policies = parseVerificationEmailPolicies(JSON.stringify({
      "ashby:example co": {
        senders: ["verify@ats.example"],
        codePattern: "^Your verification code is: (\\d{6})$",
        linkPattern: "^Continue here: https://ats\\.example/verify$",
      },
    }));
    const client: MailProvider = {
      id: "gmail",
      search: vi.fn(async () => ["message"]),
      read: vi.fn(async () => [{
        ref: "message", sender: "verify@ats.example", authenticatedSender: "verify@ats.example",
        subject: "Code", receivedAt: "2026-12-09T12:00:00Z", body: "Your verification code is: 123456",
      }]),
    };
    expect(await readVerificationCodeFor("Ashby", "Example Co", policies, trigger, { client }))
      .toEqual({ kind: "code", code: "123456" });
    expect(await readVerificationCodeFor("ashby", "unknown", policies, trigger, { client }))
      .toEqual({ kind: "ask-candidate" });
    const unconfirmed = parseVerificationEmailPolicies(JSON.stringify({
      "ashby:unconfirmed": {
        senders: [], codePattern: "^Your verification code is: (\\d{6})$",
        linkPattern: "^Continue here: https://ats\\.example/verify$",
      },
    }));
    expect(await readVerificationCodeFor("ashby", "unconfirmed", unconfirmed, trigger, { client }))
      .toEqual({ kind: "ask-candidate" });
  });

  it("loads configured policies from deployment environment for the public reader", async () => {
    const env = {
      SF_VERIFICATION_EMAIL_POLICIES: JSON.stringify({
        "ashby:example co": {
          senders: ["verify@ats.example"],
          codePattern: "^Your verification code is: (\\d{6})$",
          linkPattern: "^Continue here: https://ats\\.example/verify$",
        },
        "greenhouse:code only": {
          senders: ["verify@ats.example"],
          codePattern: "^Your verification code is: (\\d{6})$",
        },
      }),
    };
    const client: MailProvider = {
      id: "gmail",
      search: vi.fn(async () => ["message"]),
      read: vi.fn(async () => [{
        ref: "message", sender: "verify@ats.example", authenticatedSender: "verify@ats.example",
        subject: "Code", receivedAt: "2026-12-09T12:00:00Z", body: "Your verification code is: 123456",
      }]),
    };
    expect(await readVerificationCodeForConfiguredPair("ashby", "example co", trigger, { client }, env))
      .toEqual({ kind: "code", code: "123456" });
    expect(await readVerificationCodeForConfiguredPair("ashby", "unknown", trigger, { client }, env))
      .toEqual({ kind: "ask-candidate" });
    expect(await readVerificationCodeForConfiguredPair("greenhouse", "code only", trigger, { client }, env))
      .toEqual({ kind: "code", code: "123456" });
    expect(loadVerificationEmailPolicies({})).toEqual({});
  });

  it("fails closed on malformed deployment policy without searching", async () => {
    const client: MailProvider = {
      id: "gmail",
      search: vi.fn(async () => ["must-not-search"]),
      read: vi.fn(async () => []),
    };
    expect(await readVerificationCodeForConfiguredPair("ashby", "example", trigger, { client }, {
      SF_VERIFICATION_EMAIL_POLICIES: "{invalid",
    })).toEqual({ kind: "ask-candidate" });
    expect(client.search).not.toHaveBeenCalled();
  });

  it("supports a configured code-only policy alongside link-enabled policies", async () => {
    const client: MailProvider = {
      id: "gmail",
      search: vi.fn(async () => ["message"]),
      read: vi.fn(async () => [{
        ref: "message", sender: "verify@ats.example", authenticatedSender: "verify@ats.example",
        subject: "Code", receivedAt: "2026-12-09T12:00:00Z", body: "Your verification code is: 123456",
      }]),
    };
    expect(await readVerificationCodeForConfiguredPair("ashby", "example", trigger, { client }, {
      SF_VERIFICATION_EMAIL_POLICIES: JSON.stringify({
        "ashby:example": {
          senders: ["verify@ats.example"],
          codePattern: "^Your verification code is: (\\d{6})$",
        },
      }),
    })).toEqual({ kind: "code", code: "123456" });
    expect(client.search).toHaveBeenCalled();
  });

  it("rejects invalid or unanchored policy configuration", () => {
    const invalid = [
      "not-json", "null", "[]", "42",
      JSON.stringify({ broken: { senders: [], codePattern: "^code$" } }),
      JSON.stringify({ "ashby:": { senders: [], codePattern: "^code$" } }),
      JSON.stringify({ "ashby:example": null }),
      JSON.stringify({ "ashby:example": [] }),
      JSON.stringify({ "ashby:example": { senders: "verify@ats.example", codePattern: "^code$" } }),
      JSON.stringify({ "ashby:example": { senders: [42], codePattern: "^code$" } }),
      JSON.stringify({ "ashby:example": { senders: ["bad sender"], codePattern: "^code$" } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: 4 } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "code" } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "^code" } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "^code$", linkPattern: 4 } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "^code$", linkPattern: "link$" } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "^code$", linkPattern: "^link" } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "^($" } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "^a+b+$" } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "^a{1,}$" } }),
      JSON.stringify({ "ashby:example": { senders: [], codePattern: "^a{1,101}$" } }),
      JSON.stringify({ "ashby:example": { senders: ["verify@ats.example"], codePattern: "^(\\d{6})$", linkPattern: "^Continue https://ats\\.example$" } }),
      JSON.stringify({ "ashby:example": { senders: ["verify@ats.example"], codePattern: "^Your verification code is: (\\d{6})$", linkPattern: "^($" } }),
    ];
    for (const value of invalid) {
      expect(() => parseVerificationEmailPolicies(value)).toThrow("Invalid verification email policy configuration");
    }
  });
});
