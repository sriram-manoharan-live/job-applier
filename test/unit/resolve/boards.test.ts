import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { createHttpClient } from "../../../src/net/index.ts";
import { resolve } from "../../../src/resolve/index.ts";
import { boardFor, boards } from "../../../src/resolve/boards.ts";
import { detectDestinationAts } from "../../../src/resolve/destination-ats.ts";
import { stripTracking } from "../../../src/resolve/tracking.ts";

const fixture = (name: string) =>
  readFile(new URL(`../../fixtures/resolve/boards/${name}.html`, import.meta.url), "utf8");
const resolveFixture = (name: string) =>
  readFile(new URL(`../../fixtures/resolve/${name}.html`, import.meta.url), "utf8");

function offline(routes: Record<string, Response> = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const response = routes[String(input)];
    if (!response) throw new Error("Unexpected request to " + String(input));
    return response;
  });
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
  const urls = () => fetch.mock.calls.map(([url]) => String(url));
  return { fetch, urls, client: createHttpClient({ fetch, clock }) };
}

const ashby = "https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272";
const ashbyTarget = {
  ats: "ashby", boardToken: "lyzr", jobId: "4eebecc9-5d3c-4033-b0c3-bd0624abb272", applyUrl: ashby + "/application",
};
const workdayNy = "https://workday.wd5.myworkdayjobs.com/Workday/job/USA-NY-Remote/Principal-Software-Development-Engineer_JR-0112177";

// Each board: a public job link (with tracking), the canonical page that is fetched, the expected target.
const boardCases = [
  {
    board: "indeed",
    input: "http://www.indeed.com/jobs?q=engineer&vjk=abc123&utm_source=mail#x",
    page: "https://www.indeed.com/viewjob?jk=abc123",
    extra: { "https://www.indeed.com/applystart?jk=abc123": () => Response.redirect("https://boards.greenhouse.io/acme/jobs/9?utm_source=indeed") },
    target: { ats: "greenhouse", boardToken: "acme", jobId: "9", applyUrl: "https://boards.greenhouse.io/acme/jobs/9" },
    fetches: 2,
  },
  {
    board: "glassdoor",
    input: "https://www.glassdoor.com/job-listing/engineer-acme-JV_IC123.htm?jl=1009&src=GD_JOB_AD",
    page: "https://www.glassdoor.com/job-listing/engineer-acme-JV_IC123.htm?jl=1009",
    extra: {},
    target: ashbyTarget,
    fetches: 1,
  },
  {
    board: "ziprecruiter",
    input: "https://www.ziprecruiter.com/c/Acme/Job/Engineer?lvk=zz",
    page: "https://www.ziprecruiter.com/c/Acme/Job/Engineer",
    extra: {},
    target: { ats: "workday", tenant: "workday", jobId: "JR-0112177", applyUrl: workdayNy + "/apply" },
    fetches: 1,
  },
  {
    board: "dice",
    input: "https://www.dice.com/job-detail/0a1b2c3d-1111/?searchlink=x",
    page: "https://www.dice.com/job-detail/0a1b2c3d-1111",
    extra: { "https://careers.acme.example/jobs?gh_jid=8752556002": async () => new Response(await resolveFixture("greenhouse")) },
    target: {
      ats: "greenhouse", boardToken: "ordergroove", jobId: "8752556002",
      applyUrl: "https://job-boards.greenhouse.io/ordergroove/jobs/8752556002",
    },
    fetches: 2,
  },
  {
    board: "builtin",
    input: "https://builtinnyc.com/job/staff-engineer/123456",
    page: "https://builtinnyc.com/job/staff-engineer/123456",
    extra: { "https://opentrons.com/about/jobs?p=job/ohFaBfwr/apply": async () => new Response(await resolveFixture("jobvite")) },
    target: { ats: "jobvite", tenant: "opentrons", jobId: "ohFaBfwr", applyUrl: "https://jobs.jobvite.com/opentrons/job/ohFaBfwr/apply" },
    fetches: 2,
  },
  {
    board: "wttj",
    input: "https://www.welcometothejungle.com/en/companies/acme/jobs/staff-engineer_new-york",
    page: "https://www.welcometothejungle.com/en/companies/acme/jobs/staff-engineer_new-york",
    extra: {},
    target: ashbyTarget,
    fetches: 1,
  },
] as const;

