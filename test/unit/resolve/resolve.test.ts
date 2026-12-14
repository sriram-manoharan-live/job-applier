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
const workdayNvidia = "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-Software-Engineer--Agentic-Engineering_JR2018162";
const workdaySalesforce = "https://salesforce.wd12.myworkdayjobs.com/en-US/External_Career_Site/job/California---Palo-Alto/Senior-Member-of-Technical-Staff---AI-Research--SMTS-_JR371465";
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
    [workdayNvidia, { ats: "workday", tenant: "nvidia", jobId: "JR2018162", applyUrl: workdayNvidia + "/apply" }],
    [workdaySalesforce, { ats: "workday", tenant: "salesforce", jobId: "JR371465", applyUrl: workdaySalesforce + "/apply" }],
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
  it("normalizes a redirect to an ATS without requesting the ATS page", async () => {
    const { client, fetch } = offline({
      [greenhouse]: Response.redirect(ashby),
    });
    expect(await resolve(greenhouse, client)).toEqual(ashbyTarget);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([greenhouse]);
  });

  it("stops before requesting a hackajob login redirect", async () => {
    const login = "https://hackajob.com/talent/login?job=ab0fc12a-e8b8-11f1-b4a8-0a05e249917d";
    const { client, fetch } = offline({ [hackajob]: Response.redirect(login) });
    for (const url of [login, hackajob]) {
      expect(await resolve(url, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not use a different posting's hackajob login redirect", async () => {
    const { client, fetch } = offline({
      [hackajob]: Response.redirect("https://hackajob.com/talent/login?job=other"),
    });
    expect(await resolve(hackajob, client)).toEqual({ kind: "unsupported" });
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

  it("requires an explicit job ID on a redirect to a different employer host", async () => {
    const other = "https://careers.example.test/jobs/";
    const withJob = other + "?gh_jid=123";
    const html = await fixture("greenhouse");
    const withoutId = offline({ [greenhouse]: Response.redirect(other), [other]: new Response(html) });
    expect(await resolve(greenhouse, withoutId.client)).toEqual({ kind: "unsupported" });
    const withId = offline({ [greenhouse]: Response.redirect(withJob), [withJob]: new Response(html) });
    expect(await resolve(greenhouse, withId.client)).toMatchObject({ ats: "greenhouse", jobId: "123" });
  });

  it.each([
    ["https://example.test/jobs", "unknown host"],
    ["incorrect", "malformed input"],
    ["https://boards.greenhouse.io.example.test/org/jobs/123", "lookalike host"],
    ["https://boards.greenhouse.io:8443/org/jobs/123", "nonstandard port"],
    [credentialedUrl.href, "credential-bearing URL"],
    ["file:///tmp/jobs", "unsupported scheme"],
    ["http://127.0.0.1/jobs?gh_jid=123", "literal address"],
    ["http://[::1]/jobs?gh_jid=123", "IPv6 literal"],
    ["http://localhost/jobs?gh_jid=123", "single-label host"],
    ["http://careers.local./jobs?gh_jid=123", "local DNS suffix"],
  ])("returns unsupported for %s (%s) without a request", async (url) => {
    const { client, fetch } = offline();
    expect(await resolve(url, client)).toEqual({ kind: "unsupported" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    "https://127.0.0.1/jobs?gh_jid=123",
    "https://hackajob.com:8443/talent/login?job=example",
  ])("declines a redirect to %s", async (url) => {
    const { client, fetch } = offline({
      [greenhouse]: Response.redirect(url),
    });
    expect(await resolve(greenhouse, client)).toEqual({ kind: "unsupported" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [greenhouse, '<script src="https://boards.greenhouse.io/embed/job_board/js?for=bad%2Ftoken"></script>'],
    [jobvite, '<div class="jv-careersite" data-careersite="bad/tenant"></div>'],
    [hackajob, '<a href="/talent/login">Sign in</a><a href="https://example.test/talent/login?job=other">External</a><a href="/talent/login?job=other">Other posting</a>'],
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
    const input = linkedIn.replace("https:", "http:") + "?trackingId=example#details";
    expect(await resolve(input, client)).toEqual(ashbyTarget);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(linkedIn, expect.objectContaining({ credentials: "omit" }));
  });

  it("resolves a public company apply link and rejects redirects back to LinkedIn", async () => {
    const external = '<a data-tracking-control-name="public_jobs_apply-link-offsite" href="' + jobvite + '">Apply</a>';
    const resolved = offline({
      [linkedIn]: new Response(external),
      [jobvite]: new Response(await fixture("jobvite")),
    });
    expect(await resolve(linkedIn, resolved.client)).toMatchObject({ ats: "jobvite" });
    const redirected = offline({
      [linkedIn]: new Response(external),
      [jobvite]: Response.redirect(linkedIn),
    });
    // [R52] no company site: the candidate applies inside LinkedIn (assisted mode).
    expect(await resolve(linkedIn, redirected.client)).toMatchObject({ kind: "blocked", reason: "in-board-apply", board: "linkedin" });
    expect(redirected.fetch.mock.calls.map(([url]) => url)).toEqual([linkedIn, jobvite]);
  });

  it.each(["linkedin-easy", "linkedin-no-link"])("[R52] offers assisted mode for %s", async (name) => {
    const { client, fetch } = offline({ [linkedIn]: new Response(await fixture(name)) });
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "in-board-apply", board: "linkedin" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not follow a redirect to sign in or directly fetch a login URL", async () => {
    const login = "https://www.linkedin.com/login";
    const { client, fetch } = offline({ [linkedIn]: Response.redirect(login) });
    expect(await resolve(login, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    // [R52] the job page sends a visitor to sign in: assisted mode, in the candidate's own browser session.
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "login-required", board: "linkedin" });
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
      '<a class="apply-button" href="http://127.0.0.1/jobs?gh_jid=123">Apply</a>',
      '<a class="apply-button" href="/redir/redirect?url=https%3A%2F%2Flinkedin.com">Apply</a>',
      '<a class="apply-button" href="/redir/redirect">Apply</a>',
      '<a class="apply-button" href="/company/example">Company</a>',
      '<code id="unrelated"><!-- "/company/example" --></code>',
      '<code id="applyUrl">No URL</code>',
      '<code id="applyUrl"><!-- "unterminated --></code>',
      '<code id="applyUrl"><!-- /company/example --></code>',
    ].join("");
    const { client, fetch } = offline({ [linkedIn]: new Response(html) });
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "in-board-apply", board: "linkedin" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("decodes escaped JSON in an embedded apply URL", async () => {
    const escaped = ashby.replaceAll("/", "\\/");
    const html = '<code id="applyUrl"><!-- "' + escaped + '" --></code>';
    const { client, fetch } = offline({ [linkedIn]: new Response(html) });
    expect(await resolve(linkedIn, client)).toEqual(ashbyTarget);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("unwraps a marked outbound anchor after ignoring a company link", async () => {
    const html = '<a href="/redir/redirect?url=https%3A%2F%2Fexample.test">Company website</a>' +
      '<a data-apply-url="/redir/redirect?url=' + encodeURIComponent(ashby) + '">Apply</a>';
    const { client, fetch } = offline({ [linkedIn]: new Response(html) });
    expect(await resolve(linkedIn, client)).toEqual(ashbyTarget);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves a blocked result from the external application site", async () => {
    const html = '<a class="apply-button" href="https://hackajob.com/talent/login?job=example">Apply</a>';
    const { client } = offline({ [linkedIn]: new Response(html) });
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
  });

  it("follows a marked, markerless employer link that redirects to an ATS", async () => {
    const employer = "https://example.test/careers/engineer";
    const html = '<a class="apply-button" href="' + employer + '">Apply</a>';
    const { client, fetch } = offline({
      [linkedIn]: new Response(html),
      [employer]: Response.redirect(ashby),
    });
    expect(await resolve(linkedIn, client)).toEqual(ashbyTarget);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([linkedIn, employer]);
    for (const [, init] of fetch.mock.calls) {
      expect(init).toHaveProperty("dispatcher");
    }
  });

  it("keeps the latest embedded job ID when the same employer drops the query", async () => {
    const employer = "https://employer.example.test/careers";
    const embed = "https://jobs.example.test/careers";
    const withId = embed + "?gh_jid=123";
    const html = '<a class="apply-button" href="' + employer + '">Apply</a>';
    const { client, fetch } = offline({
      [linkedIn]: new Response(html),
      [employer]: Response.redirect(withId),
      [withId]: Response.redirect(embed),
      [embed]: new Response(await fixture("greenhouse")),
    });
    expect(await resolve(linkedIn, client)).toMatchObject({ ats: "greenhouse", jobId: "123" });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([linkedIn, employer, withId, embed]);
  });

  it("tries another distinct apply link when an earlier destination is unsupported", async () => {
    const first = "https://example.test/careers";
    const html = '<a class="apply-button" href="' + first + '">Apply</a>' +
      '<a class="apply-button" href="' + first + '#duplicate">Apply</a>' +
      '<a class="apply-button" href="' + ashby + '">Apply</a>';
    const { client, fetch } = offline({
      [linkedIn]: new Response(html),
      [first]: new Response("No ATS"),
    });
    expect(await resolve(linkedIn, client)).toEqual(ashbyTarget);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([linkedIn, first]);
  });

  it("bounds the number of outbound apply links it tries", async () => {
    const responses: Record<string, Response> = {};
    const urls = Array.from({ length: 6 }, (_, i) => "https://example.test/careers/" + i);
    const html = urls.map((href) => '<a class="apply-button" href="' + href + '">Apply</a>').join("");
    responses[linkedIn] = new Response(html);
    for (const url of urls.slice(0, 5)) responses[url] = new Response("No ATS");
    const { client, fetch } = offline(responses);
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "in-board-apply", board: "linkedin" });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([linkedIn, ...urls.slice(0, 5)]);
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
    workday + "/Workday/job//JR-123",
    "ftp://jobs.ashbyhq.com/org/id",
  ])("rejects invalid direct URL %s", (url) => {
    expect(parseAtsUrl(url)).toBeUndefined();
  });
});
