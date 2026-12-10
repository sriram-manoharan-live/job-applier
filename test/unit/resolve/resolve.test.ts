import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { createHttpClient } from "../../../src/net/index.ts";
import { parseAtsUrl, resolve } from "../../../src/resolve/index.ts";

const ashby = "https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272";
const greenhouse = "https://www.ordergroove.com/jobs/?gh_jid=8752556002";
const jobvite = "https://opentrons.com/about/jobs?p=job/ohFaBfwr/apply";
const hackajob = "https://hackajob.com/job/ab0fc12a-e8b8-11f1-b4a8-0a05e249917d-staff-software-engineer-forward-deployed";
const workday = "https://workday.wd5.myworkdayjobs.com";
const workdayPune = workday + "/en-US/Workday/job/IND.Pune/XMLNAME--GW--Associate-Accounts-Payable-Analyst_JR-0111903/apply/autofillWithResume";
const workdayNy = workday + "/Workday/job/USA-NY-Remote/Principal-Software-Development-Engineer_JR-0112177";
const linkedIn = "https://www.linkedin.com/jobs/view/example";
const credentialedUrl = new URL("https://boards.greenhouse.io/org/jobs/123");
credentialedUrl.username = "example";
const ashbyTarget = {
  ats: "ashby", boardToken: "lyzr", jobId: "4eebecc9-5d3c-4033-b0c3-bd0624abb272", applyUrl: ashby + "/application",
};

const fixture = (name: string) =>
  readFile(new URL("../../fixtures/resolve/" + name + ".html", import.meta.url), "utf8");

function offline(routes: Record<string, Response> = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const response = routes[String(input)];
    if (!response) throw new Error("Unexpected request to " + String(input));
    return response;
  });
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
  return { fetch, client: createHttpClient({ fetch, clock }) };
}

