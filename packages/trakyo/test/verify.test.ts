import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/main.js";
import { isLocalUrl, loadPlaywrightFrom, sameDestination, visitorFromBrowser, type PlaywrightLike } from "../src/cli/verify.js";

type Req = { method: string; path: string; query: URLSearchParams; body: any };
type Route = (req: Req) => Response | Promise<Response>;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const PAGE = "https://acme.test/signup";
const LOCAL = "http://localhost:3000";
const LINK = { key: "x1", url: PAGE, short_link: "https://trakyo.link/x1", domain_id: "d", content_item_id: "ci_1" };

let dir: string;
let out: string[];
let err: string[];
let reqs: Req[];

/** A fetch that routes by "METHOD /path" and records every call. Unrouted calls answer 500. */
function api(routes: Record<string, Route>, extra: Record<string, unknown> = {}) {
  const fetch = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const req: Req = { method: init.method ?? "GET", path: u.pathname, query: u.searchParams, body: init.body ? JSON.parse(String(init.body)) : undefined };
    reqs.push(req);
    const route = routes[`${req.method} ${req.path}`];
    return route ? route(req) : json(500, { error: { code: "unrouted", message: `${req.method} ${req.path}` } });
  };
  return {
    out: (s: string) => out.push(s),
    err: (s: string) => err.push(s),
    cwd: dir,
    env: { TRAKYO_API_KEY: "tky_test_verify" },
    fetch: fetch as never,
    configFile: join(dir, "cfg", "config.json"),
    loadPlaywright: async () => undefined, // no browser unless a test asks for one
    ...extra,
  };
}

const journey = (status: string, extra: Record<string, unknown> = {}) => ({
  object: "setup_journey",
  trakyo_id: "tid_42",
  status,
  visitor: { seen: status !== "no_visit", visits: status === "no_visit" ? 0 : 2, first_seen_at: null, last_seen_at: null, page_domains: ["acme.test"], via_tracked_link: status !== "no_visit" && status !== "visit_not_from_link" },
  lead: null,
  conversions: status === "converted_unattributed" ? [{ kind: "purchase", external_id: "order_1", amount: "49.00", currency: "USD", created_at: "2026-12-30T00:00:00Z", attributed: false, reason: "no_click", content_item_id: null }] : [],
  next_step: `next for ${status}`,
  ...extra,
});

/** Routes for a workspace with no earlier test link: content, link creation, and a journey answer. */
function freshRoutes(status: string | Route, extra: Record<string, Route> = {}): Record<string, Route> {
  return {
    "GET /v1/links": () => json(200, { object: "list", data: [], has_more: false }),
    "POST /v1/content": () => json(201, { object: "content_item", id: "ci_1" }),
    "POST /v1/links": () => json(201, LINK),
    "POST /v1/setup/verify": () => json(200, { object: "setup_verification", url: PAGE, final_url: PAGE, status: "ok", unknown_reason: null, recent_activity: true, checked_at: "x", findings: [] }),
    "GET /v1/setup/journey": () => (typeof status === "string" ? json(200, journey(status)) : status(undefined as never)),
    ...extra,
  };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "trakyo-verify-"));
  out = []; err = []; reqs = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("isLocalUrl and sameDestination", () => {
  it("recognises the hosts the server cannot fetch", () => {
    for (const u of ["http://localhost:3000", "http://127.0.0.1/x", "http://[::1]:8080", "http://app.localhost:3000"]) expect(isLocalUrl(u)).toBe(true);
    for (const u of ["https://acme.test", "https://localhost.acme.test", "not a url"]) expect(isLocalUrl(u)).toBe(false);
  });
  it("matches a destination the API tidied, and nothing else", () => {
    expect(sameDestination("http://localhost:3000", "http://LOCALHOST:3000/")).toBe(true);
    expect(sameDestination("http://localhost:3000/pricing/", "http://localhost:3000/pricing")).toBe(true);
    expect(sameDestination("http://localhost:3000/a", "http://localhost:3000/b")).toBe(false);
    expect(sameDestination(PAGE, LOCAL)).toBe(false);
  });
});

describe("verify: usage", () => {
  it("needs --url or --visitor", async () => {
    expect(await run(["verify"], api({}))).toBe(2);
    expect(err.join()).toContain("--url");
    expect(reqs).toHaveLength(0);
  });
  it("refuses an empty --visitor", async () => {
    expect(await run(["verify", "--visitor", "  "], api({}))).toBe(2);
    expect(reqs).toHaveLength(0);
  });
});

