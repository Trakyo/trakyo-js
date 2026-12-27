import {
  type ApiErrorBody,
  TrakyoAPIError,
  TrakyoConnectionError,
  TrakyoError,
  TrakyoTimeoutError,
  errorFor,
} from "./errors.js";
import type { CommonOptions, HttpMethod, OptionsArg, PathsFor, ResponseBody, paths } from "./types.js";

declare const __TRAKYO_VERSION__: string;
export const VERSION: string = typeof __TRAKYO_VERSION__ === "string" ? __TRAKYO_VERSION__ : "0.0.0-dev";

export const DEFAULT_BASE_URL = "https://api.trakyo.io";

export interface TrakyoOptions {
  /** `tky_live_…` or `tky_test_…`. Defaults to `process.env.TRAKYO_API_KEY`. */
  apiKey?: string;
  /** Defaults to `process.env.TRAKYO_BASE_URL`, then https://api.trakyo.io. */
  baseURL?: string;
  /** For agencies: the client account every call acts on (`X-Trakyo-Account`). */
  account?: string;
  /** Per attempt, in milliseconds. Default 60 000. */
  timeoutMs?: number;
  /** Retries after the first attempt. Default 2. */
  maxRetries?: number;
  /** Bring your own fetch (tests, proxies, older runtimes). */
  fetch?: typeof fetch;
  /** Extra headers on every request. */
  headers?: Record<string, string>;
  /** Added to the User-Agent, e.g. `my-app/1.2.0`. */
  userAgent?: string;
  /** Send no key at all, even if TRAKYO_API_KEY is set (the sandbox call). */
  noAuth?: boolean;
}

/**
 * POSTs whose endpoint stores `Idempotency-Key` and replays the first answer (the API routes that
 * mount idempotencyMiddleware; test/idempotent-routes.test.ts checks each one is in the spec). Only these are
 * retried after the request may have reached the server (a 5xx or a dropped connection), so a
 * retry can never make a second lead, note or conversion.
 * @see https://trakyo.io/docs/idempotency
 */
export const IDEMPOTENT_POSTS: RegExp[] = [
  /^\/v1\/conversions(\/batch)?$/,
  /^\/v1\/conversions\/[^/]+\/reversals$/,
  /^\/v1\/leads$/,
  /^\/v1\/leads\/[^/]+\/notes$/,
  /^\/v1\/transactions$/,
  /^\/v1\/identify$/,
  /^\/v1\/content$/,
  /^\/v1\/sources$/,
  /^\/v1\/youtube\/automations$/,
  /^\/v1\/links\/change-destination$/,
  /^\/v1\/actions\/reports$/,
  /^\/v1\/automations$/,
];

const SAFE_METHODS = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);

function env(name: string): string | undefined {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const v = p?.env?.[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

function randomId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });

/** The longest `Retry-After` the SDK waits out itself; a longer one is handed to the caller. */
export const MAX_RETRY_AFTER_MS = 60_000;

/** `Retry-After` (seconds or an HTTP date) in ms. */
export function retryAfterMs(headers: Headers | undefined): number | undefined {
  const raw = headers?.get("retry-after");
  if (!raw) return undefined;
  const secs = Number(raw);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/** min(0.5 s × 2ⁿ, 8 s), with up to 25 % taken off at random so retrying clients spread out. */
export function backoffMs(attempt: number): number {
  const base = Math.min(500 * 2 ** attempt, 8_000);
  return Math.round(base * (1 - Math.random() * 0.25));
}

export function buildPath(template: string, params: Record<string, unknown> | undefined): string {
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const v = params?.[name];
    if (v === undefined || v === null || v === "") throw new TrakyoError(`Missing path parameter "${name}" for ${template}`);
    // "." and ".." survive encodeURIComponent and the URL parser would resolve them to another route.
    if (v === "." || v === "..") throw new TrakyoError(`Path parameter "${name}" cannot be "${v}"`);
    return encodeURIComponent(String(v));
  });
}

