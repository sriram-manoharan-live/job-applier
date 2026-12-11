import { describe, expect, it } from "vitest";
import { isBlockedChallenge, NetError } from "../../../src/net/index.ts";

describe("NetError", () => {
  it("carries a code, blocked reason and query-free URLs", () => {
    const err = new NetError("blocked:challenge", {
      url: "https://a.example/x?token=abc",
      status: 429,
      hops: ["https://b.example/y?q=1"],
    });
    expect(err.reason).toBe("challenge");
    expect(err.status).toBe(429);
    expect(err.url).toBe("https://a.example/x");
    expect(err.hops).toEqual(["https://b.example/y"]);
    expect(err.message).toBe("blocked:challenge: https://a.example/x");
    expect(isBlockedChallenge(err)).toBe(true);
  });

  it("other codes are not challenges", () => {
    const err = new NetError("bad-url", { url: "nope" });
    expect(err.reason).toBeUndefined();
    expect(err.hops).toEqual([]);
    expect(isBlockedChallenge(err)).toBe(false);
    expect(isBlockedChallenge(new Error("blocked:challenge"))).toBe(false);
  });
});
