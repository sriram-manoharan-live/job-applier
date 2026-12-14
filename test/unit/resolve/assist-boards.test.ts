import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { assistedModeFor } from "../../../src/assist/mode.ts";
import { resolveUrl } from "../../../src/engine/run.ts";
import { createHttpClient } from "../../../src/net/index.ts";
import { resolve } from "../../../src/resolve/index.ts";

// [R52] The engine's board stops, over the real resolver (R50) and saved, sanitized pages only: never live sites.
// A posting that can only be applied to inside the board gets an assisted-mode offer; one that links to the
// company site goes to the normal ATS flow.

const page = (path: string) => readFile(new URL(`../../fixtures/${path}.html`, import.meta.url), "utf8");

function offline(routes: Record<string, Response> = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const response = routes[String(input)];
    if (!response) throw new Error(`Unexpected request to ${String(input)}`);
    return response;
  });
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
  const client = createHttpClient({ fetch, clock });
  return { fetch, run: (url: string) => resolveUrl(url, { resolve: (input) => resolve(input, client) }) };
}

const inBoard = [
  { board: "indeed", url: "https://www.indeed.com/viewjob?jk=abc123", fixture: "resolve/boards/indeed-inboard" },
  { board: "glassdoor", url: "https://www.glassdoor.com/job-listing/engineer-acme-JV_IC123.htm?jl=1009", fixture: "resolve/boards/glassdoor-inboard" },
  { board: "ziprecruiter", url: "https://www.ziprecruiter.com/c/Acme/Job/Engineer", fixture: "resolve/boards/ziprecruiter-inboard" },
  { board: "dice", url: "https://www.dice.com/job-detail/0a1b2c3d-1111", fixture: "resolve/boards/dice-inboard" },
  { board: "linkedin", url: "https://www.linkedin.com/jobs/view/example", fixture: "resolve/linkedin-easy" },
] as const;

describe("[R52] in-board postings get assisted mode", () => {
  it.each(inBoard)("$board: stops with the board and the job link, after one public request", async ({ board, url, fixture }) => {
    const { run, fetch } = offline({ [new URL(url).href]: new Response(await page(fixture)) });
    const outcome = await run(url);
    expect(outcome).toMatchObject({ kind: "blocked", step: "resolve", assist: { board } });
    expect(assistedModeFor(outcome as never)).toMatchObject({ board });
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(1);
    for (const [, init] of fetch.mock.calls) expect(init).toMatchObject({ credentials: "omit" });
  });

  it.each(["https://wellfound.com/jobs/123-engineer", "https://angel.co/company/example/jobs/123-engineer"])(
    "%s: assisted mode without any request", async (url) => {
      const { run, fetch } = offline();
      const outcome = await run(url);
      expect(outcome).toMatchObject({ kind: "blocked", assist: { board: "wellfound", jobUrl: url } });
      expect(fetch).not.toHaveBeenCalled();
    });

  it("a board that redirects to sign in is still offered assisted mode, without following the redirect", async () => {
    const indeed = "https://www.indeed.com/viewjob?jk=abc123";
    const { run, fetch } = offline({ [indeed]: Response.redirect("https://secure.indeed.com/account/login?dest=x") });
    expect(await run(indeed)).toMatchObject({ kind: "blocked", blocked: { reason: "login-required" }, assist: { board: "indeed" } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("[R52] 'Apply on company site' keeps the normal ATS flow", () => {
  it("resolves to the employer's ATS, with no assisted offer", async () => {
    const indeed = "https://www.indeed.com/viewjob?jk=abc123";
    const { run } = offline({
      [indeed]: new Response(await page("resolve/boards/indeed-external")),
      "https://www.indeed.com/applystart?jk=abc123": Response.redirect("https://boards.greenhouse.io/acme/jobs/9?utm_source=indeed"),
    });
    const outcome = await run(indeed);
    expect(outcome).toMatchObject({ ats: "greenhouse", boardToken: "acme", jobId: "9" });
    expect(outcome).not.toHaveProperty("assist");
  });

  it("a company site with no driver stays unsupported rather than assisted", async () => {
    const dice = "https://www.dice.com/job-detail/0a1b2c3d-1111";
    const { run } = offline({
      [dice]: new Response('<a class="external-apply" href="https://example.test/careers/7">Apply</a>'),
      "https://example.test/careers/7": new Response("No ATS here"),
    });
    const outcome = await run(dice);
    expect(outcome).toMatchObject({ kind: "unsupported" });
    expect(outcome).not.toHaveProperty("assist");
  });
});