export function buildQuery(query: Record<string, unknown> | undefined): string {
  if (!query) return "";
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) for (const item of v) qs.append(k, String(item));
    else qs.append(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

type AnyOptions = CommonOptions & { path?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown };

/**
 * The low-level client: one typed method per HTTP verb, for every endpoint in
 * https://api.trakyo.io/openapi.json. `Trakyo` adds named helpers on top.
 */
export class TrakyoClient {
  readonly baseURL: string;
  readonly account: string | undefined;
  protected readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly extraHeaders: Record<string, string>;
  private readonly userAgent: string;

  constructor(options: TrakyoOptions = {}) {
    this.apiKey = options.noAuth ? undefined : (options.apiKey ?? env("TRAKYO_API_KEY"));
    this.baseURL = (options.baseURL ?? env("TRAKYO_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    if (!/^https:\/\//i.test(this.baseURL) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(this.baseURL)) {
      throw new TrakyoError(`baseURL must be https (or http on localhost): ${this.baseURL}`);
    }
    this.account = options.account;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    const f = options.fetch ?? (globalThis as { fetch?: typeof fetch }).fetch;
    if (!f) throw new TrakyoError("No fetch available. Use Node 20+ or pass `fetch` to the client.");
    this.fetchImpl = f;
    // A client-wide Idempotency-Key would make every write share one key, so later ones would be
    // answered with the first's response and never stored. Keys are per call only.
    const { "idempotency-key": _perClientKey, ...rest } = lowerKeys(options.headers);
    this.extraHeaders = rest;
    this.userAgent = [`trakyo-node/${VERSION}`, options.userAgent].filter(Boolean).join(" ");
  }

  get<P extends PathsFor<"get">>(path: P, ...args: OptionsArg<P, "get">): Promise<ResponseBody<P, "get">> {
    return this.request("get", path, args[0] as AnyOptions);
  }
  post<P extends PathsFor<"post">>(path: P, ...args: OptionsArg<P, "post">): Promise<ResponseBody<P, "post">> {
    return this.request("post", path, args[0] as AnyOptions);
  }
  put<P extends PathsFor<"put">>(path: P, ...args: OptionsArg<P, "put">): Promise<ResponseBody<P, "put">> {
    return this.request("put", path, args[0] as AnyOptions);
  }
  patch<P extends PathsFor<"patch">>(path: P, ...args: OptionsArg<P, "patch">): Promise<ResponseBody<P, "patch">> {
    return this.request("patch", path, args[0] as AnyOptions);
  }
  delete<P extends PathsFor<"delete">>(path: P, ...args: OptionsArg<P, "delete">): Promise<ResponseBody<P, "delete">> {
    return this.request("delete", path, args[0] as AnyOptions);
  }

  /** Any call, untyped. Prefer get/post/…; this is for endpoints newer than your SDK. */
  async request<T = any>(method: HttpMethod, path: string, options: AnyOptions = {}): Promise<T> {
    const verb = method.toUpperCase();
    if ((verb === "GET" || verb === "HEAD") && options.body !== undefined) throw new TrakyoError(`${verb} cannot carry a body`);
    const url = this.baseURL + buildPath(path, options.path) + buildQuery(options.query);
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": this.userAgent,
      ...this.extraHeaders,
    };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    if (this.account) headers["x-trakyo-account"] = this.account;
    Object.assign(headers, lowerKeys(options.headers));
    const hasBody = options.body !== undefined;
    if (hasBody) headers["content-type"] = "application/json";

    // Made before the first attempt, so every retry carries the same key.
    const honorsKey = verb === "POST" && IDEMPOTENT_POSTS.some((r) => r.test(path));
    const idemKey = options.idempotencyKey ?? headers["idempotency-key"] ?? (honorsKey ? `trakyo-node-${randomId()}` : undefined);
    if (idemKey) headers["idempotency-key"] = idemKey;
    // A key on an endpoint that ignores it protects nothing, so only these replay a write.
    const replaySafe = SAFE_METHODS.has(verb) || honorsKey;

    const maxRetries = Math.max(0, options.maxRetries ?? this.maxRetries);
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const body = hasBody ? JSON.stringify(options.body) : undefined;

    // Whether an earlier attempt may have reached the handler (a timeout, a dropped connection, a
    // 5xx): only then does a DELETE's 404 mean the first one worked.
    let mayHaveRun = false;
    const withKey = <E extends TrakyoError>(e: E): E => { if (idemKey) e.idempotencyKey = idemKey; return e; };
    for (let attempt = 0; ; attempt++) {
      if (attempt > 0) headers["x-trakyo-retry-count"] = String(attempt);
      const timeout = new AbortController();
      // One timer per attempt, covering the response body too: a server that sends headers and
      // then stalls still times out.
      const timer = setTimeout(() => timeout.abort(), timeoutMs);
      const signal = options.signal ? anySignal([options.signal, timeout.signal]) : timeout.signal;
      let res: Response;
      let text: string;
      try {
        res = await this.fetchImpl(url, { method: verb, headers, body, signal });
        text = res.status === 204 ? "" : await res.text();
      } catch (err) {
        clearTimeout(timer);
        if (options.signal?.aborted) throw err;
        const timedOut = timeout.signal.aborted;
        // A timeout or a dropped connection may have reached the server: retry only when a replay is safe.
        if (attempt < maxRetries && replaySafe) {
          mayHaveRun = true;
          await sleep(backoffMs(attempt), options.signal);
          continue;
        }
        if (timedOut) throw withKey(new TrakyoTimeoutError(`${verb} ${path} timed out after ${timeoutMs} ms`, { cause: err }));
        throw withKey(new TrakyoConnectionError(`${verb} ${path} failed: ${(err as Error)?.message ?? err}`, { cause: err }));
      }
      clearTimeout(timer);

      if (res.ok) {
        if (!text) return undefined as T;
        try {
          return JSON.parse(text) as T;
        } catch (e) {
          // A 2xx that is not JSON (a proxy page): the write may be stored, so hand back the key.
          throw withKey(new TrakyoError(`${verb} ${path} answered ${res.status} with a body that is not JSON`, { cause: e }));
        }
      }

      // A DELETE retried after a lost answer finds the thing already gone: the first one worked.
      if (res.status === 404 && verb === "DELETE" && mayHaveRun) return undefined as T;

      const wait = retryAfterMs(res.headers);
      const retryable =
        res.status === 429 || // the rate limiter answers before the handler runs: nothing was written
        // 409 on an idempotent write: the same key is still being processed (an earlier attempt
        // that timed out on our side). Waiting gets its answer; giving up invites a re-send.
        (res.status === 409 && honorsKey) ||
        ((res.status === 408 || res.status >= 500) && replaySafe);
      if (attempt < maxRetries && retryable && (wait === undefined || wait <= MAX_RETRY_AFTER_MS)) {
        if (res.status >= 500 || res.status === 408) mayHaveRun = true;
        await sleep(wait ?? backoffMs(attempt), options.signal);
        continue;
      }
      throw withKey(errorFor(res.status, parseError(res, text), res.headers));
    }
  }
}

function parseError(res: Response, text: string): ApiErrorBody {
  try {
    const parsed = JSON.parse(text) as { error?: ApiErrorBody };
    if (parsed?.error && typeof parsed.error.code === "string") return parsed.error;
  } catch {
    // not JSON (a proxy or CDN page): fall through
  }
  return { code: `http_${res.status}`, message: text.slice(0, 300) || res.statusText || "Request failed" };
}

function lowerKeys(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) out[k.toLowerCase()] = v;
  return out;
}

function anySignal(signals: AbortSignal[]): AbortSignal {
  const any = (AbortSignal as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (any) return any(signals);
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) { c.abort(s.reason); break; }
    s.addEventListener("abort", () => c.abort(s.reason), { once: true });
  }
  return c.signal;
}

export { TrakyoAPIError };
