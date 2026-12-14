import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { resolveUrl } from "../../../src/engine/run.ts";
import { createHttpClient } from "../../../src/net/index.ts";
import { isIdentityProvider, resolve } from "../../../src/resolve/index.ts";
import { boardFor } from "../../../src/resolve/boards.ts";
import { stripTracking } from "../../../src/resolve/tracking.ts";

const fixture = (name: string) =>
  readFile(new URL(`../../fixtures/resolve/boards/${name}.html`, import.meta.url), "utf8");
const resolveFixture = (name: string) =>
  readFile(new URL(`../../fixtures/resolve/${name}.html`, import.meta.url), "utf8");

type Route = () => Response | Promise<Response>;

function offline(routes: Record<string, Route> = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const route = routes[String(input)];
    if (!route) throw new Error("Unexpected request to " + String(input));
    return await route();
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
const greenhouseAcme = { ats: "greenhouse", boardToken: "acme", jobId: "9", applyUrl: "https://boards.greenhouse.io/acme/jobs/9" };
const greenhouseEmployer = "https://careers.acme.example/jobs?gh_jid=8752556002";
const greenhouseOrdergroove = {
  ats: "greenhouse", boardToken: "ordergroove", jobId: "8752556002",
  applyUrl: "https://job-boards.greenhouse.io/ordergroove/jobs/8752556002",
};
const workdayNy = "https://workday.wd5.myworkdayjobs.com/Workday/job/USA-NY-Remote/Principal-Software-Development-Engineer_JR-0112177";
const jobviteEmployer = "https://opentrons.com/about/jobs?p=job/ohFaBfwr/apply";

export const jobs = {
  monster: "https://www.monster.com/job-openings/software-engineer-new-york-ny--0a1b2c3d-1111",
  careerbuilder: "https://www.careerbuilder.com/job/J3T0AB6V2K3",
  simplyhired: "https://www.simplyhired.com/job/AbC123xyz",
  adzuna: "https://www.adzuna.com/details/4412345678",
  jooble: "https://jooble.org/desc/-1234567890",
  remoteok: "https://remoteok.com/remote-jobs/remote-staff-engineer-acme-1234567",
  weworkremotely: "https://weworkremotely.com/remote-jobs/acme-staff-engineer",
  google: "https://www.google.com/search?q=staff+engineer+acme&ibp=htl%3Bjobs&htidocid=AbC%3D%3D",
  hn: "https://news.ycombinator.com/item?id=41425910",
} as const;

// Each board: a public job link with tracking, the one page fetched, what else is requested, the target.
const externalCases = [
  {
    board: "monster", fixture: "monster-external",
    input: jobs.monster + "?mstr_dist=true&utm_source=mail",
    extra: { [jobs.monster + "/apply"]: () => Response.redirect("https://boards.greenhouse.io/acme/jobs/9?utm_source=monster") },
    target: greenhouseAcme, fetches: 2,
  },
  {
    board: "careerbuilder", fixture: "careerbuilder-external",
    input: jobs.careerbuilder + "?siteid=cbnsv&utm_campaign=x", extra: {}, target: ashbyTarget, fetches: 1,
  },
  {
    board: "simplyhired", fixture: "simplyhired-external",
    input: jobs.simplyhired + "?q=engineer&utm_source=x",
    extra: { [jobs.simplyhired + "/apply"]: () => Response.redirect(workdayNy + "?source=simplyhired") },
    target: { ats: "workday", tenant: "workday", jobId: "JR-0112177", applyUrl: workdayNy + "/apply" }, fetches: 2,
  },
  {
    board: "adzuna", fixture: "adzuna-external",
    input: jobs.adzuna + "?utm_medium=api&se=abc",
    extra: {
      "https://www.adzuna.com/land/ad/4412345678": () => Response.redirect(greenhouseEmployer + "&utm_source=adzuna"),
      [greenhouseEmployer]: async () => new Response(await resolveFixture("greenhouse")),
    },
    target: greenhouseOrdergroove, fetches: 3,
  },
  {
    board: "jooble", fixture: "jooble-external",
    input: jobs.jooble + "?ckey=engineer",
    extra: {
      "https://jooble.org/away/-1234567890": () => Response.redirect(jobviteEmployer),
      [jobviteEmployer]: async () => new Response(await resolveFixture("jobvite")),
    },
    target: { ats: "jobvite", tenant: "opentrons", jobId: "ohFaBfwr", applyUrl: "https://jobs.jobvite.com/opentrons/job/ohFaBfwr/apply" },
    fetches: 3,
  },
  {
    board: "remoteok", fixture: "remoteok-external",
    input: jobs.remoteok + "?ref=feed",
    extra: { "https://remoteok.com/l/1234567": () => Response.redirect(ashby + "?utm_source=remoteok") },
    target: ashbyTarget, fetches: 2,
  },
  {
    board: "weworkremotely", fixture: "weworkremotely-external",
    input: jobs.weworkremotely + "?utm_source=newsletter", extra: {}, target: greenhouseAcme, fetches: 1,
  },
  {
    board: "google", fixture: "google-jobs",
    input: "https://www.google.com/search?q=staff+engineer+acme&ibp=htl;jobs&sa=X&ved=abc&htidocid=AbC%3D%3D#fpstate=tldetail",
    extra: { [greenhouseEmployer]: async () => new Response(await resolveFixture("greenhouse")) },
    target: greenhouseOrdergroove, fetches: 2,
  },
  {
    board: "hn", fixture: "hn-comment",
    input: jobs.hn + "&goto=news", extra: {}, target: ashbyTarget, fetches: 1,
  },
] as const;

describe("[R53] external-apply fixtures resolve to the employer's ATS", () => {
  it.each(externalCases)("$board", async ({ board, fixture: name, input, extra, target, fetches }) => {
    const page = jobs[board];
    const { client, fetch, urls } = offline({ [page]: async () => new Response(await fixture(name)), ...extra });
    expect(await resolve(input, client)).toEqual(target);
    expect(urls()).toHaveLength(fetches);
    // One public fetch of the board's job page, first; nothing else from the board but its outbound redirect.
    expect(urls()[0]).toBe(page);
    expect(urls().filter((url) => url === page)).toHaveLength(1);
    for (const [url, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ credentials: "omit", method: "GET" });
      expect(new Headers(init?.headers).has("cookie")).toBe(false);
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      // Tracking never travels onward.
      expect(String(url)).not.toMatch(/utm_|mstr_dist|ckey|siteid/);
    }
  });
});