describe("author URLs", () => {
  it.each([
    [ashby + "/application", ashbyTarget],
    [workdayPune, { ats: "workday", tenant: "workday", jobId: "JR-0111903", applyUrl: workdayPune }],
    [workdayNy, { ats: "workday", tenant: "workday", jobId: "JR-0112177", applyUrl: workdayNy + "/apply" }],
  ])("resolves %s without a request", async (url, target) => {
    const { client, fetch } = offline();
    expect(await resolve(url, client)).toEqual(target);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [greenhouse, "greenhouse", {
      ats: "greenhouse", boardToken: "ordergroove", jobId: "8752556002",
      applyUrl: "https://job-boards.greenhouse.io/ordergroove/jobs/8752556002",
    }],
    [jobvite, "jobvite", {
      ats: "jobvite", tenant: "opentrons", jobId: "ohFaBfwr",
      applyUrl: "https://jobs.jobvite.com/opentrons/job/ohFaBfwr/apply",
    }],
  ])("resolves %s from saved HTML", async (url, file, target) => {
    const { client, fetch } = offline({ [url]: new Response(await fixture(file)) });
    expect(await resolve(url, client)).toEqual(target);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("stops at the hackajob login link in the saved job page", async () => {
    const { client, fetch } = offline({ [hackajob]: new Response(await fixture("hackajob")) });
    expect(await resolve(hackajob, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("public redirects and failure outcomes", () => {
  it("normalizes an ATS URL reached by a public redirect", async () => {
    const { client, fetch } = offline({
      [greenhouse]: Response.redirect(ashby),
      [ashby]: new Response(""),
    });
    expect(await resolve(greenhouse, client)).toEqual(ashbyTarget);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([greenhouse, ashby]);
  });

  it("stops before requesting a hackajob login redirect", async () => {
    const login = "https://hackajob.com/talent/login?job=example";
    const { client, fetch } = offline({ [hackajob]: Response.redirect(login) });
    for (const url of [login, hackajob]) {
      expect(await resolve(url, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("accepts an embedded marker when a redirect drops the query", async () => {
    const clean = new URL(greenhouse).origin + "/jobs/";
    const { client } = offline({
      [greenhouse]: Response.redirect(clean),
      [clean]: new Response(await fixture("greenhouse")),
    });
    expect(await resolve(greenhouse, client)).toMatchObject({ ats: "greenhouse", jobId: "8752556002" });
  });

  it.each([
    ["https://example.test/jobs", "unknown host"],
    ["incorrect", "malformed input"],
    ["https://boards.greenhouse.io.example.test/org/jobs/123", "lookalike host"],
    ["https://boards.greenhouse.io:8443/org/jobs/123", "nonstandard port"],
    [credentialedUrl.href, "credential-bearing URL"],
    ["file:///tmp/jobs", "unsupported scheme"],
  ])("returns unsupported for %s (%s) without a request", async (url) => {
    const { client, fetch } = offline();
    expect(await resolve(url, client)).toEqual({ kind: "unsupported" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [greenhouse, '<script src="https://boards.greenhouse.io/embed/job_board/js?for=bad%2Ftoken"></script>'],
    [jobvite, '<div class="jv-careersite" data-careersite="bad/tenant"></div>'],
    [hackajob, '<a href="/talent/login">Sign in</a><a href="https://example.test/talent/login?job=other">Other</a>'],
  ])("returns unsupported when %s lacks a usable marker", async (url, html) => {
    const { client } = offline({ [url]: new Response(html) });
    expect(await resolve(url, client)).toEqual({ kind: "unsupported" });
  });

  it("preserves challenge and transport failure outcomes", async () => {
    const blocked = offline({
      [jobvite]: new Response("", { status: 403, headers: { "cf-mitigated": "challenge" } }),
    });
    expect(await resolve(jobvite, blocked.client)).toMatchObject({ kind: "blocked", reason: "challenge" });
    await expect(resolve(jobvite, offline().client)).rejects.toThrow("Unexpected request");
  });
});

describe("LinkedIn public pages", () => {
  it("unwraps an exposed external URL without fetching a LinkedIn redirect", async () => {
    const { client, fetch } = offline({ [linkedIn]: new Response(await fixture("linkedin-external")) });
    expect(await resolve(linkedIn, client)).toEqual(ashbyTarget);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(linkedIn, expect.objectContaining({ credentials: "omit" }));
  });

  it("resolves a public company apply link and rejects redirects back to LinkedIn", async () => {
    const external = '<a class="apply-button" href="' + jobvite + '">Apply</a>';
    const resolved = offline({
      [linkedIn]: new Response(external),
      [jobvite]: new Response(await fixture("jobvite")),
    });
    expect(await resolve(linkedIn, resolved.client)).toMatchObject({ ats: "jobvite" });
    const redirected = offline({
      [linkedIn]: new Response(external),
      [jobvite]: Response.redirect(linkedIn),
    });
    expect(await resolve(linkedIn, redirected.client)).toEqual({ kind: "unsupported" });
    expect(redirected.fetch.mock.calls.map(([url]) => url)).toEqual([linkedIn, jobvite]);
  });

  it.each(["linkedin-easy", "linkedin-no-link"])("asks for the employer link for %s", async (name) => {
    const { client, fetch } = offline({ [linkedIn]: new Response(await fixture(name)) });
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not follow a redirect to sign in or directly fetch a login URL", async () => {
    const login = "https://www.linkedin.com/login";
    const { client, fetch } = offline({ [linkedIn]: Response.redirect(login) });
    for (const url of [login, linkedIn]) {
      expect(await resolve(url, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not retry a rate-limited LinkedIn page", async () => {
    const { client, fetch } = offline({ [linkedIn]: new Response("", { status: 429 }) });
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "challenge" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("ignores unsafe, malformed and internal apply URLs", async () => {
    const html = [
      '<a class="apply-button">Apply</a>',
      '<a class="apply-button" href="javascript:alert(0)">Apply</a>',
      '<a class="apply-button" href="' + credentialedUrl.href + '">Apply</a>',
      '<a class="apply-button" href="/redir/redirect?url=https%3A%2F%2Flinkedin.com">Apply</a>',
      '<a class="apply-button" href="/redir/redirect">Apply</a>',
    ].join("");
    const { client, fetch } = offline({ [linkedIn]: new Response(html) });
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("direct URL rules", () => {
  it("works through the default resolver entry point", async () => {
    expect(await resolve(ashby)).toEqual(ashbyTarget);
  });

  it.each(["boards.greenhouse.io", "job-boards.greenhouse.io"])("accepts %s", (host) => {
    const url = "https://" + host + "/org/jobs/123";
    expect(parseAtsUrl(url + "/?source=listing#apply")).toEqual({
      ats: "greenhouse", boardToken: "org", jobId: "123", applyUrl: url,
    });
  });

  it("normalizes the other direct forms", () => {
    expect(parseAtsUrl(new URL(ashby))).toEqual(ashbyTarget);
    expect(parseAtsUrl(workdayNy + "/apply/applyManually")).toMatchObject({
      ats: "workday", jobId: "JR-0112177", applyUrl: workdayNy + "/apply/applyManually",
    });
    expect(parseAtsUrl("https://jobs.jobvite.com/org/job/example/apply")).toMatchObject({
      ats: "jobvite", tenant: "org", jobId: "example",
    });
  });

  it.each([
    "https://boards.greenhouse.io/org/jobs",
    "https://jobs.ashbyhq.com/org",
    "https://jobs.jobvite.com/org/job/example",
    workday + "/Workday",
    workdayNy + "/apply/unknown",
    workdayNy + "/%20",
    workdayNy + "//JR-123",
    "ftp://jobs.ashbyhq.com/org/id",
  ])("rejects invalid direct URL %s", (url) => {
    expect(parseAtsUrl(url)).toBeUndefined();
  });
});