describe("verify: step 1, the page check", () => {
  it("skips the page check for localhost, and says so", async () => {
    expect(await run(["verify", "--url", LOCAL], api(freshRoutes("no_visit")))).toBe(20);
    expect(reqs.some((r) => r.path === "/v1/setup/verify")).toBe(false);
    expect(out.join("\n")).toContain("cannot fetch http://localhost:3000");
  });

  it("shows the findings and their fixes, and goes on to the test link", async () => {
    const verdict = {
      object: "setup_verification", url: PAGE, final_url: PAGE, status: "broken", unknown_reason: null, recent_activity: false, checked_at: "2026-12-30T00:00:00Z",
      findings: [{ code: "SCRIPT_DEFERRED", severity: "critical", explain: "The tag loads after the page is ready.", fix: "<script src=\"https://trky.io/api/js/latest.js\"></script>" }],
    };
    const routes = freshRoutes("no_visit", { "POST /v1/setup/verify": () => json(200, verdict) });
    expect(await run(["verify", "--url", PAGE], api(routes))).toBe(20);
    expect(reqs.find((r) => r.path === "/v1/setup/verify")!.body).toEqual({ url: PAGE });
    const text = out.join("\n");
    expect(text).toContain("Page check: broken");
    expect(text).toContain("[critical] SCRIPT_DEFERRED");
    expect(text).toContain("fix: <script");
  });

  it("reports an unknown page check as unknown, not as broken", async () => {
    const verdict = { object: "setup_verification", url: PAGE, final_url: PAGE, status: "unknown", unknown_reason: "js_rendered", recent_activity: null, checked_at: "x", findings: [] };
    await run(["verify", "--url", PAGE], api(freshRoutes("no_visit", { "POST /v1/setup/verify": () => json(200, verdict) })));
    expect(out.join("\n")).toContain("Page check: unknown (js_rendered)");
    expect(out.join("\n")).not.toContain("broken");
  });

  it("an API refusal of the page check is an error (exit 1), not a silent pass", async () => {
    const r = json(422, { error: { code: "unreachable", message: "Page did not load" } });
    expect(await run(["verify", "--url", PAGE], api(freshRoutes("no_visit", { "POST /v1/setup/verify": () => r })))).toBe(1);
    expect(err.join()).toContain("unreachable");
  });
});

describe("verify: step 2, the test link", () => {
  it("makes a tagged link to the page and prints the steps", async () => {
    const io = api(freshRoutes("no_visit"));
    expect(await run(["verify", "--url", PAGE], io), err.join("|")).toBe(20);
    const content = reqs.find((r) => r.path === "/v1/content")!;
    expect(content.body).toEqual({ source: "trakyo-verify", name: "trakyo-verify" });
    const link = reqs.find((r) => r.method === "POST" && r.path === "/v1/links")!;
    expect(link.body).toEqual({ url: PAGE, content_item_id: "ci_1" });
    const text = out.join("\n");
    expect(text).toContain("Test link: https://trakyo.link/x1");
    expect(text).toContain("window.trakyo_id");
    expect(text).toContain(`npx trakyo verify --url ${PAGE} --visitor <that id>`);
    expect(reqs.some((r) => r.path === "/v1/setup/journey")).toBe(false);
  });

  it("reuses the link from an earlier run instead of making another", async () => {
    const existing = { ...LINK, url: PAGE };
    const routes = freshRoutes("no_visit", {
      "GET /v1/links": () => json(200, { object: "list", data: [existing], has_more: false }),
    });
    expect(await run(["verify", "--url", PAGE], api(routes))).toBe(20);
    expect(reqs.some((r) => r.method === "POST" && (r.path === "/v1/links" || r.path === "/v1/content"))).toBe(false);
    expect(out.join("\n")).toContain("Test link (reused)");
  });

  it("follows the link across pages of links to find the old one", async () => {
    const other = { ...LINK, key: "zz", url: "https://other.test" };
    const routes = freshRoutes("no_visit", {
      "GET /v1/links": (req) =>
        req.query.get("starting_after")
          ? json(200, { object: "list", data: [{ ...LINK, url: PAGE }], has_more: false })
          : json(200, { object: "list", data: [other], has_more: true }),
    });
    // The page cursor for these pages is the last row's {domain_id}:{key}.
    expect(await run(["verify", "--url", PAGE], api(routes))).toBe(20);
    expect(out.join("\n")).toContain("(reused)");
  });

  it("with --json, prints the run as one object and still exits 20", async () => {
    expect(await run(["verify", "--url", LOCAL, "--json"], api(freshRoutes("no_visit")))).toBe(20);
    const parsed = JSON.parse(out.join("\n"));
    expect(parsed).toMatchObject({ object: "setup_verify_run", status: "waiting_for_visitor", test_link: { short_link: LINK.short_link, reused: false } });
    expect(parsed.notes[0]).toContain("cannot fetch");
  });
});

