import { describe, expect, it, vi } from "vitest";
import {
  AuthenticationError, ConflictError, InternalServerError, RateLimitError, Trakyo, TrakyoClient,
  TrakyoConnectionError, TrakyoError, TrakyoTimeoutError,
} from "../src/index.js";
import { buildPath, buildQuery } from "../src/client.js";
import { nextQuery } from "../src/trakyo.js";

type Call = { url: string; init: RequestInit & { headers: Record<string, string> } };

function fakeFetch(responses: Array<Response | Error | (() => Response | Promise<Response>)>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string, init: Call["init"]) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const apiError = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json(status, { error: { type: "x", code, message: `m-${code}`, doc_url: `https://trakyo.io/docs/errors/${code}`, request_id: "req_1", ...extra } });

const opts = (f: typeof fetch) => ({ apiKey: "tky_test_abc", fetch: f, baseURL: "https://api.test" });

describe("requests", () => {
  it("sends the key, user agent, query and JSON body", async () => {
    const { fetch, calls } = fakeFetch([json(200, { data: [], has_more: false })]);
    const t = new Trakyo({ ...opts(fetch), userAgent: "my-app/1.0" });
    await t.get("/v1/links", { query: { limit: 5, domain: undefined } as never });
    expect(calls[0]!.url).toBe("https://api.test/v1/links?limit=5");
    expect(calls[0]!.init.headers.authorization).toBe("Bearer tky_test_abc");
    expect(calls[0]!.init.headers["user-agent"]).toMatch(/^trakyo-node\/\S+ my-app\/1\.0$/);
  });

  it("fills and encodes path params", async () => {
    const { fetch, calls } = fakeFetch([json(200, {})]);
    await new Trakyo(opts(fetch)).links.get("d/1", "a b");
    expect(calls[0]!.url).toBe("https://api.test/v1/links/d%2F1/a%20b");
  });

  it("sends X-Trakyo-Account for an agency client", async () => {
    const { fetch, calls } = fakeFetch([json(200, {})]);
    await new Trakyo({ ...opts(fetch), account: "acc-1" }).keys.self();
    expect(calls[0]!.init.headers["x-trakyo-account"]).toBe("acc-1");
  });

  it("needs a key, and says how to get one", () => {
    const old = process.env.TRAKYO_API_KEY;
    delete process.env.TRAKYO_API_KEY;
    expect(() => new Trakyo({ fetch: vi.fn() as never })).toThrow(/npx trakyo init/);
    process.env.TRAKYO_API_KEY = old;
  });

  it("reads TRAKYO_API_KEY", async () => {
    process.env.TRAKYO_API_KEY = "tky_test_env";
    const { fetch, calls } = fakeFetch([json(200, {})]);
    await new Trakyo({ fetch, baseURL: "https://api.test" }).keys.self();
    expect(calls[0]!.init.headers.authorization).toBe("Bearer tky_test_env");
    delete process.env.TRAKYO_API_KEY;
  });

  it("createSandbox sends no key even when TRAKYO_API_KEY is set", async () => {
    process.env.TRAKYO_API_KEY = "tky_live_real";
    const { fetch, calls } = fakeFetch([json(201, {})]);
    await Trakyo.createSandbox({ fetch, baseURL: "https://api.test" });
    expect(calls[0]!.init.headers.authorization).toBeUndefined();
    delete process.env.TRAKYO_API_KEY;
  });

  it("refuses to send a key over plain http, except to localhost", () => {
    expect(() => new Trakyo({ apiKey: "k", fetch: vi.fn() as never, baseURL: "http://api.example.com" })).toThrow(/https/);
    expect(() => new Trakyo({ apiKey: "k", fetch: vi.fn() as never, baseURL: "http://127.0.0.1:8790" })).not.toThrow();
  });

  it("createSandbox sends no key and never retries", async () => {
    const { fetch, calls } = fakeFetch([apiError(503, "sandbox_unavailable")]);
    await expect(Trakyo.createSandbox({ fetch, baseURL: "https://api.test" })).rejects.toBeInstanceOf(InternalServerError);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.headers.authorization).toBeUndefined();
  });
});

