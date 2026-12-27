/**
 * @trakyo/analytics: Trakyo's tracking script for apps.
 *
 * The script itself stays hosted (https://<your tracking host>/api/js/latest.js) so fixes reach
 * every site without a redeploy; this package loads it and gives typed access to what it exposes
 * on `window.trakyo`. It does nothing on the server.
 *
 * @see https://trakyo.io/docs
 */

export interface InjectOptions {
  /**
   * Your tracking host: your own domain set up in Trakyo (for example `go.yoursite.com`), which
   * survives ad blockers and keeps first-party cookies. Defaults to `trakyo.link`.
   */
  host?: string;
  /** A full script URL instead of `host`, for a self-hosted copy. */
  src?: string;
}

export interface ConversionOptions {
  /** A saved conversion's id (from Trakyo): its value and currency come from the saved record. */
  id?: string;
  /** The sale amount. Required when `id` is not given. */
  value?: number;
  /** ISO 4217, for example `USD` (the default). */
  currency?: string;
  /** The payment's order id (a Stripe Checkout Session id, for example), so the sale is counted once. */
  orderId?: string;
  email?: string;
  phone?: string;
  name?: string;
}

export interface ConversionResult {
  success?: boolean;
  event_id?: string;
  lead_id?: string;
  idempotent?: boolean;
  error?: string;
  status?: number;
}

interface TrakyoApi {
  trackConversion: (opts: ConversionOptions) => Promise<ConversionResult>;
  identify: (input: { email?: string; phone?: string }) => Promise<boolean>;
}

type TrakyoGlobal = TrakyoApi | unknown[] | undefined;
type Win = Window & { trakyo?: TrakyoGlobal; trakyo_id?: string };

export const DEFAULT_HOST = "trakyo.link";
const HOST_RE = /^[a-z0-9.-]+(:\d+)?$/i;
const SCRIPT_ATTR = "data-trakyo-analytics";
const DEFAULT_WAIT_MS = 10_000;

const win = (): Win | undefined => (typeof window === "undefined" ? undefined : (window as Win));

/** The script URL for a host, refusing anything that is not a plain hostname. */
export function scriptUrl(options: InjectOptions = {}): string {
  if (options.src) {
    // Only an https script, never a data:, javascript: or http: URL.
    if (!/^https:\/\/[^/\s"'<>]+\//i.test(options.src)) throw new Error(`@trakyo/analytics: src must be an https URL`);
    return options.src;
  }
  const host = (options.host ?? DEFAULT_HOST).trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!HOST_RE.test(host)) throw new Error(`@trakyo/analytics: "${options.host}" is not a hostname`);
  return `https://${host}/api/js/latest.js`;
}

function isLoaded(w: Win): boolean {
  const t = w.trakyo;
  return !!t && !Array.isArray(t) && typeof (t as TrakyoApi).trackConversion === "function";
}

function alreadyOnPage(w: Win, src: string): boolean {
  if (isLoaded(w)) return true;
  if (w.document.querySelector(`script[${SCRIPT_ATTR}]`)) return true;
  // The tag pasted in <head> by hand, or by another copy of this package.
  return Array.from(w.document.scripts).some((s) => s.src === src || /\/api\/js\/latest\.js(\?|$)/.test(s.src));
}

/**
 * Load the tracking script once. Safe to call on every render and on the server (it does nothing
 * there). Calls made before it loads wait for it.
 *
 * A booking or form embed (Calendly, Typeform, HubSpot…) on the same page should have the plain
 * tag in `<head>` instead: a script added from JavaScript can load after the embed, and the embed
 * then reloads once to pick up the visitor id.
 */
export function inject(options: InjectOptions = {}): void {
  const w = win();
  if (!w) return;
  const src = scriptUrl(options);
  if (alreadyOnPage(w, src)) return;
  // The hosted script replays an array of queued calls when it starts.
  if (!w.trakyo) w.trakyo = [];
  const el = w.document.createElement("script");
  el.src = src;
  el.async = true;
  el.setAttribute(SCRIPT_ATTR, "");
  (w.document.head ?? w.document.documentElement).appendChild(el);
}

const MAX_WAIT_MS = 60_000;

/**
 * Poll `read` every 50 ms until it returns a value, `timeoutMs` passes (clamped to a minute), or
 * `signal` aborts. Always stops its timer.
 */
function waitFor<T>(read: () => T | undefined, timeoutMs: number, signal?: AbortSignal): Promise<T | undefined> {
  const now = read();
  if (now !== undefined || signal?.aborted) return Promise.resolve(now);
  const limit = Math.min(Math.max(0, Number.isFinite(timeoutMs) ? timeoutMs : MAX_WAIT_MS), MAX_WAIT_MS);
  return new Promise((resolve) => {
    const started = Date.now();
    const finish = (v: T | undefined) => {
      clearInterval(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(v);
    };
    const onAbort = () => finish(undefined);
    const timer = setInterval(() => {
      const v = read();
      if (v !== undefined) finish(v);
      else if (Date.now() - started >= limit) finish(undefined);
    }, 50);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Resolves with the script's API once it has loaded, or undefined after `timeoutMs` (at most a minute). */
export function ready(timeoutMs = DEFAULT_WAIT_MS, signal?: AbortSignal): Promise<TrakyoApi | undefined> {
  const w = win();
  if (!w) return Promise.resolve(undefined);
  return waitFor(() => (isLoaded(w) ? (w.trakyo as TrakyoApi) : undefined), timeoutMs, signal);
}

/**
 * Record a sale or another conversion from the browser (a thank-you page, say). Never throws:
 * resolves with `{ error }` when the script did not load. A sale is better reported from your
 * server with the `trakyo` SDK, keyed on the visitor id from `getTrakyoId()`.
 */
export async function trackConversion(options: ConversionOptions, timeoutMs?: number): Promise<ConversionResult> {
  const api = await ready(timeoutMs);
  if (!api) return { error: "trakyo_not_loaded" };
  try {
    return await api.trackConversion(options);
  } catch (e) {
    return { error: String((e as Error)?.message ?? e) };
  }
}

/** Tell Trakyo who the visitor is (after a custom form or a sign-in). Resolves false when it was not accepted. */
export async function identify(input: { email?: string; phone?: string }, timeoutMs?: number): Promise<boolean> {
  const api = await ready(timeoutMs);
  if (!api) return false;
  try {
    return await api.identify(input);
  } catch {
    return false;
  }
}

/**
 * The visitor id (`trakyo_id`). Save it on your user or order, then send it with server-side
 * conversions (`identity.trakyo_id`): it is what ties a sale to the click that earned it.
 */
export async function getTrakyoId(timeoutMs = DEFAULT_WAIT_MS, signal?: AbortSignal): Promise<string | null> {
  const w = win();
  if (!w) return null;
  const id = await waitFor(() => (typeof w.trakyo_id === "string" && w.trakyo_id ? w.trakyo_id : undefined), timeoutMs, signal);
  return id ?? null;
}