describe("verify: step 3, the journey, one exit code per status", () => {
  const cases: Array<[string, number]> = [
    ["attributed", 0],
    ["no_visit", 10],
    ["visit_not_from_link", 11],
    ["visit_from_link", 12],
    ["converted_unattributed", 13],
  ];
  for (const [status, code] of cases) {
    it(`${status} exits ${code} and prints the next step`, async () => {
      expect(await run(["verify", "--visitor", "tid_42"], api(freshRoutes(status)))).toBe(code);
      expect(reqs.find((r) => r.path === "/v1/setup/journey")!.query.get("trakyo_id")).toBe("tid_42");
      expect(out.join("\n")).toContain(`next for ${status}`);
    });
  }

  it("an unknown status from a newer API exits 14", async () => {
    expect(await run(["verify", "--visitor", "tid_42"], api(freshRoutes("some_future_status")))).toBe(14);
    expect(out.join("\n")).toContain("some_future_status");
  });

  it("only attributed is a success: the sale line says credited or not", async () => {
    await run(["verify", "--visitor", "tid_42"], api(freshRoutes("converted_unattributed")));
    expect(out.join("\n")).toContain("Sale order_1: not credited (no_click)");
    out = [];
    await run(["verify", "--visitor", "tid_42"], api(freshRoutes("attributed")));
    expect(out.join("\n")).toContain("Attributed");
  });

  it("--json prints the raw journey response", async () => {
    expect(await run(["verify", "--visitor", "tid_42", "--json"], api(freshRoutes("visit_from_link")))).toBe(12);
    expect(JSON.parse(out.join("\n"))).toEqual(journey("visit_from_link"));
  });

  it("an API error on the journey exits 1 with the message", async () => {
    const routes = freshRoutes("no_visit", { "GET /v1/setup/journey": () => json(401, { error: { code: "invalid_api_key", message: "bad key" } }) });
    expect(await run(["verify", "--visitor", "tid_42"], api(routes))).toBe(1);
    expect(err.join()).toContain("invalid_api_key");
  });
});

describe("verify: Playwright", () => {
  it("is optional: with it absent from the project, the printed steps are the path", async () => {
    expect(await loadPlaywrightFrom(dir)).toBeUndefined();
    expect(await run(["verify", "--url", PAGE], api(freshRoutes("no_visit")))).toBe(20);
    expect(out.join("\n")).toContain("window.trakyo_id");
  });

  it("when present, opens the link, reads window.trakyo_id and goes on to the journey", async () => {
    const seen: string[] = [];
    const pw = fakePlaywright({ visitor: "tid_browser", seen });
    const code = await run(["verify", "--url", PAGE], api(freshRoutes("visit_from_link"), { loadPlaywright: async () => pw }));
    expect(code).toBe(12);
    expect(seen).toEqual(["https://trakyo.link/x1"]);
    expect(reqs.find((r) => r.path === "/v1/setup/journey")!.query.get("trakyo_id")).toBe("tid_browser");
    expect(out.join("\n")).toContain("Visitor id: tid_browser");
  });

  it("when present but no id appears, says why and exits 20", async () => {
    const pw = fakePlaywright({ visitor: undefined, seen: [] });
    expect(await run(["verify", "--url", PAGE], api(freshRoutes("no_visit"), { loadPlaywright: async () => pw }))).toBe(20);
    expect(out.join("\n")).toContain("No visitor id appeared");
    expect(reqs.some((r) => r.path === "/v1/setup/journey")).toBe(false);
  });

  it("when the browser cannot start, the printed steps still work", async () => {
    const pw: PlaywrightLike = { chromium: { launch: async () => { throw new Error("no browser"); } } };
    expect(await visitorFromBrowser(pw, LINK.short_link)).toBeUndefined();
  });
});

/** A stand-in for Playwright's chromium: one page whose window.trakyo_id is `visitor` (or none). */
function fakePlaywright({ visitor, seen, agents = [] }: { visitor: string | undefined; seen: string[]; agents?: (string | undefined)[] }): PlaywrightLike {
  return {
    chromium: {
      launch: async () => ({
        newPage: async (options?: { userAgent?: string }) => ({
          ...(agents.push(options?.userAgent), {}),
          goto: async (url: string) => { seen.push(url); },
          waitForFunction: async () => {
            if (!visitor) throw new Error("timeout");
            return { jsonValue: async () => visitor };
          },
        }),
        close: async () => {},
      }),
    },
  };
}

describe("the headless browser", () => {
  it("opens the link as an ordinary Chrome, so the link service records the click (not a bot's)", async () => {
    const agents: (string | undefined)[] = [];
    await visitorFromBrowser(fakePlaywright({ visitor: "v1", seen: [], agents }), LINK.short_link);
    expect(agents[0]).toMatch(/Chrome\//);
    expect(agents[0]).not.toMatch(/Headless/i);
  });
});

describe("when the browser cannot help", () => {
  it("says Chromium could not start, not that the page has no tag", async () => {
    const problems: string[] = [];
    const pw: PlaywrightLike = { chromium: { launch: async () => { throw new Error("Executable doesn't exist"); } } };
    expect(await visitorFromBrowser(pw, "https://x", 100, (p) => problems.push(p))).toBeUndefined();
    expect(problems).toEqual(["launch"]);
  });

  it("says no id appeared when the page opened but set none", async () => {
    const problems: string[] = [];
    expect(await visitorFromBrowser(fakePlaywright({ visitor: undefined, seen: [] }), "https://x", 100, (p) => problems.push(p))).toBeUndefined();
    expect(problems).toEqual(["no_id"]);
  });
});