describe("errors", () => {
  it("throws a typed error with code, request id and doc link", async () => {
    const { fetch } = fakeFetch([apiError(401, "invalid_api_key")]);
    const err = await new Trakyo(opts(fetch)).keys.self().catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect(err).toBeInstanceOf(TrakyoError);
    expect(err).toMatchObject({ status: 401, code: "invalid_api_key", requestId: "req_1", docUrl: "https://trakyo.io/docs/errors/invalid_api_key" });
  });

  it("copes with a non-JSON error page", async () => {
    const { fetch } = fakeFetch([new Response("<html>bad gateway</html>", { status: 502 }), new Response("x", { status: 502 }), new Response("x", { status: 502 })]);
    const err = await new Trakyo(opts(fetch)).keys.self().catch((e) => e);
    expect(err).toBeInstanceOf(InternalServerError);
    expect(err.code).toBe("http_502");
  });
});

describe("retries", () => {
  it("retries a GET on 5xx", async () => {
    const { fetch, calls } = fakeFetch([apiError(503, "unavailable"), json(200, { ok: 1 }, {})]);
    vi.useFakeTimers();
    const p = new Trakyo(opts(fetch)).keys.self();
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await p).toEqual({ ok: 1 });
    expect(calls[1]!.init.headers["x-trakyo-retry-count"]).toBe("1");
  });

  it("gives up after maxRetries with the last error", async () => {
    const { fetch, calls } = fakeFetch([apiError(429, "rate_limited"), apiError(429, "rate_limited")]);
    const t = new Trakyo({ ...opts(fetch), maxRetries: 1 });
    vi.useFakeTimers();
    const p = t.keys.self().catch((e) => e);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await p).toBeInstanceOf(RateLimitError);
    expect(calls).toHaveLength(2);
  });

  it("waits out a 409 on an idempotent write (the same key still in flight), same key", async () => {
    const { fetch, calls } = fakeFetch([apiError(409, "idempotency_in_progress"), json(201, { id: "c1" })]);
    vi.useFakeTimers();
    const p = new Trakyo(opts(fetch)).conversions.create({} as never);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await p).toEqual({ id: "c1" });
    expect(calls[0]!.init.headers["idempotency-key"]).toBe(calls[1]!.init.headers["idempotency-key"]);
  });

  it("a 409 that outlasts the retries says which key to re-send with", async () => {
    const { fetch } = fakeFetch([apiError(409, "x"), apiError(409, "x"), apiError(409, "x")]);
    vi.useFakeTimers();
    const p = new Trakyo(opts(fetch)).conversions.create({} as never, { idempotencyKey: "order-7" }).catch((e) => e);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    const err = await p;
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.idempotencyKey).toBe("order-7");
  });

  it("never retries a 409 elsewhere (a real conflict)", async () => {
    const { fetch, calls } = fakeFetch([apiError(409, "slug_taken")]);
    const err = await new Trakyo(opts(fetch)).links.create({ url: "u", content_item_id: "c" }).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect(calls).toHaveLength(1);
  });

  it("hands a Retry-After over a minute to the caller instead of sleeping", async () => {
    const { fetch, calls } = fakeFetch([json(429, { error: { code: "rate_limited", message: "m" } }, { "retry-after": "3600" })]);
    const err = await new Trakyo(opts(fetch)).keys.self().catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(calls).toHaveLength(1);
  });

  it("a retried DELETE that finds the thing gone succeeded", async () => {
    const { fetch } = fakeFetch([apiError(503, "x"), apiError(404, "not_found")]);
    vi.useFakeTimers();
    const p = new Trakyo(opts(fetch)).links.delete("d", "k");
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await p).toBeUndefined();
  });

  it("a DELETE's 404 after only a 429 is still an error (nothing ran)", async () => {
    const { fetch } = fakeFetch([apiError(429, "rate_limited"), apiError(404, "not_found")]);
    vi.useFakeTimers();
    const p = new Trakyo(opts(fetch)).sites.remove("never.example").catch((e) => e);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect((await p).code).toBe("not_found");
  });

  it("a timeout on an idempotent write carries the key to re-send with", async () => {
    const hang = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const err = await new Trakyo({ ...opts(hang as never), timeoutMs: 20, maxRetries: 0 }).conversions.create({} as never, { idempotencyKey: "order-9" }).catch((e) => e);
    expect(err).toBeInstanceOf(TrakyoTimeoutError);
    expect(err.idempotencyKey).toBe("order-9");
    const { fetch } = fakeFetch([new TypeError("ECONNRESET")]);
    const err2 = await new Trakyo({ ...opts(fetch), maxRetries: 0 }).leads.list().catch((e) => e);
    expect(err2.idempotencyKey).toBeUndefined();
  });

  it("a client-wide Idempotency-Key is ignored: each write gets its own", async () => {
    const { fetch, calls } = fakeFetch([json(201, {}), json(201, {})]);
    const t = new Trakyo({ ...opts(fetch), headers: { "Idempotency-Key": "shared" } });
    await t.conversions.create({ event: { external_id: "a" } } as never);
    await t.conversions.create({ event: { external_id: "b" } } as never);
    const keys = calls.map((c) => c.init.headers["idempotency-key"]);
    expect(keys).not.toContain("shared");
    expect(new Set(keys).size).toBe(2);
  });

  it("refuses . and .. as path params, and a body on GET", async () => {
    const t = new Trakyo(opts(vi.fn() as never));
    await expect(t.links.delete("dom_1", "..")).rejects.toThrow(/cannot be/);
    await expect(t.leads.get(".")).rejects.toThrow(/cannot be/);
    await expect(t.request("get", "/v1/keys/self", { body: {} })).rejects.toThrow(/no body|cannot carry/);
  });

  it("a first DELETE's 404 is still an error", async () => {
    const { fetch } = fakeFetch([apiError(404, "not_found")]);
    await expect(new Trakyo(opts(fetch)).links.delete("d", "k")).rejects.toThrow(/not_found/);
  });

  it("the timeout covers a body that stalls", async () => {
    const stall = vi.fn((_u: string, init: RequestInit) => {
      const body = new ReadableStream({ start(c) { init.signal!.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError"))); } });
      return Promise.resolve(new Response(body, { status: 200 }));
    });
    const err = await new Trakyo({ ...opts(stall as never), timeoutMs: 30, maxRetries: 0 }).keys.self().catch((e) => e);
    expect(err).toBeInstanceOf(TrakyoTimeoutError);
  });

  it("client-level headers of any case: no doubled Authorization or Idempotency-Key", async () => {
    const { fetch, calls } = fakeFetch([json(201, {})]);
    await new Trakyo({ ...opts(fetch), headers: { "Idempotency-Key": "stable-1", Authorization: "Bearer other" } }).conversions.create({} as never, { headers: { "Idempotency-Key": "per-call" } });
    const h = calls[0]!.init.headers;
    expect(h["idempotency-key"]).toBe("per-call");
    expect(Object.keys(h).filter((k) => k.toLowerCase() === "authorization")).toHaveLength(1);
    expect(Object.keys(h).filter((k) => k.toLowerCase() === "idempotency-key")).toHaveLength(1);
  });

  it("gives a conversion one Idempotency-Key, the same on every retry", async () => {
    const { fetch, calls } = fakeFetch([apiError(500, "internal"), new TypeError("socket hang up"), json(201, { id: "c1" })]);
    vi.useFakeTimers();
    const p = new Trakyo(opts(fetch)).conversions.create({} as never);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await p).toEqual({ id: "c1" });
    const keys = calls.map((c) => c.init.headers["idempotency-key"]);
    expect(keys[0]).toMatch(/^trakyo-node-/);
    expect(new Set(keys).size).toBe(1);
  });

  it("keeps a caller's Idempotency-Key", async () => {
    const { fetch, calls } = fakeFetch([json(201, {})]);
    await new Trakyo(opts(fetch)).conversions.create({} as never, { idempotencyKey: "order-42" });
    expect(calls[0]!.init.headers["idempotency-key"]).toBe("order-42");
  });

  it("does not replay a link POST after a 5xx: the link may exist", async () => {
    const { fetch, calls } = fakeFetch([apiError(500, "internal")]);
    const err = await new Trakyo(opts(fetch)).links.create({ url: "u", content_item_id: "c" }).catch((e) => e);
    expect(err).toBeInstanceOf(InternalServerError);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.headers["idempotency-key"]).toBeUndefined();
  });

  it("does retry a link POST on 429: nothing was written", async () => {
    const { fetch, calls } = fakeFetch([apiError(429, "rate_limited", {}), json(201, { key: "k" })]);
    vi.useFakeTimers();
    const p = new Trakyo(opts(fetch)).links.create({ url: "u", content_item_id: "c" });
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await p).toEqual({ key: "k" });
    expect(calls).toHaveLength(2);
  });

  it("retries a dropped POST /v1/automations with the same key", async () => {
    const { fetch, calls } = fakeFetch([new TypeError("ECONNRESET"), json(201, { id: "a1" })]);
    vi.useFakeTimers();
    const p = new Trakyo(opts(fetch)).post("/v1/automations", { body: {} as never });
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await p).toEqual({ id: "a1" });
    expect(calls[0]!.init.headers["idempotency-key"]).toBeDefined();
    expect(calls[1]!.init.headers["idempotency-key"]).toBe(calls[0]!.init.headers["idempotency-key"]);
  });

  it("a 2xx that is not JSON is a TrakyoError carrying the key", async () => {
    const { fetch } = fakeFetch([new Response("<html>ok</html>", { status: 200 })]);
    const err = await new Trakyo(opts(fetch)).conversions.create({} as never, { idempotencyKey: "k-5" }).catch((e) => e);
    expect(err).toBeInstanceOf(TrakyoError);
    expect(err.idempotencyKey).toBe("k-5");
  });

  it("does not replay a link POST after a dropped connection", async () => {
    const { fetch, calls } = fakeFetch([new TypeError("ECONNRESET")]);
    const err = await new Trakyo(opts(fetch)).links.create({ url: "u", content_item_id: "c" }).catch((e) => e);
    expect(err).toBeInstanceOf(TrakyoConnectionError);
    expect(calls).toHaveLength(1);
  });

  it("times out", async () => {
    const hang = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const err = await new Trakyo({ ...opts(hang as never), timeoutMs: 20, maxRetries: 0 }).keys.self().catch((e) => e);
    expect(err).toBeInstanceOf(TrakyoTimeoutError);
  });

  it("stops at once when the caller aborts", async () => {
    const ac = new AbortController();
    const hang = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const p = new Trakyo(opts(hang as never)).keys.self({ signal: ac.signal }).catch((e) => e);
    ac.abort();
    expect((await p).name).toBe("AbortError");
    expect(hang).toHaveBeenCalledTimes(1);
  });
});

