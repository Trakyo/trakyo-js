import { TrakyoClient, type TrakyoOptions } from "./client.js";
import { TrakyoError } from "./errors.js";
import type { SetupJourney } from "./setup.js";
import type { CommonOptions, OptionsArg, PathsFor, RequestOptions, ResponseBody } from "./types.js";

type Body<P extends PathsFor<"post">> = RequestOptions<P, "post"> extends { body: infer B } ? B : RequestOptions<P, "post"> extends { body?: infer B } ? NonNullable<B> : never;
type PatchBody<P extends PathsFor<"patch">> = RequestOptions<P, "patch"> extends { body: infer B } ? B : RequestOptions<P, "patch"> extends { body?: infer B } ? NonNullable<B> : never;
type Query<P extends PathsFor<"get">> = RequestOptions<P, "get"> extends { query?: infer Q } ? NonNullable<Q> : never;

/** A page of any list endpoint: `{ data, has_more, … }`. */
interface Page { data?: unknown[]; has_more?: boolean; next_cursor?: string | null; cursor?: string | null }
type Item<T> = T extends { data: (infer I)[] } ? I : unknown;

/**
 * The Trakyo client.
 *
 * ```ts
 * import { Trakyo } from "trakyo";
 * const trakyo = new Trakyo(); // reads TRAKYO_API_KEY
 * const link = await trakyo.links.create({ url: "https://example.com", content_item_id: "…" });
 * ```
 *
 * Every endpoint is also reachable, fully typed, with `trakyo.get("/v1/…")`, `trakyo.post(…)`, etc.
 */
export class Trakyo extends TrakyoClient {
  constructor(options: TrakyoOptions = {}) {
    super(options);
    if (!this.apiKey) {
      throw new TrakyoError(
        "No API key. Set TRAKYO_API_KEY, pass { apiKey }, or run `npx trakyo init` for a free test key.",
      );
    }
  }

  /**
   * Make a test workspace with no account and no key: an AI agent or a script can start here.
   * A person keeps it, free, by opening `claim_url`. Unclaimed, it is deleted after 7 days.
   * @see https://trakyo.io/docs/sandbox
   */
  static createSandbox(options: Omit<TrakyoOptions, "apiKey" | "account"> = {}): Promise<ResponseBody<"/v1/sandbox", "post">> {
    return new TrakyoClient({ ...options, noAuth: true }).post("/v1/sandbox", { maxRetries: 0 } as never);
  }

  readonly links = {
    create: (body: Body<"/v1/links">, opts?: CommonOptions) => this.post("/v1/links", { body, ...opts } as never) as Promise<ResponseBody<"/v1/links", "post">>,
    list: (query?: Query<"/v1/links">, opts?: CommonOptions) => this.get("/v1/links", { query, ...opts } as never) as Promise<ResponseBody<"/v1/links", "get">>,
    get: (domainId: string, key: string, opts?: CommonOptions) =>
      this.get("/v1/links/{domain_id}/{key}", { path: { domain_id: domainId, key }, ...opts } as never) as Promise<ResponseBody<"/v1/links/{domain_id}/{key}", "get">>,
    update: (domainId: string, key: string, body: PatchBody<"/v1/links/{domain_id}/{key}">, opts?: CommonOptions) =>
      this.patch("/v1/links/{domain_id}/{key}", { path: { domain_id: domainId, key }, body, ...opts } as never) as Promise<ResponseBody<"/v1/links/{domain_id}/{key}", "patch">>,
    delete: (domainId: string, key: string, opts?: CommonOptions) =>
      this.delete("/v1/links/{domain_id}/{key}", { path: { domain_id: domainId, key }, ...opts } as never) as Promise<ResponseBody<"/v1/links/{domain_id}/{key}", "delete">>,
  };

  /** Server-side conversions. Each POST gets an Idempotency-Key, so a retry never counts a sale twice. */
  readonly conversions = {
    create: (body: Body<"/v1/conversions">, opts?: CommonOptions) => this.post("/v1/conversions", { body, ...opts } as never) as Promise<ResponseBody<"/v1/conversions", "post">>,
    batch: (body: Body<"/v1/conversions/batch">, opts?: CommonOptions) => this.post("/v1/conversions/batch", { body, ...opts } as never) as Promise<ResponseBody<"/v1/conversions/batch", "post">>,
    reverse: (externalId: string, body: Body<"/v1/conversions/{external_id}/reversals">, opts?: CommonOptions) =>
      this.post("/v1/conversions/{external_id}/reversals", { path: { external_id: externalId }, body, ...opts } as never) as Promise<ResponseBody<"/v1/conversions/{external_id}/reversals", "post">>,
  };

