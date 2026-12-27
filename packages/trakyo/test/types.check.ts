// Compile-only: `tsc --noEmit` fails if the generated types stop guarding calls.
import { Trakyo } from "../src/index.js";

declare const t: Trakyo;

async function check() {
  const links = await t.get("/v1/links", { query: { limit: 10 } });
  links.data.map((l) => l.short_link satisfies string);
  await t.get("/v1/links");
  const lead = await t.get("/v1/leads/{id}", { path: { id: "x" } });
  void lead;
  // @ts-expect-error path params are required
  await t.get("/v1/leads/{id}");
  // @ts-expect-error unknown path
  await t.get("/v1/nope");
  // @ts-expect-error body is required on POST /v1/conversions
  await t.post("/v1/conversions");
  await t.links.create({ url: "https://example.com", content_item_id: "c" });
  // @ts-expect-error url is required
  await t.links.create({ content_item_id: "c" });
  const self = await t.keys.self();
  self.scopes satisfies unknown;
  for await (const l of t.paginate("/v1/leads", { query: { limit: 100 } })) void l.id;
}
void check;

// The README's examples, compiled.
async function readme(trakyo: Trakyo, visitorId: string) {
  await trakyo.conversions.create({
    identity: { trakyo_id: visitorId, email: "buyer@company.com" },
    event: { kind: "purchase", external_id: "order_1042", value: "49.00", currency: "USD" },
  });
  const metrics = await trakyo.get("/v1/metrics", { query: { start: "2026-12-01", end: "2026-12-31" } });
  void metrics;
  const lead = await trakyo.get("/v1/leads/{id}", { path: { id: "lead_…" } });
  void lead;
  for await (const lead of trakyo.paginate("/v1/leads", { query: { warmth: "hot" } })) console.log(lead.id);
  const ws = await Trakyo.createSandbox();
  void ws.claim_url;
  await trakyo.sites.add("checkout.example.com");
}
void readme;