describe("pagination", () => {
  it("follows next_cursor", async () => {
    const { fetch, calls } = fakeFetch([
      json(200, { data: [{ id: "1" }, { id: "2" }], has_more: true, next_cursor: "c2" }),
      json(200, { data: [{ id: "3" }], has_more: false, next_cursor: null }),
    ]);
    const ids: unknown[] = [];
    for await (const l of new Trakyo(opts(fetch)).paginate("/v1/leads", { query: { limit: 2 } })) ids.push(l.id);
    expect(ids).toEqual(["1", "2", "3"]);
    expect(calls[1]!.url).toBe("https://api.test/v1/leads?limit=2&starting_after=c2");
  });

  it("stops when the server repeats its cursor", async () => {
    const page = () => json(200, { data: [{ id: "1" }], has_more: true, next_cursor: "same" });
    const { fetch, calls } = fakeFetch([page(), page(), page(), page()]);
    let n = 0;
    for await (const _ of new Trakyo(opts(fetch)).paginate("/v1/leads")) n++;
    expect(calls).toHaveLength(2);
    expect(n).toBe(2);
  });

  it("builds the links cursor from the last row", () => {
    expect(nextQuery("/v1/links", {}, { has_more: true }, [{ domain_id: "d", key: "k" }])).toEqual({ starting_after: "d:k" });
  });
  it("uses after= for cursor endpoints and offset= for offset ones", () => {
    expect(nextQuery("/v1/leads/hot-events", {}, { has_more: true, cursor: "z" }, [1])).toEqual({ after: "z" });
    expect(nextQuery("/v1/content", { limit: 2 }, { has_more: true }, [1, 2])).toEqual({ limit: 2, offset: 2 });
    expect(nextQuery("/v1/domains", {}, { has_more: true }, [1])).toBeUndefined();
  });
});

describe("helpers", () => {
  it("refuses a missing path param", () => {
    expect(() => buildPath("/v1/leads/{id}", {})).toThrow(/Missing path parameter "id"/);
  });
  it("repeats array query values", () => {
    expect(buildQuery({ a: [1, 2], b: null })).toBe("?a=1&a=2");
  });
  it("the low-level client works without a key (sandbox only)", () => {
    expect(() => new TrakyoClient({ fetch: vi.fn() as never })).not.toThrow();
  });
});

describe("sites", () => {
  it("adds and removes another site", async () => {
    const { fetch, calls } = fakeFetch([json(201, { domain: "shop.com" }), new Response(null, { status: 204 })]);
    const t = new Trakyo(opts(fetch));
    await t.sites.add("shop.com");
    expect(calls[0]!.url).toBe("https://api.test/v1/form-capture/sites");
    expect(calls[0]!.init.body).toBe('{"domain":"shop.com"}');
    await t.sites.remove("shop.com");
    expect(calls[1]!.init.method).toBe("DELETE");
  });
});