  readonly leads = {
    list: (query?: Query<"/v1/leads">, opts?: CommonOptions) => this.get("/v1/leads", { query, ...opts } as never) as Promise<ResponseBody<"/v1/leads", "get">>,
    get: (id: string, opts?: CommonOptions) => this.get("/v1/leads/{id}", { path: { id }, ...opts } as never) as Promise<ResponseBody<"/v1/leads/{id}", "get">>,
  };

  /** Link your app's user id (and email) to the visitor, so later conversions keyed on it attribute. */
  identify(body: Body<"/v1/identify">, opts?: CommonOptions): Promise<ResponseBody<"/v1/identify", "post">> {
    return this.post("/v1/identify", { body, ...opts } as never) as never;
  }

  /**
   * Your other sites (another registrable domain) whose visitors keep one visitor id with yours,
   * so a visit on one and a sale on the other attribute together. Your own domain and its
   * subdomains are tracked already.
   */
  readonly sites = {
    add: (domain: string, opts?: CommonOptions) =>
      this.post("/v1/form-capture/sites", { body: { domain }, ...opts } as never) as Promise<ResponseBody<"/v1/form-capture/sites", "post">>,
    remove: (domain: string, opts?: CommonOptions) =>
      this.delete("/v1/form-capture/sites/{domain}", { path: { domain }, ...opts } as never) as Promise<ResponseBody<"/v1/form-capture/sites/{domain}", "delete">>,
  };

  /**
   * Setup checks. `verify` fetches a public page and reports whether the tag is installed correctly.
   * `journey` says where one visitor (their `trakyo_id`) stands: visited, converted, credited to a link.
   */
  readonly setup = {
    verify: (url: string, opts?: CommonOptions) =>
      this.post("/v1/setup/verify", { body: { url }, ...opts } as never) as Promise<ResponseBody<"/v1/setup/verify", "post">>,
    journey: (trakyoId: string, opts?: CommonOptions) =>
      this.request<SetupJourney>("get", "/v1/setup/journey", { query: { trakyo_id: trakyoId }, ...opts }),
  };

  readonly keys = {
    /** The key in use: its scopes and the account it acts on. */
    self: (opts?: CommonOptions) => this.get("/v1/keys/self", opts as never) as Promise<ResponseBody<"/v1/keys/self", "get">>,
  };

  /**
   * Every item of a list endpoint, page by page.
   *
   * ```ts
   * for await (const lead of trakyo.paginate("/v1/leads", { query: { limit: 100 } })) { … }
   * ```
   */
  async *paginate<P extends PathsFor<"get">>(path: P, ...args: OptionsArg<P, "get">): AsyncGenerator<Item<ResponseBody<P, "get">>> {
    const base = (args[0] ?? {}) as { query?: Record<string, unknown> } & CommonOptions;
    let query: Record<string, unknown> = { ...(base.query ?? {}) };
    const seen = new Set<string>([JSON.stringify(query)]);
    for (;;) {
      const page = (await this.request("get", path, { ...base, query })) as Page;
      const data = page.data ?? [];
      for (const item of data) yield item as Item<ResponseBody<P, "get">>;
      if (!page.has_more || data.length === 0) return;
      const next = nextQuery(path, query, page, data);
      // A cursor that does not move would loop forever: stop instead.
      if (!next || seen.has(JSON.stringify(next))) return;
      seen.add(JSON.stringify(next));
      query = next;
    }
  }
}

/** The query for the next page. The API has four cursor styles; each endpoint uses one. */
export function nextQuery(path: string, query: Record<string, unknown>, page: Page, data: unknown[]): Record<string, unknown> | undefined {
  if (typeof page.next_cursor === "string" && page.next_cursor) return { ...query, starting_after: page.next_cursor };
  if (typeof page.cursor === "string" && page.cursor) return { ...query, after: page.cursor };
  if (path === "/v1/links") {
    const last = data[data.length - 1] as { domain_id?: string; key?: string };
    return last?.domain_id && last.key ? { ...query, starting_after: `${last.domain_id}:${last.key}` } : undefined;
  }
  if ("offset" in query || OFFSET_PATHS.has(path)) return { ...query, offset: Number(query.offset ?? 0) + data.length };
  return undefined;
}

const OFFSET_PATHS = new Set([
  "/v1/links/performance", "/v1/meta-ads", "/v1/linkedin-ads", "/v1/destinations", "/v1/content", "/v1/sources",
]);
