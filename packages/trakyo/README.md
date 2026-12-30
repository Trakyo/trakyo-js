# trakyo

The official Trakyo SDK and CLI. Track which link, video or ad earned each signup and sale, from
TypeScript or the terminal.

```bash
npx trakyo init     # a free test workspace, no account needed; saves TRAKYO_API_KEY to .env.local (if you have one) or .env
npm install trakyo
```

```ts
import { Trakyo } from "trakyo";

const trakyo = new Trakyo(); // reads TRAKYO_API_KEY
await trakyo.conversions.create({
  identity: { trakyo_id: visitorId, email: "buyer@company.com" },
  event: { kind: "purchase", external_id: "order_1042", value: "49.00", currency: "USD" },
});
```

`visitorId` is the visitor id the tracking script sets in the browser (`window.trakyo_id`, or
`getTrakyoId()` from [`@trakyo/analytics`](https://www.npmjs.com/package/@trakyo/analytics)). Save it
with the user or order, and send it with each conversion: it ties the sale to the click.

## Setup checks

```ts
const page = await trakyo.setup.verify("https://acme.com/signup"); // is the tag installed correctly?
const journey = await trakyo.setup.journey(visitorId);             // where this visitor stands
if (journey.status === "attributed") { /* a sale is credited to the link that earned it */ }
```

## Every endpoint, typed

The named helpers cover the common calls (`links`, `leads`, `conversions`, `identify`, `sites`,
`keys`). Every other endpoint in the [API reference](https://trakyo.io/docs/api) is one typed call
away; paths, parameters, bodies and responses come from the published OpenAPI spec:

```ts
const metrics = await trakyo.get("/v1/metrics", { query: { start: "2026-12-01", end: "2026-12-31" } });
const lead = await trakyo.get("/v1/leads/{id}", { path: { id: "lead_…" } });

for await (const lead of trakyo.paginate("/v1/leads", { query: { warmth: "hot" } })) {
  console.log(lead.id);
}
```

## What it does for you

- **Safe retries.** Timeouts, dropped connections, 408, 429 and 5xx are retried with backoff
  (`Retry-After` is honored). A write is retried only when that can't create a second record: each
  conversion, lead, note and transaction POST gets an `Idempotency-Key`, the same on every attempt.
  A 409 is never retried.
- **Typed errors.** `AuthenticationError`, `PermissionDeniedError`, `NotFoundError`,
  `RateLimitError`… all extend `TrakyoAPIError`, with `status`, `code`, `requestId` and `docUrl`.
  Switch on `code`; it never changes.
- **Runs anywhere `fetch` does:** Node 20+, Bun, Deno, Cloudflare Workers, Vercel Edge. ESM and
  CommonJS.

```ts
new Trakyo({
  apiKey: "tky_live_…",     // default: TRAKYO_API_KEY
  account: "…",             // agencies: act on a client account (X-Trakyo-Account)
  timeoutMs: 60_000,
  maxRetries: 2,
  fetch,                    // bring your own
});
```

## A workspace from code (for AI agents)

```ts
const ws = await Trakyo.createSandbox();
// ws.api_key: a tky_test_ key; ws.claim_url: give it to a person to keep the workspace, free.
```

Unclaimed, a test workspace is deleted after 7 days. See [Test workspaces](https://trakyo.io/docs/sandbox).

## CLI

```text
npx trakyo init              Make a free test workspace and save its key to .env
npx trakyo login             Save an API key you already have (~/.config/trakyo, mode 600); asks for it, or pipe it: --key -
npx trakyo whoami            Show the key in use and its account
npx trakyo claim             Print a fresh link to keep your test workspace
npx trakyo verify            Check the setup, step by step, until a sale is credited to a link
npx trakyo api GET /v1/links Call any endpoint (--data '{…}' for a body)
npx trakyo logout            Forget the saved key
```

### Checking the setup

```bash
npx trakyo verify --url http://localhost:3000
```

`verify` runs three steps. It checks the page for the tracking tag (skipped for localhost, which the server cannot
fetch), makes a test link to the page and tells you what to do in the browser. Then, with the visitor id from the
page (`window.trakyo_id`), it reports where that visitor stands:

```bash
npx trakyo verify --url http://localhost:3000 --visitor <trakyo_id>
```

Install Playwright in the project (`npm i -D playwright`) and `verify` opens the test link itself and reads the
visitor id. It is optional; without it, the printed steps do the same.

| Exit | Meaning |
| --- | --- |
| `0` | `attributed`: a sale is credited to the link that earned it |
| `10` | `no_visit`: the server has never seen this visitor |
| `11` | `visit_not_from_link`: visited, but not through a Trakyo link |
| `12` | `visit_from_link`: visited through a link, no sale yet |
| `13` | `converted_unattributed`: a sale arrived but is not credited to a link |
| `14` | an unknown status from a newer API (see `--json`) |
| `20` | waiting for a visit: follow the printed steps, then run again with `--visitor` |
| `1` / `2` | API or network error / usage error |

`--json` prints the raw journey response, for scripts and agents.

Add `--json` to any command for output a script or an AI agent can read. The key is looked up in
`--key`, then `TRAKYO_API_KEY`, then `.env.local` / `.env` in the folder, then the saved login.

MIT licensed.
