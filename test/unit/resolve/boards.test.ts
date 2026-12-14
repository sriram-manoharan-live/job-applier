import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { createHttpClient } from "../../../src/net/index.ts";
import { resolve } from "../../../src/resolve/index.ts";
import { indeedApplyLinks, jobPostingHint } from "../../../src/resolve/public-page.ts";

// [R52] Job board postings: Indeed and LinkedIn are checked once for "Apply on company site"; without one, or on any
// other board, the candidate applies inside the board in assisted mode. Saved, sanitized pages only: never live sites.

const indeed = "https://www.indeed.com/viewjob?jk=abc123";
const ashby = "https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272";
const ashbyTarget = {
  ats: "ashby", boardToken: "lyzr", jobId: "4eebecc9-5d3c-4033-b0c3-bd0624abb272", applyUrl: ashby + "/application",
};

const fixture = (name: string) => readFile(new URL("../../fixtures/boards/" + name + ".html", import.meta.url), "utf8");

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

describe("[R52] Indeed", () => {
  it("offers assisted mode for an Indeed Apply posting, with the posting's title and company, after one request", async () => {
    const { client, fetch } = offline({ [indeed]: new Response(await fixture("indeed-apply")) });
    expect(await resolve(indeed + "&from=serp#tracking", client)).toEqual({
      kind: "blocked", reason: "in-board-apply", board: "indeed",
      job: { title: "Platform Engineer", company: "Example Robotics" },
      detail: expect.stringContaining("Indeed only takes this application inside the board"),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    // Only the posting's own ID goes back to the board: no tracking parameters, no cookies.
    expect(fetch).toHaveBeenCalledWith(indeed, expect.objectContaining({ credentials: "omit" }));
  });

  it("uses the normal ATS flow when the posting links to the company site through Indeed's redirect", async () => {
    const start = "https://www.indeed.com/applystart?jk=abc123&from=vj";
    const { client, fetch } = offline({
      [indeed]: new Response(await fixture("indeed-company-site")),
      [start]: Response.redirect(ashby),
    });
    expect(await resolve(indeed, client)).toEqual(ashbyTarget);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([indeed, start]);
  });

  it("follows a direct company-site link and stays in assisted mode when the company site is not supported", async () => {
    const employer = "https://example.test/careers/7";
    const html = '<a href="' + employer + '" aria-label="Apply on company site">Apply</a>';
    const { client } = offline({ [indeed]: new Response(html), [employer]: new Response("No ATS here") });
    expect(await resolve(indeed, client)).toMatchObject({ kind: "blocked", reason: "in-board-apply", board: "indeed", job: {} });
  });

  it("stops at a redirect to sign in, follows Indeed's own redirects, and treats a missing page as in-board", async () => {
    const mobile = "https://www.indeed.com/m/viewjob?jk=abc123";
    const login = offline({ [indeed]: Response.redirect("https://secure.indeed.com/account/login?dest=x") });
    expect(await resolve(indeed, login.client)).toMatchObject({ kind: "blocked", reason: "login-required", board: "indeed" });
    expect(login.fetch).toHaveBeenCalledTimes(1);
    const moved = offline({ [indeed]: Response.redirect(mobile), [mobile]: new Response(await fixture("indeed-apply")) });
    expect(await resolve(indeed, moved.client)).toMatchObject({ reason: "in-board-apply", job: { title: "Platform Engineer" } });
    const gone = offline({ [indeed]: new Response("", { status: 404 }) });
    expect(await resolve(indeed, gone.client)).toMatchObject({ kind: "blocked", reason: "in-board-apply", board: "indeed", job: {} });
  });

  it("keeps the board on a bot check, so assisted mode is still offered, and does not retry", async () => {
    const { client, fetch } = offline({ [indeed]: new Response("", { status: 403, headers: { "cf-mitigated": "challenge" } }) });
    expect(await resolve(indeed, client)).toMatchObject({ kind: "blocked", reason: "challenge", board: "indeed", job: {} });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not follow a company-site redirect back to a board sign-in page", async () => {
    const start = "https://www.indeed.com/applystart?jk=abc123&from=vj";
    const { client, fetch } = offline({
      [indeed]: new Response(await fixture("indeed-company-site")),
      [start]: Response.redirect("https://www.glassdoor.com/profile/login"),
    });
    expect(await resolve(indeed, client)).toMatchObject({ reason: "in-board-apply", board: "indeed" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("[R52] boards applied to inside the board", () => {
  it.each([
    ["https://www.ziprecruiter.com/c/Example/Job/Engineer/-in-Remote?jid=1", "ziprecruiter", "ZipRecruiter"],
    ["https://www.glassdoor.com/job-listing/engineer-example-JV_KO0,8.htm?jl=1009", "glassdoor", "Glassdoor"],
    ["https://www.dice.com/job-detail/0b1f2c3d", "dice", "Dice"],
    ["https://wellfound.com/jobs/123-engineer", "wellfound", "Wellfound"],
    ["https://angel.co/company/example/jobs/123-engineer", "wellfound", "Wellfound"],
  ])("%s gets assisted mode without any request", async (url, board, label) => {
    const { client, fetch } = offline();
    expect(await resolve(url, client)).toEqual({
      kind: "blocked", reason: "in-board-apply", board, job: {}, detail: expect.stringContaining(label),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("asks for the employer link when a LinkedIn job page is gone", async () => {
    const linkedIn = "https://www.linkedin.com/jobs/view/404";
    const { client } = offline({ [linkedIn]: new Response("", { status: 404 }) });
    expect(await resolve(linkedIn, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
  });

  it("keeps a LinkedIn Easy Apply posting's title and company", async () => {
    const linkedIn = "https://www.linkedin.com/jobs/view/123";
    const html = '<script type="application/ld+json">{"@type":"JobPosting","title":"Engineer","hiringOrganization":{"name":"Example Co"}}</script><button class="apply-button">Easy Apply</button>';
    const { client } = offline({ [linkedIn]: new Response(html) });
    expect(await resolve(linkedIn, client)).toMatchObject({ reason: "in-board-apply", board: "linkedin", job: { title: "Engineer", company: "Example Co" } });
  });
});

describe("[R52] page readers", () => {
  it("reads the JobPosting from JSON-LD, in arrays and graphs, and skips anything else", () => {
    expect(jobPostingHint('<script type="application/ld+json">{"@type":"JobPosting","title":"A <b>role</b>","hiringOrganization":{"name":"Org"}}</script>'))
      .toEqual({ title: "A role", company: "Org" });
    expect(jobPostingHint('<script type="application/ld+json">{"@graph":[{"@type":"JobPosting","title":"Graphed"}]}</script>')).toEqual({ title: "Graphed" });
    expect(jobPostingHint('<script type="application/ld+json">{"@type":"JobPosting","hiringOrganization":"Plain Org","title":42}</script>')).toEqual({ company: "Plain Org" });
    expect(jobPostingHint('<script type="application/ld+json">{"@type":"JobPosting","title":"  ","hiringOrganization":null}</script>')).toEqual({});
    expect(jobPostingHint('<script type="application/ld+json">{not json</script><script type="application/ld+json">[1, null, "x"]</script>')).toEqual({});
    expect(jobPostingHint('<script>{"@type":"JobPosting","title":"Not JSON-LD"}</script><script type="application/ld+json">{"@type":"Organization"}</script>')).toEqual({});
    expect(jobPostingHint('<script type="application/ld+json">{"@type":"JobPosting","title":"' + "x".repeat(300) + '"}</script>').title).toHaveLength(200);
  });

  it("finds Indeed's company-site links and nothing else", () => {
    const page = new URL(indeed);
    const html = [
      '<a href="/applystart?jk=1">Apply on company site</a>',
      '<a href="/pagead/clk?x=1">Sponsored</a>',
      '<button data-href="/rc/clk?jk=2">Apply</button>',
      '<a href="https://example.test/apply" data-testid="applyButton-external">Apply</a>',
      '<a href="https://example.test/about" aria-label="About the company">About</a>',
      '<a href="/viewjob?jk=3">Another job</a>',
      '<a>No link</a>',
      '<a href="javascript:alert(1)" aria-label="Apply on company site">Bad</a>',
    ].join("");
    expect([...indeedApplyLinks(html, page)].map((url) => url.href)).toEqual([
      "https://www.indeed.com/applystart?jk=1",
      "https://www.indeed.com/pagead/clk?x=1",
      "https://example.test/apply",
      "https://www.indeed.com/rc/clk?jk=2",
    ]);
  });
});