describe("[R50] external-apply fixtures resolve to the employer's ATS", () => {
  it.each(boardCases)("$board", async ({ board, input, page, extra, target, fetches }) => {
    const routes: Record<string, Response> = { [page]: new Response(await fixture(`${board}-external`)) };
    for (const [url, make] of Object.entries(extra)) routes[url] = await make();
    const { client, fetch, urls } = offline(routes);
    expect(await resolve(input, client)).toEqual(target);
    expect(urls()).toHaveLength(fetches);
    expect(urls()[0]).toBe(page);
    // One public page fetch: no credentials, public hosts only, nothing sent to the board but the job page.
    expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: "omit", method: "GET" });
    expect(fetch.mock.calls[0]![1]).toHaveProperty("dispatcher");
    for (const [, init] of fetch.mock.calls) {
      expect(new Headers(init?.headers).has("cookie")).toBe(false);
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
  });
});

describe("[R50] in-board apply and login stop with login-required", () => {
  const jobs: Record<string, string> = {
    indeed: "https://www.indeed.com/viewjob?jk=abc123",
    glassdoor: "https://www.glassdoor.com/job-listing/engineer-JV_IC1.htm?jl=7",
    ziprecruiter: "https://www.ziprecruiter.com/c/Acme/Job/Engineer",
    dice: "https://www.dice.com/job-detail/0a1b2c3d-1111",
    builtin: "https://builtin.com/job/engineer/42",
    wttj: "https://www.welcometothejungle.com/en/companies/acme/jobs/engineer",
  };
  const names: Record<string, string> = {
    indeed: "Indeed", glassdoor: "Glassdoor", ziprecruiter: "ZipRecruiter", dice: "Dice",
    builtin: "Built In", wttj: "Welcome to the Jungle",
  };

  it.each(Object.keys(jobs))("%s: in-board apply", async (board) => {
    const { client, urls } = offline({ [jobs[board]!]: new Response(await fixture(`${board}-inboard`)) });
    expect(await resolve(jobs[board]!, client)).toMatchObject({
      kind: "blocked", reason: "login-required", detail: expect.stringContaining(names[board]!),
    });
    expect(urls()).toEqual([jobs[board]]);
  });

  it.each(Object.keys(jobs))("%s: login wall page", async (board) => {
    const { client } = offline({ [jobs[board]!]: new Response(await fixture("board-login")) });
    expect(await resolve(jobs[board]!, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
  });

  it.each(Object.keys(jobs))("%s: redirect to the sign-in page is not followed", async (board) => {
    const origin = new URL(jobs[board]!).origin;
    const { client, urls } = offline({ [jobs[board]!]: Response.redirect(origin + "/account/login?next=1") });
    expect(await resolve(jobs[board]!, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
    expect(urls()).toEqual([jobs[board]]);
  });

  it("treats JSON-LD directApply as in-board apply", async () => {
    const { client } = offline({ [jobs.dice!]: new Response(await fixture("board-direct-apply")) });
    expect(await resolve(jobs.dice!, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
  });

  it.each(["https://wellfound.com/jobs/3456789-staff-engineer", "https://angel.co/company/acme/jobs/12"])(
    "%s needs the Wellfound account without any request", async (url) => {
      const { client, fetch } = offline();
      expect(await resolve(url, client)).toMatchObject({
        kind: "blocked", reason: "login-required", detail: expect.stringContaining("Wellfound"),
      });
      expect(fetch).not.toHaveBeenCalled();
    });

  it.each([401, 403])("a %i from the board needs a login", async (status) => {
    const { client } = offline({ [jobs.dice!]: new Response("", { status }) });
    expect(await resolve(jobs.dice!, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
  });
});

describe("[R50] pages that give no employer link", () => {
  const dice = "https://www.dice.com/job-detail/0a1b2c3d-1111";

  it("asks for the employer link when the page has no apply link", async () => {
    const { client } = offline({ [dice]: new Response(await fixture("board-none")) });
    expect(await resolve(dice, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
  });

  it("asks for the employer link when the board page is gone", async () => {
    const { client } = offline({ [dice]: new Response("", { status: 404 }) });
    expect(await resolve(dice, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
  });

  it.each([
    "https://www.indeed.com/",
    "https://www.indeed.com/jobs?q=engineer",
    "https://www.glassdoor.com/Job/engineer-jobs-SRCH_KO0,8.htm",
    "https://www.ziprecruiter.com/jobs-search?search=engineer",
    "https://www.dice.com/jobs?q=engineer",
    "https://builtin.com/jobs",
    "https://wellfound.com/role/software-engineer",
    "https://www.welcometothejungle.com/en/jobs",
    "https://www.indeed.com/viewjob?jk=bad/id",
    "https://www.indeed.com/viewjob",
    "https://www.glassdoor.com/job-listing/engineer-JV_IC1.htm",
    "https://www.glassdoor.com/job-listing/engineer-JV_IC1.htm?jl=abc",
  ])("%s is not a job page: no request", async (url) => {
    const { client, fetch } = offline();
    expect(await resolve(url, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("follows a public redirect from the job page to the employer", async () => {
    const { client, urls } = offline({ [dice]: Response.redirect("https://boards.greenhouse.io/acme/jobs/5?utm_source=dice") });
    expect(await resolve(dice, client)).toMatchObject({ ats: "greenhouse", boardToken: "acme", jobId: "5" });
    expect(urls()).toEqual([dice]);
  });

  it("does not treat a redirect to another job board as an employer", async () => {
    const { client } = offline({ [dice]: Response.redirect("https://www.linkedin.com/jobs/view/1") });
    expect(await resolve(dice, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
  });

  it("ignores a redirect that cannot be fetched publicly", async () => {
    const { client } = offline({ [dice]: Response.redirect("https://127.0.0.1/jobs") });
    expect(await resolve(dice, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
  });

  it("does not follow a same-board redirect to a non-public address", async () => {
    const { client } = offline({ [dice]: Response.redirect("https://www.dice.com:8443/job-detail/x") });
    expect(await resolve(dice, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
  });

  it("follows a same-board redirect to the canonical job page", async () => {
    const moved = "https://www.dice.com/job-detail/new-id";
    const { client, urls } = offline({
      [dice]: Response.redirect(moved),
      [moved]: new Response(await fixture("dice-external")),
      "https://careers.acme.example/jobs?gh_jid=8752556002": new Response(await resolveFixture("greenhouse")),
    });
    expect(await resolve(dice, client)).toMatchObject({ ats: "greenhouse" });
    expect(urls()).toEqual([dice, moved, "https://careers.acme.example/jobs?gh_jid=8752556002"]);
  });

  it("ignores board-internal, other-board, LinkedIn, malformed and unsafe apply links", async () => {
    const html = [
      '<a class="external-apply" href="/job-detail/other">Internal</a>',
      '<a class="external-apply" href="https://www.indeed.com/viewjob?jk=1">Other board</a>',
      '<a class="external-apply" href="https://www.linkedin.com/jobs/view/1">LinkedIn</a>',
      '<a class="external-apply" href="https://www.dice.com/not-outbound">Not an outbound path</a>',
      '<a class="external-apply" href="javascript:alert(0)">Unsafe</a>',
      '<a class="external-apply">No href</a>',
      '<a class="plain" href="https://example.test/careers">Unmarked</a>',
    ].join("");
    const { client, fetch } = offline({ [dice]: new Response(html) });
    expect(await resolve(dice, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("[R50] board redirect endpoints", () => {
  const indeed = "https://www.indeed.com/viewjob?jk=abc123";
  const start = "https://www.indeed.com/applystart?jk=abc123";
  const page = (href: string) => new Response(`<a class="external-apply" href="${href}">Apply</a>`);

  it("follows the board redirect only until it leaves the board", async () => {
    const hop = "https://www.indeed.com/rc/clk/dl?jk=abc123";
    const { client, urls } = offline({
      [indeed]: page(start),
      [start]: Response.redirect(hop),
      [hop]: Response.redirect("https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272?utm_source=indeed"),
    });
    expect(await resolve(indeed, client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([indeed, start, hop]);
  });

  it("does not follow a board redirect into a login page", async () => {
    const { client, urls } = offline({
      [indeed]: page(start),
      [start]: Response.redirect("https://secure.indeed.com/auth?continue=x"),
    });
    expect(await resolve(indeed, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect(urls()).toEqual([indeed, start]);
  });

  it("does not follow a board redirect to a non-public address or another board", async () => {
    for (const next of ["https://127.0.0.1/x", "https://www.linkedin.com/jobs/view/1", "https://www.indeed.com:8443/x"]) {
      const { client } = offline({ [indeed]: page(start), [start]: Response.redirect(next) });
      expect(await resolve(indeed, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    }
  });

  it("follows ZipRecruiter's redirect endpoint to the employer", async () => {
    const zr = "https://www.ziprecruiter.com/c/Acme/Job/Engineer";
    const clk = "https://www.ziprecruiter.com/ek/clk/abc?utm_source=zr";
    const { client, urls } = offline({
      [zr]: page(clk),
      "https://www.ziprecruiter.com/ek/clk/abc": Response.redirect(ashby),
    });
    expect(await resolve(zr + "?lvk=1", client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([zr, "https://www.ziprecruiter.com/ek/clk/abc"]);
  });

  it("follows Indeed's /clk redirect to the employer", async () => {
    const clk = "https://www.indeed.com/clk?jk=abc123";
    const { client, urls } = offline({ [indeed]: page(clk), [clk]: Response.redirect(ashby) });
    expect(await resolve(indeed, client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([indeed, clk]);
  });

  it("skips a board redirect that never leaves the board", async () => {
    const { client } = offline({ [indeed]: page(start), [start]: new Response("ok") });
    expect(await resolve(indeed, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
  });

  it("unwraps a destination parameter without requesting the board redirect", async () => {
    const wrapped = start + "&url=" + encodeURIComponent(ashby);
    const { client, urls } = offline({ [indeed]: page(wrapped) });
    expect(await resolve(indeed, client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([indeed]);
  });

  it("does not unwrap a parameter that points back at a board", async () => {
    const wrapped = start + "&url=" + encodeURIComponent("https://www.linkedin.com/jobs/view/1");
    const { client, urls } = offline({ [indeed]: page(wrapped), [wrapped.replace("&url", "&url")]: new Response("") });
    await resolve(indeed, client);
    expect(urls()[0]).toBe(indeed);
  });

  it("tries the next distinct employer link and bounds the number it tries", async () => {
    const employers = Array.from({ length: 7 }, (_, i) => `https://example.test/careers/${i}`);
    const html = employers.map((href) => `<a class="external-apply" href="${href}#dup">x</a>`).join("") +
      `<a class="external-apply" href="${employers[0]}?utm_source=y">dup</a>`;
    const routes: Record<string, Response> = { [indeed]: new Response(html) };
    for (const url of employers.slice(0, 5)) routes[url] = new Response("No ATS");
    const { client, urls } = offline(routes);
    expect(await resolve(indeed, client)).toMatchObject({
      kind: "unsupported", destination: { url: employers[0] },
    });
    expect(urls()).toEqual([indeed, ...employers.slice(0, 5)]);
  });

  it("preserves a blocked result from the employer's site", async () => {
    const { client } = offline({ [indeed]: page("https://hackajob.com/talent/login?job=example") });
    expect(await resolve(indeed, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
  });
});

describe("[R50] employers on systems without a driver yet", () => {
  it("reports the cleaned destination and its ATS as unsupported", async () => {
    const dice = "https://www.dice.com/job-detail/0a1b2c3d-1111";
    const lever = "https://jobs.lever.co/acme/1111";
    const { client, urls } = offline({
      [dice]: new Response(await fixture("board-lever")),
      [lever]: new Response("<html></html>"),
    });
    expect(await resolve(dice, client)).toEqual({ kind: "unsupported", destination: { url: lever, ats: "lever" } });
    expect(urls()).toEqual([dice, lever]);
  });

  it("reports an unknown employer site without an ATS name", async () => {
    const dice = "https://www.dice.com/job-detail/0a1b2c3d-1111";
    const { client } = offline({
      [dice]: new Response('<a class="external-apply" href="https://example.test/jobs/1">x</a>'),
      "https://example.test/jobs/1": new Response(""),
    });
    expect(await resolve(dice, client)).toEqual({
      kind: "unsupported", destination: { url: "https://example.test/jobs/1", ats: undefined },
    });
  });

  it.each([
    ["https://jobs.lever.co/acme/1", "lever"], ["https://jobs.smartrecruiters.com/Acme/1", "smartrecruiters"],
    ["https://apply.workable.com/acme/j/1", "workable"], ["https://careers-acme.icims.com/jobs/1", "icims"],
    ["https://acme.taleo.net/careersection/1", "oracle"], ["https://acme.fa.us2.oraclecloud.com/x", "oracle"],
    ["https://career8.successfactors.com/x", "successfactors"], ["https://acme.bamboohr.com/careers/1", "bamboohr"],
    ["https://ats.rippling.com/acme/jobs/1", "rippling"], ["https://acme.recruitee.com/o/x", "recruitee"],
    ["https://acme.teamtailor.com/jobs/1", "teamtailor"], ["https://acme.applytojob.com/apply/x", "jazzhr"],
    ["https://acme.breezy.hr/p/x", "breezy"], ["https://acme.jobs.personio.de/job/1", "personio"],
    ["https://jobs.gem.com/acme/x", "gem"], ["https://app.dover.com/apply/acme/x", "dover"],
    ["https://acme.pinpointhq.com/en/postings/x", "pinpoint"], ["https://recruiting.ultipro.com/ACM/x", "ukg"],
    ["https://workforcenow.adp.com/mascsr/x", "adp"], ["https://recruiting.paylocity.com/x", "paylocity"],
    ["https://us59.dayforcehcm.com/CandidatePortal/x", "dayforce"],
  ])("detects %s", (url, ats) => {
    expect(detectDestinationAts(new URL(url))).toBe(ats);
  });

  it("does not detect a lookalike or an unrelated host", () => {
    expect(detectDestinationAts(new URL("https://lever.co.example.test/x"))).toBeUndefined();
    expect(detectDestinationAts(new URL("https://example.test/x"))).toBeUndefined();
  });
});

describe("[R50] challenges and politeness", () => {
  const dice = "https://www.dice.com/job-detail/0a1b2c3d-1111";

  it("stops with a challenge result and never retries a rate-limited board page", async () => {
    const { client, fetch } = offline({ [dice]: new Response("", { status: 429 }) });
    expect(await resolve(dice, client)).toMatchObject({ kind: "blocked", reason: "challenge" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("stops on a Cloudflare challenge page", async () => {
    const { client } = offline({ [dice]: new Response("", { status: 403, headers: { "cf-mitigated": "challenge" } }) });
    expect(await resolve(dice, client)).toMatchObject({ kind: "blocked", reason: "challenge" });
  });

  it("stops on a challenge from the board's redirect endpoint", async () => {
    const indeed = "https://www.indeed.com/viewjob?jk=abc123";
    const start = "https://www.indeed.com/applystart?jk=abc123";
    const { client, fetch } = offline({
      [indeed]: new Response(`<a class="external-apply" href="${start}">x</a>`),
      [start]: new Response("", { status: 429 }),
    });
    expect(await resolve(indeed, client)).toMatchObject({ kind: "blocked", reason: "challenge" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("[R50] tracking parameters and board registry", () => {
  it("strips tracking parameters and the fragment but keeps job identifiers", () => {
    const url = new URL("https://x.example/jobs?gh_jid=1&utm_source=a&UTM_Medium=b&gclid=c&p=job/x/apply&jk=2&ref=r&lever-origin=o&id=7&%E0%A4%A=1&&#frag");
    expect(stripTracking(url).href).toBe("https://x.example/jobs?gh_jid=1&p=job/x/apply&jk=2&id=7&%E0%A4%A=1");
    expect(url.search).toContain("utm_source");
  });

  it("matches board hosts, including country sites, and nothing else", () => {
    const owner = (host: string) => boardFor(new URL(`https://${host}/`))?.name;
    expect(owner("www.indeed.com")).toBe("Indeed");
    expect(owner("uk.indeed.com")).toBe("Indeed");
    expect(owner("ca.indeed.com")).toBe("Indeed");
    expect(owner("www.glassdoor.co.uk")).toBe("Glassdoor");
    expect(owner("www.ziprecruiter.com")).toBe("ZipRecruiter");
    expect(owner("builtinnyc.com")).toBe("Built In");
    expect(owner("angel.co")).toBe("Wellfound");
    expect(owner("www.welcometothejungle.com")).toBe("Welcome to the Jungle");
    expect(owner("indeed.com.example.test")).toBeUndefined();
    expect(owner("notdice.com")).toBeUndefined();
    expect(boards.map((board) => board.name)).toHaveLength(18);
  });
});