describe("[R53] in-board apply and account-only boards stop with login-required", () => {
  const names: Record<string, string> = {
    monster: "Monster", careerbuilder: "CareerBuilder", simplyhired: "SimplyHired", adzuna: "Adzuna", jooble: "Jooble",
  };

  it.each(Object.keys(names))("%s: in-board apply", async (board) => {
    const page = jobs[board as keyof typeof jobs];
    const { client, urls } = offline({ [page]: async () => new Response(await fixture(`${board}-inboard`)) });
    expect(await resolve(page, client)).toMatchObject({
      kind: "blocked", reason: "login-required", board: names[board],
      detail: expect.stringContaining("assisted mode"),
    });
    expect(urls()).toEqual([page]);
  });

  it.each(Object.keys(jobs))("%s: a redirect to the sign-in page is not followed", async (board) => {
    const page = jobs[board as keyof typeof jobs];
    const login = new URL(page).origin + "/sso/login?next=1";
    const { client, urls } = offline({ [page]: () => Response.redirect(login) });
    expect(await resolve(page, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
    expect(urls()).toEqual([page]);
  });

  it.each(["monster", "jooble", "weworkremotely"] as const)("%s: a login wall page", async (board) => {
    const { client } = offline({ [jobs[board]]: async () => new Response(await fixture("board-login")) });
    expect(await resolve(jobs[board], client)).toMatchObject({ kind: "blocked", reason: "login-required" });
  });

  it.each([
    ["https://app.joinhandshake.com/stu/jobs/8812345", "Handshake", "student"],
    ["https://columbia.joinhandshake.com/jobs/8812345?ref=x", "Handshake", "student"],
    ["https://joinhandshake.com/job-search/8812345", "Handshake", "student"],
    ["https://www.usajobs.gov/job/812345600", "USAJobs", "login.gov"],
    ["https://www.usajobs.gov/GetJob/ViewDetails/812345600", "USAJobs", "never automates login.gov"],
  ])("%s always goes to assisted mode without any request", async (url, board, why) => {
    const { client, fetch } = offline();
    expect(await resolve(url, client)).toMatchObject({
      kind: "blocked", reason: "login-required", board, detail: expect.stringContaining(why),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["https://www.usajobs.gov/search/results/?k=engineer", "https://app.joinhandshake.com/stu/postings"])(
    "%s is not a job page: no request", async (url) => {
      const { client, fetch } = offline();
      expect(await resolve(url, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
      expect(fetch).not.toHaveBeenCalled();
    });
});

describe("[R53] login.gov and ID.me are never requested", () => {
  it("stops when an employer link redirects to login.gov", async () => {
    const employer = "https://careers.agency.example/apply/1";
    const { client, urls } = offline({
      [jobs.weworkremotely]: () => new Response(`<a class="external-apply" href="${employer}">Apply</a>`),
      [employer]: () => Response.redirect("https://secure.login.gov/?request_id=1"),
    });
    expect(await resolve(jobs.weworkremotely, client)).toMatchObject({
      kind: "blocked", reason: "login-required", detail: expect.stringContaining("never automates"),
    });
    expect(urls()).toEqual([jobs.weworkremotely, employer]);
  });

  it("stops on a login.gov apply link without requesting it", async () => {
    const { client, urls } = offline({
      [jobs.weworkremotely]: () => new Response('<a class="external-apply" href="https://login.gov/sign_in">Apply</a>'),
    });
    expect(await resolve(jobs.weworkremotely, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
    expect(urls()).toEqual([jobs.weworkremotely]);
  });

  it("stops when the board page itself redirects to ID.me", async () => {
    const { client, urls } = offline({ [jobs.adzuna]: () => Response.redirect("https://api.id.me/oauth/authorize") });
    expect(await resolve(jobs.adzuna, client)).toMatchObject({ kind: "blocked", reason: "login-required" });
    expect(urls()).toEqual([jobs.adzuna]);
  });

  it("recognises only the identity providers themselves", () => {
    expect(isIdentityProvider(new URL("https://secure.login.gov/"))).toBe(true);
    expect(isIdentityProvider(new URL("https://login.gov./"))).toBe(true);
    expect(isIdentityProvider(new URL("https://api.id.me/"))).toBe(true);
    expect(isIdentityProvider(new URL("https://notlogin.gov/"))).toBe(false);
    expect(isIdentityProvider(new URL("https://login.gov.example/"))).toBe(false);
  });
});

describe("[R53] Google Jobs share links", () => {
  const google = jobs.google;
  const page = (links: string) => () => new Response(links);

  it("prefers a supported ATS over an employer site over job boards", async () => {
    const html = [
      '<a title="Apply on Indeed" href="https://www.indeed.com/viewjob?jk=1">Indeed</a>',
      '<a title="Apply on Acme" href="https://careers.acme.example/jobs/1">Acme</a>',
      `<a data-apply-option href="/url?url=${encodeURIComponent(ashby)}">Ashby</a>`,
    ].join("");
    const { client, urls } = offline({ [google]: page(html) });
    expect(await resolve(google, client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([google]);
  });

  it("never follows a job board when only boards list the job, and names them", async () => {
    const { client, urls } = offline({ [google]: async () => new Response(await fixture("google-boards-only")) });
    const result = await resolve(google, client);
    expect(result).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect((result as { detail: string }).detail).toBe(
      "Google Jobs lists this job only on other job boards (Indeed, LinkedIn). Run apply on that board's link, " +
      "or provide the employer's application URL.",
    );
    expect(urls()).toEqual([google]);
  });

  it("asks for the employer link when the panel has no apply option", async () => {
    const { client } = offline({ [google]: page('<a href="/url?q=https://example.test/">x</a><a title="Apply">no href</a><a title="Apply" href="/url?sa=t">x</a>') });
    expect(await resolve(google, client)).toEqual({
      kind: "blocked", reason: "needs-employer-link", detail: "Provide the employer's application URL.",
    });
  });

  it("reports an employer site without a driver as unsupported", async () => {
    const lever = "https://jobs.lever.co/acme/1111";
    const { client } = offline({
      [google]: page(`<a title="Apply on Lever" href="/url?q=${encodeURIComponent(lever + "?utm_source=google")}">x</a>` +
        '<a title="Apply on unsafe" href="/url?q=javascript:alert(1)">x</a><a title="Apply bad" href="javascript:0">x</a>'),
      [lever]: page("<html></html>"),
    });
    expect(await resolve(google, client)).toEqual({ kind: "unsupported", destination: { url: lever, ats: "lever" } });
  });

  it("looks at a bounded number of apply options", async () => {
    const html = Array.from({ length: 30 }, (_, i) => `<a title="Apply ${i}" href="https://www.indeed.com/viewjob?jk=${i}">x</a>`)
      .join("") + `<a title="Apply last" href="${ashby}">x</a>`;
    const { client } = offline({ [google]: page(html) });
    expect(await resolve(google, client)).toMatchObject({ reason: "needs-employer-link" });
  });

  it.each([
    "https://consent.google.com/ml?continue=x",
    "https://www.google.com/sorry/index?continue=x",
  ])("a redirect to %s stops as a challenge without following it", async (wall) => {
    const { client, urls } = offline({ [google]: () => Response.redirect(wall) });
    expect(await resolve(google, client)).toMatchObject({ kind: "blocked", reason: "challenge" });
    expect(urls()).toEqual([google]);
  });

  it("a rate-limited search is a challenge and is not retried", async () => {
    const { client, fetch } = offline({ [google]: () => new Response("", { status: 429 }) });
    expect(await resolve(google, client)).toMatchObject({ kind: "blocked", reason: "challenge" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    "https://www.google.com/search?q=staff+engineer",
    "https://www.google.com/search?q=x&ibp=htl;jobsx",
    "https://www.google.com/",
    "https://docs.google.com/forms/d/1/viewform",
  ])("%s is not a jobs share link: no request", async (url) => {
    const { client, fetch } = offline();
    const result = await resolve(url, client);
    expect(fetch).not.toHaveBeenCalled();
    expect(result).toMatchObject({ kind: url.includes("docs.") ? "unsupported" : "blocked" });
  });

  it("keeps only the job parameters of the share link", async () => {
    const input = "https://www.google.co.uk/search?q=engineer&hl=en&ibp=htl;jobs&uule=w+CAI&htidocid=Zz&gs_lcrp=x";
    const kept = "https://www.google.co.uk/search?q=engineer&ibp=htl%3Bjobs&htidocid=Zz&hl=en";
    const { client, urls } = offline({ [kept]: page("") });
    await resolve(input, client);
    expect(urls()).toEqual([kept]);
  });

  it("unwraps a Google outbound link without requesting Google", async () => {
    const { client, urls } = offline();
    expect(await resolve(`https://www.google.com/url?q=${encodeURIComponent(ashby)}&sa=t`, client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([]);
  });

  it("an outbound Google link that leads to the bot check is a challenge", async () => {
    const out = "https://www.google.com/url?sa=t";
    const { client } = offline({ [out]: () => Response.redirect("https://www.google.com/sorry/index") });
    expect(await resolve(out, client)).toMatchObject({ kind: "blocked", reason: "challenge" });
  });
});

describe("[R53] Hacker News: just the comment's outbound link", () => {
  it("ignores links in replies and the thread", async () => {
    const { client, urls } = offline({ [jobs.hn]: async () => new Response(await fixture("hn-comment")) });
    expect(await resolve(jobs.hn, client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([jobs.hn]);
  });

  it("tries the employer link when the comment names no ATS", async () => {
    const html = '<table class="fatitem"><tr><td><div class="commtext">Apply: <a href="https://acme.example/careers">here</a>' +
      ' or <a href="https://www.indeed.com/viewjob?jk=1">Indeed</a></div></td></tr></table>';
    const { client, urls } = offline({
      [jobs.hn]: () => new Response(html),
      "https://acme.example/careers": () => new Response("<html></html>"),
    });
    expect(await resolve(jobs.hn, client)).toEqual({
      kind: "unsupported", destination: { url: "https://acme.example/careers", ats: undefined },
    });
    expect(urls()).toEqual([jobs.hn, "https://acme.example/careers"]);
  });

  it.each(["hn-thread", "board-none"])("%s: asks for the hiring comment", async (name) => {
    const { client, urls } = offline({ [jobs.hn]: async () => new Response(await fixture(name)) });
    expect(await resolve(jobs.hn, client)).toMatchObject({
      kind: "blocked", reason: "needs-employer-link", detail: expect.stringContaining("comment"),
    });
    expect(urls()).toEqual([jobs.hn]);
  });

  it("reads the comment to the end of the page when there are no replies", async () => {
    const html = '<table class="fatitem"><tr><td><div class="commtext"><a name="top">x</a><a href="javascript:void(0)">x</a><a href="https://boards.greenhouse.io/acme/jobs/9">x</a></div>';
    const { client } = offline({ [jobs.hn]: () => new Response(html) });
    expect(await resolve(jobs.hn, client)).toEqual(greenhouseAcme);
  });

  it.each(["https://news.ycombinator.com/item?id=abc", "https://news.ycombinator.com/news", "https://news.ycombinator.com/item"])(
    "%s is not an item: no request", async (url) => {
      const { client, fetch } = offline();
      expect(await resolve(url, client)).toMatchObject({ reason: "needs-employer-link" });
      expect(fetch).not.toHaveBeenCalled();
    });
});

describe("[R53] board outbound links given directly", () => {
  it("follows Adzuna's redirect without reading any board page", async () => {
    const land = "https://www.adzuna.com/land/ad/4412345678";
    const { client, urls } = offline({ [land]: () => Response.redirect(ashby + "?utm_source=adzuna") });
    expect(await resolve(land + "?utm_medium=api", client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([land]);
  });

  it("reads a destination parameter without any request", async () => {
    const away = `https://uk.jooble.org/away/-123?url=${encodeURIComponent(ashby)}`;
    const { client, urls } = offline();
    expect(await resolve(away, client)).toEqual(ashbyTarget);
    expect(urls()).toEqual([]);
  });

  it("reports an employer on a system without a driver", async () => {
    const out = "https://remoteok.com/l/1234567";
    const lever = "https://jobs.lever.co/acme/1111";
    const { client } = offline({ [out]: () => Response.redirect(lever), [lever]: () => new Response("") });
    expect(await resolve(out, client)).toEqual({ kind: "unsupported", destination: { url: lever, ats: "lever" } });
  });

  it("asks for the employer link when the redirect goes to the board's sign-in", async () => {
    const out = "https://remoteok.com/l/1234567";
    const { client, urls } = offline({ [out]: () => Response.redirect("https://remoteok.com/sign-in") });
    expect(await resolve(out, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect(urls()).toEqual([out]);
  });
});

describe("[R53] pages that give no employer link", () => {
  it("Remote OK apply by email asks for the employer link", async () => {
    const { client, urls } = offline({ [jobs.remoteok]: async () => new Response(await fixture("remoteok-email")) });
    expect(await resolve(jobs.remoteok, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect(urls()).toEqual([jobs.remoteok]);
  });

  it.each([
    "https://www.monster.com/jobs/search?q=engineer",
    "https://www.careerbuilder.com/jobs?keywords=engineer",
    "https://www.simplyhired.com/search?q=engineer",
    "https://www.adzuna.com/search?q=engineer",
    "https://jooble.org/SearchResult?ukw=engineer",
    "https://remoteok.com/remote-dev-jobs",
    "https://weworkremotely.com/categories/remote-programming-jobs",
  ])("%s is search results: no request, no scraping", async (url) => {
    const { client, fetch } = offline();
    expect(await resolve(url, client)).toMatchObject({ kind: "blocked", reason: "needs-employer-link" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(Object.keys(jobs))("%s: a challenge stops the board fetch", async (board) => {
    const page = jobs[board as keyof typeof jobs];
    const { client, fetch } = offline({
      [page]: () => new Response("", { status: 403, headers: { "cf-mitigated": "challenge" } }),
    });
    expect(await resolve(page, client)).toMatchObject({ kind: "blocked", reason: "challenge" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("[R53] board registry and tracking", () => {
  it("matches each new board's hosts and nothing else", () => {
    const owner = (host: string) => boardFor(new URL(`https://${host}/`))?.name;
    expect(owner("www.monster.com")).toBe("Monster");
    expect(owner("www.monster.co.uk")).toBe("Monster");
    expect(owner("www.careerbuilder.com")).toBe("CareerBuilder");
    expect(owner("www.simplyhired.com")).toBe("SimplyHired");
    expect(owner("columbia.joinhandshake.com")).toBe("Handshake");
    expect(owner("www.usajobs.gov")).toBe("USAJobs");
    expect(owner("www.google.com")).toBe("Google Jobs");
    expect(owner("google.de")).toBe("Google Jobs");
    expect(owner("www.adzuna.co.uk")).toBe("Adzuna");
    expect(owner("uk.jooble.org")).toBe("Jooble");
    expect(owner("remoteok.io")).toBe("Remote OK");
    expect(owner("weworkremotely.com")).toBe("We Work Remotely");
    expect(owner("news.ycombinator.com")).toBe("Hacker News");
    expect(owner("docs.google.com")).toBeUndefined();
    expect(owner("www.ycombinator.com")).toBeUndefined();
    expect(owner("monster.com.example.test")).toBeUndefined();
    expect(owner("notusajobs.gov")).toBeUndefined();
  });

  it("strips the new boards' click parameters and keeps job identifiers", () => {
    const url = new URL("https://x.example/j?jobid=1&htidocid=2&ved=a&usg=b&searchid=c&mstr_dist=d&siteid=e&cbrecursioncnt=1&ckey=f&id=3");
    expect(stripTracking(url).href).toBe("https://x.example/j?jobid=1&htidocid=2&id=3");
  });
});

// [R53] The new boards plug into assisted mode (R52): a stop on their own apply flow or sign-in wall carries the
// offer, a Google or Hacker News stop (no board of their own) does not.
describe("[R53] assisted mode for the new boards", () => {
  const run = async (url: string, routes: Record<string, Response> = {}) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const response = routes[String(input)];
      if (!response) throw new Error(`Unexpected request to ${String(input)}`);
      return response;
    });
    let now = 0;
    const client = createHttpClient({ fetch, clock: { now: () => now, sleep: async (ms: number) => { now += ms; } } });
    return { fetch, outcome: await resolveUrl(url, { resolve: (input) => resolve(input, client) }) };
  };

  it.each([
    ["handshake", "https://app.joinhandshake.com/stu/jobs/123"],
    ["usajobs", "https://www.usajobs.gov/job/456"],
  ])("%s: assisted offer with no request", async (board, url) => {
    const { outcome, fetch } = await run(url);
    expect(outcome).toMatchObject({ kind: "blocked", blocked: { reason: "login-required" }, assist: { board, jobUrl: url } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("an in-board Monster job is offered assisted mode after one public request", async () => {
    const url = "https://www.monster.com/job-openings/engineer-acme--1";
    const html = await readFile(new URL("../../fixtures/resolve/boards/monster-inboard.html", import.meta.url), "utf8");
    const { outcome, fetch } = await run(url, { [url]: new Response(html) });
    expect(outcome).toMatchObject({ kind: "blocked", assist: { board: "monster" } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("a Google Jobs consent stop has no board to assist", async () => {
    const url = "https://www.google.com/search?q=staff+engineer+acme&ibp=htl%3Bjobs&htidocid=AbC%3D%3D";
    const { outcome } = await run(url, { [url]: Response.redirect("https://consent.google.com/m?continue=x") });
    expect(outcome).toMatchObject({ kind: "blocked" });
    expect(outcome).not.toHaveProperty("assist");
  });
});
