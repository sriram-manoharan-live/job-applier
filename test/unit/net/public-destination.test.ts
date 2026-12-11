import type { LookupAddress, LookupOptions } from "node:dns";
import { describe, expect, it, vi } from "vitest";
import { createHttpClient } from "../../../src/net/client.ts";
import { publicDispatcher, publicLookup } from "../../../src/net/public-destination.ts";

const privateAnswers: LookupAddress[] = [
  { address: "10.20.30.40", family: 4 },
  { address: "127.0.0.1", family: 4 },
  { address: "169.254.1.2", family: 4 },
  { address: "::1", family: 6 },
  { address: "::ffff:127.0.0.1", family: 6 },
  { address: "fc00::1", family: 6 },
  { address: "2001:db8::1", family: 6 },
];
const publicAnswers: LookupAddress[] = [
  { address: "93.184.215.14", family: 4 },
  { address: "2606:4700::1", family: 6 },
];

describe("public-only connections", () => {
  it("hands only checked DNS answers to the socket and preserves lookup options", () => {
    const lookup = publicLookup((hostname, options, callback) => {
      expect(hostname).toBe("careers.example.test");
      expect(options).toEqual({ hints: 32, all: true });
      callback(null, [...privateAnswers, ...publicAnswers]);
    });
    const callback = vi.fn();
    lookup("careers.example.test", { hints: 32, all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, publicAnswers);
    lookup("careers.example.test", { hints: 32 }, callback);
    expect(callback).toHaveBeenLastCalledWith(null, publicAnswers[0]!.address, 4);
  });

  it("fails closed on DNS errors and private-only answers", () => {
    const error = Object.assign(new Error("Lookup failed"), { code: "ENOTFOUND" });
    const options: LookupOptions = { all: true };
    const callback = vi.fn();
    publicLookup((_host, _options, done) => done(error, []))("careers.example.test", options, callback);
    expect(callback).toHaveBeenLastCalledWith(error, "");
    publicLookup((_host, _options, done) => done(null, privateAnswers))("careers.example.test", options, callback);
    expect(callback).toHaveBeenLastCalledWith(new Error("Host has no public addresses"), "");
  });

  it("uses the public dispatcher on both the initial request and redirect", async () => {
    const a = "https://careers.example.test/job";
    const b = "https://employer.example.test/job";
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.redirect(b))
      .mockResolvedValueOnce(new Response("OK"));
    await createHttpClient({ fetch }).get(a, { publicOnly: true });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([a, b]);
    for (const [, init] of fetch.mock.calls) {
      expect(init).toEqual(expect.objectContaining({ dispatcher: publicDispatcher }));
    }
  });

  it("blocks numeric destinations before the socket can bypass DNS validation", async () => {
    const a = "https://careers.example.test/job";
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.redirect("https://[::1]/"));
    await expect(createHttpClient({ fetch }).get(a, { publicOnly: true })).rejects.toMatchObject({
      code: "bad-url",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
