import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getTrakyoId, identify, inject, scriptUrl, trackConversion } from "../src/index.js";
import { Analytics, useTrakyoId } from "../src/react.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const w = window as Window & { trakyo?: unknown; trakyo_id?: string };

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  delete w.trakyo;
  delete w.trakyo_id;
  vi.useRealTimers();
});

const scripts = () => Array.from(document.querySelectorAll("script"));
function load(api: Record<string, unknown> = {}) {
  w.trakyo = { trackConversion: vi.fn(async () => ({ success: true, event_id: "e1" })), identify: vi.fn(async () => true), ...api };
}

describe("inject", () => {
  it("adds the script once, async, from the host", () => {
    inject({ host: "go.acme.com" });
    inject({ host: "go.acme.com" });
    expect(scripts()).toHaveLength(1);
    expect(scripts()[0]!.src).toBe("https://go.acme.com/api/js/latest.js");
    expect(scripts()[0]!.async).toBe(true);
    expect(Array.isArray(w.trakyo)).toBe(true);
  });
  it("defaults to trakyo.link and accepts a pasted URL", () => {
    expect(scriptUrl()).toBe("https://trakyo.link/api/js/latest.js");
    expect(scriptUrl({ host: "https://go.acme.com/" })).toBe("https://go.acme.com/api/js/latest.js");
    expect(scriptUrl({ src: "https://cdn.acme.com/t.js" })).toBe("https://cdn.acme.com/t.js");
  });
  it("loads only an https src", () => {
    expect(() => scriptUrl({ src: "data:text/javascript,alert(1)" })).toThrow(/https/);
    expect(() => scriptUrl({ src: "http://cdn.acme.com/t.js" })).toThrow(/https/);
    expect(() => scriptUrl({ src: "javascript:alert(1)" })).toThrow(/https/);
  });
  it("refuses a host that could inject markup", () => {
    expect(() => scriptUrl({ host: 'x"><img src=x>' })).toThrow(/not a hostname/);
  });
  it("leaves a tag pasted by hand alone", () => {
    const s = document.createElement("script");
    s.src = "https://go.acme.com/api/js/latest.js";
    document.head.appendChild(s);
    inject({ host: "other.com" });
    expect(scripts()).toHaveLength(1);
  });
  it("does nothing when the script is already running", () => {
    load();
    inject();
    expect(scripts()).toHaveLength(0);
  });
});

describe("calls", () => {
  it("waits for the script, then tracks a conversion", async () => {
    inject();
    const p = trackConversion({ value: 49, currency: "USD", orderId: "o1" });
    setTimeout(() => load(), 120);
    expect(await p).toEqual({ success: true, event_id: "e1" });
    expect((w.trakyo as { trackConversion: ReturnType<typeof vi.fn> }).trackConversion).toHaveBeenCalledWith({ value: 49, currency: "USD", orderId: "o1" });
  });
  it("never throws: says the script did not load", async () => {
    expect(await trackConversion({ value: 1 }, 60)).toEqual({ error: "trakyo_not_loaded" });
    expect(await identify({ email: "a@b.co" }, 60)).toBe(false);
  });
  it("turns a script error into a result", async () => {
    load({ trackConversion: () => Promise.reject(new Error("boom")), identify: () => { throw new Error("x"); } });
    expect(await trackConversion({ value: 1 })).toEqual({ error: "boom" });
    expect(await identify({ email: "a@b.co" })).toBe(false);
  });
  it("reads the visitor id once it is set", async () => {
    const p = getTrakyoId(1000);
    setTimeout(() => { w.trakyo_id = "v_123"; }, 80);
    expect(await p).toBe("v_123");
    expect(await getTrakyoId(30)).toBe("v_123");
    delete w.trakyo_id;
    expect(await getTrakyoId(30)).toBeNull();
  });
});

describe("waiting", () => {
  it("stops polling when aborted, and clamps an endless timeout", async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    const p = getTrakyoId(Infinity, ac.signal);
    await vi.advanceTimersByTimeAsync(200);
    ac.abort();
    expect(await p).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    const q = getTrakyoId(Infinity);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await q).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("react errors", () => {
  it("a bad host logs and skips instead of breaking the page", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const el = document.createElement("div");
    document.body.appendChild(el);
    await act(async () => { createRoot(el).render(<Analytics host={'x"><img'} />); });
    expect(scripts()).toHaveLength(0);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("react", () => {
  it("<Analytics/> injects on mount and useTrakyoId reads the id", async () => {
    w.trakyo_id = "v_9";
    const el = document.createElement("div");
    document.body.appendChild(el);
    let seen: string | null = "unset";
    function Probe() { seen = useTrakyoId(100); return null; }
    await act(async () => { createRoot(el).render(<><Analytics host="go.acme.com" /><Probe /></>); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(scripts().map((s) => s.src)).toEqual(["https://go.acme.com/api/js/latest.js"]);
    expect(seen).toBe("v_9");
  });
});
