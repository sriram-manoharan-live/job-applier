import { describe, expect, it } from "vitest";
import {
  safeDecode,
  sanitizeUrl,
  sanitizeUrlsInText,
} from "../../../src/log/url.ts";

describe("sanitizeUrl", () => {
  it("strips query and fragment", () => {
    expect(sanitizeUrl("https://x.example/a?email=a@example.com#f")).toBe(
      "https://x.example/a",
    );
  });

  it("strips userinfo", () => {
    expect(sanitizeUrl("https://user:pw@x.example/p")).toBe(
      "https://x.example/p",
    );
  });

  it("never echoes unparseable or origin-less input", () => {
    expect(sanitizeUrl("not a url jane@example.com")).toBe("[invalid-url]");
    expect(sanitizeUrl("data:text/plain,hello")).toBe("[invalid-url]");
  });

  it("passes about:blank through", () => {
    expect(sanitizeUrl("about:blank")).toBe("about:blank");
  });
});

describe("sanitizeUrlsInText", () => {
  it("sanitizes every URL embedded in text", () => {
    expect(
      sanitizeUrlsInText(
        "goto https://x.example/a?e=1 then http://y.example/b#f failed",
      ),
    ).toBe("goto https://x.example/a then http://y.example/b failed");
  });
});

describe("safeDecode", () => {
  it("decodes percent escapes and tolerates malformed ones", () => {
    expect(safeDecode("a%20b")).toBe("a b");
    expect(safeDecode("100%")).toBe("100%");
  });

  it("decodes valid runs even when another escape is malformed", () => {
    expect(safeDecode("/Zebulon%20Q/%E0%A4%A")).toBe("/Zebulon Q/%E0%A4%A");
  });

  it("undoes repeated encoding", () => {
    expect(safeDecode("a%2540b")).toBe("a@b");
    expect(safeDecode("%25252540")).toBe("@");
    expect(safeDecode("%".concat("25".repeat(20), "40"))).toContain("%");
  });
});
